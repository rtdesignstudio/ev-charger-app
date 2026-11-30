#!/usr/bin/env node
// Sets the username and password for changes (commands, settings):  node set-password.mjs
// Setează utilizatorul și parola pentru schimbări (comenzi, setări).
// Parola se tastează ascunsă și se salvează doar ca hash scrypt. Fără parolă (Enter gol) protecția se oprește.
import path from 'node:path';
import { DATA_DIR } from './src/paths.mjs';
import { openDb, queries } from './src/db.mjs';
import { hashPassword } from './src/auth.mjs';

const dir = DATA_DIR;
function ask(prompt) {
  return new Promise(resolve => {
    process.stdout.write(prompt);
    const stdin = process.stdin; let s = '';
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const on = ch => {
      if (ch === '\r' || ch === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); process.stdout.write('\n'); resolve(s); }
      else if (ch === '\u0003') process.exit(1);
      else if (ch === '\u007f') s = s.slice(0, -1);
      else s += ch;
    };
    stdin.on('data', on);
  });
}
import readline from 'node:readline/promises';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const user = (await rl.question('Username / Utilizator [admin]: ')).trim() || 'admin';
rl.close();
const a = await ask('New password / Parola nouă (empty = no password): ');
if (a && a.length < 8) { console.log('Too short: at least 8 characters. / Prea scurtă: minim 8 caractere.'); process.exit(1); }
if (a && a !== await ask('Again / Încă o dată: ')) { console.log('They do not match. Nothing changed. / Nu se potrivesc.'); process.exit(1); }
const q = queries(openDb(path.join(dir, 'ev.db')));
q.setSetting.run('pw_user', user);
q.setSetting.run('pw_hash', a ? hashPassword(a) : '');
// cu parolă: aplicația poate fi și privată (fără parolă nu se vede nimic); se schimbă și din Setări → Acces
if (a) {
  const rl2 = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ans = (await rl2.question('Private: nothing visible without the password? / Privată: fără parolă nu se vede nimic? [y/N] ')).trim().toLowerCase();
  rl2.close();
  q.setSetting.run('private', /^[yd]/.test(ans) ? '1' : '0');
  console.log(/^[yd]/.test(ans) ? 'Private. / Privată.' : 'Anyone on the network can view; changes need the password. / Oricine din rețea vede; schimbările cer parola.');
}
console.log(a ? `Done: user “${user}”, password set. / Gata: utilizator „${user}”, parola setată.` : 'Password protection is off. / Protecția cu parolă e oprită.');
