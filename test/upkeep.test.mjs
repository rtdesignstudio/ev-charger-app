import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, queries } from '../src/db.mjs';
import { Upkeep, keepBackups } from '../src/upkeep.mjs';

function setup(nowRef, backupDir = null) {
  const db = openDb(':memory:');
  const q = queries(db);
  const sent = [];
  const push = { notify: async (kind, title, body, url) => { sent.push({ kind, title, body, url }); } };
  return { db, q, sent, up: new Upkeep({ db, q, push, backupDir, now: () => nowRef.t }) };
}

test('copia zilnică a bazei: una pe zi, cu datele, cele vechi curățate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-bk-'));
  const now = { t: new Date(2026, 10, 28, 10, 0).getTime() };
  const { q, up } = setup(now, dir);
  q.insertCar.run('Polestar', 2021, 18, now.t);
  for (let i = 1; i <= 30; i++) fs.writeFileSync(path.join(dir, `ev-2026-09-${String(i).padStart(2, '0')}.db`), '');
  const file = up.backup();
  assert.equal(path.basename(file), 'ev-2026-11-28.db');
  assert.equal(up.backup(), null);  // a doua oară în aceeași zi: nimic
  const copy = new DatabaseSync(file);
  assert.equal(copy.prepare('SELECT name FROM cars WHERE name = ?').get('Polestar')?.name, 'Polestar');
  copy.close();
  const left = fs.readdirSync(dir).sort();
  // ultimele 7 (6 din septembrie + cea de azi) și prima din septembrie
  assert.deepEqual(left, ['ev-2026-09-01.db', ...[25, 26, 27, 28, 29, 30].map(d => `ev-2026-09-${d}.db`), 'ev-2026-11-28.db']);
  fs.rmSync(dir, { recursive: true });
});

test('copiile păstrate: ultimele 7 zile și prima din fiecare din ultimele 12 luni', () => {
  const files = [];
  for (let d = new Date(2025, 0, 1); d <= new Date(2026, 10, 28); d.setDate(d.getDate() + 1))
    files.push(`ev-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.db`);
  const keep = [...keepBackups([...files, 'altceva.txt', 'ev-2026-11-28.db.tmp'])].sort();
  assert.equal(keep.length, 7 + 12);  // 22–28 noiembrie și 1 decembrie 2025 … 1 noiembrie 2026
  assert.equal(keep[0], 'ev-2025-12-01.db');
  assert.ok(keep.includes('ev-2026-11-01.db') && keep.includes('ev-2026-11-22.db') && keep.includes('ev-2026-11-28.db'));
  assert.ok(!keep.includes('ev-2026-11-21.db') && !keep.includes('ev-2025-11-01.db'));
});

test('logurile peste 2 MB rămân cu ultimele 512 KB, de la un rând întreg; o dată pe oră', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-log-'));
  const now = { t: new Date(2026, 10, 28, 10, 0).getTime() };
  const { db, q, push } = setup(now);
  const up = new Upkeep({ db, q, push, logDir: dir, now: () => now.t });
  const big = path.join(dir, 'tunnel.log'), small = path.join(dir, 'out.log');
  const line = n => `2026-11-28T10:00:00Z INF rândul ${n} ${'x'.repeat(60)}\n`;
  fs.writeFileSync(big, Array.from({ length: 40000 }, (_, i) => line(i)).join(''));
  fs.writeFileSync(small, line(1));
  assert.deepEqual(up.trimLogs(), ['tunnel.log']);
  const txt = fs.readFileSync(big, 'utf8');
  assert.ok(Buffer.byteLength(txt) <= 512 * 1024);
  assert.match(txt, /^2026-11-28T10:00:00Z INF rândul \d+ x/);
  assert.match(txt, /rândul 39999 x+\n$/);
  assert.equal(fs.readFileSync(small, 'utf8'), line(1));
  fs.appendFileSync(big, 'y'.repeat(3 * 1024 * 1024));
  assert.deepEqual(up.trimLogs(), []);       // mai puțin de o oră: nu încă
  now.t += 3600_000;
  assert.deepEqual(up.trimLogs(), ['tunnel.log']);
  fs.rmSync(dir, { recursive: true });
});

test('pauză în înregistrare: anunțată la pornire doar dacă a ținut peste 15 min', () => {
  const now = { t: new Date(2026, 10, 28, 16, 30).getTime() };
  const { up, sent } = setup(now);
  up.set('alive_at', now.t - 10 * 60_000);
  assert.equal(up.checkGap(), null);
  up.set('alive_at', new Date(2026, 10, 28, 14, 2).getTime());
  assert.ok(up.checkGap() > 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'gap');
  assert.match(sent[0].body.ro, /Între 14:02 și 16:30/);
});

test('decontul lunar: pe 1 ale lunii, de la 9, o singură dată, pe fiecare mașină', () => {
  const now = { t: new Date(2026, 10, 28, 12, 0).getTime() };
  const { q, up, sent } = setup(now);
  q.insertTariff.run(2, 0, '', 'el');
  const car = Number(q.insertCar.run('Polestar', 2021, 18, 0).lastInsertRowid);
  const sid = Number(q.insertSession.run(new Date(2026, 10, 10).getTime(), 100, 110, 0).lastInsertRowid);
  q.setSessionCar.run(car, sid);
  up.report();                                 // prima pornire: ține minte luna trecută, nu trimite
  assert.equal(sent.length, 0);
  now.t = new Date(2026, 11, 1, 8, 0).getTime();
  up.report();                                 // înainte de 9: încă nu
  assert.equal(sent.length, 0);
  now.t = new Date(2026, 11, 1, 9, 5).getTime();
  up.report();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'report');
  assert.match(sent[0].title.ro, /noiembrie: 20,00 EUR/);
  assert.match(sent[0].body.ro, /Polestar: 10,0 kWh, 20,00 EUR/);
  up.report();                                 // a doua oară: nimic
  assert.equal(sent.length, 1);
});

test('LOG_DIR gol: jurnalul de erori merge doar în memorie, fără fișier', async () => {
  const { ErrorLog } = await import('../src/errlog.mjs');
  const log = new ErrorLog('');
  log.add('server', 'ceva');
  assert.equal(log.file, null);
  assert.equal(log.recent[0].msg, 'ceva');
});
