// Graficul de putere: o scenă neagră, curba puterii albă, energia acumulată cu roșu.
// Se desenează animat o singură dată; actualizările live doar redesenează.

import { t } from './i18n.js';

const NS = 'http://www.w3.org/2000/svg';
let uid = 0;

// Curbă netedă care nu depășește datele (interpolare monotonă Fritsch–Carlson).
function smoothPath(P) {
  const n = P.length;
  if (n < 2) return '';
  if (n === 2) return `M${P[0][0]},${P[0][1]}L${P[1][0]},${P[1][1]}`;
  const dx = [], dy = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = P[i + 1][0] - P[i][0]; dy[i] = P[i + 1][1] - P[i][1]; m[i] = dx[i] ? dy[i] / dx[i] : 0; }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${P[0][0].toFixed(1)},${P[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(P[i][0] + h).toFixed(1)},${(P[i][1] + t[i] * h).toFixed(1)} ${(P[i + 1][0] - h).toFixed(1)},${(P[i + 1][1] - t[i + 1] * h).toFixed(1)} ${P[i + 1][0].toFixed(1)},${P[i + 1][1].toFixed(1)}`;
  }
  return d;
}

// Rărește la cel mult `max` puncte, păstrând vârfurile din fiecare interval.
function thin(pts, max) {
  if (pts.length <= max) return pts;
  const out = [pts[0]], step = (pts.length - 2) / (max - 2);
  for (let i = 0; i < max - 2; i++) {
    const a = Math.floor(1 + i * step), b = Math.floor(1 + (i + 1) * step);
    let best = pts[a];
    for (let j = a; j < b; j++) if (pts[j].power > best.power) best = pts[j];
    out.push(best);
  }
  out.push(pts.at(-1));
  return out;
}

// Eșantioanele se scriu la 15 s doar cât curge curent. O pauză mai lungă înainte de un zero
// înseamnă că puterea a căzut imediat după ultimul punct: punem zeroul acolo, nu la capătul pauzei,
// ca linia să cadă vertical, nu să coboare lin ore întregi. La fel la reluare.
const STEP = 15_000, GAP = 45_000;
export function fillGaps(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (b.ts - a.ts > GAP) {
      if (a.power > 0 && b.power <= 0) out.push({ ts: a.ts + STEP, power: 0, current: 0, status: b.status });
      else if (a.power <= 0 && b.power > 0) out.push({ ts: b.ts - STEP, power: 0, current: 0, status: a.status });
    }
    out.push(b);
  }
  return out;
}

// Curba netedă pe porțiunile în care încarcă; căderile și pornirile rămân drepte.
function stepPath(shown, P) {
  let d = '', run = [];
  const flush = () => {
    if (!run.length) return;
    const seg = run.length === 1 ? `M${run[0][0].toFixed(1)},${run[0][1].toFixed(1)}` : smoothPath(run);
    d += d ? seg.replace(/^M/, 'L') : seg;
    run = [];
  };
  shown.forEach((p, i) => {
    if (p.power > 0) { run.push(P[i]); return; }
    flush();
    d += `${d ? 'L' : 'M'}${P[i][0].toFixed(1)},${P[i][1].toFixed(1)}`;
  });
  flush();
  return d;
}

export class PowerChart {
  // opts: { fmt: {kw, kwh, lei, time, num1}, live, onHover(point|null) }
  constructor(el, opts) {
    this.el = el;
    this.o = opts;
    this.id = `pc${++uid}`;
    this.animated = false;
    this.hoverX = null;
    el.classList.add('stage-chart');
    el.addEventListener('mousemove', e => this.#hover(e));
    el.addEventListener('mouseleave', () => { this.hoverX = null; this.#clearHover(); });
    el.addEventListener('touchmove', e => { this.#hover(e.touches[0]); }, { passive: true });
    el.addEventListener('touchend', () => { this.hoverX = null; this.#clearHover(); });
  }

  // samples: [{ts, power, current, status}], totalKwh: energia sesiunii la ultimul punct, price: lei/kWh
  // selfW: ce consumă mașina pentru ea cât se încarcă (W); se arată ca o fâșie la baza curbei
  set(samples, { totalKwh = null, price = null, live = false, selfW = 0 } = {}) {
    this.selfW = selfW > 0 ? selfW : 0;
    let pts = samples.filter(s => s.ts).sort((a, b) => a.ts - b.ts);
    if (pts.length > 1) pts = fillGaps(pts);
    this.price = price;
    this.live = live;
    if (pts.length < 2) {
      this.el.innerHTML = `<div class="stage-empty">${live ? t('Curba apare după primele minute de încărcare.', 'The curve appears after the first few minutes of charging.') : t('Nu sunt destule date pentru grafic.', 'Not enough data for a chart.')}</div>`;
      this.pts = null;
      return;
    }
    // energia acumulată: integrala puterii, ancorată ca să ajungă la totalul sesiunii
    let acc = 0;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      const dt = (pts[i].ts - pts[i - 1].ts) / 3600e3;
      acc += ((pts[i].power + pts[i - 1].power) / 2000) * dt;
      cum.push(acc);
    }
    const offset = totalKwh != null ? Math.max(0, totalKwh - acc) : 0;
    // timpul de încărcare acumulat (s): doar intervalele în care mașina trage peste 300 W, ca pe server
    const chg = [0];
    for (let i = 1; i < pts.length; i++) chg.push(chg[i - 1] + (pts[i - 1].power > 300 ? (pts[i].ts - pts[i - 1].ts) / 1000 : 0));
    this.pts = pts.map((p, i) => ({ ...p, kwh: offset + cum[i], chg: chg[i] }));
    // s-a terminat: graficul se oprește puțin după cădere, nu se întinde până acum
    // „gata” = ultimul eșantion cu încărcare adevărată (> 300 W): trezirile scurte ale mașinii pline (9 W, 95 W) nu contează
    const k = this.pts.findLastIndex(p => p.power > 300);
    this.endedAt = k >= 0 && k < this.pts.length - 1 ? this.pts[k + 1].ts : null;
    this.until = null;
    if (this.endedAt) {
      const t0 = this.pts[0].ts, pad = Math.max(120e3, (this.endedAt - t0) * 0.04);
      if (this.pts.at(-1).ts > this.endedAt + pad) this.until = this.endedAt + pad;
    }
    this.#draw();
  }

  #draw() {
    const pts = this.pts, f = this.o.fmt;
    const W = Math.max(320, this.el.clientWidth || 900);
    const H = W < 600 ? 220 : 260;
    const L = 0, R = W < 600 ? 40 : 58, T = 26, B = 30;
    const t0 = pts[0].ts, t1 = this.until ?? pts.at(-1).ts;
    const maxP = Math.max(...pts.map(p => p.power));
    // vârful aproape de sus: cu ×1,15 un vârf de 5,3 kW cerea scara până la 7 kW și lăsa un gol deasupra
    const topP = Math.max(2000, Math.ceil((maxP * 1.04) / 1000) * 1000);
    // energia: de la baza graficului (prima valoare) până aproape de vârf (ultima),
    // ca să se vadă creșterea chiar dacă sesiunea avea deja kWh la primul punct
    const e0 = pts[0].kwh, e1 = Math.max(e0 + 0.01, pts.at(-1).kwh);
    const x = t => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R);
    const y = w => T + (1 - w / topP) * (H - T - B);
    const ye = e => T + 14 + (1 - (e - e0) / (e1 - e0)) * (H - T - B - 14);
    Object.assign(this, { W, H, L, R, T, B, x, y, ye, t0, t1 });

    // rărit pe fiecare porțiune de încărcare, ca zerourile (căderile) să rămână
    const vis = pts.filter(p => p.ts <= t1);
    if (this.until) vis.push({ ...pts.at(-1), ts: t1, power: 0 });
    const budget = Math.min(600, Math.floor(W / 2)), shown = [];
    let run = [];
    const flushRun = () => { if (run.length) shown.push(...thin(run, Math.max(2, Math.round(budget * run.length / vis.length)))); run = []; };
    for (const p of vis) { if (p.power > 0) run.push(p); else { flushRun(); shown.push(p); } }
    flushRun();
    const P = shown.map(p => [x(p.ts), y(p.power)]);
    const line = stepPath(shown, P);
    const area = `${line}L${P.at(-1)[0].toFixed(1)},${y(0)}L${P[0][0].toFixed(1)},${y(0)}Z`;
    const E = shown.map(p => [x(p.ts), ye(p.kwh)]);

    // grilă: kW în dreapta
    const step = topP <= 4000 ? 1000 : topP <= 12000 ? 2000 : topP <= 30000 ? 5000 : 10000;
    let grid = '';
    for (let w = step; w < topP; w += step) {
      grid += `<line class="g" x1="${L}" x2="${W - R}" y1="${y(w)}" y2="${y(w)}"/>
        <text class="ax" x="${W - R + 10}" y="${y(w) + 4}">${w / 1000} kW</text>`;
    }
    // timp jos
    const span = t1 - t0, hour = 3600e3;
    const tick = span > 12 * hour ? 3 * hour : span > 5 * hour ? hour : span > 2 * hour ? 30 * 60e3 : span > 40 * 60e3 ? 15 * 60e3 : span > 10 * 60e3 ? 5 * 60e3 : 60e3;
    let ticks = '';
    for (let t = Math.ceil(t0 / tick) * tick; t <= t1; t += tick) {
      const xx = x(t);
      if (xx < 64 || xx > W - R - 64) continue;
      ticks += `<line class="tk" x1="${xx}" x2="${xx}" y1="${y(0)}" y2="${y(0) + 5}"/><text class="ax" x="${xx}" y="${H - 8}" text-anchor="middle">${f.time(t)}</text>`;
    }
    // vârful
    const peak = pts.reduce((a, b) => (b.power > a.power ? b : a));
    const px = x(peak.ts), py = y(peak.power);
    const peakAnchor = px > W - R - 90 ? 'end' : px < 90 ? 'start' : 'middle';
    const last = P.at(-1), lastE = E.at(-1);
    // eticheta vârfului sub punct dacă s-ar suprapune cu eticheta energiei
    const peakBelow = false;
    const pkY = peakBelow ? py + 22 : py - 12;
    // media: energia împărțită la timpul în care chiar a încărcat (intervale cu putere > 0)
    let eSum = 0, tSum = 0;
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].power <= 0 || pts[i - 1].power <= 0) continue;
      const dt = pts[i].ts - pts[i - 1].ts;
      eSum += ((pts[i].power + pts[i - 1].power) / 2) * dt;
      tSum += dt;
    }
    const avg = tSum ? eSum / tSum : null;
    this.avg = avg;
    const ya = avg != null ? y(avg) : null;
    const id = this.id, anim = !this.animated;
    // fâșia consumului propriu: doar dacă încape vizibil sub curbă
    const self = this.selfW && this.selfW < maxP * 0.8 ? this.selfW : 0;

    this.el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="${anim ? 'anim' : ''}">
      <defs>
        <linearGradient id="${id}a" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#1fa463" stop-opacity=".22"/>
          <stop offset=".45" stop-color="#1fa463" stop-opacity=".07"/>
          <stop offset="1" stop-color="#1fa463" stop-opacity="0"/>
        </linearGradient>
        <linearGradient id="${id}e" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#c8321e" stop-opacity=".3"/>
          <stop offset="1" stop-color="#c8321e" stop-opacity="1"/>
        </linearGradient>
        <pattern id="${id}h" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" class="hatch"/></pattern>
        <clipPath id="${id}s"><path d="${area}"/></clipPath>
        <clipPath id="${id}c"><rect class="reveal" x="0" y="0" width="${W}" height="${H}"/></clipPath>
      </defs>
      ${grid}
      <line class="base" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>
      <g clip-path="url(#${id}c)">
        <path class="area" d="${area}" fill="url(#${id}a)"/>
        <path class="pline" d="${line}"/>
        ${self ? `<g clip-path="url(#${id}s)"><rect class="selfband" x="${L}" y="${y(self)}" width="${W - R - L}" height="${y(0) - y(self)}" fill="url(#${id}h)"/>
          <line class="selfline" x1="${L}" x2="${W - R}" y1="${y(self)}" y2="${y(self)}"/></g>` : ''}
      </g>
      ${self ? `<text class="sw" x="${(P.find((_, i) => shown[i].power > self * 2)?.[0] ?? L) + 8}" y="${y(self) - 6}">${f.num1(self / 1000)} kW ${t('pierderi', 'losses')}</text>` : ''}
      ${avg != null ? `<g class="avg"><line x1="${L}" x2="${W - R}" y1="${ya}" y2="${ya}"/>        <text class="av" x="${px > W - R - 230 ? L : W - R}" y="${pkY}" text-anchor="${px > W - R - 230 ? 'start' : 'end'}">${t('medie', 'avg')} ${f.kw(avg)} kW</text></g>` : ''}
      <g class="peak">
        <circle cx="${px}" cy="${py}" r="3.5"/>
         <text class="pk" x="${px}" y="${pkY}" text-anchor="${peakAnchor}">max ${f.kw(peak.power)} kW</text>
      </g>
      ${this.endedAt ? (() => { const ex = x(this.endedAt), y0 = y(0), left = ex > 110;
        return `<g class="done"><circle cx="${ex}" cy="${y0}" r="3.5"/><text class="pk" x="${left ? ex - 9 : ex + 9}" y="${y0 - 9}" text-anchor="${left ? 'end' : 'start'}">${t('gata la', 'done at')} ${f.time(this.endedAt)}</text></g>`; })() : ''}
      ${this.live && pts.at(-1).power > 0 ? `<g class="livedot"><circle class="ring" cx="${last[0]}" cy="${last[1]}" r="5"/><circle cx="${last[0]}" cy="${last[1]}" r="4.5"/></g>` : ''}
      <text class="ax" x="${L}" y="${H - 8}">${f.time(t0)}</text>
      <text class="ax" x="${W - R}" y="${H - 8}" text-anchor="end">${this.live && !this.until ? t('acum', 'now') : f.time(t1)}</text>
      ${ticks}
      <g class="hov" style="display:none">
        <line class="hl" y1="${T - 10}" y2="${y(0)}"/>
        <circle class="hd" r="5"/>
      </g>
    </svg>`;
    this.animated = true;
    if (this.hoverX != null) this.#showAt(this.hoverX);
  }

  #hover(e) {
    if (!this.pts) return;
    const svg = this.el.querySelector('svg');
    const box = svg.getBoundingClientRect();
    this.hoverX = (e.clientX - box.left) * (this.W / box.width);
    this.#showAt(this.hoverX);
  }

  #showAt(px) {
    const { pts, x, y, ye, W, R, L } = this;
    const clamped = Math.min(Math.max(px, L), W - R);
    const t = this.t0 + ((clamped - L) / (W - R - L)) * (this.t1 - this.t0);
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].ts < t) lo = mid; else hi = mid; }
    const p = Math.abs(pts[lo].ts - t) < Math.abs(pts[hi].ts - t) ? pts[lo] : pts[hi];
    const g = this.el.querySelector('.hov');
    if (!g) return;
    g.style.display = '';
    const bx = x(p.ts);
    g.querySelector('.hl').setAttribute('x1', bx);
    g.querySelector('.hl').setAttribute('x2', bx);
    const d = g.querySelector('.hd'); d.setAttribute('cx', bx); d.setAttribute('cy', y(p.power));
    this.el.classList.add('hovering');
    this.o.onHover?.({ ...p, cost: this.price != null ? p.kwh * this.price : null });
  }

  #clearHover() {
    const g = this.el.querySelector('.hov');
    if (g) g.style.display = 'none';
    this.el.classList.remove('hovering');
    this.o.onHover?.(null);
  }

  redraw() { if (this.pts) this.#draw(); }
}
