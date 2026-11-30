#!/usr/bin/env node
// Simulated Victron EV Charging Station (Modbus TCP), to try the app without a real station.
// Stație simulată, ca să încerci aplicația fără stație.
//
//   node tools/simulator.mjs                 # listens on 127.0.0.1:1502
//   EVCS_HOST=127.0.0.1 EVCS_PORT=1502 node server.mjs
//
// Keys: c = plug / unplug the car, q = quit. Time runs 60× faster, so a charge takes minutes.
// Taste: c = conectează / deconectează mașina, q = ieșire. Timpul merge de 60 de ori mai repede.
import net from 'node:net';

const PORT = Number(process.env.SIM_PORT ?? 1502);
const PHASES = Number(process.env.SIM_PHASES ?? 1);   // fazele mașinii
const CAR_KWH = Number(process.env.SIM_CAR_KWH ?? 20); // cât mai încape în baterie
const SPEED = Number(process.env.SIM_SPEED ?? 60);
const VOLT = 232;

const s = { connected: true, started: false, mode: 0, setCurrent: 16, maxCurrent: 32, status: 6,
  power: 0, sessionWh: 0, sessionSec: 0, totalWh: 1_234_000 };

function tick(dt) {  // dt în secunde simulate
  if (!s.connected) { Object.assign(s, { status: 0, power: 0 }); return; }
  if (s.sessionWh >= CAR_KWH * 1000) { Object.assign(s, { status: 3, power: 0 }); return; }
  if (!s.started) { Object.assign(s, { status: 6, power: 0 }); return; }
  s.status = 2;
  s.power = Math.round(s.setCurrent * VOLT * PHASES * (0.97 + Math.random() * 0.03));
  s.sessionWh += s.power * dt / 3600;
  s.totalWh += s.power * dt / 3600;
  s.sessionSec += dt;
}
setInterval(() => tick(SPEED), 1000);

function regs() {
  const per = PHASES ? Math.round(s.power / PHASES) : 0;
  const total = Math.round(s.totalWh / 10), ses = Math.round(s.sessionWh / 10), sec = Math.round(s.sessionSec);
  return {
    5000: 0xc024, 5007: 0x02, 5008: 0x1000, 5009: s.mode, 5010: s.started ? 1 : 0,
    5011: per, 5012: PHASES > 1 ? per : 0, 5013: PHASES > 2 ? per : 0, 5014: s.power,
    5015: s.status, 5016: s.setCurrent, 5017: s.maxCurrent,
    5018: s.status === 2 ? s.setCurrent * 10 : 0,
    5019: Math.floor(sec / 65536), 5020: sec % 65536, 5021: ses & 0xffff,
    5023: Math.floor(total / 65536), 5024: total % 65536,
  };
}

function write(addr, v) {
  if (addr === 5010) s.started = v === 1;
  else if (addr === 5016) s.setCurrent = Math.max(6, Math.min(s.maxCurrent, v));
  else if (addr === 5009) s.mode = v;
  console.log(`write ${addr} = ${v}`);
}

net.createServer(sock => {
  let buf = Buffer.alloc(0);
  sock.on('error', () => {});
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 12) {
      const len = buf.readUInt16BE(4) + 6;
      if (buf.length < len) break;
      const b = buf.subarray(0, len); buf = buf.subarray(len);
      const fc = b[7], addr = b.readUInt16BE(8), val = b.readUInt16BE(10);
      if (fc === 6) { write(addr, val); sock.write(b); continue; }
      const r = regs(), n = val, out = Buffer.alloc(9 + n * 2);
      b.copy(out, 0, 0, 4); out.writeUInt16BE(3 + n * 2, 4); out[6] = b[6]; out[7] = 3; out[8] = n * 2;
      for (let i = 0; i < n; i++) out.writeUInt16BE((r[addr + i] ?? 0) & 0xffff, 9 + i * 2);
      sock.write(out);
    }
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Simulated station on 127.0.0.1:${PORT}. Keys: c = plug/unplug, q = quit`));

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
  process.stdin.on('data', k => {
    if (k === 'q' || k === '\u0003') process.exit(0);
    if (k === 'c') {
      s.connected = !s.connected;
      if (s.connected) Object.assign(s, { sessionWh: 0, sessionSec: 0, started: false });
      console.log(s.connected ? 'car plugged in' : 'car unplugged');
    }
  });
}
