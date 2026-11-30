// Textele de pe server în engleză: erorile (după limba aplicației, antetul `x-lang`)
// și notificările (după limba telefonului abonat). Româna rămâne textul de bază.

// Un text în ambele limbi.
export const bi = (ro, en) => ({ ro, en });
export const pick = (v, lang) => (v && typeof v === 'object' ? (lang === 'en' ? v.en : v.ro) ?? v.ro : v);

// Erorile: potriviri exacte, apoi tipare pentru cele cu valori în ele.
const EXACT = {
  'stația nu răspunde': 'the station is not responding',
  'stația nu e în mod manual; programarea merge doar în manual': 'the station is not in manual mode; scheduling only works in manual',
  'stația nu e în mod manual; comenzile merg doar în manual': 'the station is not in manual mode; controls only work in manual',
  'prea mare': 'too large',
  'dată invalidă': 'invalid date',
  'preț invalid': 'invalid price',
  'numele lipsește': 'the name is missing',
  'imaginea e prea mare (max 10 MB)': 'the image is too large (max 10 MB)',
  'poza e prea mare (max 10 MB)': 'the photo is too large (max 10 MB)',
  'doar PNG sau JPG': 'PNG or JPG only',
  'ținta trebuie să fie între 0 și 200 kWh': 'the target must be between 0 and 200 kWh',
  'ora trebuie să fie în următoarele 36 de ore': 'the time must be within the next 36 hours',
  'ora de pornire invalidă': 'invalid start time',
  'nicio mașină conectată': 'no car connected',
  'comandă necunoscută': 'unknown command',
  'valută necunoscută': 'unknown currency',
  'puterea trebuie să fie între 1,5 și 22 kW': 'the power must be between 1.5 and 22 kW',
  'lista de comparații e invalidă': 'the comparison list is invalid',
  'o comparație n-are nume': 'a comparison has no name',
  'cere parola': 'sign in required',
  'nu există': 'not found',
  'prea multe încercări; mai așteaptă un minut': 'too many attempts; wait a minute',
  'utilizator sau parolă greșită': 'wrong username or password',
  'abonament invalid': 'invalid subscription',
};
const WHAT = { 'anul': 'year', 'consumul': 'consumption', 'consumul pe benzină': 'petrol consumption', 'ținta în km': 'km target', 'ținta în kWh': 'kWh target', 'curentul': 'current', 'pierderile la încărcare': 'charging losses' };
const PATTERNS = [
  [/^curentul trebuie să fie între 6 și (\d+) A$/, m => `the current must be between 6 and ${m[1]} A`],
  [/^prețul lipsește la „(.+)”$/, m => `the price is missing for “${m[1]}”`],
  [/^prețul pentru „(.+)” invalid$/, m => `invalid price for “${m[1]}”`],
  [/^(.+) invalid$/, m => `invalid ${WHAT[m[1]] ?? m[1]}`],
];
export function errorText(msg, lang) {
  if (lang !== 'en' || typeof msg !== 'string') return msg;
  if (EXACT[msg]) return EXACT[msg];
  for (const [re, f] of PATTERNS) { const m = re.exec(msg); if (m) return f(m); }
  return msg;
}
