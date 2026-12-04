#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

function secretQuestion(prompt) {
  return new Promise((resolve, reject) => {
    if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') return reject(new Error('初始化密码需要交互终端；自动化请使用 --stdin-json。'));
    stdout.write(prompt);
    const previousRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    let value = '';
    const finish = (error) => {
      stdin.off('data', onData);
      stdin.setRawMode(previousRaw);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === '\u0003' || character === '\u0004') return finish(new Error('已取消初始化。'));
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u007f' || character === '\b') value = Array.from(value).slice(0, -1).join('');
        else if (character >= ' ') value += character;
      }
    };
    stdin.on('data', onData);
  });
}

async function readCredentials() {
  if (process.argv.includes('--stdin-json')) {
    let data = '';
    for await (const chunk of stdin) {
      data += chunk;
      if (data.length > 8192) throw new Error('初始化输入过长。');
    }
    try { return JSON.parse(data); }
    catch { throw new Error('初始化 JSON 无效；输入内容不会回显。'); }
  }
  if (!stdin.isTTY) throw new Error('请使用 docker compose exec 的交互终端，或使用 --stdin-json。');
  const rl = createInterface({ input: stdin, output: stdout });
  const name = (await rl.question('学习库显示名称：')).trim();
  rl.close();
  const password = await secretQuestion('登录密码（至少 12 字符，输入不显示）：');
  const again = await secretQuestion('再次输入密码：');
  if (password !== again) throw new Error('两次密码不一致；尚未创建账号。');
  return { name, password };
}

async function main() {
  const port = Number(process.env.PORT || 3197);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 无效。');
  const base = `http://127.0.0.1:${port}`;
  const statusResponse = await fetch(`${base}/api/auth/status`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!statusResponse.ok) throw new Error('服务尚未就绪，无法读取初始化状态。');
  const status = await statusResponse.json();
  if (status.demo) throw new Error('当前是演示实例，不能用于正式初始化。');
  if (!status.needsSetup) {
    stdout.write('已有正式账号；未重置密码或覆盖数据。\n');
    return;
  }
  const setupToken = process.env.LAJIAO_SETUP_TOKEN;
  if (!setupToken) throw new Error('LAJIAO_SETUP_TOKEN 未设置；请由服务器管理员配置一次性初始化令牌。');
  const { name, password } = await readCredentials();
  if (typeof name !== 'string' || name.trim().length < 1 || name.length > 80) throw new Error('显示名称须为 1–80 字符。');
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw new Error('密码须为 12–256 字符。');
  const cookie = statusResponse.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ');
  const response = await fetch(`${base}/api/setup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': status.csrfToken || '',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ setupToken, name: name.trim(), password }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    // Do not print a potentially reflected credential or full request/response.
    throw new Error(`初始化未完成（HTTP ${response.status}）；请检查服务日志与密码要求。`);
  }
  stdout.write('正式账号已创建。密码未写入配置文件，服务仅保存密码哈希。\n');
}

main().catch((error) => {
  console.error(error.message === 'fetch failed' ? '无法连接本机服务，请先确认服务正在运行。' : error.message);
  process.exitCode = 1;
});
