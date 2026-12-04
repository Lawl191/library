import { randomUUID } from 'node:crypto';

export class AppError extends Error {
  constructor(status, message, code, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export const jsonParse = (value, fallback = null) => {
  try { return JSON.parse(value); } catch { return fallback; }
};

export function text(value, field, { max = 2000, min = 0, fallback = '', trim = true } = {}) {
  if (value === undefined || value === null) value = fallback;
  if (typeof value !== 'string') throw new AppError(400, field + '必须是文本', 'INVALID_INPUT');
  const output = trim ? value.trim() : value;
  if (output.length < min || output.length > max || output.includes('\0')) {
    throw new AppError(400, field + '长度应为' + min + '至' + max + '个字符，且不能包含空字符', 'INVALID_INPUT');
  }
  return output;
}

export function choice(value, field, choices, fallback) {
  const output = value ?? fallback;
  if (!choices.includes(output)) throw new AppError(400, field + '不在允许范围内', 'INVALID_INPUT');
  return output;
}

export function boolean(value, field, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new AppError(400, field + '必须是布尔值', 'INVALID_INPUT');
  return value;
}

export function stringArray(value, field, { max = 100, itemMax = 120 } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) throw new AppError(400, field + '必须是有限长度的列表', 'INVALID_INPUT');
  return [...new Set(value.map(v => text(v, field, { min: 1, max: itemMax })))];
}

export function questions(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100) throw new AppError(400, '问题列表最多100项', 'INVALID_INPUT');
  const used = new Set();
  return value.map(item => {
    if (typeof item === 'string') item = { text: item };
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AppError(400, '问题格式无效', 'INVALID_INPUT');
    const qid = item.id ? text(item.id, '问题ID', { min: 1, max: 100 }) : id();
    if (used.has(qid)) throw new AppError(400, '问题ID重复', 'INVALID_INPUT');
    used.add(qid);
    return { id: qid, text: text(item.text, '问题', { min: 1, max: 2000 }), resolved: boolean(item.resolved, '问题状态') };
  });
}

export function version(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new AppError(400, '请提供当前笔记版本', 'VERSION_REQUIRED');
  return value;
}

export function rejectScope(data) {
  if (!data || typeof data !== 'object') return;
  for (const key of ['scope', 'scopeId', 'scope_id', 'userId', 'user_id', 'ownerId', 'owner_id', '__proto__', 'constructor', 'prototype']) {
    if (Object.prototype.hasOwnProperty.call(data, key)) throw new AppError(403, '此接口仅允许访问当前个人学习库，不能指定其他身份或范围', 'SCOPE_FORBIDDEN');
  }
}

export const summary = content => content.replace(/[#*_>`~\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180);

export function readJson(req, limit = 1024 * 1024) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    req.resume();
    throw new AppError(415, '请使用application/json发送请求', 'JSON_REQUIRED');
  }
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw new AppError(413, '请求内容超过大小限制', 'PAYLOAD_TOO_LARGE');
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let done = false;
    req.on('data', chunk => {
      if (done) return;
      length += chunk.length;
      if (length > limit) {
        done = true;
        chunks.length = 0;
        reject(new AppError(413, '请求内容超过大小限制', 'PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object required');
        rejectScope(parsed);
        resolve(parsed);
      } catch (error) {
        reject(error instanceof AppError ? error : new AppError(400, 'JSON内容无效', 'INVALID_JSON'));
      }
    });
    req.on('error', () => { if (!done) { done = true; reject(new AppError(400, '读取请求失败', 'REQUEST_ERROR')); } });
    req.on('aborted', () => { if (!done) { done = true; reject(new AppError(400, '请求已中断', 'REQUEST_ABORTED')); } });
  });
}

export function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}

export function filenameHeader(name) {
  return 'attachment; filename="download"; filename*=UTF-8\'\'' + encodeURIComponent(name).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16));
}
