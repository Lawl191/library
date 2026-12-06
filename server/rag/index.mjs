import { AppError, jsonParse, text } from '../util.mjs';
import { CHUNK_VERSION, hash, makeChunks, keywords, keywordScore } from './chunking.mjs';
import { EmbeddingClient, EmbeddingError, MAX_BATCH_CHARS, MAX_BATCH_INPUTS, MAX_EMBEDDING_CHARS, normalizeVector } from './embeddings.mjs';
import { RAG_SCHEMA } from './schema.mjs';

const timestamp = () => new Date().toISOString();
const MAX_CHUNKS_PER_PASS = 32;
const QUERY_SCOPE = '@query';

function vectorBlob(vector) {
  const bytes = Buffer.allocUnsafe(vector.length * 8);
  vector.forEach((value, index) => bytes.writeDoubleLE(value, index * 8));
  return bytes;
}

function readVector(value, dimensions) {
  if (!(value instanceof Uint8Array) || value.byteLength !== dimensions * 8) throw new EmbeddingError('EMBEDDING_INDEX_CORRUPT');
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return normalizeVector(Array.from({ length: dimensions }, (_, index) => bytes.readDoubleLE(index * 8)), dimensions);
}

function keepBest(items, candidate, score, limit) {
  const rank = (a, b) => b[score] - a[score] || b.updatedAt.localeCompare(a.updatedAt) || a.noteId.localeCompare(b.noteId) || a.ordinal - b.ordinal;
  let low = 0;
  let high = items.length;
  while (low < high) { const middle = (low + high) >>> 1; if (rank(candidate, items[middle]) < 0) high = middle; else low = middle + 1; }
  if (low < limit) { items.splice(low, 0, candidate); if (items.length > limit) items.pop(); }
}

export class RagService {
  constructor(store, options = {}) {
    this.store = store;
    this.db = store.db;
    this.policy = options.policy;
    this.policyVersion = String(options.embeddingPolicyVersion || this.policy?.version || 'none');
    this.client = new EmbeddingClient(options);
    this.configured = this.client.configured;
    this.jobs = new Map();
    this.reconciliations = new Map();
    this.closed = false;
    this.indexId = hash(JSON.stringify({
      endpoint: this.client.endpoint, model: this.client.model, dimensions: this.client.dimensions,
      revision: this.client.revision, queryPrefix: this.client.queryPrefix,
      policyVersion: this.policyVersion, chunkRevision: CHUNK_VERSION,
    }));
    this.store.transaction(() => {
      for (const sql of RAG_SCHEMA) this.db.exec(sql);
      this.db.prepare('INSERT OR IGNORE INTO rag_vector_indexes (id,model,model_revision,policy_version,chunk_revision,dimensions,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(this.indexId, this.client.model, this.client.revision, this.policyVersion, CHUNK_VERSION, this.client.dimensions, timestamp());
    });
  }

  #sanitize(value, direction = 'input') {
    // Retrieved titles/passages are plain JSON evidence, never rendered model
    // Markdown. A chunk can begin in the middle of a source code fence, so its
    // literal HTML/links must not be reinterpreted as standalone Markdown.
    const result = this.policy?.sanitizeText ? this.policy.sanitizeText(value, { direction, ...(direction === 'output' ? { format: 'text' } : {}) }) : value;
    if (typeof result !== 'string') throw new AppError(500, '资料脱敏策略返回了无效内容', 'RAG_POLICY_INVALID');
    return result;
  }

  #assertUser(userId) {
    if (this.closed) throw new AppError(503, '检索服务正在关闭', 'RAG_CLOSED');
    if (typeof userId !== 'string' || !this.store.user(userId)) throw new AppError(404, '学习库不存在', 'RAG_USER_NOT_FOUND');
  }

  #dimensions() {
    return this.db.prepare('SELECT dimensions FROM rag_vector_indexes WHERE id=?').get(this.indexId)?.dimensions ?? null;
  }

  #syncNote(userId, noteId) {
    let note;
    try { note = this.store.getNote(userId, noteId, { includeDeleted: true }); }
    catch (error) { if (error.code !== 'NOTE_NOT_FOUND') throw error; }
    if (!note || note.deletedAt) {
      this.store.transaction(() => {
        this.db.prepare('DELETE FROM rag_documents WHERE user_id=? AND note_id=?').run(userId, noteId);
        this.db.prepare('DELETE FROM rag_index_errors WHERE user_id=? AND scope=?').run(userId, noteId);
      });
      return null;
    }
    let prepared;
    try { prepared = makeChunks(note, { sanitize: value => this.#sanitize(value), policyVersion: this.policyVersion }); }
    catch (error) {
      if (!/^MODEL_INPUT_/.test(error.code || '') && error.code !== 'RAG_POLICY_INVALID') throw error;
      // A rejected source must not keep older, previously acceptable passages
      // searchable. Isolate it without preventing the rest of the library from
      // being indexed or queried, and never bypass the sanitizer.
      this.db.prepare('DELETE FROM rag_documents WHERE user_id=? AND note_id=?').run(userId, noteId);
      throw new AppError(422, '该笔记未通过模型输入检查，其他笔记仍可检索', 'RAG_INPUT_REJECTED', { noteVersion: note.version });
    }
    const previous = this.db.prepare('SELECT * FROM rag_documents WHERE user_id=? AND note_id=?').get(userId, noteId);
    if (previous?.note_version === note.version && previous.content_hash === prepared.contentHash && previous.chunk_revision === CHUNK_VERSION && previous.policy_version === this.policyVersion) return note;
    this.store.transaction(() => {
      // Cascading deletion discards all old model vectors for a changed source.
      this.db.prepare('DELETE FROM rag_documents WHERE user_id=? AND note_id=?').run(userId, noteId);
      this.db.prepare('DELETE FROM rag_index_errors WHERE user_id=? AND scope=?').run(userId, noteId);
      this.db.prepare('INSERT INTO rag_documents (note_id,user_id,note_version,content_hash,chunk_revision,policy_version,title,chunk_count,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(note.id, userId, note.version, prepared.contentHash, CHUNK_VERSION, this.policyVersion, prepared.title, prepared.chunks.length, timestamp());
      const insert = this.db.prepare('INSERT INTO rag_chunks (id,user_id,note_id,note_version,ordinal,source_field,start_offset,end_offset,content,content_hash,embedding_input,input_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const chunk of prepared.chunks) insert.run(chunk.id, userId, note.id, note.version, chunk.ordinal, chunk.sourceField, chunk.start, chunk.end, chunk.text, chunk.contentHash, chunk.input, chunk.inputHash);
    });
    return note;
  }

  #syncLocal(userId) {
    this.store.transaction(() => {
      this.db.prepare('DELETE FROM rag_documents WHERE user_id=? AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.id=rag_documents.note_id AND n.user_id=? AND n.deleted_at IS NULL)').run(userId, userId);
      this.db.prepare('DELETE FROM rag_index_errors WHERE user_id=? AND scope<>? AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.id=rag_index_errors.scope AND n.user_id=? AND n.deleted_at IS NULL)').run(userId, QUERY_SCOPE, userId);
      // Only IDs are materialized together; no full-library network request or
      // full-library in-memory copy is constructed.
      for (const row of this.db.prepare('SELECT id FROM notes WHERE user_id=? AND deleted_at IS NULL').all(userId)) {
        try { this.#syncNote(userId, row.id); }
        catch (error) {
          if (error.code !== 'RAG_INPUT_REJECTED') throw error;
          this.#recordError(userId, row.id, error.extra.noteVersion, error);
        }
      }
    });
  }

  #recordError(userId, scope, noteVersion, error) {
    const code = /^(EMBEDDING|RAG)_[A-Z_]+$/.test(error?.code || '') ? error.code : 'RAG_INDEX_UNAVAILABLE';
    this.db.prepare('INSERT INTO rag_index_errors (user_id,index_id,scope,note_version,code,occurred_at,retry_after) VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id,index_id,scope) DO UPDATE SET note_version=excluded.note_version,code=excluded.code,occurred_at=excluded.occurred_at,retry_after=excluded.retry_after')
      .run(userId, this.indexId, scope, noteVersion, code, timestamp(), Date.now() + 30000);
    return code;
  }

  #clearError(userId, scope) { this.db.prepare('DELETE FROM rag_index_errors WHERE user_id=? AND index_id=? AND scope=?').run(userId, this.indexId, scope); }

  #counts(userId) {
    const rows = this.db.prepare(`SELECT n.id, n.version, d.chunk_count,
      COUNT(v.chunk_id) AS vector_count
      FROM notes n
      LEFT JOIN rag_documents d ON d.note_id=n.id AND d.user_id=n.user_id AND d.note_version=n.version AND d.chunk_revision=? AND d.policy_version=?
      LEFT JOIN rag_chunks c ON c.note_id=d.note_id AND c.user_id=n.user_id AND c.note_version=n.version
      LEFT JOIN rag_vectors v ON v.chunk_id=c.id AND v.user_id=n.user_id AND v.index_id=? AND v.input_hash=c.input_hash AND v.dimensions=?
      WHERE n.user_id=? AND n.deleted_at IS NULL GROUP BY n.id`).all(CHUNK_VERSION, this.policyVersion, this.indexId, this.#dimensions(), userId);
    return {
      activeNotes: rows.length,
      blockedNotes: this.db.prepare("SELECT COUNT(*) AS n FROM rag_index_errors e JOIN notes n ON n.id=e.scope AND n.user_id=e.user_id AND n.version=e.note_version AND n.deleted_at IS NULL WHERE e.user_id=? AND e.index_id=? AND e.code='RAG_INPUT_REJECTED'").get(userId, this.indexId).n,
      indexedNotes: this.configured ? rows.filter(row => row.chunk_count !== null && row.chunk_count === row.vector_count).length : 0,
      chunks: rows.reduce((sum, row) => sum + (row.chunk_count || 0), 0),
      indexedChunks: rows.reduce((sum, row) => sum + row.vector_count, 0),
    };
  }

  status(userId) {
    this.#assertUser(userId);
    this.#syncLocal(userId);
    const counts = this.#counts(userId);
    const last = this.db.prepare('SELECT code,occurred_at FROM rag_index_errors WHERE user_id=? AND index_id=? ORDER BY occurred_at DESC LIMIT 1').get(userId, this.indexId);
    return {
      configured: this.configured, ...counts, pendingNotes: counts.activeNotes - counts.indexedNotes,
      mode: this.configured && counts.indexedChunks ? 'hybrid' : 'keyword',
      model: this.client.model || null, dimensions: this.#dimensions(), revision: this.client.revision,
      policyVersion: this.policyVersion, chunkRevision: CHUNK_VERSION,
      lastError: last?.code || null, lastErrorAt: last?.occurred_at || null,
    };
  }

  async indexNote(userId, noteId) {
    this.#assertUser(userId);
    const key = JSON.stringify([userId, noteId]);
    if (this.jobs.has(key)) return this.jobs.get(key);
    const promise = this.#indexNote(userId, noteId);
    this.jobs.set(key, promise);
    try { return await promise; } finally { this.jobs.delete(key); }
  }

  async #indexNote(userId, noteId) {
    let note;
    try {
      note = this.#syncNote(userId, noteId);
      if (!note) return { ok: true, status: 'deleted', noteId, chunks: 0, indexedChunks: 0, remainingChunks: 0, reason: null };
      const chunks = this.db.prepare('SELECT * FROM rag_chunks WHERE user_id=? AND note_id=? AND note_version=? ORDER BY ordinal').all(userId, note.id, note.version);
      if (!this.configured) return { ok: true, status: 'keyword-only', noteId, noteVersion: note.version, chunks: chunks.length, indexedChunks: 0, remainingChunks: chunks.length, reason: 'EMBEDDING_NOT_CONFIGURED' };
      const existing = new Set(this.db.prepare('SELECT v.chunk_id FROM rag_vectors v JOIN rag_chunks c ON c.id=v.chunk_id AND c.user_id=v.user_id AND c.input_hash=v.input_hash WHERE v.user_id=? AND v.index_id=? AND c.note_id=? AND c.note_version=? AND v.dimensions=?').all(userId, this.indexId, note.id, note.version, this.#dimensions()).map(row => row.chunk_id));
      const pending = chunks.filter(chunk => !existing.has(chunk.id)).slice(0, MAX_CHUNKS_PER_PASS);
      let completed = existing.size;
      while (pending.length) {
        const batch = [];
        let budget = 0;
        while (pending.length && batch.length < MAX_BATCH_INPUTS && budget + pending[0].embedding_input.length <= MAX_BATCH_CHARS) {
          const chunk = pending.shift(); batch.push(chunk); budget += chunk.embedding_input.length;
        }
        if (!batch.length) throw new EmbeddingError('EMBEDDING_INPUT_TOO_LARGE');
        const output = await this.client.embed(batch.map(chunk => chunk.embedding_input), { expectedDimensions: this.#dimensions() });
        const current = this.db.prepare('SELECT version,deleted_at FROM notes WHERE user_id=? AND id=?').get(userId, note.id);
        if (!current || current.deleted_at || current.version !== note.version) {
          this.#syncNote(userId, note.id);
          return { ok: false, status: 'stale', noteId, noteVersion: note.version, reason: 'RAG_SOURCE_CHANGED' };
        }
        this.store.transaction(() => {
          const dimensions = this.#dimensions();
          if (dimensions && dimensions !== output.dimensions) throw new EmbeddingError('EMBEDDING_INVALID_VECTOR');
          this.db.prepare('UPDATE rag_vector_indexes SET dimensions=? WHERE id=? AND dimensions IS NULL').run(output.dimensions, this.indexId);
          const insert = this.db.prepare('INSERT OR REPLACE INTO rag_vectors (index_id,chunk_id,user_id,input_hash,dimensions,embedding,created_at) VALUES (?,?,?,?,?,?,?)');
          for (let i = 0; i < batch.length; i++) {
            // A concurrent policy/document reindex may have invalidated a chunk.
            if (!this.db.prepare('SELECT id FROM rag_chunks WHERE id=? AND user_id=? AND input_hash=?').get(batch[i].id, userId, batch[i].input_hash)) throw new EmbeddingError('RAG_SOURCE_CHANGED');
            insert.run(this.indexId, batch[i].id, userId, batch[i].input_hash, output.dimensions, vectorBlob(output.vectors[i]), timestamp());
          }
        });
        completed += batch.length;
      }
      this.#clearError(userId, note.id);
      return { ok: true, status: completed === chunks.length ? (completed === existing.size ? 'unchanged' : 'indexed') : 'partial', noteId, noteVersion: note.version, chunks: chunks.length, indexedChunks: completed, remainingChunks: chunks.length - completed, reason: null };
    } catch (error) {
      const code = this.#recordError(userId, noteId, note?.version ?? error.extra?.noteVersion ?? null, error);
      return { ok: false, status: 'failed', noteId, noteVersion: note?.version ?? null, reason: code };
    }
  }

  async reconcile(userId, { limit = 10, force = false } = {}) {
    this.#assertUser(userId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new AppError(400, '每轮索引笔记数量须在1至50之间', 'RAG_INVALID_LIMIT');
    if (this.reconciliations.has(userId)) return this.reconciliations.get(userId);
    const promise = this.#reconcile(userId, limit, force);
    this.reconciliations.set(userId, promise);
    try { return await promise; } finally { this.reconciliations.delete(userId); }
  }

  async #reconcile(userId, limit, force) {
    this.#syncLocal(userId);
    if (!this.configured) return { ok: true, processed: 0, results: [], status: this.status(userId), reason: 'EMBEDDING_NOT_CONFIGURED' };
    const candidates = this.db.prepare(`SELECT n.id FROM notes n JOIN rag_documents d ON d.note_id=n.id AND d.user_id=n.user_id AND d.note_version=n.version
      WHERE n.user_id=? AND n.deleted_at IS NULL
      AND d.chunk_count > (SELECT COUNT(*) FROM rag_chunks c JOIN rag_vectors v ON v.chunk_id=c.id AND v.user_id=c.user_id AND v.input_hash=c.input_hash AND v.dimensions=? WHERE c.note_id=n.id AND c.user_id=n.user_id AND c.note_version=n.version AND v.index_id=?)
      AND (? OR NOT EXISTS (SELECT 1 FROM rag_index_errors e WHERE e.user_id=n.user_id AND e.index_id=? AND e.scope=n.id AND e.note_version=n.version AND e.retry_after>?))
      ORDER BY d.updated_at,n.id LIMIT ?`).all(userId, this.#dimensions(), this.indexId, Number(!!force), this.indexId, Date.now(), limit);
    const results = [];
    for (const candidate of candidates) { if (this.closed) break; results.push(await this.indexNote(userId, candidate.id)); }
    return { ok: results.every(result => result.ok), processed: results.length, results, status: this.closed ? null : this.status(userId), reason: null };
  }

  async retrieve(userId, question, { noteId, limit = 6 } = {}) {
    this.#assertUser(userId);
    const query = this.#sanitize(text(question, '检索问题', { min: 1, max: 2000 }));
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) throw new AppError(400, '检索数量须在1至12之间', 'RAG_INVALID_LIMIT');
    if (noteId) this.store.getNote(userId, noteId);
    this.#syncLocal(userId);
    const before = this.#counts(userId);
    const warnings = [];
    let queryVector = null;
    if (!this.configured) warnings.push('EMBEDDING_NOT_CONFIGURED');
    else if (!before.indexedChunks) warnings.push('EMBEDDING_INDEX_PENDING');
    else {
      const input = this.#sanitize(this.client.queryPrefix + query);
      if (input.length > MAX_EMBEDDING_CHARS) warnings.push('EMBEDDING_QUERY_TOO_LONG');
      else {
        try {
          const response = await this.client.embed([input], { expectedDimensions: this.#dimensions() });
          queryVector = response.vectors[0];
          this.#clearError(userId, QUERY_SCOPE);
        } catch (error) { warnings.push(this.#recordError(userId, QUERY_SCOPE, null, error)); }
      }
    }
    // Awaiting the query model may allow a deletion/edit. Re-read only current
    // sources, and join both note ownership and source version below.
    this.#syncLocal(userId);
    if (noteId) this.store.getNote(userId, noteId);
    const counts = this.#counts(userId);
    if (counts.blockedNotes) warnings.push('RAG_INPUT_REJECTED');
    if (this.configured && counts.indexedNotes < counts.activeNotes && !warnings.includes('EMBEDDING_INDEX_PENDING')) warnings.push('EMBEDDING_INDEX_PENDING');
    const tokens = keywords(query);
    const keywordMatches = [];
    const vectorMatches = [];
    const corrupt = [];
    const pool = Math.max(24, limit * 6);
    const params = [this.indexId, this.#dimensions(), userId, CHUNK_VERSION, this.policyVersion];
    if (noteId) params.push(noteId);
    const rows = this.db.prepare(`SELECT c.*,d.title,n.source_ids,n.updated_at,v.embedding,v.dimensions AS vector_dimensions
      FROM rag_chunks c JOIN rag_documents d ON d.note_id=c.note_id AND d.user_id=c.user_id AND d.note_version=c.note_version
      JOIN notes n ON n.id=c.note_id AND n.user_id=c.user_id AND n.version=c.note_version AND n.deleted_at IS NULL
      LEFT JOIN rag_vectors v ON v.chunk_id=c.id AND v.user_id=c.user_id AND v.input_hash=c.input_hash AND v.index_id=? AND v.dimensions=?
      WHERE c.user_id=? AND d.chunk_revision=? AND d.policy_version=? ${noteId ? 'AND c.note_id=?' : ''}`).iterate(...params);
    for (const row of rows) {
      let safeTitle;
      let safeText;
      try { safeTitle = this.#sanitize(row.title, 'output'); safeText = this.#sanitize(row.content, 'output'); }
      catch (error) {
        if (error.code !== 'AI_UNSAFE_OUTPUT') throw error;
        if (!warnings.includes('RAG_UNSAFE_PASSAGE_SKIPPED')) warnings.push('RAG_UNSAFE_PASSAGE_SKIPPED');
        continue;
      }
      const match = {
        id: row.id, noteId: row.note_id, noteVersion: row.note_version, title: safeTitle,
        text: safeText, start: row.start_offset, end: row.end_offset,
        ordinal: row.ordinal, sourceField: row.source_field, offsetSpace: 'sanitized-content',
        contentHash: row.content_hash, sourceIds: jsonParse(row.source_ids, []), updatedAt: row.updated_at,
        keywordScore: keywordScore(row.title, row.content, tokens) + (noteId ? 0.01 : 0), vectorScore: null,
      };
      if (match.keywordScore > 0) keepBest(keywordMatches, match, 'keywordScore', pool);
      if (queryVector && row.embedding) {
        try {
          const vector = readVector(row.embedding, queryVector.length);
          match.vectorScore = Math.max(-1, Math.min(1, vector.reduce((sum, value, index) => sum + value * queryVector[index], 0)));
          if (match.vectorScore >= 0.2) keepBest(vectorMatches, match, 'vectorScore', pool);
        } catch { corrupt.push(row.id); }
      }
    }
    if (corrupt.length) {
      this.store.transaction(() => { for (const chunkId of corrupt) this.db.prepare('DELETE FROM rag_vectors WHERE user_id=? AND index_id=? AND chunk_id=?').run(userId, this.indexId, chunkId); });
      warnings.push(this.#recordError(userId, QUERY_SCOPE, null, new EmbeddingError('EMBEDDING_INDEX_CORRUPT')));
    }
    const fused = new Map();
    for (const [weight, list] of [[0.45, keywordMatches], [0.55, vectorMatches]]) list.forEach((candidate, index) => {
      const result = fused.get(candidate.id) || { ...candidate, score: 0 };
      result.score += weight / (60 + index + 1);
      fused.set(candidate.id, result);
    });
    const hits = [...fused.values()].sort((a, b) => b.score - a.score || b.keywordScore - a.keywordScore || a.ordinal - b.ordinal).slice(0, limit);
    return {
      mode: queryVector ? 'hybrid' : 'keyword', degraded: !!warnings.length, reason: warnings[0] || null,
      warnings: [...new Set(warnings)], hits,
      index: { model: this.client.model || null, dimensions: this.#dimensions(), revision: this.client.revision, id: this.indexId },
    };
  }

  async close() {
    this.closed = true;
    this.client.close();
    await Promise.allSettled([...this.jobs.values(), ...this.reconciliations.values()]);
  }
}
