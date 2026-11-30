// Baza SQLite (node:sqlite, încorporat în Node). Datele stau în afara Dropbox.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS cars (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      plate TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tariffs (
      id INTEGER PRIMARY KEY,
      price REAL NOT NULL,          -- lei/kWh
      valid_from INTEGER NOT NULL,  -- ms epoch
      note TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      meter_start REAL NOT NULL,    -- kWh, contorul total la început
      meter_end REAL,               -- kWh, ultima citire
      station_kwh REAL,             -- 5021, energia sesiunii raportată de stație
      charge_seconds INTEGER,       -- 5019/20, timpul de încărcare raportat de stație
      max_power INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER,           -- ultima citire în timpul sesiunii
      car_id INTEGER REFERENCES cars(id) ON DELETE SET NULL,
      note TEXT
    );
    CREATE INDEX IF NOT EXISTS sessions_started ON sessions(started_at);
    CREATE TABLE IF NOT EXISTS samples (
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      power INTEGER NOT NULL,
      current REAL NOT NULL,
      status INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS samples_session ON samples(session_id, ts);
  `);
  migrate(db);
  return db;
}

// Coloane adăugate după v1: se adaugă doar dacă lipsesc, datele existente rămân.
function migrate(db) {
  const add = (table, col, def) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  add('cars', 'year', 'INTEGER');
  add('cars', 'consumption', 'REAL');                  // kWh/100 km
  add('cars', 'fuel_l100', 'REAL NOT NULL DEFAULT 10');  // benzină L/100 km, pentru comparație
  add('cars', 'photo', 'TEXT');                        // numele fișierului din photos/
  add('tariffs', 'kind', "TEXT NOT NULL DEFAULT 'el'"); // 'el' lei/kWh · 'fuel' lei/L benzină
  // setări generale; fuel_l100 = consumul pe benzină cu care comparăm toate mașinile
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  db.exec(`INSERT OR IGNORE INTO settings (key, value) VALUES ('fuel_l100', '10')`);
  // ținta sesiunii (oprire automată), pornirea programată, fazele văzute, mașina ghicită
  add('sessions', 'target_kwh', 'REAL');
  add('sessions', 'target_note', 'TEXT');
  add('sessions', 'target_batt', 'INTEGER NOT NULL DEFAULT 0'); // 1: ținta (din km) e energia din baterie, nu din priză               // ex. „150 km”, „50 lei”
  add('sessions', 'target_done', 'INTEGER');            // ms: când s-a oprit singură la țintă
  add('sessions', 'start_at', 'INTEGER');               // ms: pornire programată
  add('sessions', 'phases', 'INTEGER');                 // câte faze a tras mașina (1–3)
  add('sessions', 'car_guess', 'INTEGER NOT NULL DEFAULT 0'); // 1 = mașina pusă automat, după faze
  add('sessions', 'station_secs', 'INTEGER');           // contorul de secunde al stației, brut (charge_seconds = doar cât a tras curent)
  db.exec(`CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, json TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT)`);
  // obiceiurile fiecărei mașini: se aplică singure când e aleasă la o sesiune nouă
  add('cars', 'def_km', 'INTEGER');                    // oprește la atâția km (cu consumul mașinii)
  add('cars', 'def_kwh', 'REAL');                      // sau la atâția kWh, dacă nu are consum
  add('cars', 'def_start', 'TEXT');                    // „23:00”: pornește la ora asta
  add('cars', 'def_current', 'INTEGER');               // A
  add('cars', 'guest', 'INTEGER NOT NULL DEFAULT 0');  // mașina „Oaspete”, pentru străini
  add('cars', 'self_w', 'INTEGER');                     // W: ce consumă mașina pentru ea cât se încarcă
  db.exec(`INSERT INTO cars (name, guest, created_at) SELECT 'Oaspete', 1, ${Date.now()}
           WHERE NOT EXISTS (SELECT 1 FROM cars WHERE guest = 1)`);
  add('sessions', 'charged_kwh', 'REAL');              // energia la ultima notificare „e încărcată”
  db.exec(`INSERT OR IGNORE INTO settings (key, value) VALUES ('auto_start', '1')`);
  add('events', 'title_en', 'TEXT');                   // notificarea în engleză
  add('events', 'body_en', 'TEXT');
  // sesiunile vechi n-au faze: le deducem din eșantioane, putere / (curent × 230 V)
  db.exec(`UPDATE sessions SET phases = (
      SELECT MIN(3, MAX(1, CAST(ROUND(AVG(power / (current * 230.0))) AS INTEGER)))
      FROM samples WHERE session_id = sessions.id AND power > 1000 AND current > 3)
    WHERE phases IS NULL AND ended_at IS NOT NULL`);
}

// kWh = diferența de contor; dacă lipsește, ce raportează stația.
const KWH = `COALESCE(NULLIF(ROUND(s.meter_end - s.meter_start, 2), 0), s.station_kwh, 0)`;
const priceAt = kind => `(SELECT t.price FROM tariffs t WHERE t.kind = '${kind}' AND t.valid_from <= s.started_at
                ORDER BY t.valid_from DESC LIMIT 1)`;
const PRICE = priceAt('el'), FUEL = priceAt('fuel');
// Timpul de încărcare: cel raportat de stație, minus intervalele în care stătea pe „încarcă” (status 2)
// fără să dea curent (mașina plină care se mai trezește din când în când). Eșantioanele se scriu
// la fiecare schimbare de stare, deci un interval de 0 W ține până la eșantionul următor.
const IDLE_CHARGING = `(SELECT COALESCE(SUM(nx - ts), 0) / 1000 FROM (
    SELECT ts, power, status, LEAD(ts) OVER (ORDER BY ts) AS nx FROM samples WHERE session_id = s.id)
  WHERE status = 2 AND power <= 300 AND nx IS NOT NULL)`;
// Sesiunile noi (cu station_secs) au deja doar timpul cu putere, numărat de colector: nu mai scădem nimic.
const CHARGE_SECONDS = `CASE WHEN s.charge_seconds IS NULL THEN NULL WHEN s.station_secs IS NOT NULL THEN s.charge_seconds
  ELSE MAX(0, s.charge_seconds - ${IDLE_CHARGING}) END`;
// Consumul propriu al mașinii (răcire, electronică) × timpul de încărcare: plătit, dar nu ajunge în baterie.
const SELF_KWH = `MIN(${KWH}, COALESCE(c.self_w, 0) / 1000.0 * COALESCE(${CHARGE_SECONDS}, 0) / 3600.0)`;
const BATT_KWH = `(${KWH} - ${SELF_KWH})`;
// km estimați din energia care a intrat în baterie și consumul mașinii; costul aceluiași drum pe benzină.
const KM = `(${BATT_KWH} * 100.0 / NULLIF(c.consumption, 0))`;
const FUEL_L100 = `(SELECT CAST(value AS REAL) FROM settings WHERE key = 'fuel_l100')`;
const FUEL_COST = `(${KM} / 100.0 * ${FUEL_L100} * ${FUEL})`;
export const SESSION_COLS = `s.id, s.started_at, s.ended_at, s.max_power, s.car_id, s.note,
  ${CHARGE_SECONDS} AS charge_seconds, s.station_kwh, s.target_kwh, s.target_note, s.target_batt,
  -- cât trebuie să arate contorul ca ținta să fie atinsă: la ținte în km, plus consumul propriu de până acum
  CASE WHEN s.target_batt = 1 THEN ROUND(s.target_kwh + ${SELF_KWH}, 2) ELSE s.target_kwh END AS target_meter, s.target_done, s.start_at, s.phases, s.car_guess, s.charged_kwh, c.guest AS car_guest,
  ${KWH} AS kwh, ${PRICE} AS price,
  ROUND(${KWH} * ${PRICE}, 2) AS cost, c.name AS car_name, c.year AS car_year, c.photo AS car_photo,
  c.consumption AS car_consumption, ${FUEL_L100} AS fuel_l100,
  c.self_w AS car_self_w, ROUND(${SELF_KWH}, 2) AS self_kwh,
  ROUND(${KM}, 1) AS km, ${FUEL} AS fuel_price, ROUND(${FUEL_COST}, 2) AS fuel_cost`;

export function queries(db) {
  const q = sql => db.prepare(sql);
  return {
    openSession: q(`SELECT * FROM sessions WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1`),
    insertSession: q(`INSERT INTO sessions (started_at, meter_start, meter_end, updated_at) VALUES (?, ?, ?, ?)`),
    updateSession: q(`UPDATE sessions SET meter_end = ?, station_kwh = ?, charge_seconds = ?,
                      max_power = MAX(max_power, ?), updated_at = ? WHERE id = ?`),
    closeSession: q(`UPDATE sessions SET ended_at = ? WHERE id = ?`),
    setStationSecs: q(`UPDATE sessions SET station_secs = ? WHERE id = ?`),
    insertSample: q(`INSERT INTO samples (session_id, ts, power, current, status) VALUES (?, ?, ?, ?, ?)`),

    sessions: q(`SELECT ${SESSION_COLS} FROM sessions s LEFT JOIN cars c ON c.id = s.car_id
                 ORDER BY s.started_at DESC LIMIT ?`),
    session: q(`SELECT ${SESSION_COLS} FROM sessions s LEFT JOIN cars c ON c.id = s.car_id WHERE s.id = ?`),
    samples: q(`SELECT ts, power, current, status FROM samples WHERE session_id = ? ORDER BY ts`),
    setSessionCar: q(`UPDATE sessions SET car_id = ?, car_guess = 0 WHERE id = ?`),
    guessSessionCar: q(`UPDATE sessions SET car_id = ?, car_guess = 1 WHERE id = ? AND car_id IS NULL`),
    setSessionPhases: q(`UPDATE sessions SET phases = ? WHERE id = ?`),
    setTarget: q(`UPDATE sessions SET target_kwh = ?, target_note = ?, target_batt = ?, target_done = NULL WHERE id = ?`),
    targetDone: q(`UPDATE sessions SET target_done = ? WHERE id = ?`),
    setStartAt: q(`UPDATE sessions SET start_at = ? WHERE id = ?`),
    // fazele obișnuite ale fiecărei mașini, din sesiunile ei
    carPhases: q(`SELECT car_id, phases, COUNT(*) AS n FROM sessions
                  WHERE car_id IS NOT NULL AND car_id NOT IN (SELECT id FROM cars WHERE guest = 1) AND phases IS NOT NULL AND car_guess = 0 GROUP BY car_id, phases`),
    setSessionNote: q(`UPDATE sessions SET note = ? WHERE id = ?`),

    cars: q(`SELECT c.*, COUNT(s.id) AS sessions, ROUND(SUM(${KWH}), 2) AS kwh,
             ROUND(SUM(${KWH} * ${PRICE}), 2) AS cost, ROUND(SUM(${KM}), 0) AS km,
             ROUND(SUM(${FUEL_COST}), 2) AS fuel_cost, MAX(s.started_at) AS last_at
             FROM cars c LEFT JOIN sessions s ON s.car_id = c.id GROUP BY c.id
             ORDER BY c.archived, c.guest, c.name COLLATE NOCASE`),
    car: q(`SELECT * FROM cars WHERE id = ?`),
    insertCar: q(`INSERT INTO cars (name, year, consumption, created_at) VALUES (?, ?, ?, ?)`),
    updateCar: q(`UPDATE cars SET name = ?, year = ?, consumption = ?, archived = ? WHERE id = ?`),
    setCarSelf: q(`UPDATE cars SET self_w = ? WHERE id = ?`),
    setCarDefaults: q(`UPDATE cars SET def_km = ?, def_kwh = ?, def_start = ?, def_current = ? WHERE id = ?`),
    setChargedKwh: q(`UPDATE sessions SET charged_kwh = ? WHERE id = ?`),
    // mașinile cele mai probabile: cele folosite des și de curând (fără oaspete și arhivate)
    likelyCars: q(`SELECT c.id, c.name, COUNT(s.id) AS n, MAX(s.started_at) AS last FROM cars c
                   LEFT JOIN sessions s ON s.car_id = c.id AND s.started_at > ?
                   WHERE c.archived = 0 AND c.guest = 0 GROUP BY c.id ORDER BY n DESC, last DESC, c.name LIMIT ?`),
    // decontul unei luni: energia și costul pe fiecare mașină, după începutul sesiunii
    monthByCar: q(`SELECT car_id, car_name, COUNT(*) AS n, ROUND(SUM(kwh), 2) AS kwh, ROUND(SUM(cost), 2) AS cost
                   FROM (SELECT ${SESSION_COLS} FROM sessions s LEFT JOIN cars c ON c.id = s.car_id
                         WHERE s.started_at >= ? AND s.started_at < ?)
                   WHERE kwh > 0.01 GROUP BY car_id ORDER BY cost DESC`),
    settings: q(`SELECT key, value FROM settings`),
    setSetting: q(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`),
    setCarPhoto: q(`UPDATE cars SET photo = ? WHERE id = ?`),

    tariffs: q(`SELECT * FROM tariffs ORDER BY kind, valid_from DESC`),
    currentPrice: q(`SELECT price FROM tariffs WHERE kind = ? AND valid_from <= ? ORDER BY valid_from DESC LIMIT 1`),
    insertTariff: q(`INSERT INTO tariffs (price, valid_from, note, kind) VALUES (?, ?, ?, ?)`),
    updateTariff: q(`UPDATE tariffs SET price = ?, valid_from = ?, note = ? WHERE id = ?`),
    deleteTariff: q(`DELETE FROM tariffs WHERE id = ?`),

    pushSubs: q(`SELECT endpoint, json FROM push_subs`),
    addPushSub: q(`INSERT INTO push_subs (endpoint, json, created_at) VALUES (?, ?, ?)
                   ON CONFLICT(endpoint) DO UPDATE SET json = excluded.json`),
    delPushSub: q(`DELETE FROM push_subs WHERE endpoint = ?`),
    addEvent: q(`INSERT INTO events (ts, kind, title, body, title_en, body_en) VALUES (?, ?, ?, ?, ?, ?)`),
    events: q(`SELECT * FROM events ORDER BY id DESC LIMIT ?`),
  };
}
