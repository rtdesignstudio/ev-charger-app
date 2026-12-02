// Stația EV: interfața. Fără framework: rute pe hash, randare din șabloane, SSE pentru live.
import { PowerChart, fillGaps } from './chart.js';
import { LANG, LOC, t, setLang } from './i18n.js';

const $ = s => document.querySelector(s);
const main = $('#main');
// ?simplu=1 (sau 0) în adresă pornește ecranul simplu pe acest dispozitiv; ?masina=ID îi pune mașina
{ const q = new URLSearchParams(location.search);
  if (q.has('simplu')) {
    try { localStorage.setItem('simple', q.get('simplu') === '0' ? '0' : '1'); if (/^\d+$/.test(q.get('masina') ?? '')) localStorage.setItem('simpleCar', q.get('masina')); } catch {}
    history.replaceState(null, '', location.pathname + location.hash);
  } }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ——— formatare ———
const nf = (d) => new Intl.NumberFormat(LOC, { minimumFractionDigits: d, maximumFractionDigits: d });
const N0 = nf(0), N1 = nf(1), N2 = nf(2);
const kw = w => N2.format((w ?? 0) / 1000);
const kwh = v => v == null ? '—' : N2.format(v);
const lei = v => v == null ? '—' : N2.format(v);
// Valuta e doar afișare: tarifele și prețurile se scriu direct în valuta aleasă în Setări.
const CURRENCIES = ['MDL', 'EUR', 'USD', 'RON'];
const CUR = () => st.settings?.currency || 'EUR';
// cât face o unitate în lei, doar ca lista implicită de comparații să aibă prețuri potrivite
const MDL_RATE = { MDL: 1, EUR: 19.5, USD: 17.5, RON: 3.9 };
const nice = v => { const p = 10 ** Math.max(0, Math.floor(Math.log10(v)) - 1); return Math.round(v / p) * p; };
const MONTHS = LANG === 'en'
  ? ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  : ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie'];
const DAYS = LANG === 'en' ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] : ['dum', 'lun', 'mar', 'mie', 'joi', 'vin', 'sâm'];
const pad = n => String(n).padStart(2, '0');
const hm = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayLabel = t => { const d = new Date(t); return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`; };
const fullDate = t => { const d = new Date(t); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
function dur(ms) {
  if (ms == null || ms < 0) return '—';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${pad(m % 60)} min`;
}
const dateInput = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const FMT = { kw, kwh, lei, time: hm, num1: v => N1.format(v) };

const ICON = {
  car: '<img class="car-ic" src="img/car-toy-side.png" alt="">',
  carBig: '<img class="car-toy" src="img/car-toy-side.png" alt="">',
  warn: '<svg class="i" viewBox="0 0 24 24"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/></svg>',
};

// „1 sesiune”, „3 sesiuni”, „25 de sesiuni”
// (în engleză: „1 session”, „25 sessions”)
const plural = (n, one, many) => n === 1 ? `1 ${one}` : `${N0.format(n)} ${LANG === 'ro' && n >= 20 && (n % 100 === 0 || n % 100 >= 20) ? 'de ' : ''}${many}`;
const nSes = n => plural(n, t('sesiune', 'session'), t('sesiuni', 'sessions'));

// ——— API ———
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', 'x-lang': LANG }, body: opts.body && JSON.stringify(opts.body) });
  const j = await r.json();
  // schimbările cer parola: o cerem o dată și reluăm cererea
  if (r.status === 401 && j.auth === 'required' && !opts.retried) { await askPassword(); return api(path, { ...opts, retried: true }); }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// ——— parola pentru schimbări ———
async function loadMe() { try { st.me = await (await fetch('/api/me')).json(); } catch {} applyAccess(); updateFoot(); }
// Setări: doar pentru cine e autentificat (pentru ceilalți oricum nu se poate schimba nimic)
const canEdit = () => !st.me.protected || st.me.authed;
function applyAccess() {
  const a = document.querySelector('#nav a[data-r="setari"]');
  if (a) a.style.display = canEdit() ? '' : 'none';
  if (current?.key === 'setari' && !canEdit()) location.hash = '#/acum';
}
// înainte de o încărcare de fișier (fetch direct), ne asigurăm că avem voie
async function ensureAuth() { if (st.me.protected && !st.me.authed) await askPassword(); }
let pwWait = null;
function askPassword() {
  if (pwWait) return pwWait;
  pwWait = new Promise((resolve, reject) => {
    const d = document.createElement('dialog');
    d.className = 'dlg';
    d.innerHTML = `<div class="dlg-h"><b>${t('Intră', 'Sign in')}</b><button class="dlg-x" aria-label="${t('Închide', 'Close')}">×</button></div>
      <form class="form login"><p class="sub">${st.me.private ? t('Aplicația e privată: intră cu utilizatorul și parola.', 'This app is private: sign in with your username and password.') : t('Oricine poate vedea aplicația. Ca să schimbi ceva (pornește/oprește, curentul, setările), intră cu utilizatorul și parola.', 'Anyone can view the app. To change something (start/stop, current, settings), sign in with your username and password.')}</p>
      <label>${t('Utilizator', 'Username')}<input name="user" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>${t('Parola', 'Password')}<input type="password" name="pw" autocomplete="current-password" required></label>
      <button class="btn fill">${t('Intră', 'Sign in')}</button><div class="err"></div>
      <small class="mute">${t('Rămâi autentificat 30 de zile pe acest dispozitiv.', 'You stay signed in for 30 days on this device.')}</small></form>`;
    document.body.append(d);
    const done = ok => { d.close(); d.remove(); pwWait = null; ok ? resolve() : reject(new Error(t('Fără parolă nu se poate schimba nimic.', 'Nothing can be changed without the password.'))); };
    d.querySelector('.dlg-x').addEventListener('click', () => done(false));
    d.addEventListener('cancel', e => { e.preventDefault(); done(false); });
    d.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lang': LANG }, body: JSON.stringify({ user: e.target.user.value, password: e.target.pw.value }) });
      if (r.ok) { st.me.authed = true; applyAccess(); updateFoot(); return done(true); }
      d.querySelector('.err').textContent = (await r.json()).error;
      e.target.pw.select();
    });
    d.showModal();
    d.querySelector('input').focus();
  });
  return pwWait;
}
async function logout() { await fetch('/api/logout', { method: 'POST' }); if (st.me.private) return location.reload(); await loadMe(); }
// aplicația privată, fără autentificare: doar ecranul de intrare
function lockScreen() {
  document.body.classList.add('locked');
  $('#main').innerHTML = `<div class="view lock">
    <h1 class="tt">${t('Intră', 'Sign in')}</h1>
    <p class="sub">${t('Aplicația e privată: ca să vezi încărcările, intră cu utilizatorul și parola.', 'This app is private: sign in with your username and password to see the charging.')}</p>
    <button class="btn fill" id="lockIn">${t('Intră', 'Sign in')}</button></div>`;
  const go = () => askPassword().then(() => location.reload()).catch(() => {});
  $('#lockIn').addEventListener('click', go);
  go();
}

// ——— stare ———
const st = { me: { protected: false, authed: true }, live: null, cars: [], sessions: [], settings: { fuel_l100: 10 }, year: null, liveSamples: [], liveSessionId: null };
const photoUrl = name => name ? `/photos/${encodeURIComponent(name)}` : null;

async function loadCommon() {
  [st.cars, st.sessions, st.settings] = await Promise.all([api('/api/cars'), api('/api/sessions'), api('/api/settings')]);
  applyBrand();
  updateNav();
}

// numele și logoul aplicației, din Setări (implicit: Stația EV și simbolul RT)
function applyBrand() {
  const name = st.settings.app_name || t('Stația EV', 'EV Charger');
  const logo = st.settings.logo ? `/photos/${st.settings.logo}` : 'img/logo.svg';
  document.querySelectorAll('.appname').forEach(e => { e.textContent = name; });
  document.querySelectorAll('.brand .logo, .mbrand .logo').forEach(e => { if (e.getAttribute('src') !== logo) e.src = logo; });
  document.title = name;
}

// textul „Gata” (comparat în cod: folosim mereu constanta, în limba aleasă)
const DONE_LABEL = t('Gata', 'Done');
const STOPPED_LABEL = t('Oprită', 'Stopped');
// numele stărilor stației în engleză (serverul le trimite în română, în statusText)
const STATUS_EN = { 0: 'Disconnected', 1: 'Connected', 2: 'Charging', 3: 'Charged', 4: 'Waiting for sun', 5: 'Waiting for RFID',
  6: 'Waiting for start', 7: 'Low SOC', 8: 'Ground fault', 9: 'Welded contacts', 10: 'CP input test error',
  11: 'Residual current detected', 12: 'Undervoltage', 13: 'Overvoltage', 14: 'Overheating', 20: 'Charging limit',
  21: 'Starting charge', 22: 'Switching to 3 phases', 23: 'Switching to 1 phase', 24: 'Stopping charge' };
// „Încarcă” la 0 kW mai mult de un minut înseamnă că mașina nu cere curent: o spunem așa
function statusLabel(l) {
  const r = l.reading;
  // aceleași cuvinte pe ecranul complet, pe cel simplu și în bara laterală: Liberă, Conectată, Încarcă, Oprită, Gata
  if (r.status === 0) return t('Liberă', 'Available');
  if (r.status === 3) return DONE_LABEL;
  if (r.status === 6) return STOPPED_LABEL;  // „Așteaptă start” la Victron: cineva a oprit-o
  if (r.status === 1) return !r.started && l.session && Date.now() - l.session.started_at > 60e3 ? STOPPED_LABEL : t('Conectată', 'Plugged in');
  if (r.status === 21) return t('Pornește…', 'Starting…');
  if (r.status === 24) return t('Se oprește…', 'Stopping…');
  if (r.status === 2 && r.power < 50) {
    const lastP = st.liveSamples.findLast(p => p.power > 300)?.ts ?? l.session?.started_at ?? 0;
    // a încărcat deja ceva și s-a oprit: e gata; altfel mașina încă n-a cerut curent
    if (Date.now() - lastP > 60e3) return (l.session?.kwh ?? 0) > 0.5 ? DONE_LABEL : t('Așteaptă mașina', 'Waiting for the car');
  }
  return LANG === 'en' ? (STATUS_EN[r.status] ?? r.statusText) : r.statusText;
}
// când s-a oprit curentul în sesiunea de acum (ultimul eșantion cu putere)
const doneAt = s => { const t = st.liveSamples.findLast(p => p.power > 300)?.ts;  // > 300 W: fără trezirile scurte ale mașinii pline
  return t ? t + 15e3 : s?.target_done ?? null; };

function updateNav() {
  const unassigned = st.sessions.filter(s => !s.car_id && s.ended_at).length;
  $('#navSes').innerHTML = unassigned ? `<span class="red">${unassigned} ${t('fără mașină', 'without a car')}</span>` : (st.sessions.length || '');
  $('#navCars').textContent = st.cars.filter(c => !c.archived && !c.guest).length || '';
  const p = st.live?.price;
  $('#navPrice').textContent = p != null ? `${N2.format(p)} ${CUR()}` : '';
  const r = st.live?.reading;
  $('#navAcum').textContent = st.live?.online && r ? (r.power > 0 ? `${kw(r.power)} kW` : statusLabel(st.live).toLowerCase()) : '';
  // valul verde de sus, doar cât încarcă efectiv
  document.body.classList.toggle('charging', !!(st.live?.online && r?.power > 0));
  // bara de sus de pe telefon: puterea live
  const ml = $('#mbarLive');
  if (ml) ml.innerHTML = !st.live ? '' : !st.live.online ? '<span class="dot off"></span><span class="red">offline</span>'
    : `<span class="dot ${r.power > 0 ? 'pulse' : ''}"></span>${r.power > 0 ? `<b>${kw(r.power)}</b> kW` : esc(statusLabel(st.live).toLowerCase())}`;
  renderSide();
}

function updateFoot() {
  const l = st.live;
  if (!l) return;
  const r = l.reading;
  const k = l.link;
  const bars = q => `<span class="sig ${q}" title="${t('Wi-Fi stație', 'Station Wi-Fi')}: ${q}"><i></i><i></i><i></i></span>`;
  const qName = q => LANG === 'en' ? ({ bun: 'good', slab: 'weak', pierdut: 'lost' })[q] ?? q : q;
  const linkTxt = k ? `${bars(k.q)}Wi-Fi ${qName(k.q)}${k.ms != null ? ` · ${N0.format(k.ms)} ms` : ''}${k.lost ? ` · ${k.lost}% ${t('pierdute', 'lost')}` : ''}` : '';
  $('#foot').innerHTML = l.online
    ? `<span class="dot ${r?.power > 0 ? 'pulse' : ''}"></span>${t('Stația răspunde', 'Station online')}${l.stale ? ` <span class="mute">(${t('reîncerc…', 'retrying…')})</span>` : ''}<br>${linkTxt ? `${linkTxt}<br>` : ''}${st.me.authed ? `${esc(l.station)} · fw ${esc(r?.firmware)}${r?.serial ? ` · ${esc(r.serial)}` : ''}<br>` : ''}${r?.totalKwh != null ? `${t('contor', 'meter')} ${N0.format(r.totalKwh)} kWh · ` : ''}${t('citit la', 'read at')} ${hm(l.at)}:${pad(new Date(l.at).getSeconds())}`
    : `<span class="dot off"></span><span class="red">${t('Stația nu răspunde', 'Station not responding')}</span><br>${esc(l.station)}<br>${esc(l.error || '')}`;
  // cine poate schimba: doar citire sau autentificat
  if (st.me.protected) $('#foot').insertAdjacentHTML('beforeend', st.me.authed
    ? `<div class="authl">${t('Autentificat', 'Signed in')} · <button class="lnk" data-logout>${t('ieși', 'sign out')}</button></div>`
    : `<div class="authl">${t('Doar citire', 'Read-only')} · <button class="lnk" data-login>${t('intră', 'sign in')}</button></div>`);
}

// ——— rute ———
const routes = { acum: viewNow, sesiuni: viewSessions, sesiune: viewSession, masini: viewCars, statistici: viewStats, setari: viewTariffs };
let current = null;
let charts = [];

async function route() {
  // „wsa=…” e pentru widgetul de feedback, nu o pagină
  let [name = 'acum', arg] = location.hash.replace(/[&#]?wsa=[^&]*/, '').replace(/^#\/?/, '').split('/');
  if (name === 'tarife') name = 'setari';  // linkurile vechi
  let key = name === 'sesiuni' && arg ? 'sesiune' : (routes[name] ? name : 'acum');
  // Setări fără autentificare: cerem parola; dacă renunță, înapoi la Acum
  if (key === 'setari' && !canEdit()) {
    try { await askPassword(); } catch { location.hash = '#/acum'; return; }
  }
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.r === (key === 'sesiune' ? 'sesiuni' : key)));
  current = { key, arg };
  charts = [];
  main.scrollTop = 0;
  window.scrollTo(0, 0);  // pe telefon derulează pagina, nu zona principală
  try {
    await routes[key](arg);
  } catch (e) {
    main.innerHTML = `<div class="bar"><div class="crumb">${t('Eroare', 'Error')}</div></div><h1 class="red">${t('Ceva n-a mers', 'Something went wrong')}</h1><p class="sub">${esc(e.message)}</p>`;
  }
  animateTitles();
}

function animateTitles() {
  requestAnimationFrame(() => document.querySelectorAll('.tt:not(.go)').forEach(el => el.classList.add('go')));
}

// ——— scena graficului ———
// fields: [{k, label, cls}] — valorile se completează cu setStage(); la hover arată punctul.
function stageHtml(fields, { legend = false } = {}) {  // legenda graficului: scoasă peste tot (feedback)
  return `<div class="stage">
    <div class="stage-head">
      <div class="stage-read">${fields.map(f => `<div class="${f.cls || ''}" data-k="${f.k}"><small>${f.label}</small><b>—</b><span class="fs"></span></div>`).join('')}</div>
      <div class="stage-side">
        ${legend ? `<div class="stage-legend"><span><i></i>${t('putere', 'power')}</span><span><i class="a"></i>${t('medie', 'average')}</span></div>` : ''}
        <div class="stage-when"></div>
      </div>
    </div>
    <div class="stage-chart"></div>
    <div class="stage-hint"></div>
    <div class="ebar"></div>
  </div>`;
}

// Bara de energie: cât s-a încărcat în sesiune, cu gradații; hașurat ce s-a încărcat
// înainte de primul eșantion (n-avem grafic pentru partea aceea); marcaj roșu la hover.
// Energia sesiunii: cifra, distanța și, doar când e o țintă, bara drumului până la ea
// (fără țintă, o bară pe o scară de kWh n-ar avea cu ce se compara). Hașurat: ce s-a încărcat
// înainte de primul eșantion; marcaj roșu la hover.
function paintEbar(stage, { total, before = 0, beforeAt = null, hover = null, extra = '', target = null, targetNote = '', eta: etaT = null }) {
  const el = stage.querySelector('.ebar');
  if (!el) return;
  if (!(total > 0) && !target) { el.innerHTML = ''; return; }
  const hasT = target > 0;
  const pct = v => `${Math.max(0, Math.min(100, (v / target) * 100)).toFixed(2)}%`;
  const pre = before > 0.05;
  const share = hasT ? Math.min(100, Math.round(total / target * 100)) : 0;
  el.classList.toggle('still', el.dataset.drawn === '1');  // animația doar prima dată
  el.classList.toggle('hastg', hasT);
  el.dataset.drawn = '1';
  el.innerHTML = `
    <div class="eh">
      <div><small>${t('Energie în sesiune', 'Session energy')}</small><b>${hover ? `<span class="prog" style="--p:${(Math.max(0, Math.min(1, hover.kwh / total)) * 100).toFixed(2)}%">${kwh(total)}</span>` : kwh(total)}<em>kWh</em></b></div>
      <div class="ex">${extra}</div>
    </div>
    ${hasT ? `<div class="track${total >= target ? ' done' : ''}">
      <i class="fill" style="width:${pct(total)}"></i>
      ${pre ? `<i class="pre" style="width:${pct(before)}"></i>` : ''}
      ${hover ? `<i class="mk" style="left:${pct(hover.kwh)}"><em>${kwh(hover.kwh)} kWh ${t('la', 'at')} ${hm(hover.ts)}</em></i>` : ''}
    </div>
    <div class="tgline"><span>${total >= target ? t('ținta atinsă', 'target reached') : t(`${share}% din țintă`, `${share}% of the target`)}${etaT ? ` · ${t('mai are', 'about')} ${dur(etaT - Date.now())}${LANG === 'en' ? ' left' : ''}` : ''}</span><span>${t('ținta', 'target')}: <b>${esc(targetNote || `${kwh(target)} kWh`)}</b> · ${kwh(target)} kWh</span></div>` : ''}
    ${pre ? `<div class="enote"><i></i>${kwh(before)} kWh ${t('încărcați înainte de', 'charged before')} ${hm(beforeAt)}, ${t('când a pornit înregistrarea', 'when recording started')}</div>` : ''}`;
}
// consumul propriu al mașinii (W, din profilul ei) × timpul de încărcare: plătit, dar nu ajunge în baterie
const selfW = s => s?.car_self_w ?? st.cars.find(c => c.id === s?.car_id)?.self_w ?? 0;
// secs: timpul de încărcare până la momentul arătat (la atingerea graficului); implicit, al sesiunii întregi
const selfKwh = (s, kwhVal, secs = s?.charge_seconds ?? 0) => Math.min(kwhVal, selfW(s) / 1000 * secs / 3600);
const battKwh = (s, kwhVal, secs) => kwhVal - selfKwh(s, kwhVal, secs);
// „≈ 3,1 kWh pierderi (8%)”: mărunt, sub energie
const selfNote = (s, kwhVal, secs) => {
  const k = selfKwh(s, kwhVal, secs);
  return k >= 0.05 && kwhVal > 0 ? `≈ ${N1.format(k)} kWh ${t('pierderi', 'losses')} (${N0.format(k / kwhVal * 100)}%)` : '';
};
// în dreapta barei: km estimați (costul e deja sus, lângă putere)
// (la atingerea graficului: kWh și timpul de până atunci, deci km de până atunci)
const ebarExtra = (s, kwhVal, secs) => {
  const sn = selfNote(s, kwhVal, secs);
  return s?.car_consumption
    // rândul pierderilor stă mereu acolo (gol la început): altfel, la atingerea graficului, apare și dispare și mută graficul
    ? `<small>${t('Distanță estimată', 'Estimated distance')}</small><b>≈ ${N0.format(battKwh(s, kwhVal, secs) * 100 / s.car_consumption)}<em>km</em></b><span class="eself">${sn || '&nbsp;'}</span>`
    : sn ? `<span class="eself">${sn}</span>` : '';
};
// timpul de încărcare până la punctul atins pe grafic, ancorat la timpul sesiunii (ca energia)
const chgAt = (pts, p, totalSec) => pts?.length && p?.chg != null && totalSec != null
  ? Math.max(0, Math.round(totalSec - (pts.at(-1).chg - p.chg))) : null;
// vals: {k: html}; subs: {k: textul mic de sub cifră}
// Cifra mare pe telefon: cât mai lată, după ecran. Se recalculează doar când se schimbă
// numărul de caractere sau lățimea, ca să nu pulseze la fiecare citire.
function fitBig(b) {
  if (!b) return;
  if (innerWidth > 760 || b.textContent.trim().length < 3) { b.style.fontSize = ''; delete b.dataset.fit; return; }
  const avail = b.parentElement.clientWidth;
  const key = `${b.textContent.length}|${avail}`;
  if (b.dataset.fit === key) return;
  b.style.fontSize = '100px';
  const r = document.createRange(); r.selectNodeContents(b);
  const w = r.getBoundingClientRect().width;
  // la atingerea graficului textul se scurtează: nu creștem, ca pagina să nu sară
  let fs = Math.max(44, Math.min(240, 100 * avail * 0.98 / w));  // pe toată lățimea
  if (b.dataset.fs && b.dataset.avail === String(avail)) fs = Math.min(fs, Number(b.dataset.fs));
  if (w) { b.style.fontSize = `${fs.toFixed(1)}px`; b.dataset.fs = fs; b.dataset.avail = avail; }
  b.dataset.fit = key;
}
addEventListener('resize', () => document.querySelectorAll('.stage-read .big b').forEach(fitBig));
// hint: îndemnul de sub grafic („atinge graficul…”), lângă grafic, nu sub cifre; dispare cât arătăm un moment
function setStage(root, vals, when = '', subs = {}, hint = '') {
  const h = root.querySelector('.stage-hint');
  if (h && h.textContent !== hint) h.textContent = hint;
  for (const [k, v] of Object.entries(vals)) {
    const b = root.querySelector(`[data-k="${k}"] b`);
    if (b && b.innerHTML !== v) b.innerHTML = v;
    if (b?.parentElement.classList.contains('big')) fitBig(b);
  }
  for (const [k, v] of Object.entries(subs)) {
    const e = root.querySelector(`[data-k="${k}"] .fs`);
    if (e && e.textContent !== v) e.textContent = v;
  }
  root.querySelector('.stage-when').textContent = when;
}
const unit = (v, u) => `${v}<em>${u}</em>`;
// pe pagina sesiunii, la atingerea graficului: costul până atunci și puterea din acel moment (cu curentul mic, dedesubt)
const sessHover = p => ({ c: p.cost != null ? unit(lei(p.cost), CUR()) : '—', a: unit(kw(p.power), 'kW') });
function hoverVals(p) {
  return {
    p: unit(kw(p.power), 'kW'),
    c: p.cost != null ? unit(lei(p.cost), CUR()) : '—',
    a: unit(N1.format(p.current), 'A'),
  };
}

// ——— echivalențe: km pe hartă, cafele, CO₂ ———
// Distanța pe înțelesul tuturor, fără hartă (aplicația merge oriunde): în zile de navetă de 40 km.
const COMMUTE_KM = 40;
function trip(km) {
  if (!(km >= 10)) return '';
  if (km < 30) return `${N0.format(km / 8)} ${t('drumuri prin oraș', 'trips around town')}`;
  const days = km / COMMUTE_KM;
  if (days < 1.5) return t('o zi de navetă', 'a day of commuting');
  if (days <= 60) return t(`${N0.format(days)} zile de navetă`, `${N0.format(days)} days of commuting`);
  const months = days / 30;
  return months < 24 ? t(`${N1.format(months)} luni de navetă`, `${N1.format(months)} months of commuting`)
    : t(`${N1.format(months / 12)} ani de navetă`, `${N1.format(months / 12)} years of commuting`);
}
// Pe ce s-ar duce banii economisiți: abonamente (pe lună) și lucruri. Editabile în Setări.
// Numele lucrurilor încep cu „un/o/niște”, ca fraza să sune firesc: „ajunge de un air fryer Xiaomi”.
const DEFAULT_PERKS = [
  { name: 'Netflix', price: 170, kind: 'sub' }, { name: 'Spotify Premium', price: 100, kind: 'sub' },
  { name: 'Claude Pro', price: 360, kind: 'sub' }, { name: 'Claude Max', price: 1800, kind: 'sub' },
  { name: 'un plin de benzină', price: 1200, kind: 'item' }, { name: 'o spălătorie completă', price: 200, kind: 'item' },
  { name: 'un schimb de anvelope', price: 400, kind: 'item' }, { name: 'un set de anvelope de iarnă', price: 8000, kind: 'item' },
  { name: 'un air fryer Xiaomi', price: 2000, kind: 'item' }, { name: 'niște AirPods', price: 3500, kind: 'item' },
  { name: 'o trotinetă electrică Xiaomi', price: 7000, kind: 'item' }, { name: 'un iPhone nou', price: 20000, kind: 'item' },
  { name: 'o cină în oraș pentru doi', price: 800, kind: 'item' }, { name: 'un weekend la București', price: 3000, kind: 'item' },
  { name: 'un abonament la sală pe un an', price: 6000, kind: 'item' },
];
// aceleași lucruri, cu nume în engleză (doar lista implicită; cea editată se arată cum a fost scrisă)
const PERK_EN = { 'un plin de benzină': 'a full tank of petrol', 'o spălătorie completă': 'a full car wash',
  'un schimb de anvelope': 'a tyre change', 'un set de anvelope de iarnă': 'a set of winter tyres',
  'un air fryer Xiaomi': 'a Xiaomi air fryer', 'niște AirPods': 'a pair of AirPods',
  'o trotinetă electrică Xiaomi': 'a Xiaomi electric scooter', 'un iPhone nou': 'a new iPhone',
  'o cină în oraș pentru doi': 'dinner out for two', 'un weekend la București': 'a weekend in Bucharest',
  'un abonament la sală pe un an': 'a year of gym membership' };
const defaultPerks = () => DEFAULT_PERKS.map(p => ({ ...p, name: LANG === 'en' ? PERK_EN[p.name] ?? p.name : p.name, price: nice(p.price / MDL_RATE[CUR()]) }));
const perks = () => st.settings.perks ?? defaultPerks();
const PERK_MIN_MDL = 100;  // sub atât (în lei) nu comparăm nimic
// Comparația care folosește cel mai bine suma: un lucru (de cel mult 2 ori) sau luni/ani de abonament.
function perk(v) {
  if (!(v >= PERK_MIN_MDL / MDL_RATE[CUR()])) return '';
  let best = null;
  for (const p of perks()) {
    const n = Math.floor(v / p.price);
    if (n < 1) continue;
    let text, used;
    if (p.kind === 'sub') {
      if (n > 36) continue;
      used = n * p.price;
      const luni = k => k === 1 ? t('o lună', '1 month') : plural(k, t('lună', 'month'), t('luni', 'months')), ani = k => k === 1 ? t('un an', '1 year') : plural(k, t('an', 'year'), t('ani', 'years'));
      const de = t('de', 'of');
      text = n >= 12 ? `${ani(Math.floor(n / 12))}${n % 12 >= 1 && n < 24 ? ` ${t('și', 'and')} ${luni(n % 12)}` : ''} ${de} ${p.name}` : `${luni(n)} ${de} ${p.name}`;
    } else {
      if (n > 2) continue;
      used = n * p.price;
      text = n === 1 ? `${t('ajunge de', 'enough for')} ${p.name}` : `${t('ajunge de', 'enough for')} 2 × ${p.name.replace(LANG === 'en' ? /^(a pair of|an|a)\s+/ : /^(un|o|niște)\s+/, '')}`;
    }
    const score = used / v + (p.kind === 'item' && n === 1 ? 0.15 : 0);  // un lucru întreg sună mai bine
    if (!best || score > best.score) best = { score, text };
  }
  return best?.text ?? '';
}
const CO2_L = 2.31; // kg CO₂ la arderea unui litru de benzină
// „53 kg de CO₂” nu spune nimic unui om obișnuit: îl traducem în lucruri cunoscute
const CO2_TREE = 22;   // kg CO₂ absorbite de un copac matur într-un an (estimare uzuală)
const CO2_M3 = 1.84;   // kg într-un m³ de CO₂, la 20 °C
const TANK_L = 50;     // un rezervor obișnuit
const INFO_SVG = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="4.9" r=".95" fill="currentColor"/><path d="M8 7.3v4.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
// ⓘ pentru CO₂: un singur ascultător pe document, cifrele vin din data-*
const co2Btn = (liters, km) => `<button type="button" class="info" data-co2="${liters}" data-km="${km}" aria-label="${t('Ce înseamnă', 'What it means')}">${INFO_SVG}</button>`;
document.addEventListener('click', e => { const b = e.target.closest('[data-co2]'); if (b) { e.preventDefault(); co2Info({ liters: +b.dataset.co2, km: +b.dataset.km }); } });
function co2Info({ liters, km }) {
  const kg = liters * CO2_L, trees = kg / CO2_TREE, m3 = kg / CO2_M3, room = m3 / 2.7, tank = liters / TANK_L;
  const days = trees * 365, balloons = m3 * 70;  // un balon de petrecere ≈ 14 L
  const nf = v => v < 10 ? N1.format(v) : N0.format(v);
  const l100 = st.settings.fuel_l100;
  const d = document.createElement('dialog');
  d.className = 'dlg co2dlg';
  d.innerHTML = `<div class="dlg-h"><b>${t('Ce înseamnă', 'What')} ${N0.format(kg)} kg ${t('de CO₂', 'of CO₂ means')}</b><button class="dlg-x" aria-label="${t('Închide', 'Close')}">×</button></div>
    <div class="co2b">
      <p>${t('E dioxidul de carbon pe care l-ar fi scos pe țeavă o mașină pe benzină, ca să meargă aceiași', 'It is the carbon dioxide a petrol car would have put out of its exhaust to drive the same')} ${N0.format(km)} km. ${t('Cam atât:', 'Roughly:')}</p>
      <div class="co2eq">
        ${trees >= 1 ? `<div><b>${nf(trees)}</b><span>${trees < 1.5 ? t('copac matur, un an întreg', 'mature tree, for a whole year') : t('copaci maturi, un an întreg', 'mature trees, for a whole year')}</span><small>${t('cât absorb din aer', 'what they absorb from the air')}; ${t('un copac', 'one tree')} ≈ ${CO2_TREE} kg ${t('pe an', 'a year')}</small></div>`
          : `<div><b>${N0.format(Math.max(1, days))}</b><span>${t('zile de muncă ale unui copac matur', 'days of work for a mature tree')}</span><small>${t('cât îi ia să-l absoarbă din aer', 'what it takes to absorb it from the air')}; ≈ ${CO2_TREE} kg ${t('pe an', 'a year')}</small></div>`}
        ${room >= 4 ? `<div><b>${nf(room)} m²</b><span>${t('o cameră plină ochi de CO₂', 'a room filled with CO₂')}</span><small>≈ ${N0.format(m3)} m³ ${t('de gaz, la 2,7 m înălțime', 'of gas, 2.7 m ceiling')}</small></div>`
          : `<div><b>${N0.format(balloons)}</b><span>${t('baloane de petrecere pline cu CO₂', 'party balloons full of CO₂')}</span><small>≈ ${N1.format(m3)} m³ ${t('de gaz', 'of gas')}</small></div>`}
        <div><b>${N0.format(liters)} L</b><span>${tank >= 1 ? `${nf(tank)} ${t('rezervoare de benzină', 'tanks of petrol')}` : `${N0.format(tank * 100)}% ${t('dintr-un rezervor', 'of a tank')}`}</span><small>${t('nearse', 'not burned')}; ${t('un rezervor', 'a tank')} ≈ ${TANK_L} L</small></div>
      </div>
      <h4>${t('Cum socotim', 'How we work it out')}</h4>
      <ol>
        <li>${t('Din energia care a intrat în baterie și consumul fiecărei mașini aflăm km:', 'From the energy that went into the battery and each car’s consumption we get the km:')} <b>${N0.format(km)} km</b>.</li>
        <li>${t('O mașină pe benzină ar fi ars pe ei', 'A petrol car would have burned over them')} ${N1.format(l100)} L/100 km: <b>${N0.format(liters)} L</b>.</li>
        <li>${t('Un litru de benzină ars dă', 'One litre of petrol burned gives')} ${N2.format(CO2_L)} kg CO₂: <b>${N0.format(kg)} kg</b>.</li>
      </ol>
      <p class="mute">${t('Socotim doar ce iese pe eșapament. Curentul din rețea are și el o urmă de CO₂, după cum e produs, iar benzina are una înainte să ajungă în rezervor; pe acestea nu le punem la socoteală. Sesiunile fără consumul mașinii nu intră.', 'We count only what leaves the exhaust. Grid electricity has a CO₂ footprint too, depending on how it is made, and so does petrol before it reaches the tank; neither is counted here. Sessions without the car’s consumption are left out.')}${canEdit() ? ` <a class="lnk" href="#/setari">${t('Consumul pe benzină se schimbă în Setări', 'Change the petrol consumption in Settings')}</a>.` : ''}</p>
    </div>`;
  document.body.append(d);
  const close = () => { d.close(); d.remove(); };
  d.querySelector('.dlg-x').addEventListener('click', close);
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('a')) close(); });
  d.addEventListener('cancel', e => { e.preventDefault(); close(); });
  d.showModal();
}

// ——— comparația cu benzina ———
function savings(s, kwhVal, price, fuelPrice) {
  if (!s.car_id) return '';
  const cons = s.car_consumption;
  if (!cons) return `<div class="save"><span>${t('Pune', 'Add the')} <a class="lnk" href="#/masini">${t('consumul mașinii', 'car’s consumption')}</a> ${t('ca să vezi câți km a adus încărcarea și cât ai economisit față de benzină.', 'to see how many km the charge added and how much you saved compared to petrol.')}</span></div>`;
  const km = battKwh(s, kwhVal) * 100 / cons;
  const ev = price != null ? kwhVal * price : null;
  const l100 = s.fuel_l100 ?? st.settings.fuel_l100;
  const liters = km / 100 * l100;
  const fuel = fuelPrice != null ? liters * fuelPrice : null;
  // trei căsuțe, ca rândul de cifre de dedesubt
  return `<div class="kpi k3 savebox">
    <div><small>${t('Dacă era pe benzină', 'Had it been petrol')}</small><b>${fuel != null ? `${lei(fuel)} ${CUR()}` : `${N1.format(liters)} L`}</b><span>${fuel != null ? `${N1.format(liters)} L ${t('ar fi ars o mașină pe benzină pe aceiași', 'a petrol car would burn over the same')} ${N0.format(km)} km (${N1.format(l100)} L/100 km)` : `${t('ar fi ars o mașină pe benzină pe aceiași', 'a petrol car would burn over the same')} ${N0.format(km)} km · <a class="lnk red" href="#/setari">${t('setează prețul benzinei', 'set the petrol price')}</a>`}</span></div>
    <div><small>${t('Economisit', 'Saved')}</small><b class="win">${fuel != null && ev != null ? `${lei(fuel - ev)} ${CUR()}` : '—'}</b><span>${fuel != null && ev != null ? `${N0.format((1 - ev / fuel) * 100)}% ${t('mai ieftin', 'cheaper')}${perk(fuel - ev) ? ` · ${perk(fuel - ev)}` : ''}` : t('față de benzină', 'compared to petrol')}</span></div>
    <div><small>≈ ${N0.format(km)} km</small><b class="trip">${km >= 10 ? trip(km) : t('un drum scurt', 'a short trip')}</b><span class="co2"><strong>${N1.format(liters * CO2_L)} kg CO₂</strong> ${t('evitați la eșapament', 'avoided at the tailpipe')} ${co2Btn(liters, km)}</span></div>
  </div>`;
}

// alegerea mașinii pentru o sesiune
function carPicker(session) {
  const active = st.cars.filter(c => !c.archived || c.id === session.car_id);
  if (!active.length) return `<div class="pick"><a class="lnk" href="#/masini">${t('Adaugă mașinile, ca să poți alege', 'Add your cars so you can choose')}</a></div>`;
  return `<div class="pick">${active.map(c => `<button data-car="${c.id}" class="${c.id === session.car_id ? 'on' : ''}">${esc(c.name)}</button>`).join('')}</div>`;
}
// la conectare: mașinile mari, cu poză, alegi dintr-o atingere
function carTiles(session) {
  const active = st.cars.filter(c => !c.archived);
  if (!active.length) return carPicker(session);
  return `<div class="tiles">${active.map(c => `<button data-car="${c.id}" class="${c.guest ? 'guest' : ''}"><img src="${photoUrl(c.photo) ?? 'img/car-toy-side.png'}" alt=""><b>${esc(carLabel(c))}</b>${c.guest ? `<span>${t('altă mașină', 'other car')}</span>` : c.year ? `<span>${c.year}</span>` : ''}</button>`).join('')}</div>`;
}
// carduri mici cu poza mașinii, pentru alegerea sau schimbarea mașinii unei sesiuni
function carCards(session) {
  // cea aleasă mereu prima; restul în ordinea lor
  const active = st.cars.filter(c => !c.archived || c.id === session.car_id)
    .sort((x, y) => (y.id === session.car_id) - (x.id === session.car_id));
  if (!active.length) return carPicker(session);
  const check = '<i class="ck" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6l4.5-5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></i>';
  return `<div class="ccards">${active.map(c => `<button data-car="${c.id}" class="${c.id === session.car_id ? 'on' : ''} ${c.guest ? 'guest' : ''}" aria-pressed="${c.id === session.car_id}">${check}<img src="${photoUrl(c.photo) ?? 'img/car-toy-side.png'}" alt=""><span class="nm"><b>${esc(carLabel(c)).replace(/(\S*-\S*)/g, '<span class="nw">$1</span>')}</b>${c.guest ? `<em>${t('altă mașină', 'other car')}</em>` : c.year ? `<em>${c.year}</em>` : ''}</span></button>`).join('')}</div>`;
}
function whoHtml(s, { live }) {
  if (!s.car_id && live) {
    return `<div class="who need tilewho"><div><b>${t('Ce mașină încarcă?', 'Which car is charging?')}</b><small>${t('O atingere, ca sesiunea să intre în evidența ei.', 'One tap, so the session goes on its record.')}${s.phases ? ` ${t('Trage pe', 'Drawing on')} ${s.phases} ${s.phases === 1 ? t('fază', 'phase') : t('faze', 'phases')}.` : ''}</small>${carTiles(s)}</div></div>`;
  }
  if (!s.car_id) {
    return `<div class="who need wide"><div><b>${live ? t('Ce mașină încarcă?', 'Which car is charging?') : t('Fără mașină', 'No car')}</b><small>${live ? t('Alege-o acum, ca sesiunea să intre la ea în evidență.', 'Pick it now, so the session goes on its record.') : t('Alege mașina care s-a încărcat:', 'Pick the car that was charged:')}</small>${carCards(s)}</div></div>`;
  }
  // mașina aleasă e cardul marcat; alt card o schimbă
  return `<div class="who wide"><div><b>${t('Mașina', 'Car')}</b><small>${live ? t('Altă mașină? Atinge-o.', 'Different car? Tap it.') : t('Atinge alta, ca s-o schimbi.', 'Tap another to change it.')}</small>${carCards(s)}</div></div>`;
}
function bindPicker(root, sessionId, after) {
  root.querySelectorAll('[data-car]').forEach(b => b.addEventListener('click', async () => {
    const id = Number(b.dataset.car);
    const s = st.sessions.find(x => x.id === sessionId);
    const next = s?.car_id === id ? null : id;
    const res = await api(`/api/sessions/${sessionId}`, { method: 'PATCH', body: { car_id: next } });
    if (res.applied?.length) { const m = $('#ctlMsg'); if (m) { m.textContent = `${res.car_name}: ${res.applied.join(', ')}, ${t('ca de obicei.', 'as usual.')}`; m.className = 'ctlmsg'; } }
    await loadCommon();
    after?.();
  }));
}

// ——— Acum ———
let lastNowStatus = null, nowChart = null, nowHover = null, nowHoverSec = null;
async function viewNow() {
  lastNowStatus = null; nowChart = null; nowHover = null; nowHoverSec = null;
  if (simpleOn()) return viewNowSimple();
  main.innerHTML = `<div class="view">
    ${localStorage.getItem('simple') === '1' ? `<button class="lnk backsimple" id="backSimple">← ${t('ecranul simplu', 'simple screen')}</button>` : ''}
    <div class="nowhead">
      <div>
        <div class="ttl"><h1 class="tt" id="nowTitle">…</h1><div class="ctlgrp"><button class="ctlbtn" id="ctlStart" hidden></button></div></div>
        <p class="sub" id="nowSub"></p>
        <div class="ctlmsg" id="ctlMsg"></div>
      </div>
      <div class="nowcar" id="nowCar"></div>
    </div>
    <div id="nowBody"></div>
  </div>`;
  $('#ctlStart').addEventListener('click', onStartStop);
  $('#backSimple')?.addEventListener('click', () => { sessionStorage.removeItem('fullNow'); route(); });
  await loadLiveSamples();
  renderNow(true);
}

// ——— Ecranul simplu: starea, două cifre și un buton, pentru cine vrea doar esențialul ———
// Se pornește pe dispozitiv (Setări → Aplicația sau ?simplu=1 în adresă). „Toate detaliile” arată
// ecranul obișnuit până la închiderea filei.
const simpleOn = () => localStorage.getItem('simple') === '1' && sessionStorage.getItem('fullNow') !== '1';
async function viewNowSimple() {
  main.innerHTML = `<div class="view simple">
    <div class="sband" id="sBand"></div>
    <h1 id="sTitle">…</h1>
    <p class="ssay" id="sSay"></p>
    <div class="scar" id="sCar"></div>
    <div class="sclock" id="sClock" hidden><small>${t('Timp de încărcare', 'Charging time')}</small><b></b></div>
    <div class="snums" id="sNums"></div>
    <button class="ctlbtn" id="ctlStart" hidden></button>
    <div class="ctlmsg" id="ctlMsg"></div>
    <button class="lnk sfull" id="sFull">${t('vezi toate detaliile', 'see all details')}</button>
  </div>`;
  $('#ctlStart').addEventListener('click', onStartStop);
  $('#sFull').addEventListener('click', () => { sessionStorage.setItem('fullNow', '1'); route(); });
  await loadLiveSamples();
  renderSimple();
}
// ceasul încărcării (ecranul simplu și cel complet): secundele vin de la stație la 5 s;
// între citiri numărăm noi, ca să curgă secundă cu secundă. Stă pe loc când mașina nu trage.
let sClockBase = null;
const clockText = sec => `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
function paintClock() {
  const sec = sClockBase && Math.floor(sClockBase.sec + (sClockBase.run ? (Date.now() - sClockBase.at) / 1000 : 0));
  const el = $('#sClock');
  if (el) {
    el.hidden = !sClockBase;
    const b = el.querySelector('b'), txt = sClockBase ? clockText(sec) : '';
    if (b.textContent !== txt) b.textContent = txt;
  }
  for (const nd of [$('#nDur'), $('#nClock')]) if (nd) {
    // cât e atins graficul, ceasul de lângă grafic arată timpul de încărcare de până atunci
    const txt = nd.id === 'nClock' && nowHover && nowHoverSec != null ? clockText(nowHoverSec) : sClockBase ? clockText(sec) : '—';
    if (nd.textContent !== txt) nd.textContent = txt;
  }
}
setInterval(paintClock, 1000);
function renderSimple() {
  const l = st.live, title = $('#sTitle');
  if (!l || !title) return;
  const r = l.reading, s = l.online ? l.session : null;
  const label = !l.online ? t('Stația nu răspunde', 'Station not responding') : statusLabel(l);
  if (title.textContent !== label) title.textContent = label;
  const bad = !l.online || (r.status >= 8 && r.status <= 14);
  title.classList.toggle('red', bad);
  const charging = l.online && r.power > 50;
  $('#sBand').className = `sband ${charging ? 'on' : bad ? 'bad' : ''}`;
  const set = (id, html) => { const e = $(id); if (e.innerHTML !== html) e.innerHTML = html; };
  const num = (lbl, v, u) => `<div><small>${lbl}</small><b>${v}<em>${u}</em></b></div>`;
  const nums = (x, kwhV, price) => {
    const cons = x.car_consumption, km = cons ? battKwh(x, kwhV) * 100 / cons : null;
    return (km != null ? num(t('Drum adăugat', 'Range added'), `≈ ${N0.format(km)}`, 'km') : num(t('Energie', 'Energy'), kwh(kwhV), 'kWh'))
      + (price != null ? num(t('Cost', 'Cost'), lei(kwhV * price), CUR()) : '');
  };
  const carLine = x => x?.car_id ? `<img src="${photoUrl(x.car_photo) ?? 'img/car-toy-side.png'}" alt=""><b>${esc(x.car_name)}</b>` : '';
  if (!l.online) {
    const lk = l.okAt && l.reading ? (l.session && l.reading.power > 50 ? t(` La ${hm(l.okAt)} încărca ${l.session.car_name ?? 'mașina'}; încărcarea merge mai departe.`, ` At ${hm(l.okAt)} it was charging ${l.session.car_name ?? 'the car'}; charging carries on.`)
      : l.session ? t(` La ${hm(l.okAt)} era conectată ${l.session.car_name ?? 'o mașină'}.`, ` At ${hm(l.okAt)} ${l.session.car_name ?? 'a car'} was plugged in.`) : '') : '';
    set('#sSay', t('Aplicația nu ajunge la stație. Reîncearcă singură la câteva secunde.', 'The app cannot reach the station. It retries every few seconds.') + esc(lk));
    set('#sCar', ''); set('#sNums', ''); $('#ctlStart').hidden = true;
    sClockBase = null; paintClock();
    return;
  }
  paintStart(r);
  const b = $('#ctlStart');
  if (!s) {
    // liberă: ultima încărcare, ca reper
    const last = st.sessions.find(x => x.ended_at && x.kwh > 0);
    set('#sSay', st.settings.auto_start && r.mode === 0 ? t('Bagă cablul în mașină. Încărcarea pornește singură.', 'Plug the cable into the car. Charging starts on its own.') : t('Bagă cablul în mașină, apoi apasă Pornește.', 'Plug the cable into the car, then press Start.'));
    set('#sCar', last ? `<span class="slast">${t('Ultima încărcare', 'Last charge')}, ${dayLabel(last.started_at)}</span>${carLine(last)}` : '');
    set('#sNums', last ? nums(last, last.kwh, last.price) : '');
    sClockBase = null; paintClock();
    return;
  }
  const done = label === DONE_LABEL, endT = done ? doneAt(s) : null;
  const etaT = !done && s.target_kwh && !s.target_done ? eta(s, r) : null;
  const kmh = kmPerHour(s);
  set('#sSay', done ? `${endT ? t(`S-a terminat la ${hm(endT)}.`, `Finished at ${hm(endT)}.`) : t('S-a terminat.', 'Finished.')} ${t('Poți scoate cablul.', 'You can unplug the cable.')}`
    : !charging ? (label === t('Conectată', 'Plugged in') && st.settings.auto_start && r.mode === 0 ? t('Pornește singură în câteva secunde.', 'It starts on its own in a few seconds.')
      : r.started ? t('Stația e pornită, dar mașina nu ia curent acum.', 'The station is on, but the car is not drawing power right now.') : t('Încărcarea e oprită. Apasă Pornește.', 'Charging is stopped. Press Start.'))
      : etaT ? t(`Mai are cam ${dur(etaT - Date.now())}. Se oprește singură la ${esc(s.target_note || `${kwh(s.target_kwh)} kWh`)}.`, `About ${dur(etaT - Date.now())} left. It stops on its own at ${esc(s.target_note || `${kwh(s.target_kwh)} kWh`)}.`)
        : kmh ? t(`Adaugă ${kmh}.`, `Adding ${kmh}.`) : t('Poți opri oricând din butonul de mai jos.', 'You can stop it any time with the button below.'));
  sClockBase = { sec: s.charge_seconds ?? r.sessionSeconds ?? 0, at: Date.now(), run: charging && !done };
  paintClock();
  // mașina: cea a sesiunii; dacă lipsește, o singură atingere pentru mașina acestui telefon
  const mine = st.cars.find(c => c.id === Number(localStorage.getItem('simpleCar')) && !c.archived);
  set('#sCar', s.car_id ? carLine(s) : mine ? `<span class="slast">${t('Ce mașină încarcă?', 'Which car is charging?')}</span><button class="smine" id="sMine" data-car="${mine.id}">${t('E', 'It is')} ${esc(mine.name)}</button>` : `<span class="slast">${t('Mașina nu e aleasă', 'No car chosen')}</span>`);
  const m = $('#sMine');
  if (m && !m.dataset.b) { m.dataset.b = 1; m.addEventListener('click', async () => {
    try { await api(`/api/sessions/${s.id}`, { method: 'PATCH', body: { car_id: mine.id } }); st.live = await api('/api/live'); renderSimple(); }
    catch (e) { $('#ctlMsg').textContent = e.message; $('#ctlMsg').className = 'ctlmsg err'; }
  }); }
  // abia conectată: nimic de arătat încă (0,00 kWh, 0:00:00)
  const fresh = !(s.kwh > 0.01) && !(s.charge_seconds > 0);
  set('#sNums', fresh ? '' : nums(s, s.kwh, s.price ?? l.price));
  if (fresh) { sClockBase = null; paintClock(); }
  if (done) b.hidden = true;  // nu mai are ce opri: fără buton, doar „poți scoate cablul"
  if (r.mode !== 0 && !ctl.busy) { $('#ctlMsg').textContent = t('Stația e în mod automat sau programat; butonul merge doar în mod manual.', 'The station is in automatic or scheduled mode; the button only works in manual mode.'); $('#ctlMsg').className = 'ctlmsg err'; }
  void b;
}

async function loadLiveSamples() {
  const id = st.live?.session?.id ?? null;
  st.liveSessionId = id;
  st.liveSamples = id ? (await api(`/api/sessions/${id}`)).samples : [];
}

function renderNow(full = false) {
  if (current?.key !== 'acum') return;
  if ($('#sTitle')) return renderSimple();
  const l = st.live;
  const title = $('#nowTitle');
  if (!l || !title) return;
  const r = l.reading;
  const s = l.session;
  const statusText = !l.online ? t('Stația nu răspunde', 'Station not responding') : statusLabel(l);
  if (statusText !== lastNowStatus) {
    title.textContent = statusText;
    title.classList.toggle('red', !l.online || (r.status >= 8 && r.status <= 14));
    title.classList.remove('go'); void title.offsetWidth; title.classList.add('go');
    lastNowStatus = statusText;
    full = true;
  }

  if (!l.online) {
    // în cuvinte: de când tace și ce făcea atunci; detaliul tehnic, mărunt, dedesubt
    $('#nowSub').innerHTML = `${l.okAt ? `${t('Ultima dată a răspuns la', 'Last answered at')} <b>${hm(l.okAt)}</b> (${Date.now() - l.okAt < 60e3 ? t('acum câteva secunde', 'a few seconds ago') : `${t('acum', '')} ${dur(Date.now() - l.okAt)}${LANG === 'en' ? ' ago' : ''}`}). ` : ''}${t('Aplicația reîncearcă singură la câteva secunde.', 'The app retries every few seconds.')}<span class="tech">${esc(l.station)}: ${esc(l.error || t('fără răspuns', 'no response'))}</span>`;
    $('#nowBody').innerHTML = lastKnownHtml(l);
    $('#nowCar').innerHTML = '';
    $('#ctlStart').hidden = true;
    nowChart = null;
    return;
  }
  const modes = { 0: t('mod manual', 'manual mode'), 1: t('mod automat', 'automatic mode'), 2: t('mod programat', 'scheduled mode') };
  if (!s) { renderIdle(l, r, modes); return; }
  const done = statusText === DONE_LABEL, endT = done ? doneAt(s) : null;
  $('#nowSub').innerHTML = done
    // mașina, kWh și costul sunt mai jos, mari: aici doar ce nu se vede altundeva
    ? `${endT ? `${t('Terminat la', 'Finished at')} <b>${hm(endT)}</b>, ${t('stă conectată de', 'plugged in for')} ${dur(Date.now() - endT)}` : t('Gata', 'Done')}${s.target_done ? ` · ${t('oprită la țintă', 'stopped at target')}` : ''} · ${modes[r.mode] ?? ''}`
    : `${t('Conectată de la', 'Connected since')} <b>${hm(s.started_at)}</b>, ${t('de', 'for')} ${dur(Date.now() - s.started_at)} · ${modes[r.mode] ?? ''}`;
  if (l.stale) $('#nowSub').insertAdjacentHTML('beforeend', ` · <span class="red">${t('semnal slab, reîncerc', 'weak signal, retrying')}</span>`);

  const price = s?.price ?? l.price;
  const fuelPrice = s?.fuel_price ?? l.fuelPrice;
  const sessionKwh = s?.kwh ?? 0;
  const maxPhase = Math.max(1, ...r.powerL);
  const body = $('#nowBody');
  if (full || !body.querySelector('.stage') || body.dataset.idle) {
    body.dataset.idle = '';
    body.innerHTML = `
      <div id="nWho"></div>
      ${stageHtml([
        { k: 'p', label: t('Putere', 'Power'), cls: 'big' },
        { k: 'c', label: t('Cost', 'Cost'), cls: 'g' },
        { k: 'a', label: t('Putere maximă', 'Max power'), cls: 'g amp' },
        { k: 't', label: t('Timp de încărcare', 'Charging time'), cls: 'g tm' },
      ], { legend: false })}
      <div id="nSave"></div>
      <div class="kpi k4">
        <div><small>${t('Timp de încărcare', 'Charging time')}</small><b id="nDur"></b><span id="nDurS"></span></div>
        <div><small>${t('Pe faze', 'Per phase')}</small><div class="ph" id="nPh"></div></div>
        <div><small>${t('Contor total', 'Total meter')}</small><b id="nTot"></b><span>${t('de la instalare', 'since installation')}</span></div>
        <div><small>${t('Tarif', 'Rate')}</small><b id="nPrice"></b><span id="nPriceS"></span></div>
      </div>`;
    nowChart = new PowerChart(body.querySelector('.stage-chart'), {
      fmt: FMT,
      onHover: p => { nowHover = p; paintNowStage(); },
    });
    buildAmp(body.querySelector('[data-k="a"]'));
    body.querySelector('.stage').classList.add('live');  // scena sesiunii de acum: ordinea pe stări e în CSS
    // pe desktop: fazele sub putere (în locul rândului de jos) și ceasul încărcării ca a patra cifră
    body.querySelector('[data-k="p"]').insertAdjacentHTML('beforeend', '<span class="phs" id="nPhs"></span><span class="phl" id="nPhl"></span>');
    body.querySelector('[data-k="t"] b').id = 'nClock';
  }
  const stage = body.querySelector('.stage');
  const paintNowStage = () => {
    const cur = st.live;
    const rr = cur.reading, ss = cur.session, pp = ss?.price ?? cur.price;
    const pts = nowChart?.pts;
    nowHoverSec = nowHover ? chgAt(pts, nowHover, ss?.charge_seconds ?? rr.sessionSeconds) : null;
    paintClock();
    if (ss) paintEbar(stage, { total: ss.kwh, before: pts?.[0]?.kwh ?? 0, beforeAt: pts?.[0]?.ts, hover: nowHover,
      extra: nowHover ? ebarExtra(ss, nowHover.kwh, nowHoverSec ?? undefined) : ebarExtra(ss, ss.kwh),
      target: ss.target_meter ?? ss.target_kwh, targetNote: ss.target_note || '', eta: ss.target_kwh && !ss.target_done && rr.power > 50 ? eta(ss, rr) : null });
    else paintEbar(stage, { total: 0 });
    stage.classList.toggle('hovering', !!nowHover);  // fazele sunt cele de acum: le ascundem cât arătăm alt moment
    // mașina nu trage (gata, oprită, în pauză): în locul unui 0,00 kW mare, cât s-a încărcat în sesiune
    const nop = !!ss && !nowHover && !(rr.power > 50);
    stage.classList.toggle('nop', nop);
    // abia conectată: nimic încărcat încă, deci fără cost 0,00, timp 0:00:00 și grafic gol
    const fresh = !!ss && !(ss.kwh > 0.01) && !(ss.charge_seconds > 0) && !st.liveSamples.some(p => p.power > 50);
    stage.classList.toggle('fresh', fresh);
    stage.classList.toggle('done', !!ss && statusLabel(cur) === DONE_LABEL);
    const pl = stage.querySelector('[data-k="p"] small'), plTxt = nop ? t('Încărcat în sesiune', 'Charged this session') : t('Putere', 'Power');
    if (pl.textContent !== plTxt) pl.textContent = plTxt;
    if (nowHover) { const v = hoverVals(nowHover); delete v.a; return setStage(stage, v, `${t('la', 'at')} ${hm(nowHover.ts)} · ${kw(nowHover.power)} kW · ${kwh(nowHover.kwh)} kWh ${t('până atunci', 'by then')}`, { t: t('până atunci', 'up to then') }); }
    setStage(stage, {
      p: nop ? unit(kwh(ss.kwh), 'kWh') : unit(kw(rr.power), 'kW'),
      c: ss && pp != null ? unit(lei(ss.kwh * pp), CUR()) : '—',
    }, ss ? '' : t('nicio sesiune în curs', 'no session in progress'), {
      p: nop ? [ss.km ? `≈ ${N0.format(ss.km)} km` : '', t('acum nu trage curent', 'not drawing power now')].filter(Boolean).join(' · ')
        : ss ? t(`maxim ${kw(ss.max_power)} kW în sesiune`, `peak ${kw(ss.max_power)} kW this session`) : '',
      c: pp != null ? `${N2.format(pp)} ${CUR()}/kWh` : '',
      t: ss ? t(`din ${dur(Date.now() - ss.started_at)} conectată`, `of ${dur(Date.now() - ss.started_at)} connected`) : '',
    }, ss ? (matchMedia('(hover: none)').matches ? t('atinge graficul ca să vezi fiecare moment', 'tap the chart to see each moment') : t('treci cu mouse-ul peste grafic ca să vezi fiecare moment', 'hover over the chart to see each moment')) : '');
  };
  paintNowStage();
  renderCtl(r);

  // timpul fără intervalele cu 0 W (calculat pe server); până apare, cel raportat de stație
  const chargeS = s?.charge_seconds ?? r.sessionSeconds;
  sClockBase = s ? { sec: chargeS ?? 0, at: Date.now(), run: r.power > 50 } : null;
  paintClock();
  $('#nDurS').textContent = s && chargeS ? t(`din ${dur(Date.now() - s.started_at)} conectată`, `of ${dur(Date.now() - s.started_at)} connected`) : '';
  const phs = r.powerL.map((w, i) => `<span><i>L${i + 1}</i><u><em style="width:${(w / maxPhase) * 100}%"></em></u><b>${kw(w)} kW</b></span>`).join('');
  if ($('#nPhs').innerHTML !== phs) $('#nPhs').innerHTML = phs;
  // pe desktop, fazele pe un singur rând, cât subtitlurile vecine: „L1 2,2 · L2 2,4 · L3 0 kW”
  const phl = r.power > 50 ? `${r.powerL.map((w, i) => `<span class="${w > 50 ? 'on' : ''}">L${i + 1} ${w > 50 ? N1.format(w / 1000) : '0'}</span>`).join(' · ')} kW` : t('nu trage curent acum', 'not drawing power now');
  if ($('#nPhl').innerHTML !== phl) $('#nPhl').innerHTML = phl;
  $('#nPh').innerHTML = r.powerL.map((w, i) => `<div>L${i + 1}<i><em style="width:${(w / maxPhase) * 100}%"></em></i><b>${kw(w)} kW</b></div>`).join('');
  $('#nTot').textContent = `${N0.format(r.totalKwh)} kWh`;
  $('#nPrice').textContent = price != null ? `${N2.format(price)} ${CUR()}` : '—';
  $('#nPriceS').innerHTML = price == null ? `<a class="lnk red" href="#/setari">${t('setează tariful', 'set the rate')}</a>` : `${t('pe kWh', 'per kWh')} · <a class="lnk" href="#/setari">${t('schimbă', 'change')}</a>`;

  // mașina: în dreapta titlului dacă e aleasă; altfel, jos, întrebarea „ce mașină încarcă?”
  const who = $('#nWho'), car = $('#nowCar');
  const after = async () => { st.live = await api('/api/live'); who.dataset.key = ''; renderNow(); };
  const key = s ? `${s.id}:${s.car_id}:${s.car_guess}:${st.cars.length}:${s.car_photo}:${s.car_name}` : '';
  if (who.dataset.key !== key) {
    who.dataset.key = key;
    if (s?.car_id) {
      who.innerHTML = '';
      car.innerHTML = `<div class="tx">
          <div class="nm"><b>${esc(s.car_name)}</b>${s.car_year ? `<span>${s.car_year}</span>` : ''}</div>
          ${s.car_guess ? `<span class="guess">${t(`recunoscută după ${s.phases} ${s.phases === 1 ? 'fază' : 'faze'}`, `recognised by ${s.phases} ${s.phases === 1 ? 'phase' : 'phases'}`)}</span>` : ''}
          <button class="lnk" id="carSwitch">${s.car_guess ? t('nu e ea? schimbă', 'not this one? change') : t('schimbă', 'change')}</button>
          <div class="sw" hidden>${carPicker(s)}</div>
        </div>
        <img src="${photoUrl(s.car_photo) ?? 'img/car-toy-side.png'}" alt="">`;
      $('#carSwitch').addEventListener('click', () => { car.querySelector('.sw').hidden = !car.querySelector('.sw').hidden; });
      bindPicker(car, s.id, after);
    } else {
      car.innerHTML = '';
      who.innerHTML = s ? whoHtml(s, { live: true }) : '';
      if (s) bindPicker(who, s.id, after);
    }
  }
  $('#nSave').innerHTML = s && sessionKwh > 0.01 ? savings(s, sessionKwh, price, fuelPrice) : '';  // abia conectată: fără 0,00 și NaN%
  renderPlan(s, r, price);

  // graficul: redesenez cu punctele live (adăugate în handlerul SSE)
  if (s) {
    nowChart.set(st.liveSamples, { totalKwh: sessionKwh, price, live: true, selfW: selfW(s) });
    charts = [nowChart];
    paintNowStage();
  } else {
    body.querySelector('.stage-chart').innerHTML = `<div class="stage-empty">${t('Curba apare când se conectează o mașină.', 'The curve appears when a car plugs in.')}</div>`;
  }
}

// stația nu răspunde: ce știm de la ultima citire reușită
function lastKnownHtml(l) {
  const r = l.reading, s = l.session;
  if (!r || !l.okAt) return '';
  const what = s && r.power > 50 ? t(`Încărca <b>${esc(s.car_name ?? 'o mașină')}</b> cu ${kw(r.power)} kW; avea ${kwh(s.kwh)} kWh în sesiune.`, `It was charging <b>${esc(s.car_name ?? 'a car')}</b> at ${kw(r.power)} kW, with ${kwh(s.kwh)} kWh this session.`)
    : s ? t(`Era conectată <b>${esc(s.car_name ?? 'o mașină')}</b>, cu ${kwh(s.kwh)} kWh în sesiune.`, `<b>${esc(s.car_name ?? 'A car')}</b> was plugged in, with ${kwh(s.kwh)} kWh this session.`)
      : t('Era liberă, fără nicio mașină conectată.', 'It was free, with no car plugged in.');
  return `<div class="lastknown"><small>${t('Ultima stare cunoscută', 'Last known state')}, ${hm(l.okAt)}</small><p>${what}</p>
    ${s ? `<p class="mute">${t('Încărcarea continuă și fără aplicație; sesiunea se înregistrează mai departe când revine legătura.', 'Charging carries on without the app; the session keeps recording once the connection is back.')}</p>` : ''}</div>`;
}

// câți km de drum a primit pe oră de încărcare: mărunt, sub timpul de încărcare
function kmPerHour(x) {
  if (!x.km || !(x.charge_seconds > 300)) return '';
  return `≈ ${N0.format(x.km / (x.charge_seconds / 3600))} ${t('km pe oră', 'km per hour')}`;
}

// ——— stația liberă: ultima încărcare, ca o carte de vizită, în gri ———
let idleChart = null;
function renderIdle(l, r, modes) {
  const body = $('#nowBody'), car = $('#nowCar');
  const last = st.sessions.find(x => x.ended_at && x.kwh > 0);
  // doar cât a primit curent: din eșantioane, când le avem; până atunci, durata raportată de stație
  const range = (x, win) => `${dayLabel(x.started_at)}, ${win ? `${hm(win[0])}–${hm(win[1])}` : x.charge_seconds ? `${t('a încărcat', 'charged for')} ${dur(x.charge_seconds * 1000)}` : hm(x.started_at)}`;
  const subLast = win => `${t('Ultima încărcare', 'Last charge')}: <b>${esc(last.car_name ?? t('fără mașină', 'no car'))}</b>, ${range(last, win)}`;
  $('#nowSub').innerHTML = last
    ? subLast(st.lastWin?.id === last.id ? st.lastWin.win : null)
    : t('Încă nicio încărcare. Conectează o mașină și pornește singură.', 'No charges yet. Plug in a car and it starts on its own.');
  renderPlan(null, r, l.price);
  renderCtl(r);
  // stația: cum o găsește următoarea mașină
  const stLine = `${t('Pregătită', 'Ready')}: ${st.settings.max_kw ? `${t('maximum', 'max')} <b>${N1.format(st.settings.max_kw)} kW</b>` : `<b>${r.setCurrent} A</b> ${t('setați', 'set')}`} · ${modes[r.mode] ?? ''}${r.mode === 0 ? ` · ${st.settings.auto_start ? t('pornește singură la conectare', 'starts on its own when plugged in') : t('pornești din buton', 'start it with the button')}` : ''}`;
  const key = String(last?.id ?? 'none');
  if (body.dataset.idle !== key) {
    body.dataset.idle = key;
    nowChart = null;
    const now = new Date();
    const month = st.sessions.filter(x => { const d = new Date(x.started_at); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
    const sum = k => month.reduce((a, x) => a + (x[k] ?? 0), 0);
    const saved = month.reduce((a, x) => a + (x.fuel_cost != null && x.cost != null ? x.fuel_cost - x.cost : 0), 0);
    car.innerHTML = last?.car_id ? `<div class="tx"><div class="nm"><b>${esc(last.car_name)}</b>${last.car_year ? `<span>${last.car_year}</span>` : ''}</div><span class="lastcar">${t('ultima mașină', 'last car')}</span></div>
      <img class="past" src="${photoUrl(last.car_photo) ?? 'img/car-toy-side.png'}" alt="">` : '';
    body.innerHTML = `
      <div class="idle-line" id="idleStation"></div>
      ${last ? `<div class="idle-h"><small>${t('Ultima încărcare', 'Last charge')}</small><a class="lnk" href="#/sesiuni/${last.id}">${t('vezi sesiunea', 'view session')}</a></div>
      <div class="past-stage">${stageHtml([
        { k: 'p', label: t('Energie', 'Energy'), cls: 'big' },
        { k: 'c', label: t('Cost', 'Cost'), cls: 'g' },
        { k: 'a', label: t('Timp de încărcare', 'Charging time'), cls: 'g' },
      ], { legend: false })}</div>
      <div id="idleSave"></div>` : `<div class="empty">${t('Prima încărcare apare aici imediat ce se conectează o mașină.', 'The first charge shows up here as soon as a car plugs in.')}</div>`}
      ${month.length ? `<div class="idle-h"><small>${cap(MONTHS[now.getMonth()])}</small><a class="lnk" href="#/statistici">${t('statistici', 'statistics')}</a></div>
      <div class="idle-month">
        <div><small>${t('Energie', 'Energy')}</small><b>${kwh(sum('kwh'))}<em>kWh</em></b></div>
        <div><small>${t('Cost', 'Cost')}</small><b>${lei(sum('cost'))}<em>${CUR()}</em></b></div>
        <div><small>${t('Economisit', 'Saved')}</small><b class="win">${saved ? lei(saved) : '—'}${saved ? `<em>${CUR()}</em>` : ''}</b></div>
        <div><small>${t('Sesiuni', 'Sessions')}</small><b>${N0.format(month.length)}</b></div>
      </div>` : ''}`;
    if (last) {
      const stage = body.querySelector('.stage');
      setStage(stage, {
        p: unit(kwh(last.kwh), 'kWh'), c: last.cost != null ? unit(lei(last.cost), CUR()) : '—',
        a: last.charge_seconds ? dur(last.charge_seconds * 1000) : '—',
      }, '', { p: [last.km ? `≈ ${N0.format(last.km)} km` : '', selfNote(last, last.kwh)].filter(Boolean).join(' · '), c: last.price != null ? `${N2.format(last.price)} ${CUR()}/kWh` : '', a: kmPerHour(last) });
      // energia și distanța, ca la „Gata”: în capul cărții de vizită, în locul cifrei de energie singure
      paintEbar(stage, { total: last.kwh, extra: ebarExtra(last, last.kwh) });
      stage.classList.add('pe');
      $('#idleSave').innerHTML = savings(last, last.kwh, last.price, last.fuel_price);
      idleChart = new PowerChart(stage.querySelector('.stage-chart'), { fmt: FMT });
      stage.querySelector('.stage-chart').classList.add('past');
      api(`/api/sessions/${last.id}`).then(full => {
        if (body.dataset.idle !== key) return;
        idleChart.set(full.samples, { totalKwh: last.kwh, price: last.price, live: false, selfW: selfW(last) });
        const on = full.samples.filter(x => x.power > 300);
        // eșantioanele acoperă toată sesiunea? (cele de dinainte de instalarea aplicației lipsesc)
        const whole = full.samples.length && full.samples[0].ts - last.started_at < 120e3;
        if (on.length) { st.lastWin = { id: last.id, win: [whole ? on[0].ts : last.started_at, on.at(-1).ts] }; $('#nowSub').innerHTML = subLast(st.lastWin.win); }
        charts = [idleChart];
      }).catch(() => {});
    }
  }
  $('#idleStation').innerHTML = stLine;
}

// ——— planul sesiunii: ținta (oprire automată) și pornirea programată ———
const KM_STEPS = [50, 100, 150, 200, 300, 400];
const moneySteps = () => ({ MDL: [25, 50, 100, 150], RON: [5, 10, 25, 50] }[CUR()] ?? [2, 5, 10, 15]);
// la ținte în km (energia din baterie), ce rămâne se umple cu puterea minus consumul propriu al mașinii
function eta(s, r) {
  const left = s.target_batt ? s.target_kwh - battKwh(s, s.kwh) : s.target_kwh - s.kwh;
  if (!(left > 0)) return null;
  const avgW = s.charge_seconds ? (s.kwh / (s.charge_seconds / 3600)) * 1000 : 0;
  const w = (r.power > 500 ? r.power : avgW) - (s.target_batt ? selfW(s) : 0);
  return w > 300 ? Date.now() + (left / (w / 1000)) * 3600e3 : null;
}
function renderPlan(s, r, price) {
  const el = $('#nPlan');
  if (!el) return;
  const btn = $('#ctlPlan');
  if (btn) btn.hidden = !s;
  if (!s) { el.innerHTML = ''; el.dataset.key = ''; $('#planDlg')?.close(); return; }
  const cons = s.car_consumption;
  const base = [s.id, s.target_kwh, s.target_note, s.target_done, s.start_at, cons, price, r.mode, pushInfo.state].join(':');
  const key = `${base}:${Math.floor(s.kwh)}`;  // cipurile se schimbă pe măsură ce crește energia
  const typing = el.dataset.base === base && el.querySelector('.pl-custom:not([hidden]), #plTime:focus');
  if (el.dataset.key !== key && !typing) {
    el.dataset.key = key; el.dataset.base = base;
    const manual = r.mode === 0;
    const chip = (kwhV, label, batt) => `<button data-tk="${kwhV.toFixed(2)}" data-tn="${esc(label)}"${batt ? ' data-tb="1"' : ''}>${label}</button>`;
    let tgt;
    if (s.target_kwh) {
      tgt = `<div class="pl-set"><b>${esc(s.target_note || `${kwh(s.target_kwh)} kWh`)}</b>
        <span class="pl-info" id="plEta"></span><button class="lnk" data-tclear>${s.target_done ? t('șterge', 'clear') : t('anulează', 'cancel')}</button></div>`;
    } else {
      const kmChips = cons ? KM_STEPS.map(km => [km * cons / 100, `${km} km`]).filter(([k]) => k > battKwh(s, s.kwh) + 0.5 && k < 100).slice(0, 4) : [];
      const leiChips = price ? moneySteps().map(v => [v / price, `${v} ${CUR()}`]).filter(([k]) => k > s.kwh + 0.5 && k < 100).slice(0, 3) : [];
      tgt = `<div class="chips">${kmChips.map(([k, l]) => chip(k, l, true)).join('')}${leiChips.map(([k, l]) => chip(k, l)).join('')}
          <button data-tcustom class="ghost">${t('altă țintă…', 'other target…')}</button></div>
        <form class="pl-custom" hidden><input name="v" inputmode="decimal" placeholder="${t('ex.', 'e.g.')} ${cons ? 120 : 20}" required>
          <select name="u">${cons ? '<option value="km">km</option>' : ''}${price ? `<option value="lei">${CUR()}</option>` : ''}<option value="kwh">kWh</option></select>
          <button class="btn sm fill">${t('Setează', 'Set')}</button></form>
        ${!cons ? `<small class="pl-hint">${s.car_id ? `${t('Pentru ținte în km pune', 'For km targets, add the')} <a class="lnk" href="#/masini">${t('consumul mașinii', 'car’s consumption')}</a>.` : t('Alege mașina, ca să poți pune ținte în km.', 'Pick the car to set targets in km.')}</small>` : ''}`;
    }
    const nextAt = h => { const d = new Date(); d.setHours(h, 0, 0, 0); if (d < Date.now() + 60e3) d.setDate(d.getDate() + 1); return d.getTime(); };
    const sch = s.start_at
      ? `<div class="pl-set"><b>${hm(s.start_at)}</b><span class="pl-info" id="plStart"></span><button class="lnk" data-sclear>${t('anulează', 'cancel')}</button></div>`
      : `<div class="chips">${[22, 23, 1].map(h => `<button data-sat="${nextAt(h)}">${pad(h)}:00</button>`).join('')}
          <button data-sat="${Date.now() + 3600e3}">${t('peste 1 h', 'in 1 h')}</button>
          <label class="tm"><input type="time" id="plTime" step="900"><button class="btn sm" id="plTimeGo">${t('Setează', 'Set')}</button></label></div>`;
    // stau într-o fereastră deschisă de butonul de lângă „Oprește”; un punct verde arată că e ceva pornit
    const on = [
      s.target_kwh && `${s.target_done ? t('oprită la', 'stopped at') : t('oprește la', 'stops at')} ${esc(s.target_note || `${kwh(s.target_kwh)} kWh`)}`,
      s.start_at && `${t('pornește la', 'starts at')} ${hm(s.start_at)}`,
      pushInfo.state === 'on' && t('anunță pe telefon', 'notifies your phone'),
    ].filter(Boolean);
    if (btn) {
      btn.querySelector('.dot').hidden = !on.length;
      btn.title = on.length ? `${t('Automatizări', 'Automations')}: ${on.join(' · ')}` : t('Automatizări', 'Automations');
    }
    el.innerHTML = `<div class="plan">
      <div class="pl-row"><small>${t('Oprește singură la', 'Stop automatically at')}</small>${manual ? `<div>${tgt}</div>` : `<span class="mute">${t('doar în mod manual', 'manual mode only')}</span>`}</div>
      <div class="pl-row"><small>${t('Pornește la', 'Start at')}</small>${manual ? sch : `<span class="mute">${t('doar în mod manual', 'manual mode only')}</span>`}</div>
      ${pushRow()}
    </div>
    <div class="ctlmsg" id="plMsg"></div>`;
    bindPlan(el, s);
  }
  // ce se schimbă la fiecare citire: ora estimată și cât mai e până la pornire
  const e = $('#plEta');
  if (e) {
    const etaT = eta(s, r);
    e.textContent = s.target_done ? t(`atinsă la ${hm(s.target_done)}, încărcarea s-a oprit`, `reached at ${hm(s.target_done)}, charging stopped`)
      : `${kwh(s.target_meter ?? s.target_kwh)} kWh${s.target_batt && s.target_meter > s.target_kwh ? ` (${t('cu', 'incl.')} ${kwh(s.target_meter - s.target_kwh)} ${t('pierderi', 'losses')})` : ''} · ${t('mai sunt', 'remaining')} ${kwh(Math.max(0, (s.target_meter ?? s.target_kwh) - s.kwh))}${etaT ? ` · ${t('gata', 'done')} ≈ ${hm(etaT)}` : ''}`;
  }
  const ps = $('#plStart');
  if (ps) ps.textContent = t(`peste ${dur(s.start_at - Date.now())}; până atunci stă oprită`, `in ${dur(s.start_at - Date.now())}; paused until then`);
}
// în Setări: aceeași țintă și pornire, pentru sesiunea în curs
function planInSettings() {
  if (current?.key !== 'setari' || !$('#nPlan')) return;
  const l = st.live, s = l?.online ? l.session : null;
  $('#setPlanEmpty').hidden = !!s;
  if (s) renderPlan(s, l.reading, s.price ?? l.price);
  else { $('#nPlan').innerHTML = ''; $('#nPlan').dataset.key = ''; }
}
function bindPlan(el, s) {
  const msg = txt => { const m = $('#plMsg'); m.textContent = txt; m.className = 'ctlmsg err'; };
  const post = async (path, body) => {
    try { await api(`/api/sessions/${s.id}/${path}`, { method: 'POST', body }); await refreshLive(); renderNow(); planInSettings(); }
    catch (e) { msg(e.message); }
  };
  el.querySelectorAll('[data-tk]').forEach(b => b.addEventListener('click', () => post('target', { kwh: Number(b.dataset.tk), note: b.dataset.tn, batt: !!b.dataset.tb })));
  el.querySelector('[data-tclear]')?.addEventListener('click', () => post('target', { kwh: null }));
  el.querySelector('[data-tcustom]')?.addEventListener('click', () => { const f = el.querySelector('.pl-custom'); f.hidden = !f.hidden; if (!f.hidden) f.v.focus(); });
  el.querySelector('.pl-custom')?.addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target, v = Number(f.v.value.replace(',', '.')), u = f.u.value;
    if (!(v > 0)) return msg(t('Scrie o valoare.', 'Enter a value.'));
    const price = s.price ?? st.live.price;
    const k = u === 'km' ? v * s.car_consumption / 100 : u === 'lei' ? v / price : v;
    post('target', { kwh: k, note: `${N0.format(v)} ${u === 'kwh' ? 'kWh' : u === 'lei' ? CUR() : u}`, batt: u === 'km' });
  });
  const sched = at => {
    const r = st.live.reading;
    if (r.started && r.power > 0 && !confirm(t(`Încărcarea se oprește acum și pornește singură la ${hm(at)}. Continui?`, `Charging stops now and starts again on its own at ${hm(at)}. Continue?`))) return;
    post('schedule', { at });
  };
  el.querySelectorAll('[data-sat]').forEach(b => b.addEventListener('click', () => sched(Number(b.dataset.sat))));
  el.querySelector('#plTimeGo')?.addEventListener('click', () => {
    const v = $('#plTime').value; if (!v) return msg(t('Alege ora.', 'Pick a time.'));
    const [h, m] = v.split(':').map(Number); const d = new Date(); d.setHours(h, m, 0, 0);
    if (d < Date.now() + 60e3) d.setDate(d.getDate() + 1);
    sched(d.getTime());
  });
  el.querySelector('[data-sclear]')?.addEventListener('click', () => post('schedule', { at: null }));
  el.querySelector('[data-push]')?.addEventListener('click', async () => {
    try { await pushEnable(); renderNow(); } catch (e) { msg(e.message); }
  });
}

// ——— notificări pe telefon (Web Push; merg doar pe HTTPS, adică pe adresa ts.net) ———
const pushInfo = { state: 'unknown' };
const pushSupported = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function pushCheck() {
  if (!pushSupported()) { pushInfo.state = 'unsupported'; return; }
  // dacă service worker-ul nu pornește (unele browsere încorporate), nu așteptăm la nesfârșit
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 4000))]);
  if (!reg) { pushInfo.state = 'unsupported'; return; }
  const sub = await reg.pushManager.getSubscription();
  pushInfo.state = sub ? 'on' : Notification.permission === 'denied' ? 'denied' : 'off';
  // abonamentul ține minte limba: o actualizăm când s-a schimbat limba aplicației
  if (sub && canEdit()) api('/api/push/subscribe', { method: 'POST', body: { ...sub.toJSON(), lang: LANG } }).catch(() => {});
}
async function pushEnable() {
  if (!pushSupported()) throw new Error(t('Notificările merg doar în aplicația instalată de pe o adresă https.', 'Notifications only work in the app installed from an https address.'));
  if (await Notification.requestPermission() !== 'granted') throw new Error(t('Notificările sunt blocate pentru acest site; le poți permite din setările browserului.', 'Notifications are blocked for this site; you can allow them in your browser settings.'));
  const { key } = await api('/api/push/key');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) });
  await api('/api/push/subscribe', { method: 'POST', body: { ...sub.toJSON(), lang: LANG } });  // notificările vin în limba aplicației
  pushInfo.state = 'on';
}
async function pushDisable() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); }
  pushInfo.state = 'off';
}
// ce anunță automatizările, ca să fie clar de ce ai porni notificările
const pushRow = () => pushInfo.state === 'off'
  ? `<div class="pl-row"><small>${t('Notificări', 'Notifications')}</small><div class="pl-push"><button class="btn sm" data-push>${t('Pornește notificările', 'Turn on notifications')}</button>
      <span>${t('Te anunțăm când s-a oprit la țintă, când a pornit la ora aleasă și când e gata.', 'We let you know when it stops at the target, when it starts at the chosen time and when it is done.')}</span></div></div>` : '';

// ——— control: pornește/oprește (lângă titlu) și curentul (în câmpul „Curent setat”) ———
const ctl = { pending: null, sentAt: 0, timer: null, armStop: 0, busy: false };

function ampPhases(r) {
  const n = r.powerL.filter(w => w > 100).length;
  return n || 1;  // fără putere măsurată: presupun o fază
}

async function sendControl(body, msgOk) {
  const msg = $('#ctlMsg');
  ctl.busy = true;
  if (msg) { msg.textContent = t('se trimite la stație…', 'sending to the station…'); msg.className = 'ctlmsg'; }
  try {
    st.live = await api('/api/control', { method: 'POST', body });
    syncKw(st.live);
    if (msg) { msg.textContent = msgOk; msg.className = 'ctlmsg ok'; setTimeout(() => { if (msg.textContent === msgOk) msg.textContent = ''; }, 5000); }
    updateNav();
    renderNow();
    return true;
  } catch (e) {
    if (msg) { msg.textContent = e.message; msg.className = 'ctlmsg err'; }
    return false;
  } finally { ctl.busy = false; }
}

function onStartStop() {
  const r = st.live.reading;
  const on = r.started && r.status !== 0;
  if (on) {
    // oprirea cere a doua apăsare în 4 secunde
    if (Date.now() - ctl.armStop > 4000) { ctl.armStop = Date.now(); paintStart(r); setTimeout(() => paintStart(st.live.reading), 4100); return; }
    ctl.armStop = 0;
    sendControl({ action: 'stop' }, t('Încărcarea s-a oprit.', 'Charging stopped.'));
  } else sendControl({ action: 'start' }, t('Încărcarea pornește.', 'Charging is starting.'));
}

// −/+ în jurul cifrei din câmpul „Curent setat”; se trimite după 0,9 s de pauză
function buildAmp(field) {
  if (!field) return;
  const b = field.querySelector('b');
  const wrap = document.createElement('div');
  wrap.className = 'ampw';
  b.replaceWith(wrap);
  wrap.append(b);
  wrap.insertAdjacentHTML('beforeend', `<div class="kwamp"><b></b><span></span></div><div class="stps"><button class="stp" data-d="1" aria-label="${t('Mai mult', 'More')}">+</button><button class="stp" data-d="-1" aria-label="${t('Mai puțin', 'Less')}">−</button></div>`);
  wrap.querySelectorAll('.stp').forEach(btn => btn.addEventListener('click', () => {
    const r = st.live.reading;
    // pași de 0,5 kW, între 1,5 și 22 kW
    const cur = Math.round(kwNow(r) * 2) / 2;
    sendKw(Math.min(KW_MAX, Math.max(KW_MIN, cur + Number(btn.dataset.d) * 0.5)), 900);
  }));
  // pe telefon: un slider pe toată lățimea, în pași de 0,5 kW; se trimite când ridici degetul
  wrap.insertAdjacentHTML('afterend', `<div class="kwsl"><div class="kwsl-tr"><input type="range" step="0.5" aria-label="${t('Putere maximă', 'Max power')}"><i class="kwsl-now"></i></div><div class="kwsl-sc"><span class="lo"></span><span class="hi"></span></div></div>`);
  const rg = field.querySelector('.kwsl input');
  let last = null;
  rg.addEventListener('input', () => {
    const v = Number(rg.value);
    if (v !== last) { last = v; navigator.vibrate?.(6); }
    clearTimeout(ctl.timer);
    ctl.pending = v; ctl.dragging = true;
    paintAmp(st.live.reading);
  });
  rg.addEventListener('change', () => {
    ctl.dragging = false;
    const v = Number(rg.value);
    // o atingere fără mișcare (sau înapoi la aceeași valoare) nu trimite nimic
    if (v === st.settings.max_kw) { ctl.pending = null; paintAmp(st.live.reading); return; }
    sendKw(v, 250);
  });
}
// Puterea maximă vine de la server cu fiecare actualizare; o luăm, afară de cât tragi sau se trimite o valoare nouă.
// Fără asta, un ecran deschis mai demult ținea valoarea veche și o putea trimite înapoi.
function syncKw(p) {
  if (!p || !('max_kw' in p) || ctl.dragging || ctl.pending != null) return;
  if (st.settings.max_kw !== p.max_kw) { st.settings.max_kw = p.max_kw; if (p.reading) paintAmp(p.reading); }
}
function sendKw(v, delay) {
  ctl.pending = v;
  paintAmp(st.live.reading);
  clearTimeout(ctl.timer);
  ctl.timer = setTimeout(() => {
    ctl.sentAt = Date.now();
    sendControl({ max_kw: v }, t(`Putere maximă: ${N1.format(v)} kW.`, `Max power: ${N1.format(v)} kW.`))
      .then(ok => { if (ok) st.settings.max_kw = v; ctl.pending = null; paintAmp(st.live.reading); });
  }, delay);
}

function renderCtl(r) {
  const b = $('#ctlStart');
  if (b) { b.hidden = false; paintStart(r); }
  paintAmp(r);
  const m = $('#ctlMsg');
  if (m && r.mode !== 0 && !ctl.busy) { m.textContent = t('Stația e în mod automat sau programat; comenzile merg doar în mod manual.', 'The station is in automatic or scheduled mode; controls only work in manual mode.'); m.className = 'ctlmsg err'; }
}

function paintStart(r) {
  const b = $('#ctlStart');
  if (!b) return;
  const on = r.started && r.status !== 0;
  const armed = on && Date.now() - ctl.armStop < 4000;
  const done = st.live && statusLabel(st.live) === DONE_LABEL;
  b.className = `ctlbtn ${on ? 'stop' : 'go'} ${armed ? 'armed' : ''} ${done && !armed ? 'quiet' : ''}`;
  b.hidden = r.status === 0 || (done && !armed);  // gata: nu mai are ce opri
  b.disabled = r.mode !== 0 || (!on && r.status === 0) || ctl.busy;
  b.innerHTML = on
    ? (armed ? `<i></i>${t('Apasă din nou ca să oprești', 'Press again to stop')}` : `<i></i>${t('Oprește', 'Stop')}`)
    : (r.status === 0 ? `<i></i>${t('Nicio mașină', 'No car')}` : `<i></i>${t('Pornește', 'Start')}`);
}

// Puterea maximă: setarea ținută minte; fără ea, cât dă curentul setat acum pe fazele mașinii.
const KW_MIN = 1.5, KW_MAX = 22;
const sessPhases = r => st.live?.session?.phases || ampPhases(r);
const kwNow = r => ctl.pending ?? st.settings.max_kw ?? (r.setCurrent * 230 * sessPhases(r)) / 1000;
function paintAmp(r) {
  const field = document.querySelector('#nowBody [data-k="a"]');
  if (!field || field.closest('.past-stage')) return;  // pe stația liberă, câmpul arată timpul ultimei sesiuni
  const v = kwNow(r);
  // fazele sesiunii; până se văd, cele obișnuite ale mașinii alese (din sesiunile ei), ca sliderul să nu meargă până la 22 kW degeaba
  const sess = st.live?.session;
  const ph = sess?.phases || (sess?.car_id ? st.sessions.find(x => x.car_id === sess.car_id && x.phases)?.phases : null) || null;
  const phTxt = n => `${n} ${n === 1 ? t('fază', 'phase') : t('faze', 'phases')}`;
  const sending = ctl.pending != null;
  const ampsOf = x => ph ? Math.max(6, Math.floor(x * 1000 / (230 * ph) + 1e-6)) : r.setCurrent;  // rotunjit în jos, ca pe server
  const A = ctl.dragging || sending ? ampsOf(v) : r.setCurrent;
  // un singur bloc „Putere”: cât încarcă, în cifra mare, și limita, în dreapta; fără curent, cifra mare e limita
  const live = r.power > 50 && !!sess;
  const lbl = field.querySelector('small'), lblTxt = live ? t('Putere', 'Power') : t('Putere maximă', 'Max power');
  if (lbl.textContent !== lblTxt) lbl.textContent = lblTxt;
  field.classList.toggle('livep', live);
  const b = field.querySelector('b');
  const html = live ? unit(kw(r.power), 'kW') : unit(N1.format(v), 'kW');
  if (b.innerHTML !== html) b.innerHTML = html;
  const ka = field.querySelector('.kwamp');
  if (ka) {
    const kb = live ? `<i>${t('maxim', 'max')}</i>${N1.format(v)}<em>kW</em>` : `${A}<em>A</em>`;
    const ks = live ? `${A} A × ${ph ? phTxt(ph) : t('fază', 'phase')}` : ph ? `${t('pe fază', 'per phase')} · ${phTxt(ph)}` : t('pe fază', 'per phase');
    if (ka.querySelector('b').innerHTML !== kb) ka.querySelector('b').innerHTML = kb;
    if (ka.querySelector('span').textContent !== ks) ka.querySelector('span').textContent = ks;
  }
  // sub slider: fazele, cât încarcă; cât tragi, ce urmează
  const phl = r.powerL.map((w, i) => `<span class="${w > 50 ? 'on' : ''}">L${i + 1} ${w > 50 ? kw(w) : '0'}</span>`).join(' · ') + ' kW';
  const fs = field.querySelector('.fs');
  const fsHtml = ctl.dragging ? t('ridică degetul ca să trimiți', 'lift your finger to send')
    : sending ? t('se trimite…', 'sending…')
    : live ? phl
    : ph ? '' : t('fazele se văd după pornire', 'phases show once it starts');
  if (fs.innerHTML !== fsHtml) fs.innerHTML = fsHtml;
  field.querySelectorAll('.stp').forEach(btn => {
    btn.disabled = r.mode !== 0 || (btn.dataset.d < 0 ? v <= KW_MIN : v >= KW_MAX);
  });
  // sliderul: de la puterea celor 6 A minime până la cât duc stația și fazele mașinii (trei, cât nu se știu)
  const rg = field.querySelector('.kwsl input');
  if (rg) {
    const phs = ph || 3, cap = Math.floor(Math.min(KW_MAX, (r.maxCurrent || 32) * 230 * phs / 1000) * 2) / 2;
    const lo = Math.max(KW_MIN, Math.ceil(6 * 230 * phs / 1000 * 2) / 2);
    rg.min = lo; rg.max = cap; rg.disabled = r.mode !== 0;
    if (!ctl.dragging) rg.value = Math.min(cap, Math.max(lo, v));
    const pct = x => `${Math.max(0, Math.min(100, (x - lo) / (cap - lo) * 100))}%`;
    const tr = field.querySelector('.kwsl-tr');
    tr.style.setProperty('--p', pct(Number(rg.value)));
    tr.style.setProperty('--q', pct(r.power / 1000));
    field.querySelector('.kwsl-now').hidden = !(r.power > 50);
    field.querySelector('.kwsl .lo').textContent = `${N1.format(lo)} kW`;
    field.querySelector('.kwsl .hi').textContent = `${N1.format(cap)} kW`;
  }
  // la putere mică, consumul propriu al mașinii cântărește mult: spunem cât
  const sw = selfW(st.live?.session);
  const share = sw && v < 3 ? sw / (v * 1000) : 0;
  let warn = field.querySelector('.selfwarn');
  if (share >= 0.1) {
    if (!warn) { warn = document.createElement('span'); warn.className = 'selfwarn'; field.append(warn); }
    const txt = t(`La ${N1.format(v)} kW, ≈ ${N0.format(share * 100)}% nu ajunge în baterie.`, `At ${N1.format(v)} kW, ≈ ${N0.format(share * 100)}% never reaches the battery.`);
    if (warn.textContent !== txt) warn.textContent = txt;
  } else warn?.remove();
}

// ——— Sesiuni ———
async function viewSessions() {
  await loadCommon();
  // filtrul pe mașină: „toate”, o mașină sau „fără mașină”
  const fcars = st.cars.filter(c => !c.archived || st.sessions.some(x => x.car_id === c.id));
  const unassigned = st.sessions.some(x => !x.car_id);
  if (st.carFilter != null && st.carFilter !== 'none' && !fcars.some(c => c.id === st.carFilter)) st.carFilter = null;
  const all = st.sessions.filter(x => st.carFilter == null ? true : st.carFilter === 'none' ? !x.car_id : x.car_id === st.carFilter);
  const years = [...new Set(all.map(s => new Date(s.started_at).getFullYear()))].sort((a, b) => b - a);
  if (!st.year || !years.includes(st.year)) st.year = years[0] ?? new Date().getFullYear();
  const now = new Date();
  const thisMonth = all.filter(s => { const d = new Date(s.started_at); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
  const sum = (arr, k) => arr.reduce((a, s) => a + (s[k] ?? 0), 0);
  const saved = arr => arr.reduce((a, s) => a + (s.fuel_cost != null && s.cost != null ? s.fuel_cost - s.cost : 0), 0);
  const mKwh = sum(thisMonth, 'kwh'), mCost = sum(thisMonth, 'cost'), mSaved = saved(thisMonth);

  main.innerHTML = `<div class="view">
    <div class="bar"><div class="crumb"><b>${t('Sesiuni', 'Sessions')}</b> · ${st.sessions.length} ${t('în total', 'in total')}</div></div>
    <h1 class="tt">${t('Sesiuni', 'Sessions')}</h1>
    <p class="sub">${t('De la conectare până la deconectare. Costul folosește tariful valabil la începutul sesiunii.', 'From plug-in to unplug. Cost uses the rate in effect when the session started.')}</p>
    <div class="kpi k4">
      <div><small>${MONTHS[now.getMonth()]}, ${t('energie', 'energy')}</small><b>${kwh(mKwh)} kWh</b><span>${nSes(thisMonth.length)}</span></div>
      <div><small>${MONTHS[now.getMonth()]}, ${t('cost', 'cost')}</small><b>${lei(mCost)} ${CUR()}</b><span>${mKwh ? `${N2.format(mCost / mKwh)} ${CUR()}/kWh ${t('în medie', 'on average')}` : '—'}</span></div>
      <div><small>${MONTHS[now.getMonth()]}, ${t('față de benzină', 'vs petrol')}</small><b>${mSaved ? `${lei(mSaved)} ${CUR()}` : '—'}</b><span>${mSaved ? t('economisiți', 'saved') : t('pune consumul mașinilor și prețul benzinei', 'add the cars’ consumption and the petrol price')}</span></div>
      <div><small>${t('Total înregistrat', 'Total recorded')}</small><b>${kwh(sum(all, 'kwh'))} kWh</b><span>${lei(sum(all, 'cost'))} ${CUR()}</span></div>
    </div>
    ${fcars.length > 1 || unassigned ? `<div class="chips cfilter"><button data-cf="" class="${st.carFilter == null ? 'on' : ''}">${t('Toate', 'All')}</button>${fcars.map(c => `<button data-cf="${c.id}" class="${st.carFilter === c.id ? 'on' : ''}">${esc(c.name)}</button>`).join('')}${unassigned ? `<button data-cf="none" class="${st.carFilter === 'none' ? 'on' : ''}">${t('fără mașină', 'no car')}</button>` : ''}</div>` : ''}
    ${years.length > 1 ? `<div class="years">${years.map(y => `<button data-y="${y}" class="${y === st.year ? 'on' : ''}">${y}</button>`).join('')}</div>` : ''}
    <div id="months"></div>
  </div>`;
  main.querySelectorAll('[data-cf]').forEach(b => b.addEventListener('click', () => {
    st.carFilter = b.dataset.cf === '' ? null : b.dataset.cf === 'none' ? 'none' : Number(b.dataset.cf);
    viewSessions();
  }));
  main.querySelectorAll('[data-y]').forEach(b => b.addEventListener('click', () => { st.year = Number(b.dataset.y); viewSessions().then(animateTitles); }));

  const list = all.filter(s => new Date(s.started_at).getFullYear() === st.year);
  if (!list.length) {
    $('#months').innerHTML = st.carFilter != null ? `<div class="empty">${t('Nicio sesiune pentru alegerea asta.', 'No sessions for this selection.')}</div>` : `<h3>${t('Încă nimic', 'Nothing yet')}</h3><div class="empty">${t('Prima sesiune apare aici imediat ce se conectează o mașină.', 'The first session shows up here as soon as a car plugs in.')}</div>`;
    return;
  }
  const byMonth = new Map();
  for (const s of list) {
    const m = new Date(s.started_at).getMonth();
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(s);
  }
  const carOptions = st.cars.filter(c => !c.archived).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $('#months').innerHTML = [...byMonth].map(([m, arr]) => `
    <div class="mh"><b>${MONTHS[m][0].toUpperCase() + MONTHS[m].slice(1)}</b>
      <span>${nSes(arr.length)} · <b>${kwh(sum(arr, 'kwh'))} kWh</b> · <b>${lei(sum(arr, 'cost'))} ${CUR()}</b>${saved(arr) ? ` · ${t('economisit', 'saved')} <b>${lei(saved(arr))} ${CUR()}</b>` : ''}</span></div>
    <table class="ftbl"><thead><tr><th>${t('Ziua', 'Day')}</th><th class="l">${t('Mașina', 'Car')}</th><th class="opt">${t('Timp', 'Time')}</th><th class="opt">Km</th><th>kWh</th><th>${CUR()}</th></tr></thead><tbody>
    ${arr.map(s => `<tr class="go ${s.ended_at ? '' : 'live'}" data-id="${s.id}">
      <td><b>${dayLabel(s.started_at)}</b><small>${hm(s.started_at)}–${s.ended_at ? hm(s.ended_at) : t('acum', 'now')}</small></td>
      <td class="l">${s.car_id ? `<span class="carcell"><img src="${photoUrl(s.car_photo) ?? 'img/car-toy-side.png'}" alt="">${esc(s.car_name)}</span>` : (carOptions ? `<select data-assign="${s.id}"><option value="">${t('fără mașină', 'no car')}</option>${carOptions}</select>` : `<span class="red">${t('fără mașină', 'no car')}</span>`)}</td>
      <td class="opt">${s.charge_seconds ? dur(s.charge_seconds * 1000) : '—'}</td>
      <td class="opt">${s.km != null ? `≈ ${N0.format(s.km)}` : '—'}</td>
      <td>${kwh(s.kwh)}</td>
      <td>${s.cost == null ? `<span class="mute">${t('fără tarif', 'no rate')}</span>` : lei(s.cost)}</td></tr>`).join('')}
    </tbody></table>`).join('');
  main.querySelectorAll('tr.go').forEach(tr => tr.addEventListener('click', e => {
    if (e.target.closest('select')) return;
    location.hash = `#/sesiuni/${tr.dataset.id}`;
  }));
  main.querySelectorAll('[data-assign]').forEach(sel => sel.addEventListener('change', async () => {
    if (!sel.value) return;
    await api(`/api/sessions/${sel.dataset.assign}`, { method: 'PATCH', body: { car_id: Number(sel.value) } });
    viewSessions();
  }));
}

// ——— o sesiune ———
async function viewSession(id) {
  const [s] = await Promise.all([api(`/api/sessions/${id}`), loadCommon()]);
  const connected = (s.ended_at ?? Date.now()) - s.started_at;
  let avg = s.charge_seconds ? (s.kwh / (s.charge_seconds / 3600)) * 1000 : null;
  main.innerHTML = `<div class="view">
    <div class="bar"><div class="crumb"><a href="#/sesiuni">${t('Sesiuni', 'Sessions')}</a> · <b>${fullDate(s.started_at)}</b></div></div>
    <h1 class="tt">${dayLabel(s.started_at)}, ${hm(s.started_at)}</h1>
    <p class="sub">${s.ended_at ? `${t('Deconectată la', 'Unplugged at')} <b>${hm(s.ended_at)}</b>${new Date(s.ended_at).toDateString() !== new Date(s.started_at).toDateString() ? ` ${t('pe', 'on')} ${dayLabel(s.ended_at)}` : ''}` : `<b>${t('În desfășurare', 'In progress')}</b>`} · ${t('conectată', 'connected')} ${dur(connected)}</p>
    ${stageHtml([
      { k: 'c', label: t('Cost', 'Cost'), cls: 'g' },
      { k: 'a', label: t('Timp de încărcare', 'Charging time'), cls: 'g' },
    ])}
    <div id="sWho"></div>
    <div id="sSave"></div>
    <div class="kpi k4">
      <div><small>${t('Putere medie', 'Average power')}</small><b id="sAvg">${avg ? `${kw(avg)} kW` : '—'}</b><span>${t('cât a încărcat efectiv', 'while actually charging')}</span></div>
      <div><small>${t('Conectată', 'Connected')}</small><b>${dur(connected)}</b><span>${hm(s.started_at)}–${s.ended_at ? hm(s.ended_at) : t('acum', 'now')}</span></div>
      <div><small>${t('Raportat de stație', 'Reported by station')}</small><b>${s.station_kwh != null ? `${kwh(s.station_kwh)} kWh` : '—'}</b><span>${t('contorul de sesiune', 'session meter')}</span></div>
      <div><small>${t('Tarif', 'Rate')}</small><b>${s.price != null ? `${N2.format(s.price)} ${CUR()}` : '—'}</b><span>${s.price != null ? t('pe kWh, la începutul sesiunii', 'per kWh, at session start') : `<a class="lnk red" href="#/setari">${t('fără tarif', 'no rate')}</a>`}</span></div>
    </div>
    <h3>${t('Notă', 'Note')}</h3>
    <textarea class="note" id="sNote" placeholder="${t('ex. încărcat pentru drumul la Iași', 'e.g. charged for the trip to Iași')}">${esc(s.note)}</textarea><span class="saved" id="sSaved"></span>
  </div>`;
  // ca pe Acum după încărcare: energia și distanța sus, apoi costul și timpul, graficul dedesubt;
  // puterea maximă și media sunt deja pe grafic, iar „conectată” în subtitlu
  const stage = main.querySelector('.stage');
  stage.classList.add('nop', 'sess');
  const label = (k, txt) => { stage.querySelector(`[data-k="${k}"] small`).textContent = txt; };
  let doneAt = null;
  const summary = () => (label('a', t('Timp de încărcare', 'Charging time')), setStage(stage, {
    c: s.cost != null ? unit(lei(s.cost), CUR()) : '—',
    a: s.charge_seconds ? dur(s.charge_seconds * 1000) : '—',
  }, '', {
    c: s.price != null ? `${N2.format(s.price)} ${CUR()}/kWh` : '',
    a: doneAt ? `${t('gata la', 'done at')} ${hm(doneAt)}` : avg ? `${t('medie', 'average')} ${kw(avg)} kW` : '',
  }, matchMedia('(hover: none)').matches ? t('atinge graficul ca să vezi fiecare moment', 'tap the chart to see each moment') : t('treci cu mouse-ul peste grafic ca să vezi fiecare moment', 'hover over the chart to see each moment')));
  summary();
  const ch = new PowerChart(stage.querySelector('.stage-chart'), {
    fmt: FMT,
    onHover: p => {
      if (!p) return summary();
      label('a', t('Putere', 'Power'));
      setStage(stage, sessHover(p), '', { c: t('până atunci', 'up to then'), a: `${N1.format(p.current)} A` }, `${t('la', 'at')} ${hm(p.ts)}`);
    },
  });
  ch.set(s.samples, { totalKwh: s.kwh, price: s.price, live: !s.ended_at, selfW: selfW(s) });
  charts = [ch];
  // media din grafic (doar intervalele cu putere), ca să nu apară două medii diferite
  if (ch.avg) { avg = ch.avg; $('#sAvg').textContent = `${kw(avg)} kW`; }
  if (s.ended_at) doneAt = ch.endedAt ?? ch.pts?.findLast(p => p.power > 300)?.ts ?? null;
  summary();
  const ebar = hover => {
    const cur = st.sessions.find(x => x.id === s.id) ?? s;
    paintEbar(stage, { total: s.kwh, before: ch.pts?.[0]?.kwh ?? 0, beforeAt: ch.pts?.[0]?.ts, hover,
      extra: hover ? ebarExtra(cur, hover.kwh, chgAt(ch.pts, hover, cur.charge_seconds) ?? undefined) : ebarExtra(cur, s.kwh) });
  };
  ebar(null);
  ch.o.onHover = p => {
    ebar(p);
    if (!p) return summary();
    const sec = chgAt(ch.pts, p, s.charge_seconds);
    setStage(stage, { c: p.cost != null ? unit(lei(p.cost), CUR()) : '—', a: sec != null ? dur(sec * 1000) : '—' }, '',
      { c: t('până atunci', 'up to then'), a: t('până atunci', 'up to then') },
      `${t('la', 'at')} ${hm(p.ts)} · ${kw(p.power)} kW · ${N1.format(p.current)} A`);
  };

  const who = $('#sWho');
  const drawWho = () => {
    const cur = st.sessions.find(x => x.id === s.id) ?? s;
    who.innerHTML = whoHtml(cur, { live: false });
    $('#sSave').innerHTML = savings(cur, cur.kwh, cur.price, cur.fuel_price);
    bindPicker(who, s.id, drawWho);
  };
  drawWho();
  let noteTimer;
  $('#sNote').addEventListener('input', e => {
    clearTimeout(noteTimer);
    $('#sSaved').textContent = '';
    noteTimer = setTimeout(async () => {
      await api(`/api/sessions/${s.id}`, { method: 'PATCH', body: { note: e.target.value } });
      $('#sSaved').textContent = t('salvat', 'saved');
    }, 600);
  });
}

// ——— Mașini ———
// Poza se micșorează în browser (max 1600 px) înainte de trimitere. PNG rămâne PNG (transparența).
async function shrinkImage(file) {
  const isPng = file.type === 'image/png';
  const img = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  if (k === 1 && file.size < 2.5e6) return file;
  const c = new OffscreenCanvas(Math.round(img.width * k), Math.round(img.height * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.convertToBlob(isPng ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.88 });
}

// obiceiurile mașinii, pe scurt: „oprește la 300 km · pornește la 23:00 · 16 A”
function habitsLine(c) {
  const p = [];
  if (c.def_km && c.consumption) p.push(`${t('oprește la', 'stops at')} ${c.def_km} km`); else if (c.def_kwh) p.push(`${t('oprește la', 'stops at')} ${N1.format(c.def_kwh)} kWh`);
  if (c.def_start) p.push(`${t('pornește la', 'starts at')} ${c.def_start}`);
  if (c.def_current) p.push(`${c.def_current} A`);
  return `<div class="hab">${p.length ? `<b>${t('Obiceiuri', 'Habits')}:</b> ${p.join(' · ')}` : t('Fără obiceiuri', 'No habits')} · <a class="lnk" href="#/setari">${p.length ? t('schimbă', 'change') : t('pune', 'add')}</a></div>`;
}

async function viewCars() {
  await loadCommon();
  const cars = st.cars.filter(c => !c.guest);
  const sum = k => cars.reduce((a, c) => a + (c[k] ?? 0), 0);
  const savedAll = cars.reduce((a, c) => a + (c.fuel_cost != null && c.cost != null ? c.fuel_cost - c.cost : 0), 0);
  main.innerHTML = `<div class="view">
    <div class="bar"><div class="crumb"><b>${t('Mașini', 'Cars')}</b> · ${cars.filter(c => !c.archived).length} ${t('active', 'active')}</div></div>
    <h1 class="tt">${t('Mașini', 'Cars')}</h1>
    <p class="sub">${t('Cu consumul mediu al fiecăreia aflăm câți km a adus o încărcare și cât ar fi costat același drum pe benzină.', 'With each car’s average consumption we work out how many km a charge added and what the same trip would have cost on petrol.')}</p>
    ${cars.length ? `<div class="kpi k4">
      <div><small>${t('Energie, toate mașinile', 'Energy, all cars')}</small><b>${kwh(sum('kwh'))} kWh</b><span>${nSes(sum('sessions'))}</span></div>
      <div><small>${t('Cost curent', 'Electricity cost')}</small><b>${lei(sum('cost'))} ${CUR()}</b><span>&nbsp;</span></div>
      <div><small>${t('Km estimați', 'Estimated km')}</small><b>${sum('km') ? `≈ ${N0.format(sum('km'))}` : '—'}</b><span>${t('din consumul fiecărei mașini', 'from each car’s consumption')}</span></div>
      <div><small>${t('Economisit față de benzină', 'Saved vs petrol')}</small><b>${savedAll ? `${lei(savedAll)} ${CUR()}` : '—'}</b><span>${t('la prețul benzinei din fiecare zi', 'at each day’s petrol price')}</span></div>
    </div>` : ''}
    <div class="cars">
      ${cars.map(c => {
        const img = photoUrl(c.photo);
        const saved = c.fuel_cost != null && c.cost != null ? c.fuel_cost - c.cost : null;
        return `<div class="carc ${c.archived ? 'arch' : ''}">
          <div class="ph0 ${c.photo?.endsWith('.png') ? 'png' : ''}">${img ? `<img src="${img}" alt="">` : `<button class="nophoto" data-edit="${c.id}">${ICON.carBig}<span>${t('adaugă o poză', 'add a photo')}</span></button>`}${c.year ? `<span class="yr">${c.year}</span>` : ''}</div>
          <div class="bd">
            <div class="h"><b>${esc(c.name)}</b><span>${c.consumption ? `${N1.format(c.consumption)} kWh/100 km` : `<span class="red">${t('fără consum', 'no consumption')}</span>`}</span></div>
            ${c.sessions ? `<div class="st3">
              <div><small>${t('Energie, kWh', 'Energy, kWh')}</small><b>${kwh(c.kwh ?? 0)}</b></div>
              <div><small>${CUR()}</small><b>${lei(c.cost ?? 0)}</b></div>
              <div><small>Km</small><b>${c.km ? N0.format(c.km) : '—'}</b></div>
            </div>` : `<div class="st3 none">${t('Încă nicio încărcare', 'No charges yet')}</div>`}
            <div class="vs ${saved ? '' : 'mute'}">${saved ? `${t('Pe benzină', 'On petrol')} (${N1.format(st.settings.fuel_l100)} L/100 km) ${t('ar fi costat', 'it would have cost')} <b>${lei(c.fuel_cost)} ${CUR()}</b>. ${t('Economisit', 'Saved')}: <b>${lei(saved)} ${CUR()}</b>.`
              : c.consumption ? t('Economia față de benzină apare după prima încărcare.', 'Savings vs petrol appear after the first charge.') : t('Pune consumul, ca să vezi km și economia.', 'Add the consumption to see km and savings.')}</div>
            ${habitsLine(c)}
            <div class="ft"><span>${nSes(c.sessions)}${c.last_at ? ` · ${t('ultima', 'last')} ${dayLabel(c.last_at)}` : ''}${c.archived ? ` · ${t('arhivată', 'archived')}` : ''}</span><button class="lnk" data-edit="${c.id}">${t('modifică', 'edit')}</button></div>
          </div>
        </div>`;
      }).join('')}
      <button class="carc add" id="carAdd"><span>+</span>${t('Adaugă o mașină', 'Add a car')}</button>
    </div>
    <div id="carFormWrap" style="display:none">
      <h3 id="carFormTitle">${t('Mașină nouă', 'New car')}</h3>
      <form class="form" id="carForm">
        <label class="drop" id="drop"><input type="file" name="photo" accept="image/png,image/jpeg"><span id="dropTxt">${t('Poza mașinii', 'Car photo')}<br>${t('PNG sau JPG', 'PNG or JPG')}</span></label>
        <label>${t('Numele', 'Name')}<input name="name" required maxlength="60" placeholder="${t('ex.', 'e.g.')} Tesla Model 3"></label>
        <label>${t('Anul', 'Year')}<input name="year" inputmode="numeric" maxlength="4" placeholder="${t('ex. 2021', 'e.g. 2021')}" style="min-width:90px;width:90px"></label>
        <label>${t('Consum mediu, kWh/100 km', 'Average consumption, kWh/100 km')}<input name="consumption" inputmode="decimal" placeholder="${t('ex. 16,5', 'e.g. 16.5')}" style="min-width:120px;width:170px"></label>
        <label>${t('Pierderi la încărcare, W (Wh pe oră)', 'Charging losses, W (Wh per hour)')}<input name="self_w" inputmode="numeric" placeholder="${t('ex. 400', 'e.g. 400')}" style="min-width:120px;width:170px"></label>
        <div class="carform-note">${t('Cât se pierde pe oră de încărcare: încărcătorul din mașină, răcirea sau încălzirea bateriei, electronica. De obicei câteva sute de W. O plătești, dar nu ajunge în baterie, așa că o scădem din km și din economie.', 'What is lost per hour of charging: the on-board charger, battery cooling or heating, electronics. Usually a few hundred W. You pay for it but it never reaches the battery, so we take it out of km and savings.')}</div>
        <div class="carform-h">${t('Obiceiuri: se pun singure când alegi mașina la o încărcare', 'Habits: applied automatically when you pick the car for a charge')}</div>
        <label>${t('Oprește singură la', 'Stop automatically at')}<span style="display:flex;gap:6px"><input name="def_t" inputmode="decimal" placeholder="—" style="min-width:80px;width:90px"><select name="def_u" style="height:40px"><option value="km">km</option><option value="kwh">kWh</option></select></span></label>
        <label>${t('Pornește la', 'Start at')}<input name="def_start" type="time" step="900" style="min-width:110px;width:120px"></label>
        <label>${t('Curent, A', 'Current, A')}<input name="def_current" inputmode="numeric" placeholder="—" style="min-width:70px;width:80px"></label>
        <label id="archWrap" style="display:none;flex-direction:row;align-items:center;gap:8px;height:40px;color:var(--ink2)"><input type="checkbox" name="archived" style="min-width:0;height:auto"> ${t('arhivată', 'archived')}</label>
        <button class="btn fill" type="submit" id="carSubmit">${t('Salvează', 'Save')}</button>
        <button class="btn ghost" type="button" id="carCancel">${t('Renunță', 'Cancel')}</button>
        <button class="lnk" type="button" id="photoDel" style="display:none">${t('scoate poza', 'remove photo')}</button>
        <div class="err" id="carErr"></div>
      </form>
    </div>
  </div>`;

  const f = $('#carForm'), wrap = $('#carFormWrap'), drop = $('#drop');
  let editing = null, photoFile = null;
  const showPreview = src => {
    drop.querySelector('img')?.remove();
    if (src) { const im = document.createElement('img'); im.src = src; drop.prepend(im); }
  };
  const open = c => {
    editing = c?.id ?? null; photoFile = null; f.reset(); showPreview(null);
    $('#carErr').textContent = '';
    if (c) {
      f.name.value = c.name; f.year.value = c.year ?? ''; f.consumption.value = c.consumption != null ? N1.format(c.consumption) : ''; f.self_w.value = c.self_w ?? '';
      f.archived.checked = !!c.archived;
      f.def_t.value = c.def_km ?? (c.def_kwh != null ? N1.format(c.def_kwh) : '');
      f.def_u.value = c.def_km ? 'km' : c.def_kwh ? 'kwh' : (c.consumption ? 'km' : 'kwh');
      f.def_start.value = c.def_start ?? ''; f.def_current.value = c.def_current ?? '';
      showPreview(photoUrl(c.photo));
    }
    $('#carFormTitle').textContent = c ? `${t('Modifică', 'Edit')}: ${c.name}` : t('Mașină nouă', 'New car');
    $('#archWrap').style.display = c ? 'flex' : 'none';
    $('#photoDel').style.display = c?.photo ? '' : 'none';
    wrap.style.display = '';
    wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
    f.name.focus({ preventScroll: true });
  };
  $('#carAdd').addEventListener('click', () => open(null));
  main.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => open(cars.find(x => x.id === Number(b.dataset.edit)))));
  $('#carCancel').addEventListener('click', () => { wrap.style.display = 'none'; });
  const pick = file => {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) { $('#carErr').textContent = t('Doar PNG sau JPG.', 'PNG or JPG only.'); return; }
    photoFile = file; showPreview(URL.createObjectURL(file));
  };
  f.photo.addEventListener('change', () => pick(f.photo.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files[0]); });
  $('#photoDel').addEventListener('click', async () => {
    await api(`/api/cars/${editing}/photo`, { method: 'DELETE' });
    await viewCars(); animateTitles();
  });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const tv = f.def_t.value.trim();
    if (tv && f.def_u.value === 'km' && !f.consumption.value) { $('#carErr').textContent = t('Pentru ținta în km pune consumul mașinii (sau alege kWh).', 'For a km target, add the car’s consumption (or pick kWh).'); return; }
    const body = { name: f.name.value, year: f.year.value, consumption: f.consumption.value, self_w: f.self_w.value, archived: f.archived.checked,
      def_km: tv && f.def_u.value === 'km' ? tv : null, def_kwh: tv && f.def_u.value === 'kwh' ? tv : null,
      def_start: f.def_start.value || null, def_current: f.def_current.value || null };
    const btn = $('#carSubmit');
    btn.disabled = true;
    try {
      let id = editing;
      if (!id) id = (await api('/api/cars', { method: 'POST', body })).id;
      await api(`/api/cars/${id}`, { method: 'PATCH', body });  // și obiceiurile
      if (photoFile) {
        const blob = await shrinkImage(photoFile);
        await ensureAuth();
        const r = await fetch(`/api/cars/${id}/photo`, { method: 'POST', body: blob, headers: { 'content-type': blob.type, 'x-lang': LANG } });
        if (!r.ok) throw new Error((await r.json()).error);
      }
      await viewCars(); animateTitles();
    } catch (err) { $('#carErr').textContent = err.message; btn.disabled = false; }
  });
}

// ——— Statistici ———
const MILESTONES = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000];
const CAR_COLORS = ['#1fa463', '#0b6b3d', '#7fe0ad', 'var(--ink2)', '#c8efd9', '#8a8a8a'];  // verzi, ca restul graficelor
const cap = t => t[0].toUpperCase() + t.slice(1);

async function viewStats() {
  await loadCommon();
  const all = st.sessions.filter(s => s.kwh > 0);
  const sum = (arr, f) => arr.reduce((a, s) => a + (f(s) ?? 0), 0);
  const savedOf = s => s.fuel_cost != null && s.cost != null ? s.fuel_cost - s.cost : 0;
  const litersOf = s => s.km != null ? s.km / 100 * (s.fuel_l100 ?? st.settings.fuel_l100) : 0;
  const T = { kwh: sum(all, s => s.kwh), cost: sum(all, s => s.cost), km: sum(all, s => s.km), saved: sum(all, savedOf), liters: sum(all, litersOf) };
  const first = all.at(-1)?.started_at;

  // repere
  const next = MILESTONES.find(m => m > T.kwh) ?? T.kwh;
  const prevM = [...MILESTONES].reverse().find(m => m <= T.kwh) ?? 0;
  // recorduri
  const by = (f) => all.reduce((b, s) => (f(s) ?? -1) > (b ? f(b) ?? -1 : -1) ? s : b, null);
  const rKwh = by(s => s.kwh), rPow = by(s => s.max_power), rLong = by(s => s.charge_seconds);
  const months = new Map();
  for (const s of all) { const d = new Date(s.started_at); const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; months.set(k, (months.get(k) ?? 0) + s.kwh); }
  const rMonth = [...months].sort((a, b) => b[1] - a[1])[0];
  const monthName = k => { const [y, m] = k.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };

  main.innerHTML = `<div class="view">
    <div class="bar"><div class="crumb"><b>${t('Statistici', 'Statistics')}</b>${first ? ` · ${t('de la', 'since')} ${fullDate(first)}` : ''}</div></div>
    <h1 class="tt">${t('Statistici', 'Statistics')}</h1>
    <p class="sub">${t('Tot ce s-a încărcat la stație, pe zile, luni, mașini și ore.', 'Everything charged at the station, by day, month, car and hour.')}</p>
    ${!all.length ? `<h3>${t('Încă nimic', 'Nothing yet')}</h3><div class="empty">${t('Statisticile apar după prima sesiune.', 'Statistics appear after the first session.')}</div>` : `
    <div class="hero-eq">
      <div><small>${t('Km electrici, estimați', 'Electric km, estimated')}</small><b>${N0.format(T.km)}<em>km</em></b><span>${trip(T.km) ? `≈ ${trip(T.km)}` : ''}</span></div>
      <div><small>${t('Economisit față de benzină', 'Saved vs petrol')}</small><b>${N0.format(T.saved)}<em>${CUR()}</em></b><span>${perk(T.saved)}</span></div>
      <div><small>${t('CO₂ evitat la eșapament', 'CO₂ avoided at the tailpipe')} ${co2Btn(T.liters, T.km)}</small><b>${N0.format(T.liters * CO2_L)}<em>kg</em></b><span>${N0.format(T.liters)} ${t('L de benzină nearși', 'L of petrol not burned')}</span></div>
    </div>
    <div class="kpi k4">
      <div><small>${t('Energie', 'Energy')}</small><b>${kwh(T.kwh)} kWh</b><span>${nSes(all.length)}</span></div>
      <div><small>${t('Cost', 'Cost')}</small><b>${lei(T.cost)} ${CUR()}</b><span>${T.kwh ? `${N2.format(T.cost / T.kwh)} ${CUR()}/kWh ${t('în medie', 'on average')}` : ''}</span></div>
      <div><small>${t('Cost pe 100 km', 'Cost per 100 km')}</small><b>${T.km ? `${lei(T.cost / T.km * 100)} ${CUR()}` : '—'}</b><span>${t('pe benzină', 'on petrol')}: ${T.km ? `${lei((T.cost + T.saved) / T.km * 100)} ${CUR()}` : '—'}</span></div>
      <div><small>${t('Medie pe sesiune', 'Average per session')}</small><b>${kwh(T.kwh / all.length)} kWh</b><span>${lei(T.cost / all.length)} ${CUR()}</span></div>
    </div>

    <h3>${t('Repere', 'Milestones')}</h3>
    <div class="miles">
      <div class="mi-bar"><i style="width:${Math.min(100, ((T.kwh - prevM) / Math.max(1, next - prevM)) * 100).toFixed(1)}%"></i></div>
      <div class="mi-txt"><b>${kwh(T.kwh)} kWh</b> ${t('încărcați', 'charged')}${next > T.kwh ? ` · ${t('încă', 'another')} <b>${kwh(next - T.kwh)} kWh</b> ${t('până la', 'to reach')} ${N0.format(next)} kWh` : ''}</div>
      <div class="mi-badges">${MILESTONES.filter(m => m <= Math.max(next, 100)).map(m => `<span class="${m <= T.kwh ? 'on' : ''}">${N0.format(m)}</span>`).join('')}</div>
    </div>

    ${all.length >= 3 ? `<h3>${t('Recorduri', 'Records')}</h3>
    <div class="recs">
      ${rKwh ? `<a href="#/sesiuni/${rKwh.id}"><small>${t('Cea mai mare încărcare', 'Biggest charge')}</small><b>${kwh(rKwh.kwh)}<em>kWh</em></b><span>${dayLabel(rKwh.started_at)}${rKwh.car_name ? ` · ${esc(rKwh.car_name)}` : ''}</span></a>` : ''}
      ${rPow ? `<a href="#/sesiuni/${rPow.id}"><small>${t('Puterea maximă', 'Peak power')}</small><b>${kw(rPow.max_power)}<em>kW</em></b><span>${dayLabel(rPow.started_at)}${rPow.car_name ? ` · ${esc(rPow.car_name)}` : ''}</span></a>` : ''}
      ${rLong?.charge_seconds ? `<a href="#/sesiuni/${rLong.id}"><small>${t('Cea mai lungă încărcare', 'Longest charge')}</small><b>${dur(rLong.charge_seconds * 1000)}</b><span>${dayLabel(rLong.started_at)}${rLong.car_name ? ` · ${esc(rLong.car_name)}` : ''}</span></a>` : ''}
      ${rMonth ? `<div><small>${t('Luna cu cea mai multă energie', 'Month with the most energy')}</small><b>${kwh(rMonth[1])}<em>kWh</em></b><span>${monthName(rMonth[0])}</span></div>` : ''}
    </div>` : ''}

    <h3>${t('Zilele de încărcare', 'Charging days')}</h3>
    <div class="heat" id="heat"></div>

    <h3>${t('Pe luni și mașini', 'By month and car')}</h3>
    <div class="mbars" id="mbars"></div>

    <h3>${t('La ce oră se conectează mașinile', 'When cars plug in')}</h3>
    <div class="hours" id="hours"></div>
    `}
    <h3>${t('Evidența lunară pe mașini', 'Monthly record by car')}</h3>
    <div id="decont"></div>
  </div>`;
  if (all.length) { drawHeat(all); drawMonthBars(all); drawHours(all); }
  drawDecont(all);
}

// Din statistici la sesiuni: o singură sesiune → direct la ea; mai multe → lista, filtrată pe mașină dacă e una
function goSessions(list) {
  if (!list.length) return;
  if (list.length === 1) { location.hash = `#/sesiuni/${list[0].id}`; return; }
  const cars = [...new Set(list.map(x => x.car_id ?? 0))];
  st.carFilter = cars.length === 1 ? (cars[0] || 'none') : null;
  st.year = new Date(Math.max(...list.map(x => x.started_at))).getFullYear();
  location.hash = '#/sesiuni';
}

function drawHeat(all) {
  const day = new Map();
  for (const s of all) { const k = new Date(s.started_at).toDateString(); day.set(k, (day.get(k) ?? 0) + s.kwh); }
  const max = Math.max(...day.values());
  const end = new Date(); end.setHours(0, 0, 0, 0);
  const width = Math.max(280, $('#heat').clientWidth || 700), G = 3;
  // un an întreg dacă încape cu pătrățele de cel puțin 9 px; altfel ultimele săptămâni care încap
  const weeks = Math.min(53, Math.floor((width - 28) / (9 + G)));
  const C = Math.max(9, Math.min(18, Math.floor((width - 28) / weeks) - G));
  const start = new Date(end); start.setDate(start.getDate() - (weeks * 7 - 1));
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));  // de luni
  const cols = Math.ceil(((end - start) / 864e5 + 1) / 7);
  const W = cols * (C + G) + 28, H = 7 * (C + G) + 22;
  let cells = '', labels = '', lastM = -1;
  for (let i = 0, d = new Date(start); d <= end; i++, d.setDate(d.getDate() + 1)) {
    const col = Math.floor(i / 7), row = i % 7;
    const v = day.get(d.toDateString()) ?? 0;
    const lv = v ? Math.min(4, Math.ceil((v / max) * 4)) : 0;
    const x = 28 + col * (C + G), y = 18 + row * (C + G);
    cells += `<rect x="${x}" y="${y}" width="${C}" height="${C}" class="l${lv}${v ? ' go' : ''}"${v ? ` data-day="${d.toDateString()}"` : ''}><title>${dayLabel(d)}: ${v ? `${kwh(v)} kWh · ${t('vezi sesiunile', 'view sessions')}` : t('nimic', 'nothing')}</title></rect>`;
    if (row === 0 && d.getMonth() !== lastM) { lastM = d.getMonth(); if (col === 0 && d.getDate() > 7) continue; labels += `<text x="${x}" y="10">${MONTHS[lastM].slice(0, 3)}</text>`; }
  }
  const days = [DAYS[1], '', DAYS[3], '', DAYS[5], '', ''].map((t, i) => t ? `<text x="0" y="${18 + i * (C + G) + C * 0.75}">${t}</text>` : '').join('');
  $('#heat').innerHTML = `<div class="heat-sc"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${labels}${days}${cells}</svg></div>
    <div class="heat-lg">${t('mai puțin', 'less')} <i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i> ${t('mai mult', 'more')} · ${plural(day.size, t('zi', 'day'), t('zile', 'days'))} ${t('cu încărcare', 'with charging')}</div>`;
  const sc = $('#heat .heat-sc'); sc.scrollLeft = sc.scrollWidth;
  sc.addEventListener('click', e => { const k = e.target.closest('rect.go')?.dataset.day; if (k) goSessions(all.filter(x => new Date(x.started_at).toDateString() === k)); });
}

function drawMonthBars(all) {
  const now = new Date();
  const keys = [];
  const first = all.length ? new Date(Math.min(...all.map(s => s.started_at))) : now;
  const span = (now.getFullYear() - first.getFullYear()) * 12 + now.getMonth() - first.getMonth() + 1;
  const n = Math.max(4, Math.min(12, span));
  for (let i = n - 1; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); keys.push(`${d.getFullYear()}-${d.getMonth()}`); }
  const carIds = [...new Set(all.map(s => s.car_id ?? 0))];
  const color = id => id ? CAR_COLORS[st.cars.findIndex(c => c.id === id) % CAR_COLORS.length] : 'url(#hatch)';
  const data = keys.map(k => { const o = { k, by: new Map(), t: 0, lei: 0 }; return o; });
  for (const s of all) {
    const d = new Date(s.started_at); const o = data.find(x => x.k === `${d.getFullYear()}-${d.getMonth()}`);
    if (!o) continue;
    o.by.set(s.car_id ?? 0, (o.by.get(s.car_id ?? 0) ?? 0) + s.kwh); o.t += s.kwh; o.lei += s.cost ?? 0;
  }
  const max = Math.max(1, ...data.map(o => o.t));
  const W = Math.max(300, $('#mbars').clientWidth || 720), H = W < 500 ? 180 : 220, L = 0, B = 26, bw = W / n;
  const y = v => (H - B - 16) * (v / max);
  let bars = '';
  data.forEach((o, i) => {
    let acc = 0;
    const w = Math.min(bw * 0.64, 72), x = L + i * bw + (bw - w) / 2;
    for (const id of carIds) {
      const v = o.by.get(id) ?? 0; if (!v) continue;
      const h = y(v); bars += `<rect class="go" data-car="${id}" data-k="${o.k}" x="${x.toFixed(1)}" y="${(H - B - acc - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" style="fill:${color(id)}"><title>${esc(id ? st.cars.find(c => c.id === id)?.name : t('fără mașină', 'no car'))}: ${kwh(v)} kWh · ${t('vezi sesiunile', 'view sessions')}</title></rect>`;
      acc += h;
    }
    const [yy, mm] = o.k.split('-').map(Number);
    if (o.t) bars += `<text class="v" x="${(x + w / 2).toFixed(1)}" y="${(H - B - acc - 6).toFixed(1)}">${N0.format(o.t)}</text>`;
    bars += `<text class="m" x="${(x + w / 2).toFixed(1)}" y="${H - 8}">${MONTHS[mm].slice(0, 3)}${mm === 0 ? ` ${String(yy).slice(2)}` : ''}</text>`;
  });
  const legend = carIds.map(id => `<span><i style="background:${id ? color(id) : 'repeating-linear-gradient(45deg,var(--dim) 0 2px,var(--soft) 2px 4px)'}"></i>${esc(id ? st.cars.find(c => c.id === id)?.name ?? '?' : t('fără mașină', 'no car'))}</span>`).join('');
  $('#mbars').innerHTML = `<div class="lg">${legend}<span class="mute">${t('kWh pe lună', 'kWh per month')}</span></div>
    <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs><pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" style="fill:var(--soft)"/><rect width="2" height="4" style="fill:var(--dim)"/></pattern></defs>
    <line x1="0" x2="${W}" y1="${H - B}" y2="${H - B}" class="base"/>${bars}</svg>`;
  $('#mbars svg').addEventListener('click', e => {
    const r = e.target.closest('rect.go'); if (!r) return;
    const id = Number(r.dataset.car);
    goSessions(all.filter(x => { const d = new Date(x.started_at); return `${d.getFullYear()}-${d.getMonth()}` === r.dataset.k && (x.car_id ?? 0) === id; }));
  });
}

function drawHours(all) {
  const h = new Array(24).fill(0);
  for (const s of all) h[new Date(s.started_at).getHours()]++;
  const max = Math.max(1, ...h);
  const top = h.indexOf(max);
  $('#hours').innerHTML = `<div class="hb">${h.map((v, i) => `<div title="${pad(i)}:00 · ${nSes(v)}"><i style="height:${(v / max) * 100}%" class="${i === top ? 'top' : ''}"></i><span>${i % 3 === 0 ? pad(i) : ''}</span></div>`).join('')}</div>
    <p class="sub" style="font-size:13.5px">${t('Cel mai des între', 'Most often between')} <b>${pad(top)}:00 ${t('și', 'and')} ${pad((top + 1) % 24)}:00</b> · ${max} ${max === 1 ? t('sesiune', 'session') : t('sesiuni', 'sessions')}</p>`;
}

function drawDecont(all) {
  const el = $('#decont');
  const keys = [...new Set(all.map(s => { const d = new Date(s.started_at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }))];
  if (!keys.length) { el.innerHTML = `<div class="empty">${t('Nicio sesiune încă.', 'No sessions yet.')}</div>`; return; }
  const sel = el.dataset.m && keys.includes(el.dataset.m) ? el.dataset.m : keys[0];
  const [y, m] = sel.split('-').map(Number);
  const from = new Date(y, m - 1, 1).getTime(), to = new Date(y, m, 1).getTime();
  const list = all.filter(s => s.started_at >= from && s.started_at < to);
  const cars = new Map();
  for (const s of list) {
    const k = s.car_id ?? 0;
    const o = cars.get(k) ?? { k, name: s.car_name ?? t('fără mașină', 'no car'), n: 0, kwh: 0, cost: 0, km: 0, saved: 0 };
    o.n++; o.kwh += s.kwh; o.cost += s.cost ?? 0; o.km += s.km ?? 0; o.saved += s.fuel_cost != null && s.cost != null ? s.fuel_cost - s.cost : 0;
    cars.set(k, o);
  }
  const rows = [...cars.values()].sort((a, b) => b.kwh - a.kwh);
  const tot = k => rows.reduce((a, r) => a + r[k], 0);
  const iso = t => dateInput(t);
  el.innerHTML = `<div class="dec-h"><select id="decM">${keys.map(k => `<option value="${k}" ${k === sel ? 'selected' : ''}>${cap(MONTHS[Number(k.slice(5)) - 1])} ${k.slice(0, 4)}</option>`).join('')}</select>
      <a class="btn sm" href="/api/export.csv?from=${iso(from)}&to=${iso(to)}&name=sesiuni-${sel}" download>${t('Descarcă CSV', 'Download CSV')}, ${MONTHS[m - 1]}</a>
      <a class="lnk" href="/api/export.csv?name=sesiuni-toate" download>${t('toate sesiunile', 'all sessions')}</a></div>
    <table class="ftbl"><thead><tr><th>${t('Mașina', 'Car')}</th><th>${t('Sesiuni', 'Sessions')}</th><th>kWh</th><th>${CUR()}</th><th class="opt">Km</th><th class="opt">${t('Economisit', 'Saved')}</th></tr></thead><tbody>
      ${rows.map(r => { const c = st.cars.find(x => x.id === r.k); return `<tr class="go" data-car="${r.k}"><td><span class="carcell">${r.k ? `<img src="${photoUrl(c?.photo) ?? 'img/car-toy-side.png'}" alt="">` : ''}<a class="lnk" href="#/sesiuni">${esc(r.name)}</a></span></td><td>${r.n}</td><td>${kwh(r.kwh)}</td><td>${lei(r.cost)}</td><td class="opt">${r.km ? N0.format(r.km) : '—'}</td><td class="opt">${r.saved ? lei(r.saved) : '—'}</td></tr>`; }).join('')}
    </tbody><tfoot><tr><td>${t('Total', 'Total')}</td><td>${tot('n')}</td><td>${kwh(tot('kwh'))}</td><td>${lei(tot('cost'))}</td><td class="opt">${tot('km') ? N0.format(tot('km')) : '—'}</td><td class="opt">${tot('saved') ? lei(tot('saved')) : '—'}</td></tr></tfoot></table>
    <p class="sub" style="font-size:13px">${t('CSV-ul se deschide direct în Excel sau Numbers, cu virgulă zecimală.', 'The CSV opens directly in Excel or Numbers, with a decimal comma.')}</p>`;
  $('#decM').addEventListener('change', e => { el.dataset.m = e.target.value; drawDecont(all); });
  el.querySelector('tbody').addEventListener('click', e => {
    const tr = e.target.closest('tr.go'); if (!tr) return;
    e.preventDefault();
    goSessions(list.filter(x => (x.car_id ?? 0) === Number(tr.dataset.car)));
  });
}

// ——— Tarif ———
// Setări → Comparații: lista editabilă
function drawPerks(list = perks()) {
  const el = $('#perks');
  const row = p => `<tr><td class="l"><input name="n" value="${esc(p.name)}" maxlength="60" placeholder="${t('ex. un air fryer Xiaomi', 'e.g. a Xiaomi air fryer')}"></td>
    <td class="l"><span class="hf"><input name="p" inputmode="decimal" value="${p.price ?? ''}" class="pr"><em>${CUR()}</em></span></td>
    <td class="l"><select name="k"><option value="item" ${p.kind !== 'sub' ? 'selected' : ''}>${t('lucru', 'item')}</option><option value="sub" ${p.kind === 'sub' ? 'selected' : ''}>${t('abonament pe lună', 'monthly subscription')}</option></select></td>
    <td><button class="lnk" data-pdel>${t('scoate', 'remove')}</button></td></tr>`;
  el.innerHTML = `<table class="ftbl habits perks"><thead><tr><th class="l">${t('Ce', 'What')}</th><th class="l">${t('Preț', 'Price')}</th><th class="l">${t('Tip', 'Type')}</th><th></th></tr></thead>
    <tbody>${list.map(row).join('')}</tbody></table>
    <div class="perk-acts"><button class="btn" id="pAdd">+ ${t('Adaugă', 'Add')}</button><button class="btn fill" id="pSave">${t('Salvează', 'Save')}</button>
    ${st.settings.perks ? `<button class="lnk" id="pReset">${t('revino la lista inițială', 'back to the default list')}</button>` : ''}<span class="hmsg" id="pMsg"></span></div>`;
  const read = () => [...el.querySelectorAll('tbody tr')].map(tr => ({
    name: tr.querySelector('[name=n]').value.trim(), price: tr.querySelector('[name=p]').value.trim(), kind: tr.querySelector('[name=k]').value,
  })).filter(p => p.name || p.price);
  el.querySelectorAll('[data-pdel]').forEach(b => b.addEventListener('click', () => b.closest('tr').remove()));
  $('#pAdd').addEventListener('click', () => { drawPerks([...read(), { name: '', price: '', kind: 'item' }]); el.querySelector('tbody tr:last-child input').focus(); });
  $('#pSave').addEventListener('click', async () => {
    const m = $('#pMsg');
    try { st.settings = await api('/api/settings', { method: 'PATCH', body: { perks: read() } }); drawPerks(); $('#pMsg').textContent = t('salvat', 'saved'); $('#pMsg').className = 'hmsg ok'; }
    catch (e) { m.textContent = e.message; m.className = 'hmsg err'; }
  });
  $('#pReset')?.addEventListener('click', async () => {
    st.settings = await api('/api/settings', { method: 'PATCH', body: { perks: null } }); drawPerks();
  });
}

// Setări → Jurnal de erori: ultimele erori de pe server (stația, notificările, cererile)
async function drawErrors() {
  const el = $('#errlog');
  if (!el) return;
  try {
    const { file, errors } = await api('/api/errors');
    const src = { 'stație': t('stație', 'station'), 'notificări': t('notificări', 'notifications'), 'automatizări': t('automatizări', 'automations'), 'cerere': t('cerere', 'request'), 'cădere': t('cădere', 'crash'), 'server': 'server' };
    el.innerHTML = `<p class="sub">${t('Ultimele erori de la repornirea serviciului. Toate rămân și în fișierul', 'Recent errors since the service restarted. All of them are also kept in the file')} <code>${esc(file)}</code>.</p>
      ${errors.length ? `<table class="ftbl errt"><tbody>${errors.slice(0, 30).map(e => `<tr><td class="l"><b>${esc(src[e.source] ?? e.source)}</b><small>${dayLabel(e.ts)}, ${hm(e.ts)}</small></td><td class="l msg">${esc(e.msg)}</td></tr>`).join('')}</tbody></table>`
        : `<p class="mute">${t('Nicio eroare de la ultima repornire.', 'No errors since the last restart.')}</p>`}`;
  } catch (e) { el.innerHTML = `<p class="mute">${esc(e.message)}</p>`; }
}

function habitsTable() {
  const cars = st.cars.filter(c => !c.archived && !c.guest);
  if (!cars.length) return `<p class="mute">${t('Adaugă întâi mașinile, în', 'Add your cars first, in')} <a class="lnk" href="#/masini">${t('Mașini', 'Cars')}</a>.</p>`;
  return `<table class="ftbl habits"><thead><tr><th class="l">${t('Mașina', 'Car')}</th><th class="l">${t('Oprește singură la', 'Stop automatically at')}</th><th class="l">${t('Pornește la', 'Start at')}</th><th class="l">${t('Curent', 'Current')}</th><th></th></tr></thead><tbody>
    ${cars.map(c => `<tr data-hcar="${c.id}">
      <td class="l"><b>${esc(c.name)}</b>${c.consumption ? `<small>${N1.format(c.consumption)} kWh/100 km</small>` : `<small>${t('fără consum: ținta doar în kWh', 'no consumption: target in kWh only')}</small>`}</td>
      <td class="l"><span class="hf"><input name="t" inputmode="decimal" placeholder="—" value="${c.def_km ?? (c.def_kwh != null ? N1.format(c.def_kwh) : '')}">
        <select name="u">${c.consumption ? `<option value="km" ${c.def_km || !c.def_kwh ? 'selected' : ''}>km</option>` : ''}<option value="kwh" ${c.def_kwh ? 'selected' : ''}>kWh</option></select></span></td>
      <td class="l"><input name="st" type="time" step="900" value="${c.def_start ?? ''}"></td>
      <td class="l"><span class="hf"><input name="a" inputmode="numeric" placeholder="—" value="${c.def_current ?? ''}" class="a"><em>A</em></span></td>
      <td><button class="btn sm" data-hsave>${t('Salvează', 'Save')}</button><small class="hmsg"></small></td>
    </tr>`).join('')}</tbody></table>`;
}
function bindHabits() {
  main.querySelectorAll('[data-hcar]').forEach(row => row.querySelector('[data-hsave]').addEventListener('click', async () => {
    const c = st.cars.find(x => x.id === Number(row.dataset.hcar));
    const v = n => row.querySelector(`[name="${n}"]`).value.trim();
    const tv = v('t'), u = v('u'), m = row.querySelector('.hmsg');
    try {
      await api(`/api/cars/${c.id}`, { method: 'PATCH', body: { name: c.name, year: c.year, consumption: c.consumption, archived: !!c.archived,
        def_km: tv && u === 'km' ? tv : null, def_kwh: tv && u === 'kwh' ? tv : null, def_start: v('st') || null, def_current: v('a') || null } });
      st.cars = await api('/api/cars');
      m.textContent = t('salvat', 'saved'); m.className = 'hmsg ok';
    } catch (e) { m.textContent = e.message; m.className = 'hmsg err'; }
  }));
}

async function viewTariffs() {
  const [tariffs] = await Promise.all([api('/api/tariffs'), loadCommon()]);
  const now = Date.now();
  const section = (kind, o) => {
    const list = tariffs.filter(tf => tf.kind === kind);
    const active = list.find(tf => tf.valid_from <= now);
    return `
      <h3>${o.title}</h3>
      <div class="hero-price">${active ? N2.format(active.price) : '—'}<em>${o.unit}${active ? `, ${t('din', 'from')} ${fullDate(active.valid_from)}` : `, ${t('nesetat', 'not set')}`}</em></div>
      ${list.length ? `<table class="ftbl" style="margin-top:22px"><thead><tr><th>${t('Valabil de la', 'Valid from')}</th><th class="l">${t('Notă', 'Note')}</th><th>${o.unit}</th><th></th></tr></thead><tbody>
        ${list.map(tf => `<tr><td><b>${fullDate(tf.valid_from)}</b>${tf.valid_from > now ? `<small>${t('în viitor', 'upcoming')}</small>` : tf === active ? `<small>${t('în vigoare', 'current')}</small>` : ''}</td>
          <td class="l">${esc(tf.note || '')}</td><td>${N2.format(tf.price)}</td>
          <td><button class="lnk" data-del="${tf.id}">${t('șterge', 'delete')}</button></td></tr>`).join('')}
      </tbody></table>` : ''}
      <form class="form" data-kind="${kind}">
        <label>${o.unit}<input name="price" required inputmode="decimal" placeholder="${o.ph}"></label>
        <label>${t('Valabil de la', 'Valid from')}<input name="valid_from" type="date" required value="${dateInput(list.length ? now : (st.sessions.at(-1)?.started_at ?? now))}"></label>
        <label>${t('Notă', 'Note')}<input name="note" maxlength="200" placeholder="${o.notePh}"></label>
        <button class="btn fill" type="submit">${active ? t('Preț nou', 'New price') : t('Salvează', 'Save')}</button>
        <div class="err"></div>
      </form>`;
  };
  main.innerHTML = `<div class="view">
    <div class="bar"><div class="crumb"><b>${t('Setări', 'Settings')}</b> · ${t('aplicația, tarife, notificări', 'app, rates, notifications')}</div></div>
    <h1 class="tt">${t('Setări', 'Settings')}</h1>
    <h2 class="sec">${t('Aplicația', 'App')}</h2>
    <h3>${t('Numele și logoul', 'Name and logo')}</h3>
    <form class="form" id="appForm">
      <label>${t('Numele', 'Name')}<input name="app_name" maxlength="40" value="${esc(st.settings.app_name)}" style="min-width:200px;width:240px"></label>
      <button class="btn fill" type="submit">${t('Salvează', 'Save')}</button>
      <span class="saved" id="appSaved"></span>
    </form>
    <h3>${t('Acces', 'Access')}</h3>
    <label class="tgl"><input type="checkbox" id="privateApp" ${st.settings.private ? 'checked' : ''} ${st.me.protected ? '' : 'disabled'}><span><b>${t('Privată: fără parolă nu se vede nimic', 'Private: nothing is visible without the password')}</b>
      <small>${st.me.protected ? t('Bifată, oricine deschide aplicația vede doar ecranul de intrare. Nebifată, oricine din rețea vede încărcările, dar numai cu parola poate schimba ceva.', 'Checked, anyone who opens the app only sees the sign-in screen. Unchecked, anyone on the network can see the charging, but only with the password can they change anything.')
        : t('Pune întâi o parolă, pe calculatorul unde rulează aplicația: node set-password.mjs', 'Set a password first, on the computer running the app: node set-password.mjs')}</small></span></label>
    <h3>${t('Ecran simplu', 'Simple screen')}</h3>
    <form id="simpleForm">
      <label class="tgl"><input type="checkbox" name="on" ${localStorage.getItem('simple') === '1' ? 'checked' : ''}><span><b>${t('Arată doar esențialul pe „Acum”', 'Show only the essentials on “Now”')}</b>
        <small>${t('Starea, kilometrii, costul și un buton mare. Pentru cine vrea doar să vadă dacă încarcă și s-o oprească. Doar pe acest dispozitiv; ceilalți văd ecranul obișnuit.', 'The status, the kilometres, the cost and one big button. For someone who only wants to see whether it is charging and to stop it. On this device only; everyone else sees the regular screen.')}</small></span></label>
      <div class="simplemore" id="simpleMore">
        <div class="form">
          <label>${t('Mașina acestui dispozitiv', 'This device’s car')}<select name="car"><option value="">${t('nicio mașină', 'no car')}</option>${st.cars.filter(c => !c.archived && !c.guest).map(c => `<option value="${c.id}" ${String(c.id) === localStorage.getItem('simpleCar') ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
          <span class="saved" id="simpleSaved"></span>
        </div>
        <p class="mute curnote">${t('Dacă stația nu recunoaște singură mașina, ecranul simplu o propune pe aceasta.', 'If the station does not recognise the car by itself, the simple screen suggests this one.')}</p>
      </div>
      <div class="simplelink">
        <small>${t('Pe alt telefon îl pornești deschizând linkul', 'On another phone, turn it on by opening this link')}</small>
        <div><code id="simpleUrl"></code><button class="btn sm" type="button" id="simpleCopy">${t('Copiază', 'Copy')}</button></div>
      </div>
    </form>
    <h3>${t('Valuta', 'Currency')}</h3>
    <form class="form" id="curForm">
      <label>${t('Valuta', 'Currency')}<select name="currency">${CURRENCIES.map(c => `<option ${c === CUR() ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <span class="saved" id="curSaved"></span>
    </form>
    <p class="mute curnote">${t('Doar afișarea: tarifele și prețul benzinei le scrii direct în valuta aleasă. Sesiunile vechi nu se convertesc.', 'Display only: enter rates and the petrol price directly in the chosen currency. Past sessions are not converted.')}</p>
    <div class="brandset">
      <div class="lg"><img src="${st.settings.logo ? `/photos/${st.settings.logo}` : 'img/logo.svg'}" alt="" id="logoPrev"></div>
      <div class="acts">
        <label class="btn sm">${t('Alege alt logo (PNG sau JPG)', 'Choose another logo (PNG or JPG)')}<input type="file" accept="image/png,image/jpeg" id="logoFile"></label>
        ${st.settings.logo ? `<button class="lnk" id="logoReset">${t('revino la simbolul RT', 'back to the RT symbol')}</button>` : `<small class="mute">${t('Acum: simbolul RT Design Studio', 'Now: the RT Design Studio symbol')}</small>`}
        <div class="err" id="logoErr"></div>
      </div>
    </div>
    <h2 class="sec" id="automatizari">${t('Automatizări', 'Automations')}</h2>
    <div class="setgrp">
      <div class="sg-h"><h3>${t('Încărcarea de acum', 'Current charge')}</h3><small>${t('Oprește singură la o țintă sau pornește la o oră. Merge doar cât e o mașină conectată.', 'Stop automatically at a target or start at a set time. Works only while a car is plugged in.')}</small></div>
      <p class="mute" id="setPlanEmpty" hidden>${t('Nicio mașină conectată acum.', 'No car plugged in right now.')}</p>
      <div id="nPlan"></div>
    </div>
    <div class="setgrp">
      <div class="sg-h"><h3>${t('La conectare', 'On connect')}</h3></div>
      <label class="tgl"><input type="checkbox" id="autoStart" ${st.settings.auto_start ? 'checked' : ''}><span><b>${t('Pornește încărcarea la fiecare mașină nouă', 'Start charging for every new car')}</b>
        <small>${t('Dacă stația a rămas oprită de la mașina dinainte (oprită la țintă, programată sau din buton), o pornim când se conectează următoarea. Doar în mod manual.', 'If the station was left stopped after the previous car (stopped at target, scheduled or by the button), we start it when the next one plugs in. Manual mode only.')}</small></span></label>
    </div>
    <div class="setgrp">
      <div class="sg-h"><h3>${t('Obiceiurile mașinilor', 'Car habits')}</h3><small>${t('Se pun singure când alegi mașina la o încărcare. Ora de pornire contează doar dacă vine în următoarele 12 ore.', 'Applied automatically when you pick the car for a charge. The start time only counts if it falls within the next 12 hours.')}</small></div>
      ${habitsTable()}
    </div>
    <div class="setgrp">
      <div class="sg-h"><h3>${t('Notificări pe telefon', 'Phone notifications')}</h3><small>${t('Când e gata, când s-a oprit la țintă, când se conectează o mașină, când stația nu răspunde.', 'When it is done, when it stops at the target, when a car plugs in, when the station does not respond.')}</small></div>
      <div class="notif" id="notif"></div>
    </div>
    <h2 class="sec">${t('Comparații', 'Comparisons')}</h2>
    <p class="sub">${t('Pe ce s-ar duce banii economisiți față de benzină: apare lângă „Economisit” și în Statistici. Aplicația alege ce se potrivește cel mai bine cu suma. Lucrurile încep cu „un”, „o” sau „niște”; abonamentele au prețul pe lună.', 'What the money saved compared to petrol could buy: shown next to “Saved” and in Statistics. The app picks what best matches the amount. Items start with “a”, “an” or “a pair of”; subscriptions are priced per month.')}</p>
    <div id="perks"></div>
    <h2 class="sec">${t('Tarife', 'Rates')}</h2>
    <p class="sub">${t('Fiecare preț e valabil de la o dată. Sesiunile se calculează cu prețurile din ziua lor, deci o scumpire nu schimbă trecutul.', 'Each price is valid from a date. Sessions use the prices of their day, so a price rise does not change the past.')}</p>
    ${section('el', { title: t('Curent electric', 'Electricity'), unit: `${CUR()}/kWh`, ph: t('ex. 0,25', 'e.g. 0.25'), notePh: t('ex. furnizorul, factura din noiembrie', 'e.g. supplier, November bill') })}
    ${section('fuel', { title: t('Benzină, pentru comparație', 'Petrol, for comparison'), unit: `${CUR()}/L`, ph: t('ex. 1,70', 'e.g. 1.70'), notePh: t('ex. benzină 95', 'e.g. petrol 95') })}
    <h3>${t('Mașina pe benzină cu care comparăm', 'The petrol car we compare with')}</h3>
    <form class="form" id="l100Form">
      <label>${t('Consum, L/100 km', 'Consumption, L/100 km')}<input name="fuel_l100" required inputmode="decimal" value="${N1.format(st.settings.fuel_l100)}" style="min-width:110px;width:140px"></label>
      <button class="btn fill" type="submit">${t('Salvează', 'Save')}</button>
      <span class="saved" id="l100Saved">${t('Pentru toate mașinile: cât ar fi costat același drum cu o mașină care consumă atât.', 'For all cars: what the same trip would have cost in a car that uses this much.')}</span>
      <div class="err"></div>
    </form>
    <h2 class="sec">${t('Jurnal de erori', 'Error log')}</h2>
    <div id="errlog"></div>
  </div>`;
  drawNotif();
  drawErrors();
  planInSettings();
  bindHabits();
  drawPerks();
  if (location.hash.includes('automatizari')) $('#automatizari').scrollIntoView();
  const af = $('#appForm');
  af.addEventListener('submit', async e => {
    e.preventDefault();
    st.settings = await api('/api/settings', { method: 'PATCH', body: { app_name: af.app_name.value } });
    applyBrand(); $('#appSaved').textContent = t('Salvat.', 'Saved.');
  });
  const sf = $('#simpleForm');
  const paintSimple = () => {
    $('#simpleMore').hidden = !sf.on.checked;
    $('#simpleUrl').textContent = `${location.origin}/?simplu=1${sf.car.value ? `&masina=${sf.car.value}` : ''}`;
  };
  const saveSimple = () => {
    localStorage.setItem('simple', sf.on.checked ? '1' : '0'); sessionStorage.removeItem('fullNow');
    if (sf.car.value) localStorage.setItem('simpleCar', sf.car.value); else localStorage.removeItem('simpleCar');
    $('#simpleSaved').textContent = t('Salvat pe acest dispozitiv.', 'Saved on this device.');
    paintSimple();
  };
  paintSimple();
  sf.on.addEventListener('change', saveSimple); sf.car.addEventListener('change', saveSimple);
  $('#simpleCopy').addEventListener('click', async e => {
    try { await navigator.clipboard.writeText($('#simpleUrl').textContent); e.target.textContent = t('Copiat', 'Copied'); } catch {}
    setTimeout(() => { e.target.textContent = t('Copiază', 'Copy'); }, 1600);
  });
  $('#curForm').currency.addEventListener('change', async e => {
    try { st.settings = await api('/api/settings', { method: 'PATCH', body: { currency: e.target.value } }); }
    catch { e.target.value = CUR(); return; }
    await loadCommon(); route();
  });
  $('#privateApp').addEventListener('change', async e => {
    try { st.settings = await api('/api/settings', { method: 'PATCH', body: { private: e.target.checked } }); }
    catch { e.target.checked = !!st.settings.private; }  // fără parolă: bifa revine
  });
  $('#autoStart').addEventListener('change', async e => {
    try { st.settings = await api('/api/settings', { method: 'PATCH', body: { auto_start: e.target.checked } }); }
    catch { e.target.checked = !!st.settings.auto_start; }  // fără parolă: bifa revine
  });
  $('#logoFile').addEventListener('change', async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const blob = await shrinkImage(file);
      await ensureAuth();
      const r = await fetch('/api/logo', { method: 'POST', body: blob, headers: { 'content-type': blob.type, 'x-lang': LANG } });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      st.settings = j; applyBrand(); viewTariffs();
    } catch (err) { $('#logoErr').textContent = err.message; }
  });
  $('#logoReset')?.addEventListener('click', async () => { st.settings = await api('/api/logo', { method: 'DELETE' }); applyBrand(); viewTariffs(); });
  const lf = $('#l100Form');
  lf.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      st.settings = await api('/api/settings', { method: 'PATCH', body: { fuel_l100: lf.fuel_l100.value } });
      lf.fuel_l100.value = N1.format(st.settings.fuel_l100);
      $('#l100Saved').textContent = t(`Salvat: ${N1.format(st.settings.fuel_l100)} L/100 km, pentru toate mașinile.`, `Saved: ${N1.format(st.settings.fuel_l100)} L/100 km, for all cars.`);
      lf.querySelector('.err').textContent = '';
      refreshLive();
    } catch (err) { lf.querySelector('.err').textContent = err.message; }
  });
  main.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm(t('Ștergi acest preț? Sesiunile din perioada lui se recalculează cu prețul anterior.', 'Delete this price? Sessions in its period will be recalculated with the previous price.'))) return;
    await api(`/api/tariffs/${b.dataset.del}`, { method: 'DELETE' });
    await viewTariffs(); animateTitles(); refreshLive();
  }));
  main.querySelectorAll('form[data-kind]').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault();
    const [y, m, d] = f.valid_from.value.split('-').map(Number);
    try {
      await api('/api/tariffs', { method: 'POST', body: {
        kind: f.dataset.kind, price: Number(f.price.value.replace(',', '.')), valid_from: new Date(y, m - 1, d).getTime(), note: f.note.value,
      } });
      await viewTariffs(); animateTitles(); refreshLive();
    } catch (err) { f.querySelector('.err').textContent = err.message; }
  }));
}

async function drawNotif() {
  const el = $('#notif');
  if (!el) return;
  await pushCheck().catch(() => {});
  const events = await api('/api/events').catch(() => []);
  const st8 = pushInfo.state;
  el.innerHTML = `<div class="nf-h">
      <div><b>${st8 === 'on' ? t('Pornite pe acest dispozitiv', 'On for this device') : st8 === 'denied' ? t('Blocate în browser', 'Blocked in the browser') : st8 === 'unsupported' ? t('Indisponibile aici', 'Not available here') : t('Oprite pe acest dispozitiv', 'Off for this device')}</b>
      <small>${st8 === 'unsupported' ? t('Merg în aplicația instalată de pe o adresă https (pe iPhone, doar după „Adaugă pe ecranul principal”); vezi README.', 'They work in the app installed from an https address (on iPhone, only after “Add to Home Screen”); see the README.')
        : t('Când mașina e încărcată, când s-a oprit la țintă, când a pornit la ora programată și când stația nu mai răspunde.', 'When the car is charged, when it stops at the target, when it starts at the scheduled time and when the station stops responding.')}</small></div>
      <div class="nf-b">${st8 === 'off' ? `<button class="btn fill sm" data-n="on">${t('Pornește', 'Turn on')}</button>` : ''}
        ${st8 === 'on' ? `<button class="btn sm" data-n="test">${t('Trimite un test', 'Send a test')}</button><button class="lnk" data-n="off">${t('oprește', 'turn off')}</button>` : ''}</div>
    </div>
    <div class="err" id="nfErr"></div>
    ${events.length ? `<table class="ftbl"><tbody>${events.slice(0, 8).map(e => `<tr><td><b>${esc((LANG === 'en' && e.title_en) || e.title)}</b><small>${esc((LANG === 'en' && e.body_en) || e.body || '')}</small></td><td>${dayLabel(e.ts)}<small>${hm(e.ts)}</small></td></tr>`).join('')}</tbody></table>` : ''}`;
  el.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', async () => {
    try {
      if (b.dataset.n === 'on') await pushEnable();
      if (b.dataset.n === 'off') await pushDisable();
      if (b.dataset.n === 'test') await api('/api/push/test', { method: 'POST' });
      drawNotif();
    } catch (e) { $('#nfErr').textContent = e.message; }
  }));
}

// ——— live ———
async function refreshLive() { st.live = await api('/api/live'); syncKw(st.live); updateNav(); }

function addLivePoint() {
  const l = st.live, r = l?.reading;
  if (!l?.online || !l.session || !r) return;
  if (r.power > 0 || st.liveSamples.at(-1)?.power > 0) {
    if (l.at > (st.liveSamples.at(-1)?.ts ?? 0)) st.liveSamples.push({ ts: l.at, power: r.power, current: r.current, status: r.status });
  }
}

// ——— meniul: cardul live și luna în curs ———
function spark(samples) {
  let pts = samples.filter(p => p.ts);
  if (pts.length < 2) return '';
  // ca graficul mare: cade vertical la sfârșit și se oprește puțin după
  pts = fillGaps(pts);
  const k = pts.findLastIndex(p => p.power > 300);
  if (k >= 0 && k < pts.length - 2) {
    const end = pts[k + 1].ts;
    pts = [...pts.slice(0, k + 2), { ts: end + Math.max(120e3, (end - pts[0].ts) * 0.04), power: 0 }];
  }
  const W = 200, H = 34, t0 = pts[0].ts, t1 = pts.at(-1).ts;
  const top = Math.max(1000, ...pts.map(p => p.power)) * 1.1;
  // puține puncte, dar fără să pierdem căderile (o pauză are doar câteva puncte la zero):
  // pe fiecare coloană de 1 px ținem cel mai jos și cel mai sus punct, în ordinea timpului
  const X = p => ((p.ts - t0) / Math.max(1, t1 - t0)) * W;
  const cols = new Map();
  for (const p of pts) {
    const c = Math.round(X(p)), m = cols.get(c);
    if (!m) cols.set(c, { lo: p, hi: p });
    else { if (p.power < m.lo.power) m.lo = p; if (p.power > m.hi.power) m.hi = p; }
  }
  const keep = [...cols.values()].flatMap(m => m.lo === m.hi ? [m.lo] : [m.lo, m.hi].sort((a, b) => a.ts - b.ts));
  const P = keep.map(p => [X(p), H - (p.power / top) * H]);
  const d = P.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  return `<svg class="spk" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs><linearGradient id="spkg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1fa463" stop-opacity=".25"/><stop offset="1" stop-color="#1fa463" stop-opacity="0"/></linearGradient></defs>
    <path d="${d}L${W},${H}L0,${H}Z" fill="url(#spkg)"/><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.2" vector-effect="non-scaling-stroke"/></svg>`;
}

function renderSide() {
  const l = st.live, card = $('#liveCard'), month = $('#monthCard');
  if (!card || !l) return;
  const r = l.reading, s = l.session;
  if (!l.online) {
    card.innerHTML = `<div class="lv-full"><small><span class="dot off"></span><span class="red">${t('Stația nu răspunde', 'Station not responding')}</span></small></div>
      <div class="lv-mini"><span class="dot off"></span></div>`;
  } else {
    const img = s?.car_id ? (photoUrl(s.car_photo) ?? 'img/car-toy-side.png') : null;
    card.innerHTML = `<div class="lv-full">
        <small><span class="dot ${r.power > 0 ? 'pulse' : ''}"></span>${esc(statusLabel(l))}</small>
        ${r.power > 50 ? `<b>${kw(r.power)}<em>kW</em></b>` : s ? `<b>${kwh(s.kwh)}<em>kWh</em></b>` : ''}
        ${s ? `<div class="lv-car">${img ? `<img src="${img}" alt="">` : ''}<span>${s.car_id ? esc(s.car_name) : `<span class="red">${t('fără mașină', 'no car')}</span>`}</span><span class="lv-k">${r.power > 50 || s.cost == null ? `${kwh(s.kwh)} kWh` : `${lei(s.cost)} ${CUR()}`}</span></div>${spark(st.liveSamples)}`
          : `<div class="lv-car"><span class="mute">${t('Nicio mașină conectată', 'No car plugged in')}</span></div>`}
      </div>
      <div class="lv-mini"><span class="dot ${r.power > 0 ? 'pulse' : ''}"></span>${r.power > 50 ? `<b>${N1.format(r.power / 1000)}</b><em>kW</em>` : s ? `<b>${N1.format(s.kwh)}</b><em>kWh</em>` : ''}</div>`;
  }
  // luna în curs: sesiunile din listă, cu sesiunea live la zi
  const now = new Date();
  const inMonth = st.sessions.filter(x => { const d = new Date(x.started_at); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); })
    .map(x => (s && x.id === s.id ? { ...x, ...s } : x));
  const sum = k => inMonth.reduce((a, x) => a + (x[k] ?? 0), 0);
  const saved = inMonth.reduce((a, x) => a + (x.fuel_cost != null && x.cost != null ? x.fuel_cost - x.cost : 0), 0);
  month.innerHTML = `<h6>${MONTHS[now.getMonth()][0].toUpperCase() + MONTHS[now.getMonth()].slice(1)}</h6>
    <div><span>${t('Energie', 'Energy')}</span><b>${kwh(sum('kwh'))} kWh</b></div>
    <div><span>${t('Cost', 'Cost')}</span><b>${lei(sum('cost'))} ${CUR()}</b></div>
    <div><span>${t('Economisit', 'Saved')}</span><b>${saved ? `${lei(saved)} ${CUR()}` : '—'}</b></div>
    <div><span>${t('Sesiuni', 'Sessions')}</span><b>${inMonth.length}</b></div>`;
}

// animația de conectare: fulgerul se desenează, un inel verde, o vibrație scurtă
function plugFx(text) {
  if (document.hidden) return;
  navigator.vibrate?.([30, 60, 30]);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.createElement('div');
  el.className = 'plugfx';
  el.innerHTML = `<div><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg><b>${esc(text)}</b></div>`;
  document.body.append(el);
  setTimeout(() => el.remove(), 2200);
}

function connectStream() {
  const es = new EventSource('/api/stream');
  es.onmessage = async e => {
    const prev = st.live;
    st.live = JSON.parse(e.data);
    syncKw(st.live);
    const was = prev?.online ? prev.reading : null, now = st.live.online ? st.live.reading : null;
    if (was && now) {
      if (was.status === 0 && now.status !== 0) plugFx(t('Mașină conectată', 'Car plugged in'));
      else if (!(was.power > 0) && now.power > 0) plugFx(t('Încarcă', 'Charging'));
    }
    updateFoot(); updateNav();
    const sid = st.live.session?.id ?? null;
    if (sid !== (prev?.session?.id ?? null)) {
      await loadCommon();
      await loadLiveSamples();
      renderSide();
      if (current?.key === 'acum') { renderNow(true); return; }
    }
    addLivePoint();
    renderSide();
    if (current?.key === 'acum') renderNow();
    planInSettings();
  };
  es.onerror = () => {
    if (st.live) { st.live = { ...st.live, online: false, error: t('aplicația nu răspunde', 'the app is not responding') }; updateFoot(); }
  };
}

// meniul lateral: pe ecrane înguste e sertar (burger); pe desktop se poate strânge în iconițe
const app = $('.app');
const setRail = on => {
  app.classList.toggle('rail', on);
  localStorage.setItem('ev-rail', on ? '1' : '0');
  $('#railBtn').title = on ? t('Deschide meniul', 'Expand menu') : t('Strânge meniul', 'Collapse menu');
  setTimeout(() => charts.forEach(c => c.redraw()), 420);
};
setRail(localStorage.getItem('ev-rail') === '1');
$('#railBtn').addEventListener('click', () => setRail(!app.classList.contains('rail')));
const setMenu = on => { app.classList.toggle('menu', on); document.body.classList.toggle('menu-open', on); $('#burger').setAttribute('aria-expanded', on); };
$('#burger').addEventListener('click', () => setMenu(!app.classList.contains('menu')));
$('#scrim').addEventListener('click', () => setMenu(false));
document.querySelectorAll('#nav a').forEach(a => a.addEventListener('click', () => setMenu(false)));
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
window.addEventListener('hashchange', () => { setMenu(false); route(); });
let rz;
window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => charts.forEach(c => c.redraw()), 120); });

// aplicație instalabilă: service worker (merge doar pe HTTPS sau localhost)
if ('serviceWorker' in navigator && window.isSecureContext) {
  // versiune nouă: o căutăm la fiecare revenire în aplicație și reîncărcăm singuri când e gata
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
}

// textele fixe din pagină (meniul) și comutatorul de limbă
if (LANG === 'en') {
  document.querySelectorAll('[data-en]').forEach(e => { e.textContent = e.dataset.en; });
  document.querySelectorAll('[data-en-title]').forEach(e => { e.title = e.dataset.enTitle; });
  document.querySelectorAll('[data-en-aria]').forEach(e => { e.setAttribute('aria-label', e.dataset.enAria); });
}
await loadMe();
if (st.me.private && !st.me.authed) { applyTheme(); lockScreen(); await new Promise(() => {}); }  // nimic altceva până la parolă
await refreshLive().catch(() => {});
updateFoot();
document.querySelectorAll('#langsw [data-lang]').forEach(b => {
  b.classList.toggle('on', b.dataset.lang === LANG);
  b.addEventListener('click', () => { if (b.dataset.lang !== LANG) setLang(b.dataset.lang); });
});
await loadCommon().catch(() => {});
// descărcările CSV cer autentificare: întâi parola, apoi descărcăm
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="/api/export.csv"]');
  if (!a || canEdit()) return;
  e.preventDefault();
  askPassword().then(() => { location.href = a.href; }).catch(() => {});
});
$('#foot').addEventListener('click', e => {
  if (e.target.closest('[data-login]')) askPassword().catch(() => {});
  if (e.target.closest('[data-logout]')) logout();
});
await loadLiveSamples().catch(() => {});
pushCheck().catch(() => {});
renderSide();
connectStream();
route();

// ——— tema: după sistem, luminoasă sau închisă; ținută minte pe dispozitiv ———
function applyTheme() {
  const pref = localStorage.getItem('theme') || 'auto';
  const dark = pref === 'dark' || (pref === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = dark ? '#0e0e0e' : '#ffffff';
  document.querySelectorAll('#themesw button').forEach(b => b.classList.toggle('on', b.dataset.themeSet === pref));
}
document.querySelectorAll('#themesw button').forEach(b => b.addEventListener('click', () => { localStorage.setItem('theme', b.dataset.themeSet); applyTheme(); }));
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

// mașina „Oaspete” e creată în română; în engleză îi arătăm numele tradus, dacă nu a fost redenumită
function carLabel(c) { return c.guest && c.name === 'Oaspete' ? t('Oaspete', 'Guest') : c.name; }

