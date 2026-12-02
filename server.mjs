// EV Charger: colector Modbus + aplicație web, într-un singur proces, fără dependențe.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ModbusClient, readStation } from './src/modbus.mjs';
import { openDb, queries } from './src/db.mjs';
import { Collector } from './src/collector.mjs';
import { Push } from './src/push.mjs';
import { Automation } from './src/auto.mjs';
import { Upkeep } from './src/upkeep.mjs';
import { Auth } from './src/auth.mjs';
import { errorText, pick } from './src/i18n.mjs';
import { ErrorLog } from './src/errlog.mjs';
import { DATA_DIR, LOG_DIR } from './src/paths.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cfg = {
  host: process.env.EVCS_HOST,
  port: Number(process.env.PORT ?? 8380),
  interval: Number(process.env.POLL_MS ?? 5000),
  dataDir: DATA_DIR,
};
if (!cfg.host) {
  console.error('EVCS_HOST is not set: the IP address of your Victron EV Charging Station, e.g.\n  EVCS_HOST=192.168.1.50 node server.mjs\n(EVCS_HOST lipsește: adresa IP a stației, de ex. EVCS_HOST=192.168.1.50 node server.mjs)');
  process.exit(1);
}

// jurnalul de erori, primul: prinde tot ce urmează
const errlog = new ErrorLog(LOG_DIR);
errlog.hookConsole();
errlog.hookProcess();
const db = openDb(path.join(cfg.dataDir, 'ev.db'));
const PHOTOS = path.join(cfg.dataDir, 'photos');
fs.mkdirSync(PHOTOS, { recursive: true });
const q = queries(db);
const modbus = new ModbusClient({ host: cfg.host, port: Number(process.env.EVCS_PORT ?? 502) });
const collector = new Collector({ q, read: () => readStation(modbus), interval: cfg.interval });
const push = new Push({ q, dir: cfg.dataDir });
const auth = new Auth({ q, dir: cfg.dataDir });
const auto = new Automation({ q, collector, push, write: (addr, v) => modbus.writeSingle(addr, v) });
// copiile zilnice ale bazei, lângă date (BACKUP_DIR= gol le oprește); logurile ținute mici (LOG_DIR= gol oprește)
const upkeep = new Upkeep({ db, q, push, backupDir: process.env.BACKUP_DIR ?? path.join(cfg.dataDir, 'backup'),
  logDir: LOG_DIR });

// ——— starea live, cu sesiunea curentă calculată ———
function livePayload() {
  const l = collector.live;
  const session = l.sessionId ? q.session.get(l.sessionId) : null;
  return {
    online: l.online, stale: !!l.stale, error: l.error, at: l.at, okAt: l.okAt ?? null, reading: l.reading, station: cfg.host,
    link: collector.link(),
    session, price: q.currentPrice.get('el', Date.now())?.price ?? null,
    fuelPrice: q.currentPrice.get('fuel', Date.now())?.price ?? null,
    // puterea maximă merge cu fiecare actualizare: toate ecranele deschise văd valoarea nouă, nu una veche
    max_kw: auto.maxKw(),
  };
}

const clients = new Set();
collector.on('live', () => {
  if (!clients.size) return;
  const msg = `data: ${JSON.stringify(livePayload())}\n\n`;
  for (const res of clients) res.write(msg);
});

// ——— HTTP ———
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };

function send(res, code, body) {
  if (body?.error) body = { ...body, error: errorText(body.error, res.lang) };  // erorile în limba aplicației
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > 1e5) throw new Error('prea mare'); }
  return s ? JSON.parse(s) : {};
}

const str = (v, max = 200) => (v == null || v === '' ? null : String(v).trim().slice(0, max));
const dateMs = v => { const t = typeof v === 'number' ? v : Date.parse(v); if (!Number.isFinite(t)) throw new Error('dată invalidă'); return t; };
const price = v => { const n = Number(v); if (!(n >= 0 && n < 100)) throw new Error('preț invalid'); return n; };
const CURRENCIES = ['MDL', 'EUR', 'USD', 'RON'];
const settings = () => {
  const o = Object.fromEntries(q.settings.all().map(r => [r.key, r.value]));
  return { fuel_l100: Number(o.fuel_l100 ?? 10), auto_start: o.auto_start !== '0', private: o.private === '1',
    app_name: o.app_name || '', logo: o.logo || null,
    perks: o.perks ? JSON.parse(o.perks) : null, max_kw: Number(o.max_kw) > 0 ? Number(o.max_kw) : null,
    currency: CURRENCIES.includes(o.currency) ? o.currency : 'EUR' };
};
const optNum = (v, min, max, what) => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!(n >= min && n <= max)) throw new Error(`${what} invalid`);
  return n;
};
function carFields(b) {
  const name = str(b.name, 60); if (!name) throw new Error('numele lipsește');
  const year = optNum(b.year, 1990, 2100, 'anul');
  return [name, year && Math.round(year), optNum(b.consumption, 5, 60, 'consumul')];
}

async function readImage(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 10e6) throw new Error('imaginea e prea mare (max 10 MB)'); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  const ext = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
    : buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? 'jpg' : null;
  if (!ext) throw new Error('doar PNG sau JPG');
  return { buf, ext };
}
async function saveLogo(req) {
  const { buf, ext } = await readImage(req);
  const name = `logo-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(PHOTOS, name), buf);
  const cur = settings().logo;
  if (cur) fs.rmSync(path.join(PHOTOS, cur), { force: true });
  q.setSetting.run('logo', name);
  return settings();
}

// Poza mașinii: corpul cererii e chiar fișierul (PNG sau JPEG, max 10 MB).
async function savePhoto(req, id) {
  const car = q.car.get(id); if (!car) return null;
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 10e6) throw new Error('poza e prea mare (max 10 MB)'); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  const ext = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
    : buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? 'jpg' : null;
  if (!ext) throw new Error('doar PNG sau JPG');
  const name = `car-${id}-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(PHOTOS, name), buf);
  if (car.photo) fs.rmSync(path.join(PHOTOS, car.photo), { force: true });
  q.setCarPhoto.run(name, id);
  return { photo: name };
}

const routes = [
  ['GET', /^\/api\/live$/, () => livePayload()],
  ['GET', /^\/api\/sessions$/, (_, u) => q.sessions.all(Math.min(Number(u.searchParams.get('limit') ?? 2000), 10000))],
  ['GET', /^\/api\/sessions\/(\d+)$/, ([id]) => {
    const s = q.session.get(id);
    return s ? { ...s, samples: q.samples.all(id) } : null;
  }],
  ['PATCH', /^\/api\/sessions\/(\d+)$/, async ([id], _, b, req, res) => {
    if ('car_id' in b) q.setSessionCar.run(b.car_id ? Number(b.car_id) : null, id);
    if ('note' in b) q.setSessionNote.run(str(b.note, 500), id);
    const applied = b.car_id ? await auto.applyCarDefaults(Number(id)) : null;
    if (applied?.length) await collector.poll();
    return { ...q.session.get(id), applied: (applied ?? []).map(d => pick(d, res.lang)) };
  }],
  // ținta: oprire automată la atâția kWh (din km sau lei, calculați în aplicație)
  ['POST', /^\/api\/sessions\/(\d+)\/target$/, ([id], _, b) => {
    const s = q.session.get(id); if (!s) return null;
    if (b.kwh == null) q.setTarget.run(null, null, 0, id);
    else {
      const k = Number(b.kwh);
      if (!(k > 0 && k < 200)) throw new Error('ținta trebuie să fie între 0 și 200 kWh');
      q.setTarget.run(Math.round(k * 100) / 100, str(b.note, 40), b.batt ? 1 : 0, id);
    }
    return q.session.get(id);
  }],
  // pornire programată; dacă încarcă acum, oprim până la ora aleasă
  ['POST', /^\/api\/sessions\/(\d+)\/schedule$/, async ([id], _, b) => {
    const s = q.session.get(id); if (!s) return null;
    if (b.at == null) { q.setStartAt.run(null, id); return q.session.get(id); }
    const at = dateMs(b.at);
    if (at < Date.now() || at > Date.now() + 36 * 3600e3) throw new Error('ora trebuie să fie în următoarele 36 de ore');
    await auto.schedule(Number(id), at);
    await collector.poll();
    return q.session.get(id);
  }],
  ['GET', /^\/api\/cars$/, () => q.cars.all()],
  ['POST', /^\/api\/cars$/, (_, __, b) =>
    ({ id: Number(q.insertCar.run(...carFields(b), Date.now()).lastInsertRowid) })],
  ['PATCH', /^\/api\/cars\/(\d+)$/, ([id], _, b) => {
    // verificăm tot înainte să scriem ceva
    const fields = carFields(b);
    let defs = null;
    if ('def_start' in b) {
      const start = str(b.def_start, 5);
      if (start && !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) throw new Error('ora de pornire invalidă');
      const km = optNum(b.def_km, 10, 1500, 'ținta în km'), cur = optNum(b.def_current, 6, 32, 'curentul');
      defs = [km && Math.round(km), optNum(b.def_kwh, 1, 150, 'ținta în kWh'), start, cur && Math.round(cur)];
    }
    const selfW = 'self_w' in b ? optNum(b.self_w, 0, 3000, 'pierderile la încărcare') : undefined;
    q.updateCar.run(...fields, b.archived ? 1 : 0, id);
    if (selfW !== undefined) q.setCarSelf.run(selfW ? Math.round(selfW) : null, id);
    if (defs) q.setCarDefaults.run(...defs, id);
    return { ok: true };
  }],
  // logoul propriu (PNG/JPG); fără el, aplicația arată simbolul RT
  ['DELETE', /^\/api\/logo$/, () => {
    const cur = settings().logo;
    if (cur) fs.rmSync(path.join(PHOTOS, cur), { force: true });
    q.setSetting.run('logo', '');
    return settings();
  }],
  ['DELETE', /^\/api\/cars\/(\d+)\/photo$/, ([id]) => {
    const car = q.car.get(id); if (!car) return null;
    if (car.photo) fs.rmSync(path.join(PHOTOS, car.photo), { force: true });
    q.setCarPhoto.run(null, id);
    return { ok: true };
  }],
  ['GET', /^\/api\/settings$/, () => settings()],
  // control: pornește/oprește (5010) și curentul de încărcare (5016); doar în mod manual
  ['POST', /^\/api\/control$/, async (_, __, b) => {
    const r = collector.live.reading;
    if (!collector.live.online || !r) throw new Error('stația nu răspunde');
    if (r.mode !== 0) throw new Error('stația nu e în mod manual; comenzile merg doar în manual');
    if (b.action === 'start' || b.action === 'stop') {
      if (b.action === 'start' && r.status === 0) throw new Error('nicio mașină conectată');
      await modbus.writeSingle(5010, b.action === 'start' ? 1 : 0);
      console.log(new Date().toISOString(), 'control:', b.action);
    } else if ('max_kw' in b) {
      // puterea maximă: se ține minte pentru toate sesiunile; curentul îl calculează automatizarea după faze
      const kw = Number(b.max_kw);
      if (!(kw >= 1.5 && kw <= 22)) throw new Error('puterea trebuie să fie între 1,5 și 22 kW');
      q.setSetting.run('max_kw', String(Math.round(kw * 10) / 10));
      const s = collector.live.sessionId ? q.session.get(collector.live.sessionId) : null;
      if (s) await auto.applyLimit(s, r);
      console.log(new Date().toISOString(), 'control: putere maximă', kw, 'kW');
    } else if ('current' in b) {
      const a = Number(b.current);
      const max = r.maxCurrent || 32;
      if (!Number.isInteger(a) || a < 6 || a > max) throw new Error(`curentul trebuie să fie între 6 și ${max} A`);
      await modbus.writeSingle(5016, a);
      console.log(new Date().toISOString(), 'control: curent', a, 'A');
    } else throw new Error('comandă necunoscută');
    await collector.poll();  // starea nouă, imediat, la toți cei conectați
    return livePayload();
  }],
  ['PATCH', /^\/api\/settings$/, (_, __, b) => {
    if ('fuel_l100' in b) q.setSetting.run('fuel_l100', String(optNum(b.fuel_l100, 1, 40, 'consumul pe benzină') ?? 10));
    if ('auto_start' in b) q.setSetting.run('auto_start', b.auto_start ? '1' : '0');
    if ('private' in b) {
      if (b.private && !auth.enabled) throw new Error('pune întâi o parolă: node set-password.mjs');
      q.setSetting.run('private', b.private ? '1' : '0');
    }
    if ('currency' in b) { if (!CURRENCIES.includes(b.currency)) throw new Error('valută necunoscută'); q.setSetting.run('currency', b.currency); }
    if ('app_name' in b) q.setSetting.run('app_name', str(b.app_name, 40) ?? '');
    // comparațiile pentru banii economisiți: [{ name: „un air fryer Xiaomi”, price, kind: 'item' | 'sub' }]
    if (b.perks === null) q.setSetting.run('perks', '');  // înapoi la lista inițială
    else if ('perks' in b) {
      if (!Array.isArray(b.perks) || b.perks.length > 40) throw new Error('lista de comparații e invalidă');
      const perks = b.perks.map(p => {
        const name = str(p?.name, 60); if (!name) throw new Error('o comparație n-are nume');
        const price = optNum(p.price, 1, 1e6, `prețul pentru „${name}”`); if (price == null) throw new Error(`prețul lipsește la „${name}”`);
        return { name, price, kind: p.kind === 'sub' ? 'sub' : 'item' };
      });
      q.setSetting.run('perks', JSON.stringify(perks));
    }
    return settings();
  }],
  ['GET', /^\/api\/push\/key$/, () => ({ key: push.vapid.publicKey })],
  ['POST', /^\/api\/push\/subscribe$/, (_, __, b) => { push.subscribe(b); return { ok: true }; }],
  ['POST', /^\/api\/push\/unsubscribe$/, (_, __, b) => { push.unsubscribe(String(b.endpoint ?? '')); return { ok: true }; }],
  ['POST', /^\/api\/push\/test$/, async () => { await push.notify('test', { ro: 'Notificările merg', en: 'Notifications work' }, { ro: 'Așa arată un mesaj de la Stația EV.', en: 'This is what a message from the EV station looks like.' }); return { ok: true }; }],
  ['GET', /^\/api\/events$/, () => q.events.all(50)],
  // jurnalul de erori: doar pentru cine e autentificat
  ['GET', /^\/api\/errors$/, (_, __, ___, req) => {
    if (!auth.isAuthed(req)) throw Object.assign(new Error('cere parola'), { code: 401 });
    return { file: errlog.file, errors: errlog.recent.slice(0, 50) };
  }],
  ['GET', /^\/api\/tariffs$/, () => q.tariffs.all()],
  ['POST', /^\/api\/tariffs$/, (_, __, b) =>
    ({ id: Number(q.insertTariff.run(price(b.price), dateMs(b.valid_from), str(b.note), b.kind === 'fuel' ? 'fuel' : 'el').lastInsertRowid) })],
  ['PATCH', /^\/api\/tariffs\/(\d+)$/, ([id], _, b) => {
    q.updateTariff.run(price(b.price), dateMs(b.valid_from), str(b.note), id); return { ok: true };
  }],
  ['DELETE', /^\/api\/tariffs\/(\d+)$/, ([id]) => { q.deleteTariff.run(id); return { ok: true }; }],
];

// Export pentru Excel: ; ca separator și virgulă zecimală (setările românești), BOM pentru diacritice.
function exportCsv(u, res) {
  const from = u.searchParams.get('from') ? dateMs(u.searchParams.get('from')) : 0;
  const to = u.searchParams.get('to') ? dateMs(u.searchParams.get('to')) : Infinity;
  const rows = q.sessions.all(100000).filter(s => s.started_at >= from && s.started_at < to).reverse();
  const n = (v, d = 2) => v == null ? '' : v.toFixed(d).replace('.', ',');
  const d = t => { const x = new Date(t); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
  const cell = v => /[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const c = settings().currency;
  const lines = [['Început', 'Sfârșit', 'Mașina', 'kWh', `Tarif ${c}/kWh`, `Cost ${c}`, 'Km estimați', `Pe benzină ${c}`, `Economisit ${c}`, 'Timp încărcare min', 'Notă']];
  for (const s of rows) lines.push([d(s.started_at), s.ended_at ? d(s.ended_at) : '', s.car_name ?? '', n(s.kwh), n(s.price), n(s.cost),
    n(s.km, 0), n(s.fuel_cost), s.fuel_cost != null && s.cost != null ? n(s.fuel_cost - s.cost) : '', s.charge_seconds ? Math.round(s.charge_seconds / 60) : '', s.note ?? '']);
  const name = u.searchParams.get('name') ?? 'sesiuni';
  res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '')}.csv"`, 'cache-control': 'no-store' });
  res.end('\ufeff' + lines.map(l => l.map(cell).join(';')).join('\r\n'));
}

// Cu parolă și „privată” bifat în Setări, citirea cere și ea autentificare. Fără parolă nu poate fi privată.
const isPrivate = () => auth.enabled && q.settings.all().some(r => r.key === 'private' && r.value === '1');

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  res.lang = req.headers['x-lang'] === 'en' ? 'en' : 'ro';
  try {
    // parola: citirea e liberă (dacă aplicația nu e privată), orice schimbare (POST, PATCH, DELETE) cere autentificare
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const ip = (local && req.headers['cf-connecting-ip']) || req.socket.remoteAddress;  // prin tunel, adresa reală
    if (u.pathname === '/api/me') return send(res, 200, { protected: auth.enabled, authed: auth.isAuthed(req), private: isPrivate() });
    if (u.pathname === '/api/login' && req.method === 'POST') {
      try {
        const b = await body(req);
        const token = auth.login(b.user, b.password, ip);
        res.setHeader('set-cookie', auth.setCookie(req, token));
        return send(res, 200, { ok: true });
      } catch (e) { return send(res, e.code ?? 400, { error: e.message }); }
    }
    if (u.pathname === '/api/logout' && req.method === 'POST') {
      res.setHeader('set-cookie', auth.setCookie(req, null));
      return send(res, 200, { ok: true });
    }
    const open = ['/api/push/unsubscribe'];  // abonarea la notificări cere parola: altfel oricine ar afla când vine o mașină
    if (u.pathname.startsWith('/api/') && req.method !== 'GET' && !open.includes(u.pathname) && !auth.isAuthed(req)) {
      return send(res, 401, { error: 'cere parola', auth: 'required' });
    }
    // aplicația privată: fără autentificare nu se vede nimic (nici datele, nici pozele); doar pagina de intrare
    if (isPrivate() && !auth.isAuthed(req) && !open.includes(u.pathname) && /^\/(api|photos)\//.test(u.pathname)) {
      return send(res, 401, { error: 'cere parola', auth: 'required' });
    }
    if (u.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });  // fără buffer prin Cloudflare
      res.write(`retry: 3000\ndata: ${JSON.stringify(livePayload())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const photo = u.pathname.match(/^\/api\/cars\/(\d+)\/photo$/);
    if (photo && req.method === 'POST') {
      const out = await savePhoto(req, photo[1]);
      return out ? send(res, 200, out) : send(res, 404, { error: 'nu există' });
    }
    // exportul are tot istoricul: doar pentru cine e autentificat
    if (u.pathname === '/api/export.csv') return auth.isAuthed(req) ? exportCsv(u, res) : send(res, 401, { error: 'cere parola', auth: 'required' });
    if (u.pathname === '/api/logo' && req.method === 'POST') return send(res, 200, await saveLogo(req));
    const pf = u.pathname.match(/^\/photos\/((?:car-\d+|logo)-\d+\.(png|jpg))$/);
    if (pf) {
      const file = path.join(PHOTOS, pf[1]);
      if (!fs.existsSync(file)) return send(res, 404, { error: 'nu există' });
      res.writeHead(200, { 'content-type': MIME['.' + pf[2]], 'cache-control': 'max-age=31536000, immutable' });
      return fs.createReadStream(file).pipe(res);
    }
    for (const [method, re, fn] of routes) {
      const m = u.pathname.match(re);
      if (!m || req.method !== method) continue;
      const b = method === 'GET' || method === 'DELETE' ? {} : await body(req);
      const out = await fn(m.slice(1), u, b, req, res);
      return out == null ? send(res, 404, { error: 'nu există' }) : send(res, 200, out);
    }
    if (u.pathname.startsWith('/api/')) return send(res, 404, { error: 'nu există' });

    // fișiere statice; orice altă rută primește index.html
    const pub = path.join(HERE, 'public');
    let file = path.normalize(path.join(pub, decodeURIComponent(u.pathname)));
    if (!file.startsWith(pub) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(pub, 'index.html');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': file.endsWith('.woff2') ? 'max-age=31536000' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (e.code !== 401) errlog.add('cerere', `${req.method} ${u.pathname}: ${e.message}`);
    send(res, e.code === 401 ? 401 : 400, { error: e.message, ...(e.code === 401 ? { auth: 'required' } : {}) });
  }
});

collector.start();
upkeep.start();
server.listen(cfg.port, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`EV Charger on http://localhost:${cfg.port}  ${ips.map(ip => `http://${ip}:${cfg.port}`).join('  ')}`);
  console.log(`station ${cfg.host}, data in ${cfg.dataDir}`);
});

// Opțional, încă un port (de ex. HTTP_PORT=80, ca adresa să fie fără „:8380”).
const httpPort = Number(process.env.HTTP_PORT || 0);
if (httpPort && httpPort !== cfg.port) {
  const second = http.createServer(server.listeners('request')[0]);
  second.on('error', e => console.error(`portul ${httpPort} nu e disponibil (${e.code}); rămâne doar ${cfg.port}`));
  second.listen(httpPort, '0.0.0.0', () => console.log(`și pe portul ${httpPort}`));
}

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { collector.stop(); modbus.close(); db.close(); process.exit(0); });
