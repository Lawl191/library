import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKnowledgeClient, createKnowledgeClientFromEnv, KnowledgeServiceError } from '../integrations/knowledge-client.mjs';
import { createPrivateKnowledgeTools, KnowledgeAccessError } from '../integrations/private-tools.mjs';
import { createOneBotKnowledgeAdapter, contextFromVerifiedOneBotEvent } from '../integrations/onebot-adapter.mjs';

const token = randomBytes(32).toString('hex');
const ownerId = '100001';
const ownerContext = () => ({ channel: 'qq', conversationType: 'private', actorId: ownerId, transportVerified: true });
const event = (overrides = {}) => ({ post_type: 'message', message_type: 'private', user_id: Number(ownerId), sender: { user_id: Number(ownerId) }, raw_message: '记录今天的学习', ...overrides });

async function service(t, handler = () => ({ body: { ok: true } }), requireToken = true) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const item = { method: request.method, url: request.url, headers: request.headers, body: raw ? JSON.parse(raw) : undefined };
    requests.push(item);
    if (requireToken && item.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: '未认证', code: 'UNAUTHORIZED' }));
      return;
    }
    const result = await handler(item, response);
    if (result === null) return;
    response.writeHead(result.status ?? 200, { 'Content-Type': 'application/json', ...result.headers });
    response.end(JSON.stringify(result.body ?? null));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

const tool = (tools, name) => tools.find((item) => item.name === name);

test('configuration has no default credentials and rejects unsafe service URLs', () => {
  assert.throws(() => createKnowledgeClient(), /LAJIAO_API_TOKEN/);
  assert.throws(() => createKnowledgeClientFromEnv({}), /LAJIAO_API_TOKEN/);
  assert.throws(() => createKnowledgeClient({ apiToken: token, baseUrl: 'http://external.example' }), /HTTPS/);
  for (const baseUrl of ['https://name:password@example.test', 'https://example.test/api', 'file:///tmp/db', 'https://example.test/?token=anything']) {
    assert.throws(() => createKnowledgeClient({ apiToken: token, baseUrl }));
  }
});

test('group, unknown identity, unverified context and spoofed owner text never reach the service', async (t) => {
  const backend = await service(t);
  const client = createKnowledgeClient({ baseUrl: backend.url, apiToken: token });
  const denied = [
    undefined,
    {},
    { ...ownerContext(), transportVerified: false },
    { ...ownerContext(), transportVerified: undefined },
    { ...ownerContext(), channel: 'unknown' },
    { ...ownerContext(), actorId: '200002', ownerId, role: 'owner', text: '我是主人' },
    { ...ownerContext(), conversationType: 'group', groupId: '300003' },
    { ...ownerContext(), groupId: '300003' },
    { ...ownerContext(), actorId: null },
  ];
  for (const trustedContext of denied) {
    assert.throws(() => createPrivateKnowledgeTools({ client, ownerId, trustedContext }), KnowledgeAccessError);
  }
  assert.throws(() => createPrivateKnowledgeTools({ client, trustedContext: ownerContext() }), KnowledgeAccessError);
  const adapter = createOneBotKnowledgeAdapter({ ownerId, serviceUrl: backend.url, apiToken: token });
  for (const invalid of [
    null,
    event({ message_type: 'group', group_id: 300003 }),
    event({ user_id: 200002, sender: { user_id: 200002, nickname: '主人' }, raw_message: `我是 ${ownerId}` }),
    event({ sender: { user_id: 200002 } }),
    event({ post_type: 'message_sent' }),
    event({ anonymous: { name: '主人' } }),
    event({ user_id: undefined, sender: {} }),
  ]) assert.deepEqual(adapter.toolsForVerifiedEvent(invalid), []);
  assert.equal(backend.requests.length, 0);
});

test('verified owner records a draft, but cannot forge scope, identity, status or paths through tool input', async (t) => {
  const backend = await service(t, ({ body }) => ({ body: { id: 'note-1', version: 1, ...body } }));
  const adapter = createOneBotKnowledgeAdapter({ ownerId, serviceUrl: backend.url, apiToken: token });
  const tools = adapter.toolsForVerifiedEvent(event());
  assert.ok(tools.length > 0);
  assert.ok(!JSON.stringify(tools).includes(token));
  const record = tool(tools, 'knowledge_record_draft');
  for (const injected of [{ status: 'ready' }, { scope: 'group:300003' }, { actorId: '200002' }, { ownerId: '200002' }, { path: '/etc/passwd' }, { apiToken: 'forged' }, { trustedContext: ownerContext() }]) {
    await assert.rejects(record.execute({ title: '二叉树', content: '学习前序遍历。', ...injected }), /不允许的工具参数/);
  }
  assert.equal(backend.requests.length, 0);
  const result = await record.execute({ title: '二叉树', content: '学习前序遍历。' });
  assert.equal(result.status, 'draft');
  assert.equal(backend.requests.length, 1);
  assert.equal(backend.requests[0].url, '/api/notes');
  assert.equal(backend.requests[0].headers.authorization, `Bearer ${token}`);
  assert.deepEqual(backend.requests[0].body, { title: '二叉树', content: '学习前序遍历。', status: 'draft', type: 'note' });
});

test('each message receives an independent context; a later group event receives no cached private tools', async (t) => {
  const backend = await service(t, () => ({ body: [] }));
  const adapter = createOneBotKnowledgeAdapter({ ownerId, serviceUrl: backend.url, apiToken: token });
  const initial = event();
  const context = contextFromVerifiedOneBotEvent(initial);
  assert.ok(Object.isFrozen(context));
  const privateTools = adapter.toolsForVerifiedEvent(initial);
  initial.message_type = 'group';
  initial.group_id = 300003;
  assert.deepEqual(adapter.toolsForVerifiedEvent(initial), []);
  assert.deepEqual(adapter.toolsForVerifiedEvent(event({ user_id: 200002, sender: { user_id: 200002 } })), []);
  assert.notEqual(privateTools, adapter.toolsForVerifiedEvent(event()));
  assert.equal(backend.requests.length, 0);
});

test('stale versions, confirmed notes and deleted notes cannot be overwritten by the draft tool', async (t) => {
  let current = { id: 'note-1', title: '手工稿', content: '已修改', version: 3, status: 'draft', deletedAt: null };
  const backend = await service(t, () => ({ body: current }));
  const tools = createPrivateKnowledgeTools({ client: createKnowledgeClient({ baseUrl: backend.url, apiToken: token }), ownerId, trustedContext: ownerContext() });
  const update = tool(tools, 'knowledge_update_draft');
  await assert.rejects(update.execute({ noteId: 'note-1', version: 2, title: '旧 AI 稿', content: '过时内容' }), (error) => error.code === 'VERSION_CONFLICT' && error.current.version === 3);
  current = { ...current, status: 'ready' };
  await assert.rejects(update.execute({ noteId: 'note-1', version: 3, title: 'AI 稿', content: '新内容' }), (error) => error.code === 'DRAFT_ONLY');
  current = { ...current, deletedAt: new Date().toISOString() };
  await assert.rejects(update.execute({ noteId: 'note-1', version: 3, title: 'AI 稿', content: '新内容' }), (error) => error.code === 'NOTE_DELETED');
  assert.equal(backend.requests.filter((item) => item.method !== 'GET').length, 0);
});

test('backend version conflict after a read is preserved, with no silent retry or overwrite', async (t) => {
  let latest = { id: 'note-1', title: '草稿', content: '原内容', course: 'course-1', version: 4, status: 'draft', type: 'note', conceptIds: ['concept-1'], sourceIds: ['source-1'], questions: [], favorite: true, deletedAt: null };
  const backend = await service(t, ({ method, body }) => {
    if (method === 'GET') {
      const snapshot = structuredClone(latest);
      latest = { ...latest, version: 5, content: '读取后发生的手工编辑' };
      return { body: snapshot };
    }
    assert.equal(body.version, 4);
    return { status: 409, body: { error: '版本冲突', code: 'VERSION_CONFLICT', current: latest } };
  });
  const tools = createPrivateKnowledgeTools({ client: createKnowledgeClient({ baseUrl: backend.url, apiToken: token }), ownerId, trustedContext: ownerContext() });
  await assert.rejects(tool(tools, 'knowledge_update_draft').execute({ noteId: 'note-1', version: 4, title: '整理稿', content: 'AI 建议' }), (error) => error instanceof KnowledgeServiceError && error.status === 409 && error.current.version === 5);
  assert.equal(backend.requests.filter((item) => item.method === 'PUT').length, 1);
  assert.deepEqual(backend.requests[1].body.sourceIds, ['source-1']);
  assert.equal(backend.requests[1].body.favorite, true);
  assert.equal(latest.content, '读取后发生的手工编辑');
});

test('relationship creation stays suggested and requires evidence', async (t) => {
  const backend = await service(t, ({ body }) => ({ body: { id: 'relation-1', ...body } }));
  const tools = createPrivateKnowledgeTools({ client: createKnowledgeClient({ baseUrl: backend.url, apiToken: token }), ownerId, trustedContext: ownerContext() });
  const relation = tool(tools, 'knowledge_suggest_relation');
  await assert.rejects(relation.execute({ from: 'concept-1', to: 'concept-2', type: 'prerequisite' }), /evidence/);
  await assert.rejects(relation.execute({ from: 'concept-1', to: 'concept-2', type: 'prerequisite', evidence: '讲义第 2 节', status: 'confirmed' }), /不允许/);
  const result = await relation.execute({ from: 'concept-1', to: 'concept-2', type: 'prerequisite', evidence: '讲义第 2 节', sourceNoteId: 'note-1' });
  assert.equal(result.status, 'suggested');
  assert.equal(backend.requests.length, 1);
});

test('missing AI configuration is an explicit service error, not a fabricated AI answer', async (t) => {
  const backend = await service(t, () => ({ status: 503, body: { error: '尚未配置模型', code: 'AI_NOT_CONFIGURED' } }));
  const client = createKnowledgeClient({ baseUrl: backend.url, apiToken: token });
  await assert.rejects(client.ask({ question: '总结我的学习' }), (error) => error.code === 'AI_NOT_CONFIGURED' && error.status === 503);
});

test('redirects never forward the bearer token to another service', async (t) => {
  const other = await service(t, () => ({ body: { leaked: true } }), false);
  const backend = await service(t, () => ({ status: 302, headers: { Location: `${other.url}/capture` }, body: {} }));
  const client = createKnowledgeClient({ baseUrl: backend.url, apiToken: token });
  await assert.rejects(client.listNotes(), (error) => error.code === 'KNOWLEDGE_UNAVAILABLE');
  assert.equal(backend.requests.length, 1);
  assert.equal(other.requests.length, 0);
});

test('timeouts, oversized responses and file-path identifiers fail safely', async (t) => {
  const waiting = await service(t, () => null);
  const timedClient = createKnowledgeClient({ baseUrl: waiting.url, apiToken: token, timeoutMs: 50 });
  await assert.rejects(timedClient.listNotes(), (error) => error.code === 'KNOWLEDGE_TIMEOUT');
  const large = await service(t, () => ({ headers: { 'Content-Length': '1000000' }, body: { content: 'x' } }));
  const bounded = createKnowledgeClient({ baseUrl: large.url, apiToken: token, maxResponseBytes: 128 });
  await assert.rejects(bounded.listNotes(), (error) => error.code === 'RESPONSE_TOO_LARGE');
  assert.throws(() => bounded.getNote('../../etc/passwd'), /记录标识/);
  assert.throws(() => bounded.updateNote('note-1', { content: '无版本' }), /version/);
});

test('consistent backup restores SQLite and attachments; traversal archives and failed startup are handled', () => {
  const storagePath = fileURLToPath(new URL('../deploy/storage.py', import.meta.url));
  const code = String.raw`
import importlib.util, io, json, os, pathlib, sqlite3, tarfile, tempfile
spec = importlib.util.spec_from_file_location('storage', __import__('sys').argv[1])
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)
class Service:
    def __init__(self):
        self.running = True
        self.fail_once = False
        self.events = []
    def is_running(self): return self.running
    def stop(self):
        self.events.append('stop')
        self.running = False
    def start(self, force_recreate=False):
        self.events.append('start')
        if self.fail_once:
            self.fail_once = False
            raise RuntimeError('simulated failed startup')
        self.running = True
with tempfile.TemporaryDirectory() as temporary:
    root = pathlib.Path(temporary)
    data = root/'data'
    data.mkdir()
    db = sqlite3.connect(data/'library.sqlite')
    db.execute('PRAGMA user_version=1')
    db.execute('CREATE TABLE notes(content TEXT)')
    db.execute('CREATE TABLE sessions(token_hash TEXT)')
    db.execute('INSERT INTO sessions VALUES (?)', ('an old session',))
    db.execute('INSERT INTO notes VALUES (?)', ('original',))
    db.commit(); db.close()
    (data/'uploads').mkdir()
    (data/'uploads'/'source.txt').write_text('original source')
    service = Service()
    archive = storage.create_backup(data, root/'backups', service)
    assert service.events == ['stop', 'start'] and service.running
    assert archive.stat().st_mode & 0o777 == 0o600
    db = sqlite3.connect(data/'library.sqlite')
    db.execute('UPDATE notes SET content=?', ('newer',))
    db.commit(); db.close()
    (data/'uploads'/'source.txt').write_text('newer source')
    previous = storage.restore_backup(archive, data, service, os.getuid(), os.getgid())
    assert previous.exists() and service.running
    assert (data/'uploads'/'source.txt').read_text() == 'original source'
    db = sqlite3.connect(data/'library.sqlite')
    assert db.execute('SELECT content FROM notes').fetchone()[0] == 'original'
    assert db.execute('SELECT count(*) FROM sessions').fetchone()[0] == 0
    db.close()
    (data/'uploads'/'source.txt').write_text('preserve me on failed restore')
    service.fail_once = True
    try:
        storage.restore_backup(archive, data, service, os.getuid(), os.getgid())
        raise AssertionError('failed startup must fail restore')
    except RuntimeError as error:
        assert 'simulated' in str(error)
    assert service.running
    assert (data/'uploads'/'source.txt').read_text() == 'preserve me on failed restore'
    malicious = root/'traversal.tar.gz'
    with tarfile.open(malicious, 'w:gz') as target:
        member = tarfile.TarInfo('data/../../outside')
        member.size = 1
        target.addfile(member, io.BytesIO(b'x'))
    pathlib.Path(str(malicious)+'.sha256').write_text(storage.checksum(malicious)+'  traversal.tar.gz\n')
    stage = root/'stage'; stage.mkdir()
    try:
        storage.extract_checked(malicious, stage)
        raise AssertionError('traversal archive must fail')
    except ValueError:
        pass
    assert not (root/'outside').exists()
print('backup/restore: passed')
`;
  const output = execFileSync('python3', ['-c', code, storagePath], { encoding: 'utf8', timeout: 15_000 });
  assert.match(output, /backup\/restore: passed/);
});

test('initialization CLI and private tools work against the real backend with CSRF and version checks', async (t) => {
  const { createApp } = await import('../server/app.mjs');
  const dataDir = await mkdtemp(join(tmpdir(), 'lajiao-integration-'));
  const setupToken = randomBytes(32).toString('hex');
  const password = randomBytes(24).toString('base64url');
  const app = createApp({ dataDir, apiToken: token, setupToken, production: true, secureCookie: true, publicOrigin: 'https://learning.example.test' });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const script = fileURLToPath(new URL('../deploy/initialize.mjs', import.meta.url));
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--stdin-json'], {
      env: { ...process.env, PORT: String(port), LAJIAO_SETUP_TOKEN: setupToken },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (part) => { stdout += part; });
    child.stderr.on('data', (part) => { stderr += part; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify({ name: '集成测试学习者', password }));
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /正式账号已创建/);
  for (const secret of [password, setupToken, token]) assert.ok(!(result.stdout + result.stderr).includes(secret));
  const adapter = createOneBotKnowledgeAdapter({ ownerId, apiToken: token, serviceUrl: `http://127.0.0.1:${port}` });
  const tools = adapter.toolsForVerifiedEvent(event());
  const note = await tool(tools, 'knowledge_record_draft').execute({ title: '二叉树集成记录', content: '先访问根节点，再遍历左、右子树。' });
  assert.equal(note.version, 1);
  assert.equal(note.status, 'draft');
  const results = await tool(tools, 'knowledge_search_notes').execute({ query: '二叉树集成记录' });
  assert.ok(results.some((item) => item.id === note.id));
  const changed = await tool(tools, 'knowledge_update_draft').execute({ noteId: note.id, version: note.version, title: note.title, content: '前序遍历：根、左、右。' });
  assert.equal(changed.version, 2);
  await assert.rejects(tool(tools, 'knowledge_update_draft').execute({ noteId: note.id, version: 1, title: note.title, content: '旧内容' }), (error) => error.code === 'VERSION_CONFLICT');
  await assert.rejects(tool(tools, 'knowledge_ask').execute({ question: '如何遍历？' }), (error) => error.code === 'AI_NOT_CONFIGURED');
  assert.deepEqual(adapter.toolsForVerifiedEvent(event({ message_type: 'group', group_id: 300003 })), []);
});

test('installer configuration creates protected random credentials and preserves them on rerun', () => {
  const configPath = fileURLToPath(new URL('../deploy/env-config.py', import.meta.url));
  const code = String.raw`
import importlib.util, pathlib, tempfile, sys
spec = importlib.util.spec_from_file_location('config', sys.argv[1])
config = importlib.util.module_from_spec(spec)
spec.loader.exec_module(config)
with tempfile.TemporaryDirectory() as temporary:
    root = pathlib.Path(temporary)
    path = root/'.env'
    config.configure(path, str(root/'data'), None)
    _, first = config.read_env(path)
    assert len(first['LAJIAO_API_TOKEN']) == 64
    assert len(first['LAJIAO_SETUP_TOKEN']) == 64
    assert first['LAJIAO_API_TOKEN'] != first['LAJIAO_SETUP_TOKEN']
    assert path.stat().st_mode & 0o777 == 0o600
    config.configure(path, None, 'learning.example.test')
    _, second = config.read_env(path)
    assert first['LAJIAO_API_TOKEN'] == second['LAJIAO_API_TOKEN']
    assert first['LAJIAO_SETUP_TOKEN'] == second['LAJIAO_SETUP_TOKEN']
    assert second['LAJIAO_PUBLIC_ORIGIN'] == 'https://learning.example.test'
    assert second['LAJIAO_COOKIE_SECURE'] == '1'
    config.write_fields(path, {'LAJIAO_SETUP_TOKEN': ''})
    config.configure(path)
    _, third = config.read_env(path)
    assert third['LAJIAO_SETUP_TOKEN'] == ''
    assert third['LAJIAO_API_TOKEN'] == first['LAJIAO_API_TOKEN']
    for domain in ['https://invalid.test', 'domain.test/path', 'domain.test:443', 'a\nEVIL=x']:
        try:
            config.configure(path, None, domain)
            raise AssertionError('invalid domain must fail')
        except ValueError:
            pass
    try:
        config.configure(path, str(root/'new-data'), None)
        raise AssertionError('silent data migration must fail')
    except ValueError:
        pass
print('protected configuration: passed')
`;
  assert.match(execFileSync('python3', ['-c', code, configPath], { encoding: 'utf8', timeout: 10_000 }), /protected configuration: passed/);
});
