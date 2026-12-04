import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.NODE_ENV === 'production') throw new Error('开发演示命令不能用于生产环境，请使用npm start');
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
process.env.LAJIAO_DEMO = '1';
process.env.DATA_DIR = resolve(projectRoot, '.local-data/demo');
process.env.HOST ||= '0.0.0.0';
process.env.PORT ||= '3197';
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  const option = args[index];
  if (option === '--strictPort') continue; // Native HTTP already fails when the port is occupied.
  if (option === '--host' || option === '--port') {
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error(option + ' requires a value');
    process.env[option === '--host' ? 'HOST' : 'PORT'] = value;
  } else {
    throw new Error('Unknown development option: ' + option);
  }
}
process.env.LAJIAO_COOKIE_SECURE = '0';
await import('../server.mjs');
