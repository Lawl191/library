import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Store } from '../server/db.mjs';
import { ModelPolicy, REDACTED_SECRET } from '../server/policy.mjs';
import { RagService } from '../server/rag/index.mjs';
import { chunkText, makeChunks } from '../server/rag/chunking.mjs';
import { EmbeddingClient, normalizeVector } from '../server/rag/embeddings.mjs';

// This is an explicitly simulated upstream fixture, not a semantic model or a
// production fallback. It makes transport, ranking and privacy tests repeatable.
function fixtureVector(input) {
  if (/pathlib|磁盘目录|路径对象/u.test(input)) return [1, 0, 0];
  if (/星系|astronomy/u.test(input)) return [0, 1, 0];
  if (/拓扑|graph/u.test(input)) return [0, 0, 1];
  return [-1, 0, 0];
}

const defer = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

async function fixture(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'lajiao-rag-'));
  let store = new Store(directory);
  const userId = randomUUID();
  const otherId = randomUUID();
  const insert = store.db.prepare('INSERT INTO users (id,name,created_at) VALUES (?,?,?)');
  insert.run(userId, 'owner', new Date().toISOString());
  insert.run(otherId, 'other', new Date().toISOString());
  const calls = [];
  let handler = null;
  const server = createServer(async (request, response) => {
    try {
      const parts = [];
      for await (const part of request) parts.push(part);
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      const call = { body, path: request.url, authorization: request.headers.authorization };
      calls.push(call);
      if (handler) return await handler(call, response);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ model: body.model, data: body.input.map((value, index) => ({ index, embedding: fixtureVector(value) })) }));
    } catch {
      if (!response.destroyed) { response.statusCode = 500; response.end('{}'); }
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const options = {
    embeddingBaseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    embeddingModel: 'test-fixture-model', embeddingApiKey: 'test-only-embedding-key',
    embeddingDimensions: 3, embeddingRevision: 'fixture-v1', embeddingTimeoutMs: 1000,
    ...overrides,
  };
  const services = [];
  const create = extra => { const service = new RagService(store, { ...options, ...extra }); services.push(service); return service; };
  let rag = create();
  t.after(async () => {
    for (const service of services) await service.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    userId, otherId, calls, options, create,
    get store() { return store; }, get rag() { return rag; },
    set handler(value) { handler = value; },
    note(body, user = userId) { return store.createNote(user, { title: '学习笔记', content: 'pathlib 表示路径对象。', ...body }); },
    async reopen() {
      for (const service of services) await service.close();
      store.close(); store = new Store(directory); rag = create();
    },
  };
}

test('chunks preserve source coverage and offsets, paragraph boundaries and complete surrogate pairs', () => {
  const source = '# 路径\n\n' + '学习🌶️路径和文件。'.repeat(100) + '\n\n' + 'x'.repeat(950);
  const chunks = chunkText(source);
  const covered = new Uint8Array(source.length);
  for (const chunk of chunks) {
    assert.equal(chunk.text, source.slice(chunk.start, chunk.end));
    assert.ok(chunk.text.length <= 350);
    assert.ok(!/^[\uDC00-\uDFFF]/u.test(chunk.text));
    assert.ok(!/[\uD800-\uDBFF]$/u.test(chunk.text));
    covered.fill(1, chunk.start, chunk.end);
  }
  assert.ok(covered.every(Boolean));
  assert.equal(chunks.at(-1).end, source.length);
  assert.ok(chunks.slice(1).every((chunk, index) => chunk.start < chunks[index].end));
  assert.throws(() => chunkText('text', { maxChars: 40, overlapChars: 21 }), /Invalid chunk/);
});

test('whole-document redaction happens before chunking, and a title-only note has explicit provenance', () => {
  const secret = 'confidential-key-whose-middle-crosses-a-chunk';
  const note = { id: 'n', version: 1, title: 'title', content: 'x'.repeat(340) + secret + 'y'.repeat(700) };
  const result = makeChunks(note, { sanitize: value => value.replaceAll(secret, '[redacted]'), policyVersion: 'test-v1' });
  assert.ok(result.chunks.every(chunk => !chunk.input.includes('confidential') && !chunk.input.includes('whose-middle')));
  assert.ok(result.chunks.some(chunk => chunk.text.includes('[redacted]')));
  const titleOnly = makeChunks({ ...note, content: '' });
  assert.equal(titleOnly.chunks[0].sourceField, 'title');
  assert.equal(titleOnly.chunks[0].text, 'title');
});

test('unconfigured embeddings remain honest keyword retrieval and retrieve evidence beyond 6500 characters', async t => {
  const h = await fixture(t, { embeddingApiKey: '' });
  const note = h.note({ title: '长篇学习记录', content: '这是一段课程背景记录。'.repeat(900) + '\n拓扑排序用于有向无环图的依赖安排。' });
  const outcome = await h.rag.indexNote(h.userId, note.id);
  assert.equal(outcome.status, 'keyword-only');
  const result = await h.rag.retrieve(h.userId, '拓扑排序');
  assert.equal(result.mode, 'keyword');
  assert.equal(result.reason, 'EMBEDDING_NOT_CONFIGURED');
  assert.equal(result.hits[0].noteId, note.id);
  assert.ok(result.hits[0].start > 6500);
  assert.equal(result.hits[0].text, note.content.slice(result.hits[0].start, result.hits[0].end));
  assert.equal(result.hits[0].noteVersion, 1);
  assert.equal(result.hits[0].offsetSpace, 'sanitized-content');
  assert.equal(h.rag.status(h.userId).indexedChunks, 0);
  assert.equal(h.store.db.prepare('SELECT COUNT(*) AS n FROM rag_vectors').get().n, 0);
  assert.equal(h.calls.length, 0);
});

test('real HTTP embeddings are normalized, persisted across restart and not recomputed for unchanged notes', async t => {
  const h = await fixture(t);
  const note = h.note();
  const first = await h.rag.indexNote(h.userId, note.id);
  assert.equal(first.status, 'indexed');
  assert.equal(h.calls[0].path, '/v1/embeddings');
  assert.equal(h.calls[0].authorization, 'Bearer test-only-embedding-key');
  assert.equal((await h.rag.indexNote(h.userId, note.id)).status, 'unchanged');
  assert.equal(h.calls.length, 1);
  const stored = h.store.db.prepare('SELECT embedding,dimensions FROM rag_vectors').get();
  assert.equal(stored.dimensions, 3);
  assert.equal(stored.embedding.byteLength, 24);
  await h.reopen();
  assert.equal(h.rag.status(h.userId).indexedNotes, 1);
  assert.equal((await h.rag.indexNote(h.userId, note.id)).status, 'unchanged');
  assert.equal(h.calls.length, 1);
});

test('hybrid retrieval finds a semantic fixture match without shared words and carries exact chunk source', async t => {
  const h = await fixture(t);
  const path = h.note({ title: 'Python pathlib', content: 'pathlib provides an object API for filesystem locations.' });
  h.note({ title: 'astronomy', content: '星系有不同的形状。' });
  await h.rag.reconcile(h.userId);
  const before = h.calls.length;
  const result = await h.rag.retrieve(h.userId, '怎样在程序中定位磁盘目录？');
  assert.equal(result.mode, 'hybrid');
  assert.equal(result.degraded, false);
  assert.equal(result.hits[0].noteId, path.id);
  assert.equal(result.hits[0].keywordScore, 0);
  assert.equal(result.hits[0].vectorScore, 1);
  assert.match(result.hits[0].id, /^chunk_[a-f0-9]{64}$/);
  assert.equal(result.hits[0].noteVersion, path.version);
  assert.equal(h.calls.length, before + 1);
  assert.deepEqual(h.calls.at(-1).body.input, ['怎样在程序中定位磁盘目录？']);
  assert.equal(result.hits[0].text, path.content);
});

test('owner isolation applies to chunk storage, retrieval, focused notes and outbound indexing', async t => {
  const h = await fixture(t);
  const mine = h.note({ title: '我的路径笔记' });
  const other = h.note({ title: '其他人的保密标记', content: 'never-send-other-user-secret' }, h.otherId);
  await h.rag.reconcile(h.userId);
  assert.ok(h.calls.every(call => !JSON.stringify(call.body).includes('never-send-other-user-secret')));
  assert.equal(h.rag.status(h.userId).activeNotes, 1);
  assert.equal(h.store.db.prepare('SELECT COUNT(*) AS n FROM rag_chunks WHERE user_id=?').get(h.otherId).n, 0);
  const result = await h.rag.retrieve(h.userId, 'pathlib');
  assert.ok(result.hits.every(hit => hit.noteId === mine.id));
  await assert.rejects(h.rag.retrieve(h.userId, '保密标记', { noteId: other.id }), error => error.code === 'NOTE_NOT_FOUND');
  const foreignIndex = await h.rag.indexNote(h.userId, other.id);
  assert.equal(foreignIndex.status, 'deleted');
  assert.equal(h.store.getNote(h.otherId, other.id).content, 'never-send-other-user-secret');
});

test('editing, deleting and restoring a source immediately invalidates its vectors and source version', async t => {
  const h = await fixture(t);
  let note = h.note({ title: 'pathlib', content: 'pathlib 的旧讲解。' });
  await h.rag.indexNote(h.userId, note.id);
  note = h.store.updateNote(h.userId, note.id, { version: note.version, title: '拓扑学习', content: '拓扑排序的新讲解。' });
  assert.equal(h.rag.status(h.userId).indexedNotes, 0);
  assert.equal(h.store.db.prepare('SELECT COUNT(*) AS n FROM rag_vectors').get().n, 0);
  const current = await h.rag.retrieve(h.userId, '拓扑排序');
  assert.equal(current.hits[0].noteVersion, 2);
  assert.ok(current.hits.every(hit => !hit.text.includes('旧讲解')));
  await h.rag.indexNote(h.userId, note.id);
  h.store.deleteNote(h.userId, note.id, note.version);
  assert.equal((await h.rag.retrieve(h.userId, '拓扑排序')).hits.length, 0);
  assert.equal(h.store.db.prepare('SELECT COUNT(*) AS n FROM rag_vectors').get().n, 0);
  note = h.store.restoreNote(h.userId, note.id);
  const restored = await h.rag.retrieve(h.userId, '拓扑排序');
  assert.equal(restored.hits[0].noteVersion, note.version);
  assert.equal(h.rag.status(h.userId).pendingNotes, 1);
});

test('a source edit during upstream indexing never commits obsolete vectors', async t => {
  const h = await fixture(t);
  const started = defer();
  const proceed = defer();
  h.handler = async (call, response) => {
    started.resolve(); await proceed.promise;
    response.end(JSON.stringify({ model: call.body.model, data: call.body.input.map((_, index) => ({ index, embedding: [1, 0, 0] })) }));
  };
  const note = h.note();
  const pending = h.rag.indexNote(h.userId, note.id);
  await started.promise;
  h.store.updateNote(h.userId, note.id, { version: note.version, content: '拓扑排序更新后的版本' });
  proceed.resolve();
  assert.equal((await pending).status, 'stale');
  assert.equal(h.store.db.prepare('SELECT COUNT(*) AS n FROM rag_vectors').get().n, 0);
  assert.equal(h.rag.status(h.userId).pendingNotes, 1);
});

test('a deletion during query embedding cannot leave a stale retrieval hit', async t => {
  const h = await fixture(t);
  const note = h.note();
  await h.rag.indexNote(h.userId, note.id);
  const started = defer();
  const proceed = defer();
  h.handler = async (call, response) => {
    started.resolve(); await proceed.promise;
    response.end(JSON.stringify({ model: call.body.model, data: [{ index: 0, embedding: [1, 0, 0] }] }));
  };
  const pending = h.rag.retrieve(h.userId, 'pathlib');
  await started.promise;
  h.store.deleteNote(h.userId, note.id, note.version);
  proceed.resolve();
  assert.deepEqual((await pending).hits, []);
});

test('model, revision, dimension, endpoint, policy version and query prefix all isolate indexes', async t => {
  const h = await fixture(t);
  const note = h.note();
  await h.rag.indexNote(h.userId, note.id);
  const variants = [
    { embeddingModel: 'other-model' }, { embeddingRevision: 'fixture-v2' }, { embeddingDimensions: 4 },
    { embeddingBaseUrl: h.options.embeddingBaseUrl + '/second' }, { embeddingQueryPrefix: 'query: ' },
    { embeddingPolicyVersion: 'changed-policy' },
  ];
  for (const variant of variants) {
    const service = h.create(variant);
    assert.notEqual(service.indexId, h.rag.indexId);
    assert.equal(service.status(h.userId).indexedNotes, 0);
    const result = await service.retrieve(h.userId, 'pathlib');
    assert.equal(result.reason, 'EMBEDDING_INDEX_PENDING');
  }
});

test('provider failure degrades retrieval without rolling back a saved note or exposing upstream text', async t => {
  const h = await fixture(t);
  const note = h.note();
  await h.rag.indexNote(h.userId, note.id);
  h.handler = (_call, response) => { response.statusCode = 500; response.end('UPSTREAM_PRIVATE_ERROR_PAYLOAD'); };
  const result = await h.rag.retrieve(h.userId, 'pathlib');
  assert.equal(result.mode, 'keyword');
  assert.equal(result.reason, 'EMBEDDING_UPSTREAM_ERROR');
  assert.equal(result.hits[0].noteId, note.id);
  const saved = h.note({ title: '新笔记', content: 'pathlib 新的学习材料' });
  const indexing = await h.rag.indexNote(h.userId, saved.id);
  assert.equal(indexing.ok, false);
  assert.equal(h.store.getNote(h.userId, saved.id).content, saved.content);
  const status = h.rag.status(h.userId);
  assert.equal(status.lastError, 'EMBEDDING_UPSTREAM_ERROR');
  assert.ok(!JSON.stringify({ result, indexing, status }).includes('UPSTREAM_PRIVATE_ERROR_PAYLOAD'));
  assert.ok(!JSON.stringify(status).includes(h.options.embeddingApiKey));
  assert.ok(!JSON.stringify(status).includes(h.options.embeddingBaseUrl));
});

test('bounded batches resume large documents across passes instead of sending whole notes or libraries', async t => {
  const h = await fixture(t);
  const note = h.note({ title: '长资料', content: 'pathlib is a learning example. '.repeat(650) });
  const first = await h.rag.indexNote(h.userId, note.id);
  assert.equal(first.status, 'partial');
  assert.equal(first.indexedChunks, 32);
  assert.ok(first.remainingChunks > 0);
  while (h.rag.status(h.userId).pendingNotes) await h.rag.reconcile(h.userId, { limit: 1 });
  assert.ok(h.calls.length > 4);
  for (const { body } of h.calls) {
    assert.ok(body.input.length <= 8);
    assert.ok(body.input.every(value => value.length <= 480));
    assert.ok(body.input.reduce((sum, value) => sum + value.length, 0) <= 3600);
    assert.ok(body.input.every(value => value !== note.content));
  }
  assert.equal(h.rag.status(h.userId).indexedNotes, 1);
});

test('query prefixes affect queries only; over-budget queries explicitly fall back without truncation', async t => {
  const h = await fixture(t, { embeddingQueryPrefix: '检索资料：' });
  const note = h.note();
  await h.rag.indexNote(h.userId, note.id);
  assert.ok(!h.calls[0].body.input[0].startsWith('检索资料：'));
  await h.rag.retrieve(h.userId, 'pathlib');
  assert.deepEqual(h.calls.at(-1).body.input, ['检索资料：pathlib']);
  const before = h.calls.length;
  const result = await h.rag.retrieve(h.userId, 'pathlib '.repeat(100));
  assert.equal(result.reason, 'EMBEDDING_QUERY_TOO_LONG');
  assert.equal(result.mode, 'keyword');
  assert.equal(h.calls.length, before);
});

test('updated redaction rules invalidate embeddings even without a source version change', async t => {
  const h = await fixture(t);
  const note = h.note({ content: 'pathlib confidential-value' });
  await h.rag.indexNote(h.userId, note.id);
  const policy = { version: 'none', sanitizeText: value => value.replaceAll('confidential-value', '[redacted]') };
  const next = h.create({ policy });
  assert.equal(next.status(h.userId).indexedNotes, 0);
  const before = h.calls.length;
  await next.indexNote(h.userId, note.id);
  assert.ok(h.calls.slice(before).every(call => !JSON.stringify(call.body).includes('confidential-value')));
  assert.equal(h.store.getNote(h.userId, note.id).version, 1);
  assert.equal(next.status(h.userId).indexedNotes, 1);
});

test('retrieval evidence preserves literal HTML and unsafe-link teaching text while redacting secrets', async t => {
  const secret = 'test-only-source-secret-' + randomUUID();
  const policy = new ModelPolicy({ secrets: [secret] });
  const h = await fixture(t, { embeddingApiKey: '', policy });
  const material = '[pathlib](javascript:alert(1))\n<script>example()</script>\n' + secret;
  const lesson = h.note({ title: 'pathlib <script>例子</script> ' + secret, content: material });
  const safe = h.note({ title: 'pathlib安全例子', content: 'pathlib.Path 处理路径。' });
  const result = await h.rag.retrieve(h.userId, 'pathlib');
  assert.ok(!result.warnings.includes('RAG_UNSAFE_PASSAGE_SKIPPED'));
  assert.deepEqual(new Set(result.hits.map(hit => hit.noteId)), new Set([lesson.id, safe.id]));
  const evidence = result.hits.find(hit => hit.noteId === lesson.id);
  assert.equal(evidence.text, material.replaceAll(secret, REDACTED_SECRET));
  assert.equal(evidence.title, lesson.title.replaceAll(secret, REDACTED_SECRET));
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.equal(h.store.getNote(h.userId, lesson.id).content, material);
  // Only the evidence channel permits this literal material. Final generated
  // Markdown still uses the default policy and rejects an active unsafe link.
  assert.throws(() => policy.sanitizeText(material, { direction: 'output' }), error => error.code === 'AI_UNSAFE_OUTPUT');
});

test('code fences spanning multiple chunks preserve HTML/XSS lessons as plain cited text', async t => {
  const secret = 'test-only-fenced-secret-' + randomUUID();
  const policy = new ModelPolicy({ secrets: [secret] });
  const h = await fixture(t, { embeddingApiKey: '', policy });
  const content = '# XSS教学材料\n```html\n' + '<p>普通HTML元素与转义例子。</p>\n'.repeat(25)
    + '<a href="javascript:alert(1)">危险协议示例</a>\n[unsafe](javascript:alert(1))\n'
    + '<script>const token = "' + secret + '";</script>\n'
    + '<p>继续解释为什么需要文本转义。</p>\n'.repeat(25) + '```\n';
  const note = h.note({ title: 'XSS与HTML安全学习', content });
  const result = await h.rag.retrieve(h.userId, 'javascript XSS', { noteId: note.id, limit: 12 });
  assert.ok(result.hits.length > 2);
  assert.ok(result.hits.some(hit => hit.text.includes('javascript:') && !hit.text.includes('```')));
  assert.ok(result.hits.some(hit => hit.text.includes('<script>')));
  assert.ok(!result.warnings.includes('RAG_UNSAFE_PASSAGE_SKIPPED'));
  assert.ok(!JSON.stringify(result).includes(secret));
  const sanitized = policy.sanitizeText(content, { direction: 'input' });
  for (const hit of result.hits) {
    assert.equal(hit.noteVersion, 1);
    assert.equal(hit.text, sanitized.slice(hit.start, hit.end));
    assert.equal(hit.offsetSpace, 'sanitized-content');
  }
});

test('a policy-rejected source is isolated, reported and repaired without breaking valid notes', async t => {
  const h = await fixture(t, { policy: new ModelPolicy() });
  const bad = h.note({ title: '含控制字符的旧资料', content: 'pathlib broken\u0001material' });
  const good = h.note({ title: '正常路径学习', content: 'pathlib 使用路径对象' });
  const rejected = await h.rag.indexNote(h.userId, bad.id);
  assert.equal(rejected.reason, 'RAG_INPUT_REJECTED');
  assert.equal(h.store.getNote(h.userId, bad.id).content, bad.content);
  await h.rag.reconcile(h.userId);
  let status = h.rag.status(h.userId);
  assert.equal(status.blockedNotes, 1);
  assert.equal(status.indexedNotes, 1);
  const retrieved = await h.rag.retrieve(h.userId, 'pathlib');
  assert.ok(retrieved.warnings.includes('RAG_INPUT_REJECTED'));
  assert.ok(retrieved.hits.every(hit => hit.noteId === good.id));
  assert.ok(h.calls.every(call => !JSON.stringify(call.body).includes('broken')));
  h.store.updateNote(h.userId, bad.id, { version: bad.version, content: 'pathlib repaired material' });
  await h.rag.reconcile(h.userId);
  status = h.rag.status(h.userId);
  assert.equal(status.blockedNotes, 0);
  assert.equal(status.indexedNotes, 2);
});

test('corrupt stored vectors are dropped for repair and never produce nonfinite ranking scores', async t => {
  const h = await fixture(t);
  const note = h.note();
  await h.rag.indexNote(h.userId, note.id);
  h.store.db.prepare('UPDATE rag_vectors SET embedding=?').run(Buffer.alloc(24));
  const result = await h.rag.retrieve(h.userId, 'pathlib');
  assert.ok(result.warnings.includes('EMBEDDING_INDEX_CORRUPT'));
  assert.ok(result.hits.every(hit => Number.isFinite(hit.score)));
  assert.equal(h.rag.status(h.userId).indexedChunks, 0);
  await h.rag.reconcile(h.userId);
  assert.equal(h.rag.status(h.userId).indexedNotes, 1);
});

test('embedding protocol rejects invalid dimensions, duplicate indices, zero vectors and model mismatches', async t => {
  const h = await fixture(t);
  const client = new EmbeddingClient(h.options);
  t.after(() => client.close());
  const cases = [
    { payload: { data: [{ index: 0, embedding: [1, 2] }] }, code: 'EMBEDDING_INVALID_VECTOR' },
    { payload: { data: [{ index: 0, embedding: [0, 0, 0] }] }, code: 'EMBEDDING_INVALID_VECTOR' },
    { payload: { data: [{ index: 0, embedding: [1, null, 2] }] }, code: 'EMBEDDING_INVALID_VECTOR' },
    { payload: { data: [{ index: 0, embedding: [1, 0, 0] }, { index: 0, embedding: [0, 1, 0] }] }, inputs: ['a', 'b'], code: 'EMBEDDING_INVALID_RESPONSE' },
    { payload: { model: 'different-model', data: [{ index: 0, embedding: [1, 0, 0] }] }, code: 'EMBEDDING_MODEL_MISMATCH' },
  ];
  for (const item of cases) {
    h.handler = (_call, response) => response.end(JSON.stringify(item.payload));
    await assert.rejects(client.embed(item.inputs || ['test']), error => error.code === item.code);
  }
  h.handler = (_call, response) => response.end('{"data":[{"index":0,"embedding":[1e309,1,0]}]}');
  await assert.rejects(client.embed(['test']), error => error.code === 'EMBEDDING_INVALID_VECTOR');
  assert.deepEqual(normalizeVector([1e300, 0, 0], 3), [1, 0, 0]);
});

test('upstream index order is restored and dimensions learned once cannot silently change', async t => {
  const h = await fixture(t, { embeddingDimensions: undefined });
  const client = new EmbeddingClient(h.options);
  t.after(() => client.close());
  h.handler = (_call, response) => response.end(JSON.stringify({ data: [{ index: 1, embedding: [0, 9, 0] }, { index: 0, embedding: [7, 0, 0] }] }));
  assert.deepEqual((await client.embed(['a', 'b'])).vectors, [[1, 0, 0], [0, 1, 0]]);
  h.handler = (call, response) => response.end(JSON.stringify({ data: call.body.input.map((_, index) => ({ index, embedding: [1, 0, 0] })) }));
  await h.rag.indexNote(h.userId, h.note().id);
  assert.equal(h.rag.status(h.userId).dimensions, 3);
  h.handler = (_call, response) => response.end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0, 0, 0] }] }));
  const failure = await h.rag.indexNote(h.userId, h.note({ title: 'second' }).id);
  assert.equal(failure.reason, 'EMBEDDING_INVALID_VECTOR');
  assert.equal(h.rag.status(h.userId).dimensions, 3);
});

test('redirects never forward bearer tokens and malformed endpoint configuration is rejected', async t => {
  const h = await fixture(t);
  let received = 0;
  const destination = createServer((_request, response) => { received++; response.end('{}'); });
  await new Promise(resolve => destination.listen(0, '127.0.0.1', resolve));
  t.after(async () => { destination.closeAllConnections(); await new Promise(resolve => destination.close(resolve)); });
  h.handler = (_call, response) => {
    response.statusCode = 307; response.setHeader('Location', 'http://127.0.0.1:' + destination.address().port + '/capture'); response.end();
  };
  const result = await h.rag.indexNote(h.userId, h.note().id);
  assert.equal(result.reason, 'EMBEDDING_UPSTREAM_UNAVAILABLE');
  assert.equal(received, 0);
  for (const url of ['file:///etc/passwd', 'https://user:secret@example.invalid/v1', 'https://example.invalid/v1?key=secret', 'http://untrusted.example/v1']) assert.throws(() => new EmbeddingClient({ ...h.options, embeddingBaseUrl: url }));
  assert.doesNotThrow(() => new EmbeddingClient({ ...h.options, embeddingBaseUrl: 'http://embeddings:8080/v1' }));
});

test('request timeout and response byte budgets fail closed with stable public reasons', async t => {
  const h = await fixture(t, { embeddingTimeoutMs: 30 });
  h.handler = () => {};
  const timedOut = await h.rag.indexNote(h.userId, h.note().id);
  assert.equal(timedOut.reason, 'EMBEDDING_TIMEOUT');
  h.handler = (_call, response) => response.end('x'.repeat(2 * 1024 * 1024 + 1));
  const oversized = await h.create({ embeddingTimeoutMs: 1000 }).indexNote(h.userId, h.note().id);
  assert.equal(oversized.reason, 'EMBEDDING_RESPONSE_TOO_LARGE');
});

test('close aborts an active embedding request instead of waiting for all long-note batches', async t => {
  const h = await fixture(t, { embeddingTimeoutMs: 20000 });
  const started = defer();
  h.handler = () => started.resolve();
  const pending = h.rag.indexNote(h.userId, h.note().id);
  await started.promise;
  const before = performance.now();
  await h.rag.close();
  assert.ok(performance.now() - before < 1000);
  assert.equal((await pending).ok, false);
});
