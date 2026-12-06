import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { createApp } from '../server/app.mjs';
import { Store } from '../server/db.mjs';

const secret = () => randomBytes(32).toString('hex');
const listen = async server => {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return 'http://127.0.0.1:' + server.address().port;
};
const close = server => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); });

test('chat credentials cannot be sent to a remote plaintext endpoint and close callers share completion', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lajiao-chat-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.throws(() => createApp({ dataDir: dir, aiBaseUrl: 'http://model.example/v1', aiModel: 'test-model', aiApiKey: secret() }), /须使用HTTPS/);
  const app = createApp({ dataDir: dir, aiBaseUrl: 'https://model.example/v1', aiModel: 'test-model', aiApiKey: secret() });
  const first = app.close();
  assert.equal(app.close(), first);
  await first;
});

async function fixture(t, overrides = {}, handler) {
  const dir = await mkdtemp(join(tmpdir(), 'lajiao-rag-api-'));
  let upstream;
  let baseUrl;
  const received = [];
  if (handler) {
    upstream = createServer(async (req, res) => {
      try {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        received.push({ path: req.url, body, authorization: req.headers.authorization });
        const output = await handler(body, req);
        res.writeHead(output.status || 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(output.payload ?? output));
      } catch { res.writeHead(500); res.end('{}'); }
    });
    baseUrl = await listen(upstream);
  }
  const apiToken = secret();
  const options = { dataDir: dir, autoIndex: false, production: false, secureCookie: false, apiToken, ...overrides };
  if (baseUrl) {
    if (options.embeddingModel) options.embeddingBaseUrl = baseUrl + '/v1';
    if (options.aiModel) options.aiBaseUrl = baseUrl + '/v1';
  }
  const app = createApp(options);
  const userId = randomUUID();
  app.store.db.prepare('INSERT INTO users (id,name,created_at) VALUES (?,?,?)').run(userId, 'Test learner', new Date().toISOString());
  const base = await listen(app.server);
  t.after(async () => { await app.close(); if (upstream) await close(upstream); await rm(dir, { recursive: true, force: true }); });
  const request = async (path, { body, method = body === undefined ? 'GET' : 'POST', auth = true, headers = {} } = {}) => {
    const response = await fetch(base + path, { method, headers: { ...(auth ? { Authorization: 'Bearer ' + apiToken } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  return { app, userId, request, apiToken, dir, received };
}

test('schema 1 migrates transactionally without losing notes, versions, or owner and rejects future schema', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lajiao-rag-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let store = new Store(dir);
  const userId = randomUUID();
  store.db.prepare('INSERT INTO users (id,name,created_at) VALUES (?,?,?)').run(userId, 'Previous owner', new Date().toISOString());
  const note = store.createNote(userId, { title: '旧版本笔记', content: '不能在迁移时丢失。' });
  store.updateNote(userId, note.id, { version: 1, content: '保留两个历史版本。' });
  store.db.exec('DROP TABLE rag_vectors; DROP TABLE rag_chunks; DROP TABLE rag_documents; DROP TABLE rag_index_errors; DROP TABLE rag_vector_indexes; PRAGMA user_version=1;');
  store.close();
  store = new Store(dir);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 2);
  assert.equal(store.getNote(userId, note.id).version, 2);
  assert.equal(store.getNote(userId, note.id).content, '保留两个历史版本。');
  assert.equal(store.revisions(userId, note.id).length, 2);
  assert.equal(store.owner().id, userId);
  store.close();
  store = new Store(dir);
  assert.equal(store.getNote(userId, note.id).version, 2);
  store.db.exec('PRAGMA user_version=99');
  store.close();
  assert.throws(() => new Store(dir), /数据库版本/);
});

test('retrieval API is authenticated, fixed to personal scope, and honest about missing embedding config', async t => {
  const h = await fixture(t);
  const other = randomUUID();
  h.app.store.db.prepare('INSERT INTO users (id,name,created_at) VALUES (?,?,?)').run(other, 'Other', new Date().toISOString());
  const privateNote = h.app.store.createNote(other, { title: 'pathlib other secret', content: 'UNAUTHORIZED-CONTENT' });
  const note = h.app.store.createNote(h.userId, { title: 'pathlib 文件路径', content: 'Path 用于表示文件系统路径。' });
  assert.equal((await h.request('/api/rag/status', { auth: false })).status, 401);
  assert.equal((await h.request('/api/rag/search', { body: { question: 'pathlib', userId: other } })).status, 403);
  assert.equal((await h.request('/api/rag/search', { body: { question: 'pathlib', noteId: privateNote.id } })).status, 404);
  assert.equal((await h.request('/api/rag/search', { body: { question: 'pathlib', limit: 999 } })).status, 400);
  assert.equal((await h.request('/api/rag/reindex', { body: { path: '/etc/passwd' } })).status, 400);
  const found = await h.request('/api/rag/search', { body: { question: 'pathlib' } });
  assert.equal(found.status, 200);
  assert.equal(found.data.mode, 'keyword');
  assert.deepEqual([...new Set(found.data.hits.map(hit => hit.noteId))], [note.id]);
  assert.ok(!JSON.stringify(found.data).includes('UNAUTHORIZED-CONTENT'));
  const status = await h.request('/api/rag/status');
  assert.equal(status.data.configured, false);
  assert.ok(!JSON.stringify(status.data).includes(h.apiToken));
  h.app.store.deleteNote(h.userId, note.id, 1);
  assert.deepEqual((await h.request('/api/rag/search', { body: { question: 'pathlib' } })).data.hits, []);
});

test('real HTTP embedding protocol receives redacted input and exposes source chunks with current versions', async t => {
  const embeddingApiKey = secret();
  const h = await fixture(t, { embeddingModel: 'protocol-test-vector', embeddingApiKey, embeddingDimensions: 3 }, body => ({
    model: body.model, data: body.input.map((_, index) => ({ index, embedding: [1, 0, 0] })),
  }));
  const note = h.app.store.createNote(h.userId, { title: 'pathlib', content: 'Path 表示文件路径。\napi_key=' + embeddingApiKey });
  await h.app.rag.reconcile(h.userId, { limit: 4 });
  const result = await h.request('/api/rag/search', { body: { question: 'pathlib 路径' } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.mode, 'hybrid');
  assert.ok(result.data.hits.some(hit => hit.noteId === note.id && hit.noteVersion === 1));
  assert.ok(h.received.length >= 2);
  for (const input of h.received) {
    assert.equal(input.authorization, 'Bearer ' + embeddingApiKey);
    assert.ok(!JSON.stringify(input.body).includes(embeddingApiKey));
  }
  assert.ok(!JSON.stringify(result.data).includes(embeddingApiKey));
  assert.ok(!JSON.stringify((await h.request('/api/rag/status')).data).includes(embeddingApiKey));
  assert.equal(h.app.store.getNote(h.userId, note.id).content, note.content, 'redaction must not destroy original study material');
  h.app.store.updateNote(h.userId, note.id, { version: 1, content: 'pathlib 更新后的资料。' });
  const updated = await h.request('/api/rag/search', { body: { question: 'pathlib' } });
  assert.ok(updated.data.hits.every(hit => hit.noteVersion === 2));
});

test('RAG answers validate chunk citations, redact output secrets, and preserve literal code subscripts', async t => {
  const aiApiKey = secret();
  let mode = 'valid';
  const h = await fixture(t, { aiModel: 'protocol-test-chat', aiApiKey }, body => {
    const data = JSON.parse(body.messages.at(-1).content);
    const response = mode === 'forged' ? { answer: '虚构的结论。[1]', sourceChunkIds: ['unretrieved-chunk'] } :
      mode === 'uncited' ? { answer: '没有正文引文的结论。', sourceChunkIds: [data.notes[0].chunkId] } :
        { answer: '示例访问 `items[0]` 或 ``values[999]``。\n````md\n```js\nconsole.log(items[2]);\n```\n````\n由资料说明。[1]\n' + aiApiKey, sourceChunkIds: [data.notes[0].chunkId] };
    return { choices: [{ message: { content: JSON.stringify(response) } }] };
  });
  const note = h.app.store.createNote(h.userId, { title: '数组', content: '数组通过下标访问元素，例如 items[0]。' });
  const answer = await h.request('/api/ai/ask', { body: { question: '数组如何访问？', noteId: note.id } });
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.match(answer.data.answer, /items\[0\]/);
  assert.match(answer.data.answer, /items\[2\]/);
  assert.match(answer.data.answer, /values\[999\]/);
  assert.ok(!JSON.stringify(answer.data).includes(aiApiKey));
  assert.equal(answer.data.sources[0].id, note.id);
  assert.equal(answer.data.sources[0].noteVersion, 1);
  mode = 'forged';
  const forged = await h.request('/api/ai/ask', { body: { question: '数组', noteId: note.id } });
  assert.equal(forged.status, 502);
  assert.equal(forged.data.code, 'AI_INVALID_CITATIONS');
  mode = 'uncited';
  assert.equal((await h.request('/api/ai/ask', { body: { question: '数组', noteId: note.id } })).data.code, 'AI_INVALID_CITATIONS');
});

test('an edit during answer generation rejects stale evidence and never overwrites the note', async t => {
  let release;
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const h = await fixture(t, { aiModel: 'protocol-test-chat', aiApiKey: secret() }, async body => {
    const data = JSON.parse(body.messages.at(-1).content);
    started(); await new Promise(resolve => { release = resolve; });
    return { choices: [{ message: { content: JSON.stringify({ answer: '旧依据。[1]', sourceChunkIds: [data.notes[0].chunkId] }) } }] };
  });
  const note = h.app.store.createNote(h.userId, { title: 'pathlib', content: 'pathlib 原始内容。' });
  const pending = h.request('/api/ai/ask', { body: { question: 'pathlib', noteId: note.id } });
  await entered;
  h.app.store.updateNote(h.userId, note.id, { version: 1, content: '用户的新内容。' });
  release();
  const result = await pending;
  assert.equal(result.status, 409);
  assert.equal(result.data.code, 'VERSION_CONFLICT');
  assert.equal(h.app.store.getNote(h.userId, note.id).content, '用户的新内容。');
});

test('background indexing failure does not roll back note writes or leak upstream error bodies', async t => {
  const key = secret();
  const h = await fixture(t, { autoIndex: true, indexDelayMs: 10, embeddingModel: 'protocol-test-vector', embeddingApiKey: key, embeddingDimensions: 3 }, () => ({ status: 500, payload: { error: key } }));
  const saved = await h.request('/api/notes', { body: { title: '可靠保存', content: '学习资料先保存，再更新向量。' } });
  assert.equal(saved.status, 201);
  const deadline = Date.now() + 3000;
  while (!h.received.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(h.received.length > 0, 'background worker must actually call configured embedding service');
  assert.equal(h.app.store.getNote(h.userId, saved.data.id).content, saved.data.content);
  const result = await h.request('/api/rag/search', { body: { question: '学习资料' } });
  assert.equal(result.status, 200);
  assert.equal(result.data.mode, 'keyword');
  assert.equal(result.data.degraded, true);
  assert.ok(!JSON.stringify(result.data).includes(key));
  assert.ok(!JSON.stringify((await h.request('/api/rag/status')).data).includes(key));
});
