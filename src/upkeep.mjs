// Întreținere: copiile bazei, logurile ținute mici, anunțul când aplicația n-a înregistrat o vreme, decontul lunar.
// Verifică o dată pe minut; totul ține minte în `settings`, ca să nu se repete după o repornire.
import fs from 'node:fs';
import path from 'node:path';
import { bi } from './i18n.mjs';

const KEEP_DAYS = 7;             // ultimele copii zilnice
const KEEP_MONTHS = 12;          // plus prima copie din fiecare lună, pe atâtea luni
const LOG_MAX = 2 * 1024 * 1024; // un log mai mare de atât e tăiat…
const LOG_KEEP = 512 * 1024;     // …la ultimele 512 KB
const BACKUP_RE = /^ev-\d{4}-\d\d-\d\d\.db$/;

// Ce copii rămân: ultimele 7 zile și prima copie din fiecare din ultimele 12 luni (numele se sortează după dată).
export function keepBackups(files) {
  const all = files.filter(f => BACKUP_RE.test(f)).sort();
  const keep = new Set(all.slice(-KEEP_DAYS));
  const firstOfMonth = new Map();
  for (const f of all) { const m = f.slice(3, 10); if (!firstOfMonth.has(m)) firstOfMonth.set(m, f); }
  for (const f of [...firstOfMonth.values()].slice(-KEEP_MONTHS)) keep.add(f);
  return keep;
}
const GAP_MS = 15 * 60_000;      // o pauză mai lungă de atât merită anunțată
const REPORT_HOUR = 9;           // decontul pleacă pe 1 ale lunii, de la ora 9

const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const hm = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const NF = { ro: 'ro-RO', en: 'en-GB' };
const num = (v, l, f = 2) => new Intl.NumberFormat(NF[l], { minimumFractionDigits: f, maximumFractionDigits: f }).format(v);
const MONTHS = {
  ro: ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};

export class Upkeep {
  constructor({ db, q, push, backupDir, logDir, now = Date.now }) {
    Object.assign(this, { db, q, push, backupDir, logDir, now });
  }

  setting(key) { return this.q.settings.all().find(r => r.key === key)?.value; }
  set(key, v) { this.q.setSetting.run(key, String(v)); }

  start() {
    this.checkGap();
    this.check();
    this.timer = setInterval(() => this.check(), 60_000);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); }

  check() {
    for (const [name, fn] of [['backup', () => this.backup()], ['loguri', () => this.trimLogs()], ['decont', () => this.report()]]) {
      try { fn(); } catch (e) { console.error(`întreținere (${name}):`, e.message); }
    }
    this.set('alive_at', this.now());
  }

  // La pornire: dacă ultima bătaie e veche, aplicația n-a mers (iMac oprit, repornit fără login, cădere).
  checkGap() {
    const last = Number(this.setting('alive_at'));
    const gap = last ? this.now() - last : 0;
    if (gap <= GAP_MS) return null;
    const min = Math.round(gap / 60_000);
    const dur = min >= 120 ? bi(`${Math.round(min / 60)} h`, `${Math.round(min / 60)} h`) : bi(`${min} min`, `${min} min`);
    const sameDay = dayKey(new Date(last)) === dayKey(new Date(this.now()));
    const from = sameDay ? hm(last) : `${new Date(last).getDate()}.${pad(new Date(last).getMonth() + 1)} ${hm(last)}`;
    this.push?.notify('gap', bi('Aplicația n-a înregistrat o vreme', 'The app stopped recording for a while'),
      bi(`Între ${from} și ${hm(this.now())} (${dur.ro}) nu a mers: iMac-ul oprit sau repornit fără login. O încărcare din pauza asta poate lipsi sau avea graficul gol.`,
        `Between ${from} and ${hm(this.now())} (${dur.en}) it was not running: the iMac was off or restarted without login. A charge during this gap may be missing or have an empty chart.`),
      '/#/sesiuni');
    return gap;
  }

  // O copie pe zi a bazei, scrisă întâi sub alt nume, ca Dropbox să nu sincronizeze o copie pe jumătate.
  backup() {
    if (!this.backupDir) return null;
    const file = path.join(this.backupDir, `ev-${dayKey(new Date(this.now()))}.db`);
    if (fs.existsSync(file)) return null;
    fs.mkdirSync(this.backupDir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.rmSync(tmp, { force: true });
    this.db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
    fs.renameSync(tmp, file);
    const files = fs.readdirSync(this.backupDir), keep = keepBackups(files);
    for (const f of files) if (BACKUP_RE.test(f) && !keep.has(f)) fs.rmSync(path.join(this.backupDir, f));
    console.log(new Date(this.now()).toISOString(), 'copia bazei:', file);
    return file;
  }

  // Logurile (aplicația, tunelul Cloudflare) cresc la nesfârșit: peste 2 MB păstrăm doar coada.
  // Le scriem pe loc: launchd le-a deschis în mod „append”, deci procesele continuă la noul capăt.
  trimLogs() {
    if (!this.logDir || this.now() - (this.trimmedAt ?? 0) < 3600_000) return [];
    this.trimmedAt = this.now();
    const done = [];
    for (const f of fs.existsSync(this.logDir) ? fs.readdirSync(this.logDir) : []) {
      if (!f.endsWith('.log')) continue;
      const file = path.join(this.logDir, f), size = fs.statSync(file).size;
      if (size <= LOG_MAX) continue;
      const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(LOG_KEEP);
      fs.readSync(fd, buf, 0, LOG_KEEP, size - LOG_KEEP);
      fs.closeSync(fd);
      const nl = buf.indexOf(10);  // de la un rând întreg
      fs.writeFileSync(file, buf.subarray(nl + 1));
      done.push(f);
    }
    if (done.length) console.log(new Date(this.now()).toISOString(), 'loguri tăiate:', done.join(', '));
    return done;
  }

  // Pe 1 ale lunii: cât s-a încărcat luna trecută, pe fiecare mașină.
  report() {
    const d = new Date(this.now());
    const to = new Date(d.getFullYear(), d.getMonth(), 1);
    const from = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    const key = monthKey(from);
    const sent = this.setting('report_month');
    if (sent === undefined) { this.set('report_month', key); return null; }  // prima pornire: nu trimitem luni vechi
    if (sent >= key || d.getHours() < REPORT_HOUR) return null;
    this.set('report_month', key);
    const rows = this.q.monthByCar.all(from.getTime(), to.getTime());
    if (!rows.length) return null;
    const cur = this.setting('currency') || 'EUR';
    const total = rows.reduce((a, r) => ({ kwh: a.kwh + (r.kwh || 0), cost: a.cost + (r.cost || 0) }), { kwh: 0, cost: 0 });
    const line = l => rows.map(r => `${r.car_name ?? (l === 'ro' ? 'Fără mașină' : 'No car')}: ${num(r.kwh || 0, l, 1)} kWh, ${num(r.cost || 0, l)} ${cur}`).join(' · ');
    const m = from.getMonth();
    this.push?.notify('report',
      bi(`Decontul pe ${MONTHS.ro[m]}: ${num(total.cost, 'ro')} ${cur}`, `${MONTHS.en[m]} statement: ${num(total.cost, 'en')} ${cur}`),
      bi(`${num(total.kwh, 'ro', 1)} kWh în total. ${line('ro')}`, `${num(total.kwh, 'en', 1)} kWh in total. ${line('en')}`),
      '/#/statistici');
    return rows;
  }
}
