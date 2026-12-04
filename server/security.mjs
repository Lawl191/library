import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError, id, now, text } from './util.mjs';

const scryptAsync = promisify(scrypt);
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const cookieName = 'lajiao_sid';
const digest = value => createHash('sha256').update(value).digest('hex');

export function equalSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

export async function hashPassword(password) {
  text(password, '密码', { min: 12, max: 256, trim: false });
  if (/^\s+$/.test(password)) throw new AppError(400, '密码不能只包含空格', 'WEAK_PASSWORD');
  const salt = randomBytes(32).toString('hex');
  const key = await scryptAsync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', '32768', '8', '1', salt, key.toString('hex')].join('$');
}

async function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || password.length > 256 || !encoded) return false;
  const [kind, n, r, p, salt, expected] = encoded.split('$');
  if (kind !== 'scrypt' || !salt || !expected) return false;
  const key = await scryptAsync(password, salt, 64, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  const expectedBuffer = Buffer.from(expected, 'hex');
  return expectedBuffer.length === key.length && timingSafeEqual(key, expectedBuffer);
}

export class Security {
  constructor(store, options) {
    this.store = store;
    this.options = options;
    this.rates = new Map();
    this.publicOrigin = options.publicOrigin ? new URL(options.publicOrigin).origin : null;
    this.store.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  }

  rate(req, category, limit, windowMs = 60_000) {
    const key = category + ':' + (req.socket.remoteAddress || 'unknown');
    const currentTime = Date.now();
    let bucket = this.rates.get(key);
    if (!bucket || bucket.reset < currentTime) bucket = { count: 0, reset: currentTime + windowMs };
    bucket.count++;
    this.rates.set(key, bucket);
    if (this.rates.size > 10000) {
      for (const [storedKey, value] of this.rates) if (value.reset < currentTime) this.rates.delete(storedKey);
      if (this.rates.size > 10000) this.rates.delete(this.rates.keys().next().value);
    }
    if (bucket.count > limit) throw new AppError(429, '请求过于频繁，请稍后重试', 'RATE_LIMITED');
  }

  checkOrigin(req) {
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new AppError(403, '不允许跨站请求', 'ORIGIN_FORBIDDEN');
    const origin = req.headers.origin;
    if (!origin) return;
    const expected = this.publicOrigin || ((req.socket.encrypted ? 'https://' : 'http://') + req.headers.host);
    if (!this.publicOrigin && this.options.demo) {
      try {
        const candidate = new URL(origin);
        if (['http:', 'https:'].includes(candidate.protocol) && candidate.origin === origin && candidate.host === req.headers.host) return;
      } catch {}
    }
    if (origin !== expected) throw new AppError(403, '请求来源不受信任', 'ORIGIN_FORBIDDEN');
  }

  session(req) {
    const cookies = (req.headers.cookie || '').split(';').map(value => value.trim());
    const token = cookies.find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const session = this.store.db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?').get(digest(token), Date.now());
    return session || null;
  }

  newSession(req, res, userId = null) {
    this.rate(req, 'new-session', 40, 15 * 60_000);
    this.store.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    if (this.store.db.prepare('SELECT count(*) AS count FROM sessions').get().count >= 10000) throw new AppError(429, '会话数量已达到上限，请稍后重试', 'SESSION_LIMIT');
    const old = this.session(req);
    if (old) this.store.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(old.token_hash);
    const token = randomBytes(32).toString('hex');
    const csrf = randomBytes(32).toString('hex');
    const lifetime = (!userId || this.options.demo) ? 30 * 60_000 : SESSION_MS;
    this.store.db.prepare('INSERT INTO sessions (token_hash,user_id,csrf,expires_at) VALUES (?,?,?,?)').run(digest(token), userId, csrf, Date.now() + lifetime);
    res.setHeader('Set-Cookie', cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + (lifetime / 1000) + (this.options.secureCookie ? '; Secure' : ''));
    return { token_hash: digest(token), user_id: userId, csrf, expires_at: Date.now() + lifetime };
  }

  status(req, res, aiConfigured) {
    let session = this.session(req);
    const owner = this.store.owner();
    if (this.options.demo && owner) {
      if (!session || session.user_id !== owner.id) session = this.newSession(req, res, owner.id);
    } else if (!session) session = this.newSession(req, res);
    const user = session.user_id ? this.store.user(session.user_id) : null;
    return { authenticated: !!user, needsSetup: !owner, demo: this.options.demo, csrfToken: session.csrf, user: user ? { id: user.id, name: user.name } : null, aiConfigured };
  }

  authenticate(req) {
    const authorization = req.headers.authorization;
    if (authorization) {
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!this.options.apiToken || !equalSecret(token, this.options.apiToken)) throw new AppError(401, '服务凭据无效', 'UNAUTHORIZED');
      const user = this.store.owner();
      if (!user) throw new AppError(401, '学习库尚未初始化', 'UNAUTHORIZED');
      return { user, bearer: true, session: null };
    }
    const session = this.session(req);
    const user = session?.user_id ? this.store.user(session.user_id) : null;
    if (!user) throw new AppError(401, '请先登录', 'UNAUTHORIZED');
    return { user, bearer: false, session };
  }

  csrf(req, auth = null) {
    if (auth?.bearer) return;
    const session = auth?.session || this.session(req);
    const supplied = req.headers['x-csrf-token'];
    if (!session || !equalSecret(supplied, session.csrf)) throw new AppError(403, '请求验证已过期，请刷新页面后重试', 'CSRF_INVALID');
  }

  async setup(req, res, body, aiConfigured) {
    this.rate(req, 'auth', 10, 15 * 60_000);
    this.csrf(req);
    if (this.store.owner()) throw new AppError(409, '学习库已经初始化', 'ALREADY_INITIALIZED');
    if (!this.options.setupToken) throw new AppError(403, '服务器尚未配置初始化凭据，请由部署者设置LAJIAO_SETUP_TOKEN', 'SETUP_DISABLED');
    if (!equalSecret(body.setupToken, this.options.setupToken)) throw new AppError(403, '初始化凭据无效', 'SETUP_TOKEN_INVALID');
    const name = text(body.name, '名称', { min: 1, max: 80 });
    const passwordHash = await hashPassword(body.password);
    let user;
    this.store.transaction(() => {
      if (this.store.owner()) throw new AppError(409, '学习库已经初始化', 'ALREADY_INITIALIZED');
      user = { id: id(), name, password_hash: passwordHash, is_demo: 0, created_at: now() };
      this.store.db.prepare('INSERT INTO users (id,name,password_hash,is_demo,created_at) VALUES (?,?,?,?,?)').run(user.id, user.name, user.password_hash, 0, user.created_at);
    });
    const session = this.newSession(req, res, user.id);
    return { authenticated: true, needsSetup: false, demo: false, csrfToken: session.csrf, user: { id: user.id, name: user.name }, aiConfigured };
  }

  async login(req, res, body, aiConfigured) {
    this.rate(req, 'auth', 10, 15 * 60_000);
    this.csrf(req);
    const user = this.store.owner();
    if (!user) throw new AppError(409, '请先初始化学习库', 'SETUP_REQUIRED');
    if (!await verifyPassword(body.password, user.password_hash)) throw new AppError(401, '密码不正确', 'LOGIN_FAILED');
    const session = this.newSession(req, res, user.id);
    return { authenticated: true, needsSetup: false, demo: this.options.demo, csrfToken: session.csrf, user: { id: user.id, name: user.name }, aiConfigured };
  }

  logout(req, res, auth) {
    this.csrf(req, auth);
    const session = this.newSession(req, res);
    return { ok: true, csrfToken: session.csrf };
  }
}
