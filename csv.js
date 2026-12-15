// Lettura degli estratti conto (CSV) dell'home banking, tutto in locale nel browser.
import { parseAmount, pad, sha256Hex } from './util.js';

export function decodeFile(buffer) {
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('�')) return utf8.replace(/^﻿/, '');
  try { return new TextDecoder('windows-1252').decode(buffer); } catch { return utf8; }
}

export function detectDelimiter(text) {
  const lines = text.split(/\r\n|\r|\n/).filter((l) => l.trim()).slice(0, 20);
  const cands = [';', ',', '\t', '|'];
  let best = ';';
  let bestScore = -1;
  for (const d of cands) {
    const counts = lines.map((l) => splitRecords(l, d)[0]?.length || 0);
    const max = Math.max(...counts);
    const score = counts.filter((c) => c === max).length * (max > 1 ? max : 0);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

// Divide il testo in righe e colonne. Le virgolette contano solo a inizio campo
// (così una descrizione con un " isolato non "mangia" le righe seguenti) e gli a capo
// possono essere \n, \r\n o \r da solo (CSV salvati da Excel per Mac).
function splitRecords(text, d) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  let start = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
      continue;
    }
    if (ch === '"' && start && !cur.trim()) { q = true; cur = ''; start = false; continue; }
    if (ch === d) { row.push(cur); cur = ''; start = true; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur);
      rows.push(row);
      row = []; cur = ''; start = true;
      continue;
    }
    cur += ch;
    if (ch !== ' ') start = false;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim()));
}

export function parseCSV(text, delimiter) {
  const d = delimiter || detectDelimiter(text);
  const rows = splitRecords(text, d).filter((r) => r.some((c) => c));
  return { rows, delimiter: d };
}

export function parseDate(s) {
  if (!s) return null;
  const t = String(s).trim().split(/[ T]/)[0];
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    return valid(y, +m[2], +m[1]);
  }
  return null;
}

function valid(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

const H = {
  date: [/data\s*(operazione|contabile|registrazione|movimento)/i, /^data$/i, /date/i, /data/i],
  valueDate: [/valuta/i],
  desc: [/descrizione/i, /causale/i, /^operazione$/i, /^dettagli?$/i, /operazione/i, /dettagli/i, /description/i, /beneficiario/i, /memo/i],
  bankCat: [/dettaglio\s*categoria/i, /sottocategoria/i, /^categoria$/i, /categor/i],
  status: [/contabilizzaz/i, /^stato$/i, /status/i],
  amount: [/^importo/i, /ammontare/i, /amount/i, /importo/i],
  debit: [/addebit/i, /uscit/i, /^dare$/i, /debit/i, /pagament/i],
  credit: [/accredit/i, /entrat/i, /^avere$/i, /credit/i],
};

function findCol(header, patterns, used, avoid) {
  for (const p of patterns) {
    const i = header.findIndex((h, idx) => !used.has(idx) && p.test(h) && !(avoid && avoid.test(h)));
    if (i >= 0) return i;
  }
  return -1;
}

// Riga di intestazione: la prima riga seguita da righe con una data valida
export function guessHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length - 1, 40); i++) {
    const r = rows[i];
    if (r.filter((c) => c).length < 2) continue;
    if (r.some((c) => parseDate(c))) continue;
    const next = rows.slice(i + 1, i + 4);
    if (next.length && next.every((n) => n.some((c) => parseDate(c)))) return i;
  }
  return 0;
}

export function guessMapping(rows, headerRow) {
  const header = (rows[headerRow] || []).map((h) => h.toLowerCase());
  const used = new Set();
  const take = (k, avoid) => { const i = findCol(header, H[k], used, avoid); if (i >= 0) used.add(i); return i; };
  const map = { date: take('date') };
  take('valueDate');
  // le colonne "Categoria" o "Tipologia" della banca non sono la descrizione
  map.desc = take('desc', /categor|tipolog/i);
  map.amount = take('amount');
  map.debit = map.amount >= 0 ? -1 : take('debit');
  map.credit = map.amount >= 0 ? -1 : take('credit');
  if (map.amount < 0 && map.debit < 0 && map.credit < 0) {
    // nessuna intestazione riconosciuta: cerca la colonna che sembra un importo
    const sample = rows[headerRow + 1] || [];
    map.amount = sample.findIndex((c, i) => i !== map.date && /\d/.test(c) && parseAmount(c) !== null && !parseDate(c));
  }
  map.bankCat = take('bankCat');
  map.status = take('status');
  if (map.date < 0) map.date = (rows[headerRow + 1] || []).findIndex((c) => parseDate(c));
  if (map.desc < 0) {
    const sample = rows[headerRow + 1] || [];
    let best = -1;
    let len = 0;
    sample.forEach((c, i) => { if (![map.date, map.amount, map.debit, map.credit].includes(i) && c.length > len) { best = i; len = c.length; } });
    map.desc = best;
  }
  return map;
}

// Restituisce i movimenti normalizzati: { date, amount (centesimi, positivo), type, desc, key }
// Se nello stesso file ci sono due movimenti identici (es. due caffè lo stesso giorno),
// il secondo riceve una chiave diversa: così si importano tutti e due, e reimportando
// lo stesso estratto (o uno che si sovrappone) non si creano doppioni.
export async function extract(rows, headerRow, map) {
  const out = [];
  const seen = new Map();
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    const date = parseDate(r[map.date]);
    if (!date) continue;
    let amt = null;
    if (map.amount >= 0) amt = parseAmount(r[map.amount]);
    else {
      const deb = map.debit >= 0 ? parseAmount(r[map.debit]) : null;
      const cre = map.credit >= 0 ? parseAmount(r[map.credit]) : null;
      if (deb) amt = -Math.abs(deb);
      else if (cre) amt = Math.abs(cre);
    }
    if (amt === null || amt === 0) continue;
    const desc = String((map.desc >= 0 ? r[map.desc] : '') || '').replace(/\s+/g, ' ').trim();
    const base = `${date}|${amt}|${desc.toLowerCase()}`;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    const key = (await sha256Hex(n ? `${base}|${n}` : base)).slice(0, 24);
    const bankCat = map.bankCat >= 0 ? String(r[map.bankCat] || '').trim() : '';
    const status = map.status >= 0 ? String(r[map.status] || '').trim() : '';
    // giroconti tra i propri conti e movimenti non ancora contabilizzati: proposti senza spunta
    const skip = /giroconto|giroconti/i.test(`${bankCat} ${desc}`) ? 'giroconto'
      : /^(non contabilizzat|in attesa|da contabilizzare|pending|prenotat)/i.test(status) ? 'pending' : '';
    out.push({ date, amount: Math.abs(amt), type: amt < 0 ? 'expense' : 'income', desc, key, bankCat, skip });
  }
  return out;
}

// Categoria scritta dalla banca -> nome della categoria di Formichina (se esiste)
const BANK_CATS = [
  [/supermercat|alimentar|spesa/i, 'Spesa'],
  [/ristorant|\bbar\b|caff/i, 'Bar e ristoranti'],
  [/carburant|benzin|trasport|treno|aereo|nave|taxi|parchegg|pedagg|noleggi|auto/i, 'Trasporti'],
  [/utenze|domiciliaz|bollett|luce|gas|acqua|cellulare|telefon|internet/i, 'Bollette'],
  [/farmaci|medic|salute|cura della persona|benessere/i, 'Salute'],
  [/abbigliament|scarpe/i, 'Abbigliamento'],
  [/regal|donazion/i, 'Regali'],
  [/animal|veterinar/i, 'Animali'],
  [/abbonament|streaming/i, 'Abbonamenti'],
  [/figli|scuola|asilo/i, 'Figli'],
  [/casa|mutuo|condomin|arredament|manutenzion|affitto|giardino/i, 'Casa'],
  [/tempo libero|viagg|vacanz|libri|film|musica|sport|corsi|hi-tech|informatic|associazion|svago/i, 'Svago'],
];
const BANK_INCOME = [[/stipend|pension/i, 'Stipendio'], [/rimbors|storn/i, 'Rimborsi']];
export function bankCategory(bankCat, categories, kind = 'expense') {
  if (!bankCat) return null;
  const byName = (n) => categories.find((c) => !c.deleted && c.kind === kind && c.name.toLowerCase() === n.toLowerCase());
  const direct = byName(bankCat.split(/[/>|]/).pop().trim());
  if (direct) return direct.id;
  for (const [re, name] of kind === 'income' ? BANK_INCOME : BANK_CATS) if (re.test(bankCat)) { const c = byName(name); if (c) return c.id; }
  return null;
}

export function applyRules(desc, rules, fallback) {
  const d = (desc || '').toLowerCase();
  for (const r of rules) {
    if (r.deleted || !r.keyword) continue;
    if (d.includes(r.keyword.toLowerCase())) return r.categoryId;
  }
  return fallback;
}

// Esportazione movimenti in CSV leggibile da Excel italiano
export function toCSV(rows) {
  const q = (v) => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '﻿' + rows.map((r) => r.map(q).join(';')).join('\r\n');
}
