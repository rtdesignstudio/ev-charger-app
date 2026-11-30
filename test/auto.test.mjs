import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openDb, queries } from '../src/db.mjs';
import { Automation } from '../src/auto.mjs';

function setup(reading) {
  const q = queries(openDb(':memory:'));
  q.insertSession.run(1000, 100, 100, 1000);
  const id = q.openSession.get().id;
  const collector = new EventEmitter();
  collector.live = { online: true, stale: false, sessionId: id, reading };
  const writes = [], notes = [];
  let t = 10_000;
  const auto = new Automation({ q, collector, write: async (a, v) => writes.push([a, v]),
    push: { notify: async (...a) => notes.push(a) }, now: () => t });
  return { q, id, collector, auto, writes, notes, at: v => { t = v; } };
}
const R = o => ({ mode: 0, status: 2, started: true, power: 7000, powerL: [2300, 2300, 2300], ...o });

test('ținta: oprește când energia sesiunii ajunge la ea, o singură dată', async () => {
  const { q, id, auto, writes, notes } = setup(R());
  q.setTarget.run(5, '30 km', 0, id);
  q.updateSession.run(104, 4, 3600, 7000, 1, id);
  await auto.tick();
  assert.deepEqual(writes, []);
  q.updateSession.run(105.1, 5.1, 4000, 7000, 2, id);
  await auto.tick();
  assert.deepEqual(writes, [[5010, 0]]);
  assert.ok(q.session.get(id).target_done);
  assert.match(notes[0][1].ro, /ținta atinsă/);
  assert.match(notes[0][1].en, /target reached/);
  await auto.tick();
  assert.equal(writes.length, 1);
});

test('ținta în km: socotită pe energia din baterie, cu consumul propriu al mașinii', async () => {
  const { q, id, auto, writes } = setup(R());
  const car = Number(q.insertCar.run('Test', 2024, 16, 1).lastInsertRowid);
  q.setCarSelf.run(500, car);
  q.setSessionCar.run(car, id);
  q.setTarget.run(5, '30 km', 1, id);
  // 5,1 kWh din priză într-o oră: 0,5 kWh au rămas la mașină, deci în baterie doar 4,6
  q.updateSession.run(105.1, 5.1, 3600, 7000, 1, id);
  assert.equal(q.session.get(id).target_meter, 5.5);
  await auto.tick();
  assert.deepEqual(writes, []);
  q.updateSession.run(105.6, 5.6, 3700, 7000, 2, id);
  await auto.tick();
  assert.deepEqual(writes, [[5010, 0]]);
});

test('ținta nu scrie nimic dacă stația nu e în mod manual', async () => {
  const { q, id, auto, writes } = setup(R({ mode: 1 }));
  q.setTarget.run(1, null, 0, id);
  q.updateSession.run(102, 2, 600, 7000, 1, id);
  await auto.tick();
  assert.deepEqual(writes, []);
});

test('pornirea programată: pornește la ora aleasă', async () => {
  const { q, id, auto, writes, at } = setup(R({ started: false, power: 0, status: 6 }));
  q.setStartAt.run(50_000, id);
  await auto.tick();
  assert.deepEqual(writes, []);
  at(50_001);
  await auto.tick();
  assert.deepEqual(writes, [[5010, 1]]);
  assert.equal(q.session.get(id).start_at, null);
});

test('mașina ghicită după faze, doar când se potrivește una singură', async () => {
  const { q, id, auto } = setup(R());
  const a = Number(q.insertCar.run('Polestar', 2021, 19, 0).lastInsertRowid);
  const b = Number(q.insertCar.run('e-Golf', 2019, 16.5, 0).lastInsertRowid);
  // istoric: Polestar pe 3 faze, e-Golf pe 2
  for (const [car, ph] of [[a, 3], [a, 3], [b, 2]]) {
    const sid = Number(q.insertSession.run(0, 0, 0, 0).lastInsertRowid);
    q.closeSession.run(1, sid); q.setSessionCar.run(car, sid); q.setSessionPhases.run(ph, sid);
  }
  q.setSessionPhases.run(3, id);
  await auto.tick();
  const s = q.session.get(id);
  assert.equal(s.car_id, a);
  assert.equal(s.car_guess, 1);
});

test('conectare nouă cu stația rămasă pe „oprit”: o pornește și întreabă ce mașină e', async () => {
  const { id, collector, auto, writes, notes } = setup(R({ status: 1, started: false, power: 0 }));
  collector.emit('session-start', { id });
  await auto.tick();
  assert.deepEqual(writes, [[5010, 1]]);
  assert.equal(notes[0][0], 'connect');
  await auto.tick();
  assert.equal(writes.length, 1);
});

test('pornirea la conectare se poate opri din setări', async () => {
  const { q, id, collector, auto, writes } = setup(R({ status: 1, started: false, power: 0 }));
  q.setSetting.run('auto_start', '0');
  collector.emit('session-start', { id });
  await auto.tick();
  assert.deepEqual(writes, []);
});

test('„e încărcată” o singură dată, chiar dacă mașina se trezește și mai trage puțin', async () => {
  const { q, id, auto, notes } = setup(R());
  q.updateSession.run(110, 10, 3600, 7000, 1, id);
  auto.onStatus({ from: 2, to: 3 });
  q.updateSession.run(110.1, 10.1, 3700, 7000, 2, id);
  auto.onStatus({ from: 2, to: 3 });
  assert.equal(notes.filter(n => n[0] === 'charged').length, 1);
  q.updateSession.run(111, 11, 4000, 7000, 3, id);
  auto.onStatus({ from: 2, to: 3 });
  assert.equal(notes.filter(n => n[0] === 'charged').length, 2);
});

test('obiceiurile mașinii: ținta în km, curentul și ora de pornire', async () => {
  const { q, id, collector, auto, writes, at } = setup(R({ setCurrent: 16, maxCurrent: 32 }));
  collector.live.online = true;
  const car = Number(q.insertCar.run('Polestar', 2024, 18, 1).lastInsertRowid);
  q.setCarDefaults.run(300, null, '23:00', 20, car);
  const d = new Date(2026, 10, 27, 20, 0); at(d.getTime());
  q.setSessionCar.run(car, id);
  const done = await auto.applyCarDefaults(id);
  const s = q.session.get(id);
  assert.equal(s.target_kwh, 54);
  assert.equal(s.target_note, '300 km');
  assert.equal(new Date(s.start_at).getHours(), 23);
  assert.deepEqual(writes, [[5016, 20], [5010, 0]]);
  assert.equal(done.length, 3);
});

test('ora obișnuită de pornire e ignorată dacă vine abia peste mai mult de 12 h', async () => {
  const { q, id, auto, at } = setup(R());
  const car = Number(q.insertCar.run('X', null, null, 1).lastInsertRowid);
  q.setCarDefaults.run(null, null, '23:00', null, car);
  at(new Date(2026, 10, 27, 23, 30).getTime());
  q.setSessionCar.run(car, id);
  await auto.applyCarDefaults(id);
  assert.equal(q.session.get(id).start_at, null);
});

test('puterea maximă: curentul după faze, prudent cât timp fazele nu se știu', async () => {
  const { q, id, collector, auto, writes } = setup(R({ setCurrent: 32, maxCurrent: 32 }));
  q.setSetting.run('max_kw', '5.5');
  await auto.tick();                       // faze necunoscute: ca pe trei
  assert.deepEqual(writes.at(-1), [5016, 7]);
  collector.live.reading = R({ setCurrent: 7, maxCurrent: 32 });
  q.setSessionPhases.run(1, id);           // trage pe o fază
  await auto.tick();
  assert.deepEqual(writes.at(-1), [5016, 23]);
  collector.live.reading = R({ setCurrent: 23, maxCurrent: 32 });
  q.setSessionPhases.run(2, id);
  await auto.tick();
  assert.deepEqual(writes.at(-1), [5016, 11]);
  const n = writes.length;
  collector.live.reading = R({ setCurrent: 11, maxCurrent: 32 });
  await auto.tick();                       // deja corect: nu mai scrie
  assert.equal(writes.length, n);
});

test('puterea maximă nu scrie în mod automat și fără mașină conectată', async () => {
  const { q, auto, collector, writes } = setup(R({ mode: 1, setCurrent: 32 }));
  q.setSetting.run('max_kw', '5.5');
  await auto.tick();
  collector.live.reading = R({ status: 0, setCurrent: 32 });
  await auto.tick();
  assert.deepEqual(writes.filter(w => w[0] === 5016), []);
});

test('curentul obișnuit al mașinii nu trece de puterea maximă', () => {
  const { q, id, auto } = setup(R());
  const car = Number(q.insertCar.run('Test', null, null, 1).lastInsertRowid);
  q.setSessionCar.run(car, id);
  q.setSessionPhases.run(1, id);
  q.setCarDefaults.run(null, null, null, 32, car);
  q.setSetting.run('max_kw', '5.5');
  assert.equal(auto.limitAmps(q.session.get(id), R({ maxCurrent: 32 })), 23);   // limita câștigă (5,5 kW ÷ 230 V = 23,9 A, rotunjit în jos)
  q.setCarDefaults.run(null, null, null, 16, car);
  assert.equal(auto.limitAmps(q.session.get(id), R({ maxCurrent: 32 })), 16);   // obiceiul e mai mic
  q.setSetting.run('max_kw', '');
  assert.equal(auto.limitAmps(q.session.get(id), R({ maxCurrent: 32 })), 16);   // fără limită: doar obiceiul
});

test('rezumatul din notificări folosește valuta din setări', () => {
  const { q, auto } = setup(R());
  const s = { kwh: 10, cost: 35.6, km: 50 };
  assert.match(auto.summaryIn(s, 'ro'), /35,60 EUR/);
  q.setSetting.run('currency', 'EUR');
  assert.match(auto.summaryIn(s, 'en'), /35\.60 EUR/);
});

test('puterea maximă: tensiunea mai mare de 230 V e corectată după puterea măsurată', async () => {
  const { q, id, collector, auto, writes, at } = setup(R({ setCurrent: 10, maxCurrent: 32, power: 5060 }));
  q.setSessionPhases.run(2, id);
  q.setSetting.run('max_kw', '5');
  let t = 100_000; at(t);
  const tick = async (power, n = 1) => { for (let i = 0; i < n; i++) { collector.live.reading = R({ setCurrent: writes.at(-1)?.[1] ?? 10, maxCurrent: 32, power }); t += 5000; at(t); await auto.tick(); } };
  await tick(5060, 2);
  assert.deepEqual(writes, []);                 // abia două citiri peste: încă nu
  await tick(5060);
  assert.deepEqual(writes.at(-1), [5016, 9]);   // 10 A × 2 faze × 253 V = 5,06 kW > 5 kW
  await tick(4550, 20);
  assert.deepEqual(writes, [[5016, 9]]);        // 4,55 kW: nu are loc de încă un amper, rămâne
  await tick(4000, 7);
  assert.deepEqual(writes.at(-1), [5016, 10]);  // mașina trage mai puțin: amperul se întoarce
  await tick(5000, 10);
  assert.equal(writes.length, 2);               // 5,00 kW: în limită (1% toleranță)
});
