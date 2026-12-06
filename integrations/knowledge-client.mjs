/** Server-side client. Never import this file into the browser bundle. */
export class KnowledgeServiceError extends Error {
  constructor(message, { code = 'KNOWLEDGE_SERVICE_ERROR', status = 0, current } = {}) {
    super(message);
    this.name = 'KnowledgeServiceError';
    this.code = code;
    this.status = status;
    if (current !== undefined) this.current = current;
  }
}

function id(value, label = 'id') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new TypeError(`${label} 必须是有效记录标识，不能是文件路径。`);
  }
  return encodeURIComponent(value);
}

function positiveVersion(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError('更新必须携带正整数 version。');
  return value;
}

async function readJson(response, maxBytes) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new KnowledgeServiceError('服务响应超过大小限制。', { code: 'RESPONSE_TOO_LARGE' });
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new KnowledgeServiceError('服务响应超过大小限制。', { code: 'RESPONSE_TOO_LARGE' });
      }
      parts.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (size === 0) return null;
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new KnowledgeServiceError('Knowledge Service 返回了无效 JSON。', { code: 'INVALID_RESPONSE', status: response.status });
  }
}

/**
 * Configuration is trusted server configuration, never model/tool input.
 * There is deliberately no public arbitrary-request or raw-SQL method.
 */
export function createKnowledgeClient({
  baseUrl = 'http://127.0.0.1:3197',
  apiToken,
  timeoutMs = 120_000,
  maxResponseBytes = 16 * 1024 * 1024,
  allowInsecureHttp = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = new URL(baseUrl);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new TypeError('baseUrl 必须是无凭据、查询或路径的 HTTP(S) 服务地址。');
  }
  if (base.protocol === 'http:' && !loopback && !allowInsecureHttp) {
    throw new TypeError('非本机连接必须使用 HTTPS；隔离容器网络需由部署方显式允许 HTTP。');
  }
  if (typeof apiToken !== 'string' || apiToken.length < 32 || apiToken.length > 4096 || /\s/.test(apiToken)) {
    throw new TypeError('必须从服务端配置提供至少 32 字符、无空白的 LAJIAO_API_TOKEN。');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('需要服务端 fetch 实现。');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw new TypeError('timeoutMs 无效。');
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1) throw new TypeError('maxResponseBytes 无效。');

  const tokenForms = [...new Set([apiToken, encodeURIComponent(apiToken), Buffer.from(apiToken).toString('base64'), Buffer.from(apiToken).toString('base64url')])].sort((a, b) => b.length - a.length);
  const redactToken = value => tokenForms.reduce((result, token) => result.split(token).join('[REDACTED_SECRET]'), value);
  function safeResponse(value) {
    let visited = 0;
    const visit = (item, depth) => {
      if (++visited > 100_000 || depth > 32) throw new KnowledgeServiceError('服务响应结构超出限制。', { code: 'INVALID_RESPONSE' });
      if (typeof item === 'string') return redactToken(item);
      if (Array.isArray(item)) return item.map(child => visit(child, depth + 1));
      if (!item || typeof item !== 'object') return item;
      const output = {};
      for (const [key, child] of Object.entries(item)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key) || redactToken(key) !== key) {
          throw new KnowledgeServiceError('服务响应结构无效。', { code: 'INVALID_RESPONSE' });
        }
        output[key] = visit(child, depth + 1);
      }
      return output;
    };
    return visit(value, 0);
  }

  async function request(method, path, body, query) {
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiToken}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
        credentials: 'omit',
      });
      // A misconfigured service must not echo the bearer credential back into a
      // model tool result, including a version-conflict payload or an error.
      const data = safeResponse(await readJson(response, maxResponseBytes));
      if (!response.ok) {
        throw new KnowledgeServiceError(typeof data?.error === 'string' ? data.error.slice(0, 400) : 'Knowledge Service 请求失败。', {
          status: response.status,
          code: typeof data?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(data.code) ? data.code : `HTTP_${response.status}`,
          current: data?.current,
        });
      }
      return data;
    } catch (error) {
      if (error instanceof KnowledgeServiceError) throw error;
      throw new KnowledgeServiceError(controller.signal.aborted ? 'Knowledge Service 请求超时。' : '无法连接 Knowledge Service。', {
        code: controller.signal.aborted ? 'KNOWLEDGE_TIMEOUT' : 'KNOWLEDGE_UNAVAILABLE',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({
    getBootstrap: () => request('GET', '/api/bootstrap'),
    listNotes: ({ query, course, status, deleted = false } = {}) => request('GET', '/api/notes', undefined, { q: query, course, status, deleted: deleted ? 1 : undefined }),
    getNote: (noteId) => request('GET', `/api/notes/${id(noteId, 'noteId')}`),
    createNote: (note) => request('POST', '/api/notes', note),
    updateNote: (noteId, note) => {
      positiveVersion(note?.version);
      return request('PUT', `/api/notes/${id(noteId, 'noteId')}`, note);
    },
    getRevisions: (noteId) => request('GET', `/api/notes/${id(noteId, 'noteId')}/revisions`),
    createConcept: (concept) => request('POST', '/api/concepts', concept),
    getConcept: (conceptId) => request('GET', `/api/concepts/${id(conceptId, 'conceptId')}`),
    createRelation: (relation) => request('POST', '/api/relations', relation),
    createPath: (path) => request('POST', '/api/paths', path),
    retrieve: ({ question, noteId, limit } = {}) => request('POST', '/api/rag/search', { question, noteId, limit }),
    organize: (input) => request('POST', '/api/ai/organize', input),
    ask: (input) => request('POST', '/api/ai/ask', input),
  });
}

export function createKnowledgeClientFromEnv(env = process.env, options = {}) {
  return createKnowledgeClient({
    ...options,
    baseUrl: env.LAJIAO_KNOWLEDGE_URL || 'http://127.0.0.1:3197',
    apiToken: env.LAJIAO_API_TOKEN,
  });
}
