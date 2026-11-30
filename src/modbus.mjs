// Client Modbus TCP minimal: citire (funcția 3) și scriere a unui registru (funcția 6).
// Wi-Fi-ul stației e slab (ping de sute de ms, pachete pierdute), așa că fiecare cerere
// se mai încearcă o dată, pe o conexiune nouă, dacă prima n-a primit răspuns.
import net from 'node:net';

export class ModbusClient {
  constructor({ host, port = 502, unitId = 1, timeout = 4000 }) {
    Object.assign(this, { host, port, unitId, timeout });
    this.sock = null;
    this.tid = 0;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
  }

  async connect() {
    if (this.sock && !this.sock.destroyed && this.sock.readyState === 'open') return;
    this.close();
    await new Promise((resolve, reject) => {
      const s = net.connect({ host: this.host, port: this.port });
      const t = setTimeout(() => { s.destroy(); reject(new Error('connect timeout')); }, this.timeout);
      s.once('connect', () => { clearTimeout(t); resolve(); });
      s.once('error', e => { clearTimeout(t); reject(e); });
      s.on('data', d => this.#onData(d));
      s.on('close', () => this.#failAll(new Error('socket closed')));
      s.on('error', () => {});
      s.setNoDelay(true);
      this.sock = s;
    });
  }

  close() {
    if (this.sock) { this.sock.destroy(); this.sock = null; }
    this.buf = Buffer.alloc(0);
    this.#failAll(new Error('closed'));
  }

  #failAll(err) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  #onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 7) {
      const len = this.buf.readUInt16BE(4);
      if (this.buf.length < 6 + len) break;
      const frame = this.buf.subarray(0, 6 + len);
      this.buf = this.buf.subarray(6 + len);
      const tid = frame.readUInt16BE(0);
      const p = this.pending.get(tid);
      if (!p) continue;
      this.pending.delete(tid);
      clearTimeout(p.timer);
      const fn = frame[7];
      if (fn & 0x80) { p.reject(new Error(`modbus exception ${frame[8]}`)); continue; }
      if (fn === 6) { p.resolve(frame.readUInt16BE(10)); continue; }  // ecoul scrierii
      const n = frame[8] / 2;
      const regs = new Array(n);
      for (let i = 0; i < n; i++) regs[i] = frame.readUInt16BE(9 + i * 2);
      p.resolve(regs);
    }
  }

  async #retry(fn) {
    try { return await fn(); } catch (e) {
      if (/exception|confirmat/.test(e.message)) throw e;  // stația a răspuns: nu reîncercăm
      this.retries = (this.retries ?? 0) + 1;
      await new Promise(r => setTimeout(r, 300));
      return fn();
    }
  }

  readHolding(addr, qty) { return this.#retry(() => this.#request(3, addr, qty)); }

  // Funcția 6: scrie un singur registru; stația răspunde cu ecoul valorii scrise.
  async writeSingle(addr, value) {
    // scrierile 5010/5016 pun o valoare, nu adună: se pot repeta fără grijă
    const echo = await this.#retry(() => this.#request(6, addr, value));
    if (echo !== value) throw new Error(`stația a confirmat ${echo} în loc de ${value}`);
    return echo;
  }

  async #request(fn, addr, word) {
    await this.connect();
    const tid = this.tid = (this.tid + 1) & 0xffff;
    const req = Buffer.alloc(12);
    req.writeUInt16BE(tid, 0);
    req.writeUInt16BE(0, 2);
    req.writeUInt16BE(6, 4);
    req.writeUInt8(this.unitId, 6);
    req.writeUInt8(fn, 7);
    req.writeUInt16BE(addr, 8);
    req.writeUInt16BE(word, 10);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(tid);
        this.close();
        reject(new Error('read timeout'));
      }, this.timeout);
      this.pending.set(tid, { resolve, reject, timer });
      this.sock.write(req);
    });
  }
}

// Șir din registre: fiecare registru ține 2 caractere, octetul de jos primul.
function regsToString(regs) {
  let s = '';
  for (const r of regs) s += String.fromCharCode(r & 0xff, r >> 8);
  return s.replace(/\0.*$/s, '').trim();
}

export const STATUS = {
  0: 'Deconectat', 1: 'Conectat', 2: 'Încarcă', 3: 'Încărcat', 4: 'Așteaptă soarele',
  5: 'Așteaptă RFID', 6: 'Așteaptă start', 7: 'SOC mic', 8: 'Eroare împământare',
  9: 'Eroare contacte sudate', 10: 'Eroare CP', 11: 'Curent rezidual', 12: 'Subtensiune',
  13: 'Supratensiune', 14: 'Supraîncălzire', 20: 'Limită de încărcare', 21: 'Pornește',
  22: 'Comută pe 3 faze', 23: 'Comută pe 1 fază', 24: 'Oprește',
};
export const MODE = { 0: 'Manual', 1: 'Auto', 2: 'Programat' };

// Citește blocul 5000–5025 și îl traduce după lista oficială Victron v3.9.
export async function readStation(client) {
  const r = await client.readHolding(5000, 26);
  const g = a => r[a - 5000];
  const status = g(5015);
  return {
    serial: regsToString(r.slice(1, 7)),
    // versiunea e scrisă cu cifre hexazecimale: 0x10 înseamnă „.10”, nu „.16”
    firmware: `${g(5007).toString(16)}.${(g(5008) >> 8).toString(16).padStart(2, '0')}`,
    mode: g(5009),
    started: g(5010) === 1,
    powerL: [g(5011), g(5012), g(5013)],
    power: g(5014),
    status,
    statusText: STATUS[status] ?? `Status ${status}`,
    setCurrent: g(5016),
    maxCurrent: g(5017),
    current: g(5018) / 10,
    sessionSeconds: g(5019) * 65536 + g(5020),
    sessionKwh: g(5021) / 100,
    totalKwh: (g(5023) * 65536 + g(5024)) / 100,
  };
}
