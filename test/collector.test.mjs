import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, queries } from '../src/db.mjs';
import { Collector } from '../src/collector.mjs';

const R = (o) => ({ status: 0, power: 0, current: 0, sessionKwh: 0, sessionSeconds: 0, totalKwh: 100, ...o });

function setup() {
  const db = openDb(':memory:');
  const q = queries(db);
  return { db, q, make: () => { const c = new Collector({ q, read: null, unplugGrace: 0 }); c.session = q.openSession.get() ?? null; return c; } };
}

test('o sesiune completă: conectare, încărcare, încărcat, deconectare', () => {
  const { q, make } = setup();
  const c = make();
  let t = 1_000_000;
  c.step(R({ status: 0 }), t += 5000);
  assert.equal(q.sessions.all(10).length, 0);
  c.step(R({ status: 1 }), t += 5000);
  const started = t;
  for (let i = 0; i < 20; i++) c.step(R({ status: 2, power: 7000, current: 30.4, totalKwh: 100 + i * 0.01, sessionKwh: i * 0.01 }), t += 5000);
  c.step(R({ status: 3, totalKwh: 100.2, sessionKwh: 0.2 }), t += 5000);
  c.step(R({ status: 0, totalKwh: 100.2, sessionKwh: 0.2 }), t += 5000);
  const [s] = q.sessions.all(10);
  assert.equal(s.started_at, started);
  assert.equal(s.ended_at, t);
  assert.equal(s.kwh, 0.2);
  assert.equal(s.max_power, 7000);
  const samples = q.samples.all(s.id);
  assert.ok(samples.length >= 5 && samples.length < 20, `eșantioane rărite: ${samples.length}`);
  assert.equal(samples.at(-1).status, 0);
});

test('colectorul pornește cu mașina deja la încărcat: dă înapoi începutul și contorul', () => {
  const { q, make } = setup();
  const c = make();
  const t = 10_000_000;
  c.step(R({ status: 2, power: 5315, totalKwh: 787.67, sessionKwh: 11.24, sessionSeconds: 7463 }), t);
  const [s] = q.sessions.all(10);
  assert.equal(s.started_at, t - 7463_000);
  assert.equal(s.kwh, 11.24);
  assert.equal(s.ended_at, null);
});

test('după o repornire, sesiunea deschisă continuă', () => {
  const { q, make } = setup();
  let t = 0;
  make().step(R({ status: 2, power: 3000, totalKwh: 50, sessionKwh: 0 }), t += 5000);
  const c2 = make();
  c2.step(R({ status: 2, power: 3000, totalKwh: 51, sessionKwh: 1 }), t += 60_000);
  c2.step(R({ status: 0, totalKwh: 51.5, sessionKwh: 1.5 }), t += 5000);
  const all = q.sessions.all(10);
  assert.equal(all.length, 1);
  assert.equal(all[0].kwh, 1.5);
});

test('deconectare + reconectare cât colectorul era oprit: se închide vechea sesiune', () => {
  const { q, make } = setup();
  let t = 0;
  const c = make();
  c.step(R({ status: 2, power: 3000, totalKwh: 50, sessionKwh: 0 }), t += 5000);
  c.step(R({ status: 2, power: 3000, totalKwh: 60, sessionKwh: 10, sessionSeconds: 7200 }), t += 5000);
  const lastSeen = t;
  const c2 = make();
  c2.step(R({ status: 2, power: 3000, totalKwh: 61, sessionKwh: 0.5, sessionSeconds: 300 }), t += 3_600_000);
  const [newer, older] = q.sessions.all(10);
  assert.equal(older.ended_at, lastSeen);
  assert.equal(older.kwh, 10);
  assert.equal(newer.ended_at, null);
  assert.equal(newer.kwh, 0.5);
});

test('costul folosește tariful valabil la începutul sesiunii', () => {
  const { q, make } = setup();
  q.insertTariff.run(2.0, 0, null, 'el');
  q.insertTariff.run(3.0, 1_000_000, null, 'el');
  const c = make();
  c.step(R({ status: 2, power: 1, totalKwh: 10 }), 500_000);
  c.step(R({ status: 0, totalKwh: 20, sessionKwh: 10 }), 2_000_000);
  c.step(R({ status: 2, power: 1, totalKwh: 20 }), 3_000_000);
  c.step(R({ status: 0, totalKwh: 30, sessionKwh: 10 }), 4_000_000);
  const [b, a] = q.sessions.all(10);
  assert.equal(a.cost, 20);
  assert.equal(b.cost, 30);
});

test('km estimați și costul pe benzină, din consumul mașinii', () => {
  const { q, make } = setup();
  q.insertTariff.run(2.0, 0, null, 'el');
  q.insertTariff.run(25.0, 0, null, 'fuel');
  const carId = Number(q.insertCar.run('Model 3', 2021, 16, 0).lastInsertRowid);
  const c = make();
  c.step(R({ status: 2, power: 1, totalKwh: 0 }), 1000);
  c.step(R({ status: 0, totalKwh: 32, sessionKwh: 32 }), 2000);
  const [s] = q.sessions.all(10);
  q.setSessionCar.run(carId, s.id);
  const x = q.session.get(s.id);
  assert.equal(x.km, 200);        // 32 kWh / 16 kWh/100 km
  assert.equal(x.cost, 64);       // 32 × 2
  assert.equal(x.fuel_cost, 500); // 200 km × 10 L/100 km × 25 lei
  const [car] = q.cars.all();
  assert.equal(car.km, 200);
  assert.equal(car.fuel_cost, 500);
});

test('sughițare: stația nu răspunde, revine cu contoarele puțin în urmă, sesiunea continuă', () => {
  const { q, make } = setup();
  const c = make();
  let t = 0;
  c.step(R({ status: 2, power: 5400, totalKwh: 776.43, sessionKwh: 0, sessionSeconds: 0 }), t += 5000);
  c.step(R({ status: 2, power: 5400, totalKwh: 797.11, sessionKwh: 20.68, sessionSeconds: 13836 }), t += 5000);
  // revine cu status 21 (Pornește), contoarele cu 0,06 kWh și 39 s în urmă
  c.step(R({ status: 21, power: 0, totalKwh: 797.05, sessionKwh: 20.62, sessionSeconds: 13797 }), t += 20000);
  c.step(R({ status: 2, power: 5300, totalKwh: 797.12, sessionKwh: 20.69, sessionSeconds: 13864 }), t += 5000);
  const all = q.sessions.all(10);
  assert.equal(all.length, 1);
  assert.equal(all[0].ended_at, null);
  assert.equal(all[0].kwh, 20.69);
});

test('o citire „deconectată” izolată nu închide sesiunea; una care ține, da (de la prima)', () => {
  const db = openDb(':memory:');
  const q = queries(db);
  const c = new Collector({ q, read: null, unplugGrace: 45_000 });
  let t = 0;
  c.step(R({ status: 2, power: 3000, totalKwh: 50 }), t += 5000);
  c.step(R({ status: 0, totalKwh: 50.1, sessionKwh: 0.1 }), t += 5000);
  c.step(R({ status: 2, power: 3000, totalKwh: 50.2, sessionKwh: 0.2 }), t += 5000);
  assert.equal(q.sessions.all(10).length, 1);
  assert.equal(q.sessions.all(10)[0].ended_at, null);
  const gone = t += 5000;
  c.step(R({ status: 0, totalKwh: 50.3, sessionKwh: 0.3 }), gone);
  for (let i = 0; i < 9; i++) c.step(R({ status: 0, totalKwh: 50.3, sessionKwh: 0.3 }), t += 5000);
  const [s] = q.sessions.all(10);
  assert.equal(s.ended_at, gone);
});

test('la deconectare, contoarele de sesiune puse pe zero de stație nu șterg timpul sesiunii', () => {
  const { db, q } = setup();
  const c = new Collector({ q, read: null, unplugGrace: 60_000 });
  let t = 1_000_000;
  c.step(R({ status: 2, power: 5000, totalKwh: 100, sessionKwh: 0, sessionSeconds: 0 }), t += 5000);
  c.step(R({ status: 2, power: 5000, totalKwh: 107.5, sessionKwh: 7.5, sessionSeconds: 5424 }), t += 5000);
  c.step(R({ status: 3, totalKwh: 107.5, sessionKwh: 7.5, sessionSeconds: 5430 }), t += 5000);
  c.step(R({ status: 0, totalKwh: 107.5, sessionKwh: 0, sessionSeconds: 0 }), t += 5000);   // în toleranță
  const s = db.prepare('select charge_seconds, station_kwh from sessions').get();
  assert.equal(s.charge_seconds, 5424);
  assert.equal(s.station_kwh, 7.5);
});

test('timpul de încărcare crește doar cât mașina trage curent, nu cât stația stă pe „Încarcă” la 0 W', () => {
  const { db, q } = setup();
  const c = new Collector({ q, read: null, unplugGrace: 60_000 });
  let t = 1_000_000;
  c.step(R({ status: 1, totalKwh: 100, sessionSeconds: 0 }), t += 5000);
  for (let i = 1; i <= 10; i++) c.step(R({ status: 2, power: 5000, totalKwh: 100 + i * 0.007, sessionKwh: i * 0.007, sessionSeconds: i * 5 }), t += 5000);
  for (let i = 11; i <= 30; i++) c.step(R({ status: 2, power: 0, totalKwh: 100.07, sessionKwh: 0.07, sessionSeconds: i * 5 }), t += 5000);  // plină, stația numără
  assert.equal(db.prepare('select charge_seconds from sessions').get().charge_seconds, 50);
  c.step(R({ status: 2, power: 3000, totalKwh: 100.08, sessionKwh: 0.08, sessionSeconds: 155 }), t += 5000);  // a cerut iar curent
  assert.equal(db.prepare('select charge_seconds from sessions').get().charge_seconds, 55);
});

test('după o repornire a colectorului, timpul de încărcare continuă de unde era', () => {
  const { db, q, make } = setup();
  let t = 0;
  const c = make();
  c.step(R({ status: 2, power: 5000, totalKwh: 50, sessionKwh: 0.05, sessionSeconds: 100 }), t += 5000);  // găsită deja la încărcat
  c.step(R({ status: 2, power: 5000, totalKwh: 50.1, sessionKwh: 0.1, sessionSeconds: 105 }), t += 5000);
  const c2 = make();
  c2.step(R({ status: 2, power: 5000, totalKwh: 50.5, sessionKwh: 0.5, sessionSeconds: 400 }), t += 300_000);  // 5 min fără colector, a încărcat
  assert.equal(db.prepare('select charge_seconds from sessions').get().charge_seconds, 400);
});

test('o conectare nouă pornește timpul de încărcare de la zero, chiar dacă stația a numărat deja câteva secunde', () => {
  const { db, q, make } = setup();
  const c = make();
  let t = 0;
  c.step(R({ status: 1, totalKwh: 50, sessionSeconds: 5 }), t += 5000);
  c.step(R({ status: 1, totalKwh: 50, sessionSeconds: 10 }), t += 5000);
  assert.equal(db.prepare('select charge_seconds from sessions').get().charge_seconds, 0);
});
