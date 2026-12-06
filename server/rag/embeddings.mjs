import { AppError } from '../util.mjs';

export const MAX_EMBEDDING_CHARS = 480;
export const MAX_BATCH_INPUTS = 8;
export const MAX_BATCH_CHARS = 3600;
export const MAX_DIMENSIONS = 8192;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export class EmbeddingError extends AppError {
  constructor(code, message = '向量模型暂时不可用，已保留本地关键词检索') { super(502, message, code); }
}

export function normalizeVector(vector, expectedDimensions) {
  if (!Array.isArray(vector) || !vector.length || vector.length > MAX_DIMENSIONS || (expectedDimensions && vector.length !== expectedDimensions) || vector.some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new EmbeddingError('EMBEDDING_INVALID_VECTOR');
  // Scaling first avoids overflow for a finite but very large upstream value.
  const scale = Math.max(...vector.map(value => Math.abs(value)));
  if (!scale) throw new EmbeddingError('EMBEDDING_INVALID_VECTOR');
  const scaled = vector.map(value => value / scale);
  const length = Math.sqrt(scaled.reduce((total, value) => total + value * value, 0));
  if (!Number.isFinite(length) || !length) throw new EmbeddingError('EMBEDDING_INVALID_VECTOR');
  return scaled.map(value => value / length);
}

export class EmbeddingClient {
  constructor(options = {}) {
    this.model = options.embeddingModel || '';
    this.apiKey = options.embeddingApiKey || '';
    this.revision = options.embeddingRevision || 'unspecified';
    this.queryPrefix = options.embeddingQueryPrefix || '';
    this.dimensions = options.embeddingDimensions == null || options.embeddingDimensions === '' ? null : Number(options.embeddingDimensions);
    this.timeoutMs = Number(options.embeddingTimeoutMs ?? 20000);
    this.endpoint = null;
    this.controller = new AbortController();
    if (typeof this.model !== 'string' || this.model.length > 300 || typeof this.apiKey !== 'string' || typeof this.revision !== 'string' || this.revision.length > 300 || typeof this.queryPrefix !== 'string' || this.queryPrefix.length > 120 || (this.dimensions !== null && (!Number.isInteger(this.dimensions) || this.dimensions < 1 || this.dimensions > MAX_DIMENSIONS)) || !Number.isInteger(this.timeoutMs) || this.timeoutMs < 10 || this.timeoutMs > 120000) throw new Error('Embedding模型参数无效');
    if (options.embeddingBaseUrl) {
      let url;
      try { url = new URL(options.embeddingBaseUrl); } catch { throw new Error('Embedding接口地址无效'); }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Embedding接口地址必须是无内嵌凭据的HTTP或HTTPS地址');
      if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !(url.hostname === 'embeddings' && url.port === '8080')) throw new Error('远程Embedding接口须使用HTTPS；HTTP仅供回环地址或内部embeddings服务');
      url.pathname = url.pathname.replace(/\/+$/, '');
      if (!url.pathname.endsWith('/embeddings')) url.pathname += '/embeddings';
      this.endpoint = url.href;
    }
    this.configured = !!(this.endpoint && this.model && this.apiKey);
  }

  close() { this.controller.abort(); }

  async embed(inputs, { expectedDimensions = this.dimensions } = {}) {
    if (!this.configured) throw new EmbeddingError('EMBEDDING_NOT_CONFIGURED');
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > MAX_BATCH_INPUTS || inputs.some(value => typeof value !== 'string' || !value.trim() || value.length > MAX_EMBEDDING_CHARS) || inputs.reduce((total, value) => total + value.length, 0) > MAX_BATCH_CHARS) throw new EmbeddingError('EMBEDDING_INPUT_TOO_LARGE');
    const body = { model: this.model, input: inputs, encoding_format: 'float' };
    if (this.dimensions) body.dimensions = this.dimensions;
    let response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), this.controller.signal]),
      });
      if (!response.ok) { await response.body?.cancel(); throw new EmbeddingError('EMBEDDING_UPSTREAM_ERROR'); }
      const buffers = [];
      let bytes = 0;
      for await (const part of response.body) {
        bytes += part.length;
        if (bytes > MAX_RESPONSE_BYTES) throw new EmbeddingError('EMBEDDING_RESPONSE_TOO_LARGE');
        buffers.push(part);
      }
      let payload;
      try { payload = JSON.parse(Buffer.concat(buffers).toString('utf8')); } catch { throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE'); }
      if (payload?.model !== undefined && payload.model !== this.model) throw new EmbeddingError('EMBEDDING_MODEL_MISMATCH');
      if (!Array.isArray(payload?.data) || payload.data.length !== inputs.length) throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
      const result = new Array(inputs.length);
      let dimensions = expectedDimensions;
      for (const item of payload.data) {
        if (!item || !Number.isInteger(item.index) || item.index < 0 || item.index >= inputs.length || result[item.index] !== undefined) throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
        const vector = normalizeVector(item.embedding, dimensions);
        dimensions ||= vector.length;
        result[item.index] = vector;
      }
      return { vectors: result, dimensions };
    } catch (error) {
      if (error instanceof EmbeddingError) throw error;
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new EmbeddingError('EMBEDDING_TIMEOUT');
      throw new EmbeddingError('EMBEDDING_UPSTREAM_UNAVAILABLE');
    }
  }
}
