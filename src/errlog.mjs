// Jurnalul de erori: tot ce ajunge în console.error (stația nu răspunde, notificări eșuate,
// automatizări), erorile din cereri și căderile procesului. Se scrie în
// errors.log în folderul de loguri (vezi src/paths.mjs) (cel mult ~1 MB, plus o copie .1) și ultimele 200 stau în memorie,
// ca să se vadă în Setări.
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';

const MAX_FILE = 1_000_000, KEEP = 200;

export class ErrorLog {
  // dir gol (LOG_DIR=) = fără fișier: erorile stau doar în memorie
  constructor(dir) {
    if (dir) fs.mkdirSync(dir, { recursive: true });
    this.file = dir ? path.join(dir, 'errors.log') : null;
    this.recent = [];
  }

  add(source, msg) {
    const e = { ts: Date.now(), source, msg: String(msg).slice(0, 500) };
    this.recent.unshift(e);
    if (this.recent.length > KEEP) this.recent.length = KEEP;
    if (this.file) try {
      if (fs.existsSync(this.file) && fs.statSync(this.file).size > MAX_FILE) fs.renameSync(this.file, `${this.file}.1`);
      fs.appendFileSync(this.file, `${new Date(e.ts).toISOString()}  [${source}]  ${e.msg}\n`);
    } catch {}
    return e;
  }

  // console.error rămâne cum era (merge și în err.log), dar fiecare mesaj intră și în jurnal
  hookConsole() {
    const orig = console.error.bind(console);
    console.error = (...a) => {
      orig(...a);
      const text = a.map(x => (typeof x === 'string' ? x : x instanceof Error ? x.message : util.inspect(x))).join(' ')
        .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s*/, '');  // fără ora de la începutul mesajului: o punem noi
      const source = /stația nu răspunde/.test(text) ? 'stație' : /^push/.test(text) ? 'notificări' : /^automatizare/.test(text) ? 'automatizări' : 'server';
      this.add(source, text);
    };
  }

  // o cădere neprevăzută: o notăm, apoi ieșim (launchd repornește serviciul)
  hookProcess() {
    process.on('uncaughtException', e => { this.add('cădere', e.stack ?? e.message); process.exit(1); });
    process.on('unhandledRejection', e => { this.add('cădere', e?.stack ?? String(e)); });
  }
}
