import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, queries } from '../src/db.mjs';
import { Auth, hashPassword, checkPassword } from '../src/auth.mjs';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evauth-'));
  const q = queries(openDb(':memory:'));
  let t = 1_000_000;
  return { q, auth: new Auth({ q, dir, now: () => t }), at: v => { t = v; } };
}

test('hash-ul parolei se verifică, iar o parolă greșită nu trece', () => {
  const h = hashPassword('o parolă bună');
  assert.ok(checkPassword('o parolă bună', h));
  assert.ok(!checkPassword('alta', h));
  assert.ok(!checkPassword('orice', null));
});

test('fără parolă setată, totul e deschis; cu parolă, doar cine are cookie-ul valid', () => {
  const { q, auth } = setup();
  const req = c => ({ headers: { cookie: c } });
  assert.ok(auth.isAuthed(req('')));
  q.setSetting.run('pw_hash', hashPassword('parola123'));
  assert.ok(!auth.isAuthed(req('')));
  const tok = auth.login('admin', 'parola123', '1.2.3.4');
  assert.ok(auth.isAuthed(req(`ev_auth=${tok}`)));
  assert.ok(!auth.isAuthed(req(`ev_auth=${tok}x`)));
});

test('cookie-ul expiră după 30 de zile și se anulează la schimbarea parolei', () => {
  const { q, auth, at } = setup();
  q.setSetting.run('pw_hash', hashPassword('parola123'));
  const tok = auth.login('admin', 'parola123', 'ip');
  at(1_000_000 + 31 * 86400e3);
  assert.ok(!auth.valid(tok));
  at(1_000_000);
  assert.ok(auth.valid(tok));
  q.setSetting.run('pw_hash', hashPassword('alta-parola'));
  assert.ok(!auth.valid(tok));
});

test('după 5 încercări greșite pe minut, chiar și parola bună e refuzată un timp', () => {
  const { q, auth, at } = setup();
  q.setSetting.run('pw_hash', hashPassword('parola123'));
  assert.throws(() => auth.login('altcineva', 'parola123', 'ip'), /greșită/);  // utilizator greșit
  for (let i = 0; i < 4; i++) assert.throws(() => auth.login('admin', 'gresit', 'ip'), /greșită/);
  assert.throws(() => auth.login('admin', 'parola123', 'ip'), /prea multe/);
  at(1_000_000 + 61e3);
  assert.ok(auth.login('admin', 'parola123', 'ip'));
});
