// Parola pentru schimbări: oricine poate vedea aplicația, dar orice comandă sau setare cere parola.
// Opțional (Setări → Acces), aplicația e privată: fără parolă nu se vede nimic.
// Parola stă doar ca hash scrypt în setări; autentificarea e un cookie semnat (HMAC), valabil 30 de zile.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DAYS = 30;
const b64u = b => Buffer.from(b).toString('base64url');

export function hashPassword(pw, salt = crypto.randomBytes(16)) {
  const h = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString('hex')}:${h.toString('hex')}`;
}

export function checkPassword(pw, stored) {
  const [kind, salt, hash] = String(stored ?? '').split(':');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const h = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(hash, 'hex');
  return want.length === h.length && crypto.timingSafeEqual(h, want);
}

export class Auth {
  constructor({ q, dir, now = Date.now }) {
    this.q = q;
    this.now = now;
    // cheia de semnare stă lângă bază, în afara Dropbox
    const file = path.join(dir, 'auth.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    this.key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    this.fails = new Map();  // ip → [momentele încercărilor greșite]
  }

  setting(k) { return this.q.settings.all().find(r => r.key === k)?.value || null; }
  stored() { return this.setting('pw_hash'); }
  user() { return this.setting('pw_user') ?? 'admin'; }
  get enabled() { return !!this.stored(); }

  // Semnătura include o amprentă a parolei: schimbarea parolei scoate pe toată lumea.
  #sign(exp) {
    const fp = crypto.createHash('sha256').update(`${this.user()}:${this.stored() ?? ''}`).digest('hex').slice(0, 16);
    return b64u(crypto.createHmac('sha256', this.key).update(`${exp}.${fp}`).digest());
  }
  token() { const exp = this.now() + DAYS * 86400e3; return `${exp}.${this.#sign(exp)}`; }
  valid(token) {
    const [exp, sig] = String(token ?? '').split('.');
    if (!exp || !sig || !(Number(exp) > this.now())) return false;
    const want = Buffer.from(this.#sign(Number(exp))), got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  // Cel mult 5 încercări greșite pe minut de la aceeași adresă.
  limited(ip) {
    const t = this.now(), list = (this.fails.get(ip) ?? []).filter(x => t - x < 60e3);
    this.fails.set(ip, list);
    return list.length >= 5;
  }
  login(user, pw, ip) {
    if (this.limited(ip)) throw Object.assign(new Error('prea multe încercări; mai așteaptă un minut'), { code: 429 });
    // utilizatorul și parola se verifică împreună, fără să spunem care e greșit
    const a = Buffer.from(String(user ?? '').trim().toLowerCase()), b = Buffer.from(this.user().toLowerCase());
    const userOk = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!checkPassword(pw, this.stored()) || !userOk) {
      this.fails.get(ip).push(this.now());
      throw Object.assign(new Error('utilizator sau parolă greșită'), { code: 401 });
    }
    this.fails.delete(ip);
    return this.token();
  }

  cookie(req) { return /(?:^|;\s*)ev_auth=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? null; }
  isAuthed(req) { return !this.enabled || this.valid(this.cookie(req)); }
  setCookie(req, token) {
    const https = req.headers['x-forwarded-proto'] === 'https' || /"https"/.test(req.headers['cf-visitor'] ?? '');
    return `ev_auth=${token ?? ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? DAYS * 86400 : 0}${https ? '; Secure' : ''}`;
  }
}
