import { resolve } from 'node:path';
import { createApp } from './server/app.mjs';

const major = Number(process.versions.node.split('.')[0]);
if (major !== 24) throw new Error('辣椒学习库需要Node.js 24，请使用随部署配置指定的运行时');

const production = process.env.NODE_ENV === 'production';
const demo = process.env.LAJIAO_DEMO === '1';
if (production && demo) throw new Error('生产模式禁止启用演示自动登录，请移除LAJIAO_DEMO并使用独立数据目录');

const app = createApp({
  dataDir: resolve(process.env.DATA_DIR || '.local-data/production'),
  demo, production,
  setupToken: process.env.LAJIAO_SETUP_TOKEN || '',
  apiToken: process.env.LAJIAO_API_TOKEN || '',
  aiBaseUrl: process.env.LAJIAO_AI_BASE_URL || '',
  aiModel: process.env.LAJIAO_AI_MODEL || '',
  aiApiKey: process.env.LAJIAO_AI_API_KEY || '',
  embeddingBaseUrl: process.env.LAJIAO_EMBEDDING_BASE_URL || '',
  embeddingModel: process.env.LAJIAO_EMBEDDING_MODEL || '',
  embeddingApiKey: process.env.LAJIAO_EMBEDDING_API_KEY || '',
  embeddingRevision: process.env.LAJIAO_EMBEDDING_REVISION || '',
  embeddingDimensions: process.env.LAJIAO_EMBEDDING_DIMENSIONS ? Number(process.env.LAJIAO_EMBEDDING_DIMENSIONS) : undefined,
  embeddingQueryPrefix: process.env.LAJIAO_EMBEDDING_QUERY_PREFIX || '',
  publicOrigin: process.env.LAJIAO_PUBLIC_ORIGIN || '',
  secureCookie: process.env.LAJIAO_COOKIE_SECURE === '1' || (production && process.env.LAJIAO_COOKIE_SECURE !== '0'),
});

const port = Number(process.env.PORT || 3197);
const host = process.env.HOST || '127.0.0.1';
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT必须是0至65535的整数');

app.server.on('error', async error => {
  console.error('[lajiao] 无法启动服务:', error.message);
  await app.close().catch(() => {});
  process.exitCode = 1;
});
app.server.listen(port, host, () => {
  const address = app.server.address();
  console.log('[lajiao] listening on http://' + host + ':' + address.port + (demo ? '（演示资料，自动登录）' : ''));
  if (!demo && !app.store.owner() && !process.env.LAJIAO_SETUP_TOKEN) console.log('[lajiao] 尚未初始化，远程初始化已关闭；请部署者设置LAJIAO_SETUP_TOKEN后重启。');
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => { app.server.closeAllConnections(); }, 10000);
  deadline.unref();
  try { await app.close(); } catch (error) { console.error('[lajiao] 关闭失败:', error.message); process.exitCode = 1; }
  clearTimeout(deadline);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
