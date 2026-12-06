import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join, extname, sep } from 'node:path';
import { Store } from './db.mjs';
import { Security } from './security.mjs';
import { AIService } from './ai.mjs';
import { ModelPolicy } from './policy.mjs';
import { RagService } from './rag/index.mjs';
import { IndexWorker } from './indexer.mjs';
import { seedDemo } from './seed.mjs';
import { importSource, MAX_FILE_BYTES } from './imports.mjs';
import { AppError, readJson, sendJson, filenameHeader, rejectScope, text } from './util.mjs';

const defaultPublic = fileURLToPath(new URL('../public/', import.meta.url));
const staticTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2' };

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
}

async function streamFile(res, file, { name, mime, head = false, cache = 'no-store' } = {}) {
  let metadata;
  try { metadata = await stat(file); } catch { throw new AppError(404, '文件不存在', 'FILE_NOT_FOUND'); }
  if (!metadata.isFile()) throw new AppError(404, '文件不存在', 'FILE_NOT_FOUND');
  const headers = { 'Content-Type': mime || 'application/octet-stream', 'Content-Length': metadata.size, 'Cache-Control': cache };
  if (name) headers['Content-Disposition'] = filenameHeader(name);
  res.writeHead(200, headers);
  if (head) { res.end(); return; }
  await new Promise((complete, reject) => {
    const input = createReadStream(file);
    input.on('error', reject);
    res.once('close', () => { input.destroy(); complete(); });
    res.once('finish', complete);
    input.pipe(res);
  });
}

async function serveStatic(req, res, pathname, publicDir) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new AppError(405, '不支持此请求方法', 'METHOD_NOT_ALLOWED');
  if (pathname.split('/').some(segment => segment.startsWith('.'))) throw new AppError(404, '页面不存在', 'NOT_FOUND');
  let relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (!extname(relative)) relative = 'index.html';
  let target = resolve(publicDir, relative);
  if (target !== publicDir && !target.startsWith(publicDir + sep)) throw new AppError(404, '页面不存在', 'NOT_FOUND');
  if (!staticTypes[extname(target).toLowerCase()]) throw new AppError(404, '文件不存在', 'NOT_FOUND');
  try {
    const actual = await realpath(target);
    const root = await realpath(publicDir);
    if (!actual.startsWith(root + sep)) throw new AppError(404, '文件不存在', 'NOT_FOUND');
    target = actual;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(404, '页面文件尚未就绪', 'NOT_FOUND');
  }
  await streamFile(res, target, { mime: staticTypes[extname(target).toLowerCase()], head: req.method === 'HEAD', cache: 'no-cache' });
}

function noteMarkdown(note, sources) {
  const lines = ['# ' + note.title.replace(/[\r\n]/g, ' '), '', '> 导出自辣椒学习库。版本 ' + note.version + '；更新于 ' + note.updatedAt + (note.isExample ? '；此笔记为演示示例。' : '。'), '', note.content];
  if (note.questions.length) {
    lines.push('', '## 待解决的问题', '');
    for (const question of note.questions) lines.push('- [' + (question.resolved ? 'x' : ' ') + '] ' + question.text.replace(/[\r\n]/g, ' '));
  }
  const attached = sources.filter(source => note.sourceIds.includes(source.id));
  if (attached.length) {
    lines.push('', '## 原始来源', '');
    for (const source of attached) lines.push('- ' + source.name.replace(/[\r\n]/g, ' ') + '（来源ID：' + source.id + '）');
  }
  lines.push('');
  return lines.join('\n');
}

export function createApp(supplied = {}) {
  const options = {
    dataDir: supplied.dataDir || resolve('.local-data/production'),
    publicDir: resolve(supplied.publicDir || defaultPublic),
    demo: supplied.demo === true,
    production: supplied.production ?? (process.env.NODE_ENV === 'production'),
    setupToken: supplied.setupToken || '', apiToken: supplied.apiToken || '',
    publicOrigin: supplied.publicOrigin || '', secureCookie: supplied.secureCookie ?? (process.env.NODE_ENV === 'production'),
    aiBaseUrl: supplied.aiBaseUrl || '', aiModel: supplied.aiModel || '', aiApiKey: supplied.aiApiKey || '',
    aiTimeoutMs: supplied.aiTimeoutMs || 45000,
    embeddingBaseUrl: supplied.embeddingBaseUrl || '', embeddingModel: supplied.embeddingModel || '', embeddingApiKey: supplied.embeddingApiKey || '',
    embeddingRevision: supplied.embeddingRevision || '', embeddingQueryPrefix: supplied.embeddingQueryPrefix || '',
    embeddingDimensions: supplied.embeddingDimensions, embeddingTimeoutMs: supplied.embeddingTimeoutMs || 15000,
  };
  if (options.production && options.demo) throw new Error('生产模式禁止LAJIAO_DEMO=1；请使用单独的开发演示进程');
  if (options.publicOrigin) {
    const origin = new URL(options.publicOrigin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== options.publicOrigin) throw new Error('LAJIAO_PUBLIC_ORIGIN必须是完整源地址，不包含路径或末尾斜杠');
  }
  const store = new Store(options.dataDir);
  let security;
  let ai;
  let policy;
  let rag;
  let indexer;
  try {
    if (options.demo) seedDemo(store);
    else if (store.owner()?.is_demo) throw new Error('演示数据库不能作为真实个人库启动，请使用独立DATA_DIR');
    security = new Security(store, options);
    policy = new ModelPolicy({ secrets: [options.aiApiKey, options.embeddingApiKey, options.apiToken, options.setupToken] });
    rag = new RagService(store, { ...options, policy });
    indexer = new IndexWorker(store, rag, supplied);
    ai = new AIService(store, { ...options, policy, rag });
  } catch (error) { store.close(); throw error; }

  const server = createServer(async (req, res) => {
    securityHeaders(res);
    try {
      if (!req.url || req.url.length > 8192) throw new AppError(414, '请求地址过长', 'URI_TOO_LONG');
      const url = new URL(req.url, 'http://localhost');
      let pathname;
      try { pathname = decodeURIComponent(url.pathname); } catch { throw new AppError(400, '请求地址无效', 'INVALID_URL'); }
      if (!pathname.startsWith('/api/')) {
        await serveStatic(req, res, pathname, options.publicDir);
        return;
      }
      security.checkOrigin(req);
      security.rate(req, 'api', 600);
      rejectScope(Object.fromEntries(url.searchParams));
      const method = req.method;
      const respond = (data, status = 200) => sendJson(res, status, data);
      const respondChanged = (value, userId, status = 200) => { if (supplied.autoIndex !== false) indexer.schedule(userId); return respond(value, status); };
      if (pathname === '/api/health' && method === 'GET') return respond({ ok: true });
      if (pathname === '/api/auth/status' && method === 'GET') {
        if (req.headers.authorization) {
          const auth = security.authenticate(req);
          return respond({ authenticated: true, needsSetup: false, demo: options.demo, csrfToken: null, user: { id: auth.user.id, name: auth.user.name }, aiConfigured: ai.configured });
        }
        return respond(security.status(req, res, ai.configured));
      }
      if (pathname === '/api/setup' && method === 'POST') {
        security.csrf(req);
        return respond(await security.setup(req, res, await readJson(req, 8192), ai.configured), 201);
      }
      if (pathname === '/api/login' && method === 'POST') {
        security.csrf(req);
        return respond(await security.login(req, res, await readJson(req, 8192), ai.configured));
      }
      const auth = security.authenticate(req);
      const userId = auth.user.id;
      const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
      if (mutating) {
        security.csrf(req, auth);
        security.rate(req, 'write', 180);
      }
      const data = mutating ? await readJson(req, pathname === '/api/import' ? Math.ceil(MAX_FILE_BYTES * 4 / 3) + 65536 : 1024 * 1024) : null;
      if (pathname === '/api/logout' && method === 'POST') {
        if (auth.bearer) throw new AppError(400, '服务凭据需由部署者轮换，不能通过浏览器登出接口撤销', 'SERVICE_TOKEN_LOGOUT');
        return respond(security.logout(req, res, auth));
      }
      if (pathname === '/api/bootstrap' && method === 'GET') return respond({ ...store.bootstrap(userId, { demo: options.demo, aiConfigured: ai.configured }), rag: { ...rag.status(userId), worker: indexer.status() } });
      if (pathname === '/api/rag/status' && method === 'GET') return respond({ ...rag.status(userId), worker: indexer.status() });
      if (pathname === '/api/rag/search' && method === 'POST') {
        security.rate(req, 'retrieval', 40);
        const question = text(data.question, '问题', { min: 1, max: 2000 });
        const noteId = data.noteId ? text(data.noteId, '笔记ID', { min: 1, max: 100 }) : undefined;
        if (data.limit !== undefined && (!Number.isInteger(data.limit) || data.limit < 1 || data.limit > 12)) throw new AppError(400, '检索条数必须是1至12的整数', 'INVALID_LIMIT');
        return respond(await rag.retrieve(userId, question, { noteId, limit: data.limit ?? 6 }));
      }
      if (pathname === '/api/rag/reindex' && method === 'POST') {
        security.rate(req, 'reindex', 6);
        if (Object.keys(data).length) throw new AppError(400, '索引更新不接受文件路径、模型或身份参数', 'INVALID_INPUT');
        indexer.schedule(userId);
        return respond({ queued: true, status: rag.status(userId) }, 202);
      }
      if (pathname === '/api/notes' && method === 'GET') return respond(store.listNotes(userId, { q: url.searchParams.get('q') || '', course: url.searchParams.get('course') || '', status: url.searchParams.get('status') || '', deleted: url.searchParams.get('deleted') === '1' }));
      if (pathname === '/api/notes' && method === 'POST') return respondChanged(store.createNote(userId, data), userId, 201);
      let match;
      if ((match = pathname.match(/^\/api\/notes\/([^/]+)\/revisions\/([^/]+)\/restore$/)) && method === 'POST') return respondChanged(store.restoreRevision(userId, match[1], match[2], data.version), userId);
      if ((match = pathname.match(/^\/api\/notes\/([^/]+)\/revisions$/)) && method === 'GET') return respond(store.revisions(userId, match[1]));
      if ((match = pathname.match(/^\/api\/notes\/([^/]+)\/restore$/)) && method === 'POST') return respondChanged(store.restoreNote(userId, match[1]), userId);
      if ((match = pathname.match(/^\/api\/notes\/([^/]+)\/visit$/)) && method === 'POST') return respond(store.visitNote(userId, match[1]));
      if ((match = pathname.match(/^\/api\/notes\/([^/]+)\/export$/)) && method === 'GET') {
        const note = store.getNote(userId, match[1], { includeDeleted: true });
        const content = Buffer.from(noteMarkdown(note, store.listSources(userId)));
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Length': content.length, 'Content-Disposition': filenameHeader(note.title.slice(0, 100) + '.md'), 'Cache-Control': 'no-store' });
        res.end(content);
        return;
      }
      if ((match = pathname.match(/^\/api\/notes\/([^/]+)$/))) {
        if (method === 'GET') return respond(store.getNote(userId, match[1], { includeDeleted: true }));
        if (method === 'PUT') return respondChanged(store.updateNote(userId, match[1], data), userId);
        if (method === 'DELETE') return respondChanged(store.deleteNote(userId, match[1], data.version), userId);
      }
      if (pathname === '/api/courses' && method === 'GET') return respond(store.listCourses(userId));
      if (pathname === '/api/courses' && method === 'POST') return respond(store.createCourse(userId, data), 201);
      if (pathname === '/api/concepts' && method === 'GET') return respond(store.listConcepts(userId));
      if (pathname === '/api/concepts' && method === 'POST') return respond(store.createConcept(userId, data), 201);
      if ((match = pathname.match(/^\/api\/concepts\/([^/]+)$/))) {
        if (method === 'GET') return respond(store.getConcept(userId, match[1]));
        if (method === 'PUT') return respond(store.updateConcept(userId, match[1], data));
      }
      if (pathname === '/api/relations' && method === 'GET') return respond(store.listRelations(userId));
      if (pathname === '/api/relations' && method === 'POST') return respond(store.createRelation(userId, data), 201);
      if ((match = pathname.match(/^\/api\/relations\/([^/]+)$/))) {
        if (method === 'PUT') return respond(store.updateRelation(userId, match[1], data));
        if (method === 'DELETE') return respond(store.deleteRelation(userId, match[1]));
      }
      if (pathname === '/api/paths' && method === 'GET') return respond(store.listPaths(userId));
      if (pathname === '/api/paths' && method === 'POST') return respond(store.createPath(userId, data), 201);
      if ((match = pathname.match(/^\/api\/paths\/([^/]+)$/))) {
        if (method === 'PUT') return respond(store.updatePath(userId, match[1], data));
        if (method === 'DELETE') return respond(store.deletePath(userId, match[1]));
      }
      if (pathname === '/api/import' && method === 'POST') {
        security.rate(req, 'import', 12);
        return respondChanged(await importSource(store, userId, data), userId, 201);
      }
      if (pathname === '/api/sources' && method === 'GET') return respond(store.listSources(userId));
      if ((match = pathname.match(/^\/api\/sources\/([^/]+)\/download$/)) && method === 'GET') {
        const source = store.sourceRow(userId, match[1]);
        if (!/^[a-f0-9-]{36}\.(txt|md|pdf|png|jpg|webp|gif)$/.test(source.stored_name)) throw new AppError(500, '来源存储记录无效', 'SOURCE_STORAGE_INVALID');
        await streamFile(res, join(store.uploadDir, source.stored_name), { name: source.name, mime: source.mime });
        return;
      }
      if ((match = pathname.match(/^\/api\/sources\/([^/]+)$/)) && method === 'GET') return respond(store.getSource(userId, match[1]));
      if (pathname === '/api/search' && method === 'GET') {
        const query = text(url.searchParams.get('q'), '搜索', { max: 300 }).toLowerCase();
        return respond({ notes: store.listNotes(userId, { q: query }), concepts: store.listConcepts(userId).filter(concept => !query || [concept.name, concept.description, ...concept.aliases].some(value => value.toLowerCase().includes(query))) });
      }
      if (pathname === '/api/export' && method === 'GET') {
        if (url.searchParams.get('format') === 'zip') {
          const { streamKnowledgeExport } = await import('./archive.mjs');
          await streamKnowledgeExport(store, userId, { demo: options.demo }, res);
          return;
        }
        res.setHeader('Content-Disposition', filenameHeader('lajiao-library-' + new Date().toISOString().slice(0, 10) + '.json'));
        return respond(store.export(userId, { demo: options.demo }));
      }
      if (pathname === '/api/ai/organize' && method === 'POST') {
        security.rate(req, 'ai', 20);
        return respond(await ai.organize(userId, data));
      }
      if (pathname === '/api/ai/ask' && method === 'POST') {
        security.rate(req, 'ai', 20);
        return respond(await ai.ask(userId, data));
      }
      throw new AppError(404, '接口不存在', 'NOT_FOUND');
    } catch (error) {
      req.resume();
      if (res.headersSent) { if (!res.writableEnded) res.destroy(); return; }
      const status = error instanceof AppError ? error.status : 500;
      if (status >= 500 && !(error instanceof AppError)) console.error('[lajiao] request failed:', error.name, error.message);
      sendJson(res, status, { error: error instanceof AppError ? error.message : '服务器暂时无法完成请求', code: error.code || 'INTERNAL_ERROR', ...(error instanceof AppError ? error.extra : {}) });
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;
  if (supplied.autoIndex !== false) server.once('listening', () => indexer.start());
  let closing;
  return {
    server, store, security, ai, policy, rag, indexer, options,
    close() {
      if (closing) return closing;
      const httpStopped = server.listening ? new Promise((complete, reject) => {
        server.close(error => error ? reject(error) : complete());
        server.closeIdleConnections();
      }) : Promise.resolve();
      ai.close();
      const indexerStopped = indexer.close();
      const ragStopped = rag.close();
      closing = Promise.all([httpStopped, indexerStopped, ragStopped]).then(() => { store.close(); });
      return closing;
    },
  };
}
