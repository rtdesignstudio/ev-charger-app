// Limba interfeței: româna implicit, engleza din comutatorul din meniu (ține minte în browser).
// limba aleasă în aplicație; altfel, a browserului (română sau engleză)
export const LANG = localStorage.getItem('lang') ?? (/^ro\b/i.test(navigator.language ?? '') ? 'ro' : 'en');
export const LOC = LANG === 'en' ? 'en-GB' : 'ro-RO';
// t('text în română', 'text in English'): textul limbii alese
export const t = (ro, en) => (LANG === 'en' ? en : ro);
export function setLang(l) { localStorage.setItem('lang', l === 'en' ? 'en' : 'ro'); location.reload(); }
document.documentElement.lang = LANG;
