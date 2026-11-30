// Notificări Web Push, fără dependențe: VAPID (JWT ES256) + criptare aes128gcm (RFC 8291).
// Cheile VAPID se fac o singură dată și stau lângă bază, în afara Dropbox.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pick } from './i18n.mjs';

const b64u = buf => Buffer.from(buf).toString('base64url');
const unb64u = s => Buffer.from(s, 'base64url');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

export function loadVapid(dir) {
  const file = path.join(dir, 'vapid.json');
  if (!fs.existsSync(file)) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    fs.writeFileSync(file, JSON.stringify({ pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
  }
  const key = crypto.createPrivateKey(JSON.parse(fs.readFileSync(file, 'utf8')).pem);
  const jwk = crypto.createPublicKey(key).export({ format: 'jwk' });
  const publicKey = b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)]));
  return { key, publicKey };
}

function vapidHeader(vapid, endpoint) {
  const enc = o => b64u(JSON.stringify(o));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: 'mailto:ev-charger@localhost',
  })}`;
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key: vapid.key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${vapid.publicKey}`;
}

// RFC 8291: cheie efemeră ECDH + secretul „auth” al abonamentului → CEK și nonce, apoi AES-128-GCM.
export function encrypt(keys, plaintext, { salt = crypto.randomBytes(16), ecdh } = {}) {
  const uaPublic = unb64u(keys.p256dh);
  const auth = unb64u(keys.auth);
  if (!ecdh) { ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); }
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, body]);
}

export class Push {
  constructor({ q, dir }) {
    this.q = q;
    this.vapid = loadVapid(dir);
  }

  subscribe(sub) {
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('abonament invalid');
    this.q.addPushSub.run(sub.endpoint, JSON.stringify(sub), Date.now());
  }
  unsubscribe(endpoint) { this.q.delPushSub.run(endpoint); }

  // Salvează evenimentul (apare și în aplicație) și îl trimite la toate telefoanele abonate.
  // extra: { actions: [{action, title}], session } — butoanele din notificare (Android)
  // title și body pot fi texte simple sau { ro, en }; fiecare telefon primește limba lui.
  async notify(kind, title, body, url = '/#/acum', extra = {}) {
    this.q.addEvent.run(Date.now(), kind, pick(title, 'ro'), pick(body, 'ro') ?? null, pick(title, 'en'), pick(body, 'en') ?? null);
    console.log(new Date().toISOString(), 'notificare:', pick(title, 'ro'), pick(body, 'ro') ?? '');
    const tag = kind === 'remind' ? 'connect' : kind;  // amintirea înlocuiește întrebarea
    await Promise.all(this.q.pushSubs.all().map(async row => {
      const sub = JSON.parse(row.json);
      const lang = sub.lang === 'en' ? 'en' : 'ro';
      const payload = JSON.stringify({ title: pick(title, lang), body: pick(body, lang), url, tag, lang, ...extra });
      try {
        const r = await fetch(sub.endpoint, {
          method: 'POST',
          headers: {
            authorization: vapidHeader(this.vapid, sub.endpoint),
            'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream',
            ttl: '86400', urgency: 'high',
          },
          body: encrypt(sub.keys, payload),
          signal: AbortSignal.timeout(10_000),
        });
        if (r.status === 404 || r.status === 410) this.unsubscribe(sub.endpoint);  // telefonul a renunțat
        else if (!r.ok) console.error('push', r.status, (await r.text()).slice(0, 200));
      } catch (e) { console.error('push:', e.message); }
    }));
  }
}
