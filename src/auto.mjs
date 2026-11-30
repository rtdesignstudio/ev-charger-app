// Automatizări peste citirile colectorului: oprire la țintă, pornire programată,
// pornire la fiecare conectare nouă, mașina (ghicită, întrebată pe telefon, cu obiceiurile ei)
// și notificările pe telefon.
import { bi } from './i18n.mjs';
const NF = { ro: 'ro-RO', en: 'en-GB' };
const n2 = (v, l) => new Intl.NumberFormat(NF[l], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
const n0 = (v, l) => new Intl.NumberFormat(NF[l], { maximumFractionDigits: 0 }).format(v);
const hm = t => new Date(t).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' });
const REMIND_AFTER = 10 * 60e3;   // fără mașină aleasă de atât: întrebăm încă o dată
const DEF_START_WINDOW = 12 * 3600e3;  // ora obișnuită de pornire contează doar dacă vine în 12 h

// Curentul pe fază care încape într-o putere: kW ÷ (230 V × faze), între 6 A și maximul stației.
// Rotunjit în jos: tensiunea reală e de obicei peste 230 V, deci la rotunjire în sus limita ar fi depășită.
const VOLT = 230;
export const ampsFor = (kw, phases, max = 32) => Math.max(6, Math.min(max, Math.floor(kw * 1000 / (VOLT * phases) + 1e-6)));

// Următoarea dată când ceasul arată „HH:MM”.
export function nextAt(hhmm, now) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(now); d.setHours(h, m, 0, 0);
  if (d.getTime() <= now + 60e3) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export class Automation {
  constructor({ q, collector, write, push, now = Date.now }) {
    Object.assign(this, { q, collector, write, push, now });
    this.busy = false;
    this.offlineSince = null;
    this.offlineNotified = false;
    this.fresh = null;          // sesiunea abia deschisă de colector (o conectare adevărată)
    this.reminded = new Set();
    this.trim = {};             // corecția puterii maxime pentru sesiunea curentă
    this.lastWrite = 0;
    collector.on('live', () => this.tick().catch(e => console.error('automatizare:', e.message)));
    collector.on('status', e => this.onStatus(e));
    collector.on('session-start', ({ id }) => { this.fresh = id; });
    collector.on('offline', () => { this.offlineSince = this.now(); this.offlineNotified = false; });
    collector.on('online', () => {
      const min = Math.round((this.now() - this.offlineSince) / 60000);
      if (this.offlineNotified) this.push?.notify('online', bi('Stația răspunde din nou', 'The station is back online'), bi(`După ${min} min fără legătură.`, `After ${min} min without a connection.`));
      this.offlineSince = null; this.offlineNotified = false;
    });
  }

  setting(key) { return this.q.settings.all().find(r => r.key === key)?.value; }
  maxKw() { const v = Number(this.setting('max_kw')); return v > 0 ? v : null; }

  // Curentul pe care îl vrem pentru sesiune: din puterea maximă (după faze) și curentul obișnuit
  // al mașinii, cel mai mic dintre ele. Fazele încă necunoscute: presupunem trei, adică cel mai prudent;
  // după primele secunde de încărcare le aflăm și urcăm.
  limitAmps(s, r) {
    const max = r.maxCurrent || 32;
    const kw = this.maxKw();
    let a = kw ? ampsFor(kw, s.phases || 3, max) : null;
    // corecția după puterea măsurată (tensiunea reală nu o știm): câțiva amperi mai puțin
    if (a && this.trim.sid === s.id && this.trim.key === `${kw}/${s.phases}`) a = Math.max(6, a - this.trim.n);
    const car = s.car_id ? this.q.car.get(s.car_id) : null;
    if (car?.def_current) a = Math.min(a ?? max, Math.max(6, Math.min(max, car.def_current)));
    return a;
  }
  // Calculul pornește de la 230 V, dar tensiunea rețelei e de obicei mai mare (stația nu o raportează),
  // așa că mașina poate trage puțin peste puterea maximă. Ne uităm la puterea măsurată:
  // peste limită 15 s la rând → un amper mai puțin; cu loc pentru încă un amper 30 s la rând → unul înapoi.
  // Banda dintre cele două praguri e mai lată decât un amper, ca să nu oscileze.
  correct(s, r) {
    const kw = this.maxKw(), t = this.trim;
    const key = `${kw}/${s.phases}`;
    if (t.sid !== s.id || t.key !== key) Object.assign(t, { sid: s.id, key, n: 0, over: 0, under: 0 });
    if (!kw || !s.phases || r.status !== 2 || this.now() - this.lastWrite < 20e3) { t.over = t.under = 0; return; }
    const W = kw * 1000;
    t.over = r.power > W * 1.01 ? t.over + 1 : 0;
    t.under = t.n > 0 && r.power < W - s.phases * VOLT - 100 ? t.under + 1 : 0;
    if (t.over >= 3 && ampsFor(kw, s.phases) - t.n > 6) { t.n++; t.over = 0; console.log(new Date().toISOString(), `control: ${r.power} W peste ${kw} kW, un amper mai puțin`); }
    if (t.under >= 6) { t.n--; t.under = 0; }
  }
  async applyLimit(s, r) {
    if (r.mode !== 0 || r.status === 0 || s.ended_at) return null;
    this.correct(s, r);
    const a = this.limitAmps(s, r);
    if (!a || a === Math.round(r.setCurrent ?? 0)) return null;
    await this.write(5016, a);
    this.lastWrite = this.now();
    console.log(new Date().toISOString(), `control: curent ${a} A (${s.phases ? `${s.phases} ${s.phases === 1 ? "fază" : "faze"}` : 'faze încă necunoscute'}${this.maxKw() ? `, max ${this.maxKw()} kW` : ''})`);
    return a;
  }

  summaryIn(s, l) {
    const parts = [`${n2(s.kwh, l)} kWh`];
    if (s.cost != null) parts.push(`${n2(s.cost, l)} ${this.setting('currency') || 'EUR'}`);
    if (s.km) parts.push(`≈ ${n0(s.km, l)} km`);
    return parts.join(' · ');
  }
  summary(s) { return bi(this.summaryIn(s, 'ro'), this.summaryIn(s, 'en')); }
  car(s) { return bi(s.car_name ?? 'Mașina', s.car_name ?? 'The car'); }

  // Butoanele din notificare: cele mai probabile două mașini (Android arată cel mult două).
  carActions(s) {
    const since = this.now() - 90 * 86400e3;
    return this.q.likelyCars.all(since, 2).map(c => ({ action: `car:${c.id}`, title: c.name }));
  }
  askCar(s, again = false) {
    this.push?.notify(again ? 'remind' : 'connect',
      again ? bi('Ce mașină încarcă?', 'Which car is charging?') : bi('Mașină conectată', 'Car connected'),
      again ? bi('Încă nu știu a cui e sesiunea. Atinge mașina, ca să intre la ea în evidență.', 'I still don’t know whose session this is. Tap the car to log it.')
        : bi('Ce mașină e? Atinge-o mai jos sau deschide aplicația.', 'Which car is it? Tap it below or open the app.'),
      '/#/acum', { actions: this.carActions(s), session: s.id });
  }

  async tick() {
    const l = this.collector.live;
    // stația tace de 3 minute: anunțăm o singură dată
    if (!l.online && this.offlineSince && !this.offlineNotified && this.now() - this.offlineSince > 180_000) {
      this.offlineNotified = true;
      this.push?.notify('offline', bi('Stația nu răspunde', 'The station is not responding'),
        bi('De 3 minute nu mai răspunde pe Wi-Fi. Încărcarea poate continua; înregistrarea revine când se reconectează.',
          'No response over Wi-Fi for 3 minutes. Charging may continue; logging resumes when it reconnects.'));
    }
    if (!l.online || l.stale || !l.sessionId || this.busy) return;
    const r = l.reading;
    let s = this.q.session.get(l.sessionId);
    if (!s) return;
    this.busy = true;
    try {
      // limita de putere înainte de pornire, ca mașina nouă să nu tragă nicio clipă peste ea
      await this.applyLimit(s, r);
      if (this.fresh === s.id) { this.fresh = null; await this.onConnect(s, r); s = this.q.session.get(s.id); }
      await this.guessCar(s, r);
      if (!s.car_id && !s.ended_at && !this.reminded.has(s.id) && this.now() - s.started_at > REMIND_AFTER && r.status !== 0) {
        this.reminded.add(s.id);
        this.askCar(s, true);
      }
      // ținta: oprim când energia sesiunii a ajuns la ea (la ținte în km, energia din baterie)
      if (s.target_kwh && !s.target_done && s.kwh >= (s.target_meter ?? s.target_kwh) && r.started && r.status !== 0) {
        if (r.mode !== 0) return;
        await this.write(5010, 0);
        this.q.targetDone.run(this.now(), s.id);
        console.log(new Date().toISOString(), 'control: oprit la țintă', s.target_note ?? s.target_kwh);
        const cur = this.q.session.get(s.id);
        const note = s.target_note ? `${s.target_note} · ` : '';
        this.push?.notify('target', bi(`${cur.car_name ?? 'Mașina'}: ținta atinsă`, `${cur.car_name ?? 'The car'}: target reached`),
          bi(`${note}${this.summaryIn(cur, 'ro')}. Încărcarea s-a oprit.`, `${note}${this.summaryIn(cur, 'en')}. Charging stopped.`));
      }
      // pornirea programată
      if (s.start_at && this.now() >= s.start_at) {
        this.q.setStartAt.run(null, s.id);
        if (r.mode === 0 && r.status !== 0 && !(r.started && r.power > 0)) {
          await this.write(5010, 1);
          console.log(new Date().toISOString(), 'control: pornire programată');
          this.push?.notify('schedule', bi(`${s.car_name ?? 'Mașina'} a început să se încarce`, `${s.car_name ?? 'The car'} started charging`),
            bi(`Pornire programată la ${hm(s.start_at)}.`, `Scheduled start at ${hm(s.start_at)}.`));
        }
      }
    } finally { this.busy = false; }
  }

  // O mașină abia conectată. Dacă stația a rămas pe „oprit” de la sesiunea dinainte
  // (oprită la țintă, programată sau din buton), o pornim: altfel mașina nouă n-ar încărca.
  async onConnect(s, r) {
    if (r.mode === 0 && !r.started && this.setting('auto_start') !== '0') {
      await this.write(5010, 1);
      console.log(new Date().toISOString(), 'control: pornit la conectare (rămăsese oprită)');
    }
    if (!s.car_id) this.askCar(s);
  }

  // Obiceiurile mașinii: ținta, curentul și ora de pornire. Doar pe o sesiune deschisă
  // și doar ce nu e deja pus pentru ea.
  async applyCarDefaults(id) {
    const s = this.q.session.get(id);
    if (!s || s.ended_at || !s.car_id) return;
    const car = this.q.car.get(s.car_id);
    if (!car) return;
    const r = this.collector.live.reading;
    const manual = this.collector.live.online && r?.mode === 0;
    const done = [];
    if (!s.target_kwh) {
      const kwh = car.def_km && car.consumption ? car.def_km * car.consumption / 100 : car.def_kwh;
      if (kwh > s.kwh + 0.3) {
        const note = car.def_km && car.consumption ? `${car.def_km} km` : `${n0(kwh, 'ro')} kWh`;
        this.q.setTarget.run(Math.round(kwh * 100) / 100, note, car.def_km && car.consumption ? 1 : 0, id);
        done.push(bi(`oprește la ${note}`, `stop at ${note}`));
      }
    }
    if (manual && car.def_current && r.status !== 0) {
      const a = await this.applyLimit({ ...s, car_id: car.id }, r);
      if (a) done.push(bi(`${a} A`, `${a} A`));
    }
    if (manual && car.def_start && !s.start_at) {
      const at = nextAt(car.def_start, this.now());
      if (at - this.now() < DEF_START_WINDOW) { await this.schedule(id, at); done.push(bi(`pornește la ${car.def_start}`, `start at ${car.def_start}`)); }
    }
    if (done.length) console.log(new Date().toISOString(), `obiceiurile mașinii ${car.name}:`, done.map(d => d.ro).join(', '));
    return done;
  }

  // Pornire programată: ținem minte ora și, dacă încarcă acum, oprim până atunci.
  async schedule(id, at) {
    const r = this.collector.live.reading;
    if (!this.collector.live.online || !r) throw new Error('stația nu răspunde');
    if (r.mode !== 0) throw new Error('stația nu e în mod manual; programarea merge doar în manual');
    this.q.setStartAt.run(at, id);
    if (r.started) { await this.write(5010, 0); console.log(new Date().toISOString(), 'control: oprit până la', new Date(at).toISOString()); }
  }

  // Mașina după faze: fiecare mașină trage de obicei pe același număr de faze.
  // Dacă o singură mașină activă se potrivește, o punem noi; utilizatorul o poate schimba.
  async guessCar(s, r) {
    if (s.car_id || s.car_guess || !s.phases || r.power < 1000) return;
    const active = new Set(this.q.cars.all().filter(c => !c.archived && !c.guest).map(c => c.id));
    const usual = new Map();  // car_id → fazele cele mai dese
    for (const row of this.q.carPhases.all()) {
      if (!active.has(row.car_id)) continue;
      const u = usual.get(row.car_id);
      if (!u || row.n > u.n) usual.set(row.car_id, row);
    }
    const match = [...usual.values()].filter(u => u.phases === s.phases);
    if (match.length === 1) {
      this.q.guessSessionCar.run(match[0].car_id, s.id);
      console.log(new Date().toISOString(), `mașina ghicită după ${s.phases} faze: ${match[0].car_id}`);
      await this.applyCarDefaults(s.id);
    }
  }

  onStatus({ from, to }) {
    const id = this.collector.live.sessionId;
    const s = id && this.q.session.get(id);
    if (!s) return;
    // terminat: stația spune „Încărcat”. O singură dată pe sesiune: dacă mașina se trezește
    // și mai trage puțin, anunțăm iar doar dacă a mai intrat cel puțin 0,5 kWh.
    if (to === 3 && from === 2 && !s.target_done && (s.charged_kwh == null || s.kwh - s.charged_kwh >= 0.5)) {
      this.q.setChargedKwh.run(s.kwh, s.id);
      this.push?.notify('charged', bi(`${s.car_name ?? 'Mașina'} e încărcată`, `${s.car_name ?? 'The car'} is charged`), this.summary(s));
    }
  }
}
