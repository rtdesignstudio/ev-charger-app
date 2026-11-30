// Colectorul: transformă citirile periodice în sesiuni și eșantioane.
// Sesiunea = de la conectarea mașinii (status ≠ 0) până la deconectare (status = 0).
import { EventEmitter } from 'node:events';

const SAMPLE_EVERY = 15_000;   // ms între eșantioane de putere cât încarcă
const RESET_TOLERANCE = 0.05;  // kWh: cât poate rămâne în urmă contorul de sesiune al stației

export class Collector extends EventEmitter {
  // unplugGrace: cât trebuie să rămână „deconectată” ca s-o credem; o citire de 0 izolată
  // (mașina refăcând legătura, o sughițare) nu mai rupe sesiunea în două
  constructor({ q, read, interval = 5000, now = Date.now, unplugGrace = 45_000 }) {
    super();
    Object.assign(this, { q, read, interval, now, unplugGrace });
    this.unplugAt = null;
    this.session = null;       // rândul din `sessions` pentru sesiunea deschisă
    this.lastSampleTs = 0;
    this.lastStatus = null;
    this.live = { online: false, reading: null, error: null, at: null, sessionId: null };
    this.timer = null;
    this.fails = 0;            // eșecuri la rând
    this.history = [];         // ultimele citiri: { ok, ms }, pentru calitatea legăturii
  }

  // Calitatea legăturii cu stația din ultimele ~5 minute: timp de răspuns și pierderi.
  link() {
    const h = this.history;
    if (!h.length) return null;
    const ok = h.filter(x => x.ok);
    const lost = (h.length - ok.length) / h.length;
    const ms = ok.length ? Math.round(ok.reduce((a, x) => a + x.ms, 0) / ok.length) : null;
    const q = !this.live.online ? 'pierdut' : lost > 0.1 || ms > 1500 ? 'slab' : 'bun';
    return { q, ms, lost: Math.round(lost * 100), n: h.length };
  }
  #note(ok, ms) {
    this.history.push({ ok, ms });
    if (this.history.length > 60) this.history.shift();
  }

  start() {
    this.session = this.q.openSession.get() ?? null;
    const loop = async () => {
      await this.poll();
      this.timer = setTimeout(loop, this.interval);
    };
    loop();
  }

  stop() { clearTimeout(this.timer); }

  async poll() {
    const at = this.now();
    let r;
    const t0 = Date.now();
    try {
      r = await this.read();
    } catch (e) {
      this.#note(false, 0);
      // o singură citire pierdută pe Wi-Fi slab nu înseamnă că stația a dispărut:
      // păstrăm ultima stare și o marcăm „veche”; abia după 3 eșecuri la rând e offline
      if (++this.fails < 3 && this.live.online) {
        this.live = { ...this.live, stale: true, error: e.message };
        this.emit('live', this.live);
        return;
      }
      const wasOnline = this.live.online;
      this.live = { ...this.live, online: false, stale: false, error: e.message, at };
      if (wasOnline) { console.error(new Date(at).toISOString(), 'stația nu răspunde:', e.message); this.emit('offline'); }
      this.emit('live', this.live);
      return;
    }
    this.#note(true, Date.now() - t0);
    this.fails = 0;
    if (!this.live.online) { console.log(new Date(at).toISOString(), 'stația răspunde,', r.statusText); if (this.live.at) this.emit('online'); }
    const prev = this.live.reading;
    this.step(r, at);
    this.live = { online: true, stale: false, reading: r, error: null, at, okAt: at, sessionId: this.session?.id ?? null };  // okAt: ultima citire reușită, rămâne și când stația tace
    if (prev && prev.status !== r.status) this.emit('status', { from: prev.status, to: r.status, reading: r });
    this.emit('live', this.live);
  }

  // Logica sesiunii, separată de rețea ca să poată fi testată.
  step(r, at) {
    const plugged = r.status !== 0;

    // Mașina a fost deconectată și reconectată cât colectorul n-a mers (sau n-a apucat
    // să vadă status 0): stația a început o sesiune nouă, deci contoarele ei de sesiune
    // au pornit iar de la zero. Închidem sesiunea veche.
    // Atenție: după o sughițare (stația nu răspunde câteva secunde, apoi „Pornește”),
    // contoarele pot reveni puțin în urmă (sutimi de kWh, zeci de secunde). Asta NU e o
    // sesiune nouă, așa că cerem o scădere mare, nu una oarecare.
    if (this.session && plugged) {
      const s = this.session;
      const kwhDrop = s.station_kwh != null ? s.station_kwh - r.sessionKwh : 0;
      const stSecs = s.station_secs ?? s.charge_seconds;  // contorul stației, nu timpul nostru de încărcare
      const secDrop = stSecs != null ? stSecs - r.sessionSeconds : 0;
      const reset = r.totalKwh + RESET_TOLERANCE < s.meter_start
        || (kwhDrop > Math.max(0.5, s.station_kwh * 0.2) && secDrop > 300);
      if (reset) this.#close(s.updated_at ?? at);
    }

    if (!this.session && plugged) {
      // Pornim sesiunea. Dacă stația are deja energie în sesiune (colectorul a pornit
      // cu mașina conectată), dăm înapoi începutul și contorul cu cât știe stația.
      const meterStart = Math.round((r.totalKwh - r.sessionKwh) * 100) / 100;
      const startedAt = r.sessionKwh > 0 ? at - r.sessionSeconds * 1000 : at;
      const { lastInsertRowid } = this.q.insertSession.run(startedAt, meterStart, r.totalKwh, at);
      this.session = this.q.openSession.get();
      this.lastSampleTs = 0;
      this.emit('session-start', { id: Number(lastInsertRowid) });
    }

    if (this.session) {
      // după deconectare (cele 45 s de toleranță) unele stații își pun contoarele de sesiune pe zero:
      // nu lăsăm zerourile să șteargă timpul și energia sesiunii care tocmai s-a terminat
      // timpul de încărcare crește doar cât mașina trage curent: stația numără și cât stă pe „Încarcă” la 0 W
      // (mașina plină, stația repornită), deci adunăm doar pașii contorului ei făcuți cu putere
      const prev = this.session.charge_seconds, lastSt = this.session.station_secs;
      let secs;
      if (prev == null) secs = r.sessionKwh > 0 ? r.sessionSeconds : 0;  // găsită deja la încărcat: cât știe stația; nouă: de la zero
      else if (lastSt == null) secs = prev;                  // sesiune de dinainte de coloana station_secs
      else { const d = r.sessionSeconds - lastSt; secs = prev + (d > 0 && r.power > 50 ? d : 0); }
      this.q.setStationSecs.run(r.sessionSeconds, this.session.id);
      this.session.station_secs = r.sessionSeconds;
      const skwh = plugged ? r.sessionKwh : Math.max(r.sessionKwh, this.session.station_kwh ?? 0);
      this.q.updateSession.run(r.totalKwh, skwh, secs, r.power, at, this.session.id);
      Object.assign(this.session, {
        meter_end: r.totalKwh, station_kwh: skwh, charge_seconds: secs, updated_at: at,
        max_power: Math.max(this.session.max_power, r.power),
      });
      const phases = (r.powerL ?? []).filter(w => w > 300).length;
      if (r.power > 1000 && phases > (this.session.phases ?? 0)) {
        this.q.setSessionPhases.run(phases, this.session.id);
        this.session.phases = phases;
      }
      const changed = r.status !== this.lastStatus;
      if (changed || (r.power > 0 && at - this.lastSampleTs >= SAMPLE_EVERY)) {
        this.q.insertSample.run(this.session.id, at, r.power, r.current, r.status);
        this.lastSampleTs = at;
      }
    }

    if (this.session && !plugged) {
      this.unplugAt ??= at;
      if (at - this.unplugAt >= this.unplugGrace) { this.#close(this.unplugAt); this.unplugAt = null; }
    } else this.unplugAt = null;
    this.lastStatus = r.status;
  }

  #close(at) {
    const id = this.session.id;
    this.q.insertSample.run(id, at, 0, 0, 0);
    this.q.closeSession.run(at, id);
    this.session = null;
    this.emit('session-end', { id });
  }
}
