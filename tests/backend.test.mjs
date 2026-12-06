import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createApp } from '../server/app.mjs';

const secret = () => randomBytes(32).toString('hex');
const password = () => 'Test-only-' + randomUUID();

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'lajiao-backend-'));
  const options = { dataDir, setupToken: secret(), apiToken: secret(), production: false, secureCookie: false, ...overrides };
  let app = createApp(options);
  let base = await listen(app.server);
  let cookie = '';
  let csrf = '';
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const request = async (path, { method = 'GET', body, headers = {}, useCsrf = true, useCookie = true, bearer = false } = {}) => {
    const actualHeaders = { ...headers };
    if (useCookie && cookie) actualHeaders.Cookie = cookie;
    if (bearer) actualHeaders.Authorization = 'Bearer ' + options.apiToken;
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
      actualHeaders['Content-Type'] ||= 'application/json';
      if (useCsrf && csrf) actualHeaders['X-CSRF-Token'] = csrf;
    }
    const response = await fetch(base + path, { method, headers: actualHeaders, body: body === undefined && method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const bytes = Buffer.from(await response.arrayBuffer());
    let data = bytes.toString('utf8');
    if (response.headers.get('content-type')?.includes('application/json')) data = JSON.parse(data);
    if (data?.csrfToken) csrf = data.csrfToken;
    return { status: response.status, data, headers: response.headers, bytes };
  };
  return {
    request, dataDir, options,
    get app() { return app; }, get base() { return base; }, get cookie() { return cookie; }, get csrf() { return csrf; },
    async initialize() {
      const status = await request('/api/auth/status');
      assert.equal(status.status, 200);
      assert.equal(status.data.needsSetup, true);
      const pass = password();
      const initialized = await request('/api/setup', { method: 'POST', body: { setupToken: options.setupToken, name: '测试学习者', password: pass } });
      assert.equal(initialized.status, 201, JSON.stringify(initialized.data));
      return { user: initialized.data.user, password: pass };
    },
    async restart() { await app.close(); app = createApp(options); base = await listen(app.server); },
  };
}

test('empty production-style database has no account or demo data and setup requires the configured secret', async t => {
  const h = await fixture(t, { setupToken: '' });
  const status = await h.request('/api/auth/status');
  assert.equal(status.data.authenticated, false);
  assert.equal(status.data.needsSetup, true);
  assert.equal(status.data.demo, false);
  assert.match(status.headers.get('set-cookie'), /HttpOnly/);
  assert.match(status.headers.get('set-cookie'), /SameSite=Strict/);
  const refused = await h.request('/api/setup', { method: 'POST', body: { setupToken: 'not-a-real-token', name: 'test', password: password() } });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.code, 'SETUP_DISABLED');
  assert.equal(h.app.store.owner(), null);
  assert.throws(() => createApp({ dataDir: h.dataDir, production: true, demo: true }), /生产模式禁止/);
});

test('authentication, CSRF, Origin and fixed personal scope reject unauthorized requests while normal writes work', async t => {
  const h = await fixture(t);
  const unauthenticated = await h.request('/api/bootstrap', { useCookie: false });
  assert.equal(unauthenticated.status, 401);
  const initialized = await h.initialize();
  const storedUser = h.app.store.owner();
  assert.match(storedUser.password_hash, /^scrypt\$32768\$/);
  assert.ok(!storedUser.password_hash.includes(initialized.password));
  const missingCsrf = await h.request('/api/notes', { method: 'POST', body: { title: '不应保存' }, useCsrf: false });
  assert.equal(missingCsrf.status, 403);
  assert.equal(missingCsrf.data.code, 'CSRF_INVALID');
  const wrongOrigin = await h.request('/api/notes', { method: 'POST', body: { title: '不应保存' }, headers: { Origin: 'https://untrusted.invalid' } });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(wrongOrigin.data.code, 'ORIGIN_FORBIDDEN');
  const wrongScope = await h.request('/api/notes', { method: 'POST', body: { title: '越界', scope: 'group' }, bearer: true, useCookie: false, useCsrf: false });
  assert.equal(wrongScope.status, 403);
  assert.equal(wrongScope.data.code, 'SCOPE_FORBIDDEN');
  assert.equal((await h.request('/api/notes?userId=someone-else', { bearer: true })).status, 403);
  assert.equal((await h.request('/api/notes', { headers: { Authorization: 'Bearer invalid' } })).status, 401);
  const saved = await h.request('/api/notes', { method: 'POST', body: { title: '合法保存', content: '跨会话保存的数据' }, bearer: true, useCookie: false, useCsrf: false });
  assert.equal(saved.status, 201);
  assert.equal((await h.request('/api/notes')).data.length, 1);
  const otherUser = randomUUID();
  h.app.store.db.prepare('INSERT INTO users(id,name,password_hash,is_demo,created_at) VALUES(?,?,?,?,?)').run(otherUser, '隔离测试账号', null, 0, new Date(Date.now() + 1000).toISOString());
  const privateNote = h.app.store.createNote(otherUser, { title: '其他人的私有记录', content: 'never-shared-test-data' });
  assert.equal((await h.request('/api/notes/' + privateNote.id, { bearer: true })).status, 404);
  assert.ok(!(await h.request('/api/export')).bytes.toString().includes('never-shared-test-data'));
  assert.equal((await h.request('/api/logout', { method: 'POST' })).status, 200);
  assert.equal((await h.request('/api/bootstrap')).status, 401);
  const login = await h.request('/api/login', { method: 'POST', body: { password: initialized.password } });
  assert.equal(login.status, 200);
  assert.equal(login.data.authenticated, true);
});

test('SQLite keeps real notes, revisions and sessions after closing and reopening the application', async t => {
  const h = await fixture(t);
  await h.initialize();
  const course = (await h.request('/api/courses', { method: 'POST', body: { name: '操作系统', color: '#3977d5' } })).data;
  const created = await h.request('/api/notes', { method: 'POST', body: { title: '等待时间与100%正确率', content: '中文记录：非抢占SJF', course: course.id } });
  assert.equal(created.status, 201);
  const edited = await h.request('/api/notes/' + created.data.id, { method: 'PUT', body: { version: 1, content: '重启后应保留这一次真实修改', favorite: true } });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.version, 2);
  const database = await readFile(join(h.dataDir, 'library.sqlite'));
  assert.equal(database.subarray(0, 15).toString(), 'SQLite format 3');
  await h.restart();
  const read = await h.request('/api/notes/' + created.data.id);
  assert.equal(read.status, 200);
  assert.equal(read.data.content, edited.data.content);
  assert.equal(read.data.version, 2);
  assert.equal(read.data.favorite, true);
  assert.equal((await h.request('/api/notes?q=' + encodeURIComponent('%'))).data.length, 1);
  assert.equal((await h.request('/api/notes/' + read.data.id + '/revisions')).data.length, 2);
});

test('optimistic conflicts, version restore and soft delete preserve edits and remove deleted material from discovery', async t => {
  const h = await fixture(t);
  await h.initialize();
  const concept = (await h.request('/api/concepts', { method: 'POST', body: { name: 'SJF', description: '调度', aliases: ['短任务优先'] } })).data;
  const otherConcept = (await h.request('/api/concepts', { method: 'POST', body: { name: '等待时间' } })).data;
  const created = (await h.request('/api/notes', { method: 'POST', body: { title: '唯一调度记录', content: 'SJF不能抢占', conceptIds: [concept.id], status: 'draft', questions: [{ text: '检查等待时间' }] } })).data;
  const relation = await h.request('/api/relations', { method: 'POST', body: { from: concept.id, to: otherConcept.id, type: 'explains', status: 'confirmed', evidence: '依据这道题', sourceNoteId: created.id } });
  assert.equal(relation.status, 201);
  const changed = (await h.request('/api/notes/' + created.id, { method: 'PUT', body: { version: 1, content: '本题非抢占SJF，等待3。' } })).data;
  const conflict = await h.request('/api/notes/' + created.id, { method: 'PUT', body: { version: 1, content: '过期覆盖' } });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'VERSION_CONFLICT');
  assert.equal(conflict.data.current.content, changed.content);
  assert.equal((await h.request('/api/notes/' + created.id, { method: 'DELETE', body: { version: 1 } })).status, 409);
  const revisions = (await h.request('/api/notes/' + created.id + '/revisions')).data;
  const first = revisions.find(revision => revision.version === 1);
  const restoredVersion = (await h.request('/api/notes/' + created.id + '/revisions/' + first.id + '/restore', { method: 'POST', body: { version: 2 } })).data;
  assert.equal(restoredVersion.version, 3);
  assert.equal(restoredVersion.content, created.content);
  await h.request('/api/notes/' + created.id + '/visit', { method: 'POST' });
  const visited = (await h.request('/api/notes/' + created.id)).data;
  assert.equal(visited.status, 'draft');
  assert.equal(visited.version, 3);
  assert.ok(visited.lastVisitedAt);
  assert.equal((await h.request('/api/notes/' + created.id, { method: 'DELETE', body: { version: 3 } })).status, 200);
  assert.equal((await h.request('/api/notes?q=SJF')).data.length, 0);
  assert.equal((await h.request('/api/notes?deleted=1')).data.length, 1);
  const bootstrap = (await h.request('/api/bootstrap')).data;
  assert.equal(bootstrap.stats.notes, 0);
  assert.equal(bootstrap.stats.questions, 0);
  assert.equal(bootstrap.relations.length, 0);
  const detail = (await h.request('/api/concepts/' + concept.id)).data;
  assert.equal(detail.notes.length, 0);
  assert.equal(detail.relations.length, 0);
  assert.equal((await h.request('/api/relations/' + relation.data.id, { method: 'PUT', body: { status: 'confirmed' } })).status, 404);
  const restored = (await h.request('/api/notes/' + created.id + '/restore', { method: 'POST' })).data;
  assert.equal(restored.version, 5);
  assert.equal(restored.deletedAt, null);
  assert.equal((await h.request('/api/notes')).data.length, 1);
});

test('relations and paths require owned valid targets and explicit confirmation', async t => {
  const h = await fixture(t);
  await h.initialize();
  const a = (await h.request('/api/concepts', { method: 'POST', body: { name: '发布与订阅' } })).data;
  const b = (await h.request('/api/concepts', { method: 'POST', body: { name: 'MQTT' } })).data;
  assert.equal((await h.request('/api/relations', { method: 'POST', body: { from: a.id, to: randomUUID() } })).status, 400);
  const relation = (await h.request('/api/relations', { method: 'POST', body: { from: a.id, to: b.id, type: 'prerequisite', evidence: '待确认依据' } })).data;
  assert.equal(relation.status, 'suggested');
  const confirmed = (await h.request('/api/relations/' + relation.id, { method: 'PUT', body: { status: 'confirmed', evidence: '人工核对后的依据' } })).data;
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.evidence, '人工核对后的依据');
  const path = (await h.request('/api/paths', { method: 'POST', body: { title: '物联网入门', conceptIds: [a.id, b.id] } })).data;
  assert.deepEqual(path.completedIds, []);
  assert.equal((await h.request('/api/paths/' + path.id, { method: 'PUT', body: { completedIds: [randomUUID()] } })).status, 400);
  assert.deepEqual((await h.request('/api/paths/' + path.id, { method: 'PUT', body: { completedIds: [a.id] } })).data.completedIds, [a.id]);
  assert.equal((await h.request('/api/concepts/' + a.id)).data.paths.length, 1);
});

function minimalPdf() {
  const stream = 'BT /F1 12 Tf 72 720 Td (Lajiao PDF import test) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(output)); output += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(output);
  output += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  output += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(output);
}

test('text, real text PDF and image imports persist safe attachments; export omits authentication secrets', async t => {
  const h = await fixture(t);
  await h.initialize();
  const textBytes = Buffer.from('# TCP\n\n流量控制看接收窗口。');
  const imported = await h.request('/api/import', { method: 'POST', body: { name: '计网笔记.md', mime: 'text/markdown', contentBase64: textBytes.toString('base64') } });
  assert.equal(imported.status, 201, JSON.stringify(imported.data));
  assert.equal(imported.data.source.extractionStatus, 'text');
  assert.equal(imported.data.note.content, textBytes.toString());
  assert.deepEqual(imported.data.note.sourceIds, [imported.data.source.id]);
  const download = await h.request('/api/sources/' + imported.data.source.id + '/download');
  assert.ok(download.bytes.equals(textBytes));
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.equal((await h.request('/api/sources/' + imported.data.source.id + '/download', { useCookie: false })).status, 401);
  const pdf = await h.request('/api/import', { method: 'POST', body: { name: 'schedule.pdf', mime: 'application/pdf', contentBase64: minimalPdf().toString('base64') } });
  assert.equal(pdf.status, 201);
  assert.equal(pdf.data.source.extractionStatus, 'text', JSON.stringify(pdf.data));
  assert.match(pdf.data.note.content, /Lajiao PDF import test/);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=';
  const image = await h.request('/api/import', { method: 'POST', body: { name: 'example.png', mime: 'image/png', contentBase64: png } });
  assert.equal(image.status, 201);
  assert.equal(image.data.note, null);
  assert.equal(image.data.source.extractionStatus, 'attachment');
  assert.match(image.data.warnings.join(''), /未进行OCR/);
  assert.equal((await h.request('/api/import', { method: 'POST', body: { name: '../escape.md', mime: 'text/markdown', contentBase64: textBytes.toString('base64') } })).status, 400);
  assert.equal((await h.request('/api/import', { method: 'POST', body: { name: 'script.svg', mime: 'image/svg+xml', contentBase64: Buffer.from('<svg/>').toString('base64') } })).status, 415);
  const markdown = await h.request('/api/notes/' + imported.data.note.id + '/export');
  assert.match(markdown.data, /流量控制看接收窗口/);
  const exported = await h.request('/api/export');
  assert.equal(exported.data.sources.length, 3);
  assert.equal(exported.data.revisions.length, 2);
  assert.ok(!exported.bytes.toString().includes('password_hash'));
  assert.ok(!exported.bytes.toString().includes(h.options.apiToken));
  assert.ok(!exported.bytes.toString().includes('token_hash'));
  const archive = await h.request('/api/export?format=zip');
  assert.equal(archive.status, 200);
  assert.equal(archive.bytes.subarray(0, 4).readUInt32LE(0), 0x04034b50);
});

test('AI is explicitly unavailable without configured credentials', async t => {
  const h = await fixture(t);
  await h.initialize();
  const answer = await h.request('/api/ai/ask', { method: 'POST', body: { question: '等待时间是什么？' } });
  assert.equal(answer.status, 503);
  assert.equal(answer.data.code, 'AI_NOT_CONFIGURED');
  const draft = await h.request('/api/ai/organize', { method: 'POST', body: { text: '测试文字' } });
  assert.equal(draft.status, 503);
  assert.equal((await h.request('/api/bootstrap')).data.aiConfigured, false);
});

test('configured AI uses actual authorized notes, never silently saves drafts and detects edits made during generation', async t => {
  const received = [];
  let responder = async input => {
    const data = JSON.parse(input.messages.at(-1).content);
    if ('material' in data) return { title: 'AI建议草稿', content: '仅建议，不直接保存。', concepts: ['SJF'], questions: [{ text: '再检查非抢占条件' }] };
    return { answer: '本题采用非抢占SJF。[1]', sourceChunkIds: [data.notes[0].chunkId] };
  };
  const upstream = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      received.push(input);
      const output = await responder(input);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
    } catch { res.writeHead(500); res.end(); }
  });
  const upstreamBase = await listen(upstream);
  t.after(async () => { await new Promise(resolve => { upstream.close(resolve); upstream.closeIdleConnections(); }); });
  const h = await fixture(t, { aiBaseUrl: upstreamBase + '/v1', aiModel: 'test-only-compatible-model', aiApiKey: secret() });
  await h.initialize();
  const note = (await h.request('/api/notes', { method: 'POST', body: { title: 'SJF', content: '本题采用非抢占SJF。' } })).data;
  const answer = await h.request('/api/ai/ask', { method: 'POST', body: { question: 'SJF采用什么规则？', noteId: note.id } });
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.deepEqual(answer.data.sources.map(({ id, title }) => ({ id, title })), [{ id: note.id, title: note.title }]);
  assert.equal(answer.data.sources[0].noteVersion, 1);
  assert.equal(answer.data.sources[0].excerpt, note.content);
  assert.equal(answer.data.retrieval.mode, 'keyword');
  const draft = await h.request('/api/ai/organize', { method: 'POST', body: { text: note.content, noteId: note.id, version: 1 } });
  assert.equal(draft.status, 200);
  assert.equal(draft.data.savedNote, null);
  assert.equal(draft.data.baseVersion, 1);
  assert.equal((await h.request('/api/notes/' + note.id)).data.version, 1);
  let release;
  let started;
  const waitUntilStarted = new Promise(resolve => { started = resolve; });
  responder = async () => { started(); await new Promise(resolve => { release = resolve; }); return { title: '旧草稿', content: '不应覆盖新内容', concepts: [], questions: [] }; };
  const pending = h.request('/api/ai/organize', { method: 'POST', body: { text: note.content, noteId: note.id, version: 1 } });
  await waitUntilStarted;
  const edited = await h.request('/api/notes/' + note.id, { method: 'PUT', body: { version: 1, content: '用户刚刚亲手改过的内容' } });
  assert.equal(edited.status, 200);
  release();
  const conflict = await pending;
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.current.content, edited.data.content);
  await h.request('/api/notes/' + note.id, { method: 'DELETE', body: { version: 2 } });
  const requestsBefore = received.length;
  const noEvidence = await h.request('/api/ai/ask', { method: 'POST', body: { question: 'SJF是什么？' } });
  assert.equal(noEvidence.status, 200);
  assert.deepEqual(noEvidence.data.sources, []);
  assert.equal(received.length, requestsBefore, 'deleted notes must not enter a new upstream request');
});

test('demo auto-login is explicit, seeded learning data is marked, and production cannot reopen a demo database', async t => {
  const h = await fixture(t, { demo: true });
  const status = await h.request('/api/auth/status');
  assert.equal(status.data.authenticated, true);
  assert.equal(status.data.demo, true);
  const bootstrap = (await h.request('/api/bootstrap')).data;
  assert.equal(bootstrap.notes.length, 6);
  assert.equal(bootstrap.courses.length, 3);
  for (const item of [...bootstrap.notes, ...bootstrap.concepts, ...bootstrap.courses, ...bootstrap.relations, ...bootstrap.paths]) assert.equal(item.isExample, true);
  const sameHostHttps = await h.request('/api/courses', { method: 'POST', body: { name: '同站HTTPS预览' }, headers: { Origin: h.base.replace('http:', 'https:') } });
  assert.equal(sameHostHttps.status, 201);
  assert.throws(() => createApp({ dataDir: h.dataDir, demo: false, production: false }), /演示数据库不能/);
});
