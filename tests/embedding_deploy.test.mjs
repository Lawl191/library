import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const project = fileURLToPath(new URL('..', import.meta.url));
const runPython = (code, ...args) => execFileSync('python3', ['-c', code, ...args], { cwd: project, encoding: 'utf8', timeout: 30000 });
const execFileAsync = promisify(execFile);

test('embedding HTTP contract, auth, readiness and limits (injected engine; not real-model inference)', () => {
  const result = execFileSync('python3', ['-m', 'unittest', 'discover', '-s', 'embeddings', '-p', 'test_*.py'], { cwd: project, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(result, '');
});

test('local embedding configuration generates a separate protected token and preserves repeated installs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'embedding-config-'));
  try {
    runPython(String.raw`
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('env_config', 'deploy/env-config.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
path = pathlib.Path(sys.argv[1])/'config.env'
m.configure(path)
assert m.read_env(path)[1]['LAJIAO_EMBEDDING_MODE'] == 'off'
m.configure(path, with_embedding=True)
values = m.read_env(path)[1]
assert values['LAJIAO_EMBEDDING_MODE'] == 'local'
assert values['LAJIAO_EMBEDDING_BASE_URL'] == 'http://embeddings:8080/v1'
assert values['LAJIAO_EMBEDDING_DIMENSIONS'] == '512'
assert len(values['LAJIAO_EMBEDDING_REVISION']) == 40
key = values['LAJIAO_EMBEDDING_API_KEY']
assert len(key) == 64 and key != values['LAJIAO_API_TOKEN']
assert key == values['LAJIAO_LOCAL_EMBEDDING_API_KEY']
assert path.stat().st_mode & 0o777 == 0o600
m.configure(path)
assert m.read_env(path)[1]['LAJIAO_EMBEDDING_API_KEY'] == key
# Existing external credentials survive ordinary application reinstallation.
m.write_fields(path, {'LAJIAO_EMBEDDING_MODE': 'external', 'LAJIAO_EMBEDDING_BASE_URL': 'https://embedding.example/v1', 'LAJIAO_EMBEDDING_MODEL': 'external-model', 'LAJIAO_EMBEDDING_API_KEY': 'existing-provider-key'})
m.configure(path)
assert m.read_env(path)[1]['LAJIAO_EMBEDDING_API_KEY'] == 'existing-provider-key'
# Switching explicitly to the local profile does not reuse the external key.
m.configure(path, with_embedding=True)
assert m.read_env(path)[1]['LAJIAO_EMBEDDING_API_KEY'] == key
assert 'LAJIAO_EMBEDDING_API_KEY' not in m.PUBLIC_KEYS
`, dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('schema2 backup preserves notes, attachments and vector indexes and rejects manifest mismatches', () => {
  runPython(String.raw`
import importlib.util, io, json, os, pathlib, sqlite3, tarfile, tempfile
spec = importlib.util.spec_from_file_location('storage', 'deploy/storage.py')
s = importlib.util.module_from_spec(spec); spec.loader.exec_module(s)
class Service:
    def __init__(self): self.running = True
    def is_running(self): return self.running
    def stop(self): self.running = False
    def start(self, force_recreate=False): self.running = True
with tempfile.TemporaryDirectory() as temporary:
    root = pathlib.Path(temporary); data = root/'data'; data.mkdir()
    db = sqlite3.connect(data/'library.sqlite')
    db.executescript('PRAGMA user_version=2; CREATE TABLE notes(content TEXT); CREATE TABLE sessions(token_hash TEXT); CREATE TABLE rag_vectors(vector TEXT);')
    db.execute('INSERT INTO notes VALUES (?)', ('原始学习笔记',))
    db.execute('INSERT INTO rag_vectors VALUES (?)', ('[1,0]',))
    db.execute('INSERT INTO sessions VALUES (?)', ('old-session',))
    db.commit(); db.close()
    (data/'uploads').mkdir(); (data/'uploads'/'original.txt').write_text('source document')
    service = Service(); archive = s.create_backup(data, root/'backups', service)
    with tarfile.open(archive) as packed:
        assert json.load(packed.extractfile('backup-manifest.json'))['schemaVersion'] == 2
    s.restore_backup(archive, data, service, os.getuid(), os.getgid())
    db = sqlite3.connect(data/'library.sqlite')
    assert db.execute('PRAGMA user_version').fetchone()[0] == 2
    assert db.execute('SELECT content FROM notes').fetchone()[0] == '原始学习笔记'
    assert db.execute('SELECT vector FROM rag_vectors').fetchone()[0] == '[1,0]'
    assert db.execute('SELECT count(*) FROM sessions').fetchone()[0] == 0
    db.close()
    assert (data/'uploads'/'original.txt').read_text() == 'source document'
    malformed = root/'mismatch.tar.gz'
    with tarfile.open(malformed, 'w:gz') as packed:
        manifest = json.dumps({'format':s.FORMAT, 'formatVersion':1, 'schemaVersion':1}).encode()
        member = tarfile.TarInfo('backup-manifest.json'); member.size = len(manifest)
        packed.addfile(member, io.BytesIO(manifest)); packed.add(data, arcname='data')
    pathlib.Path(str(malformed)+'.sha256').write_text(s.checksum(malformed))
    stage = root/'stage'; stage.mkdir()
    try:
        s.extract_checked(malformed, stage)
        raise AssertionError('accepted contradictory manifest')
    except ValueError as error:
        assert '不一致' in str(error)
    db = sqlite3.connect(data/'library.sqlite'); db.execute('PRAGMA user_version=3'); db.close()
    try:
        s.validate_database(data)
        raise AssertionError('accepted future schema')
    except ValueError: pass
`);
});

test('deployment recipe keeps inference on a private network with bounded resources and no server filesystem mount', () => {
  // Structural safeguards only. Docker is required to actually validate/build this recipe.
  const compose = readFileSync(join(project, 'deploy/compose.yml'), 'utf8');
  const embedding = compose.split('\n  embeddings:\n')[1].split('\n  caddy:\n')[0];
  assert.match(embedding, /profiles: \[embeddings\]/);
  assert.match(embedding, /networks: \[embedding\]/);
  assert.match(embedding, /HF_HUB_OFFLINE: "1"/);
  assert.match(embedding, /read_only: true/);
  assert.match(embedding, /cap_drop: \[ALL\]/);
  assert.match(embedding, /mem_limit: 1536m/);
  assert.doesNotMatch(embedding, /\n    ports:|docker\.sock|target: \/data|source:/);
  assert.match(compose, /internal: true/);
  const installer = readFileSync(join(project, 'deploy/install.sh'), 'utf8');
  assert.match(installer, /--with-embedding/);
  assert.match(installer, /verify-embedding\.mjs/);
});

test('one-off model download completes once before long-running services wait; a failed job stops startup (fake Docker)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'embedding-sequence-'));
  try {
    const deploy = join(dir, 'deploy');
    const bin = join(dir, 'bin');
    mkdirSync(deploy); mkdirSync(bin);
    for (const file of ['start-services.sh', 'compose.sh', 'env-config.py']) copyFileSync(join(project, 'deploy', file), join(deploy, file));
    writeFileSync(join(deploy, '.env'), 'LAJIAO_DOMAIN=study.example.com\nLAJIAO_EMBEDDING_MODE=local\n');
    const docker = join(bin, 'docker');
    writeFileSync(docker, `#!/usr/bin/env python3\nimport json, os, sys\nwith open(os.environ['EMBEDDING_TEST_COMMAND_LOG'], 'a') as log:\n    log.write(json.dumps(sys.argv[1:])+'\\n')\nif 'run' in sys.argv and 'embedding-download' in sys.argv and os.environ.get('EMBEDDING_TEST_FAIL_DOWNLOAD') == '1':\n    sys.exit(42)\n`);
    chmodSync(docker, 0o700);
    const log = join(dir, 'commands.jsonl');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, EMBEDDING_TEST_COMMAND_LOG: log };
    execFileSync('bash', [join(deploy, 'start-services.sh')], { env, encoding: 'utf8', timeout: 10000 });
    const records = () => readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    const commands = records();
    const runs = commands.filter((args) => args.includes('run'));
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0].slice(runs[0].indexOf('run')), ['run', '--rm', '--no-deps', '-T', 'embedding-download']);
    const wait = commands.find((args) => args.includes('up'));
    assert.ok(wait.includes('--wait'));
    assert.ok(wait.includes('app') && wait.includes('caddy') && wait.includes('embeddings'));
    assert.ok(!wait.includes('embedding-download'));
    assert.ok(commands.indexOf(runs[0]) < commands.indexOf(wait));
    writeFileSync(log, '');
    assert.throws(() => execFileSync('bash', [join(deploy, 'start-services.sh')], { env: { ...env, EMBEDDING_TEST_FAIL_DOWNLOAD: '1' }, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }), (error) => error.status !== 0);
    assert.equal(records().filter((args) => args.includes('run')).length, 1);
    assert.equal(records().filter((args) => args.includes('up')).length, 0);
    const compose = readFileSync(join(project, 'deploy/compose.yml'), 'utf8');
    const download = compose.split('\n  embedding-download:\n')[1].split('\n  embeddings:\n')[0];
    const inference = compose.split('\n  embeddings:\n')[1].split('\n  caddy:\n')[0];
    assert.match(download, /profiles: \[embedding-download\]/);
    assert.doesNotMatch(inference, /depends_on:|service_completed_successfully/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('embedding verification CLI accepts base and complete endpoints with application URL rules (fixture vectors)', async (t) => {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    requests.push({ url: request.url, authorization: request.headers.authorization, body: JSON.parse(body) });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ model: 'test/fixture', data: [
      { index: 0, embedding: [1, 0] },
      { index: 1, embedding: [1, 0] },
      { index: 2, embedding: [0, 1] },
    ] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, LAJIAO_EMBEDDING_MODEL: 'test/fixture', LAJIAO_EMBEDDING_API_KEY: 'fixture-only-token', LAJIAO_EMBEDDING_DIMENSIONS: '2' };
  for (const suffix of ['/v1', '/v1/', '/v1/embeddings', '/v1/embeddings/']) {
    const result = await execFileAsync(process.execPath, ['deploy/verify-embedding.mjs'], { cwd: project, env: { ...env, LAJIAO_EMBEDDING_BASE_URL: origin + suffix }, encoding: 'utf8', timeout: 10000 });
    assert.equal(JSON.parse(result.stdout).ok, true);
  }
  assert.equal(requests.length, 4);
  assert.ok(requests.every((request) => request.url === '/v1/embeddings' && request.authorization === 'Bearer fixture-only-token'));
  await assert.rejects(execFileAsync(process.execPath, ['deploy/verify-embedding.mjs'], { cwd: project, env: { ...env, LAJIAO_EMBEDDING_BASE_URL: 'http://remote.example/v1/embeddings' }, encoding: 'utf8', timeout: 10000 }), (error) => /HTTPS/.test(error.stderr));
  assert.equal(requests.length, 4);
});
