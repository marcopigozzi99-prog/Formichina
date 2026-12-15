// Lettura degli estratti conto in PDF, tutto sul telefono.
// Usa PDF.js di Mozilla (pdf.min.mjs e pdf.worker.min.mjs, licenza Apache 2.0), caricato
// solo quando scegli un PDF. Restituisce le righe come parseCSV: intestazione + un movimento per riga.

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('./pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', import.meta.url).href;
      return m;
    });
  }
  return pdfjsPromise;
}

const DATE_RE = /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/;
const AMOUNT_RE = /^[+-]?\s?\d{1,3}(?:[ .' ]?\d{3})*\s?,\s?\d{2}\s?[+-]?\s?(?:€|EUR)?$/i;
const isAmount = (s) => AMOUNT_RE.test(s.trim());

// Testo di ogni pagina raggruppato in righe (stessa altezza), da sinistra a destra.
// Pezzi vicini (es. "19 475," e "24") vengono uniti.
async function pageLines(page) {
  const tc = await page.getTextContent();
  const items = tc.items
    .map((it) => ({ ...it, str: (it.str || '').replace(/[\u0000-\u001f\u00a0]/g, ' ') }))
    .filter((it) => it.str.trim())
    .map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0, h: Math.abs(it.transform[3]) || 8 }));
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, it.h * 0.35));
    if (line) line.items.push(it); else lines.push({ y: it.y, h: it.h, items: [it] });
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    const merged = [];
    for (const it of l.items) {
      const last = merged[merged.length - 1];
      if (last && it.x - (last.x + last.w) < Math.max(3, it.h * 0.6)) {
        last.s += (it.x - (last.x + last.w) > 0.8 ? ' ' : '') + it.s;
        last.w = it.x + it.w - last.x;
      } else merged.push({ ...it });
    }
    l.items = merged.map((m) => ({ ...m, s: m.s.replace(/\s+/g, ' ').trim() })).filter((m) => m.s);
    l.text = l.items.map((m) => m.s).join(' ');
  }
  lines.sort((a, b) => b.y - a.y);
  return lines;
}

// Riga d'intestazione della tabella dei movimenti: una data e almeno una colonna di importi
function headerOf(line) {
  const cols = line.items.map((it) => {
    const t = it.s.toLowerCase();
    let kind = null;
    if (/valuta/.test(t)) kind = 'valuta';
    else if (/^data|data (operazione|contabile|registrazione)/.test(t)) kind = 'data';
    else if (/addebit|uscit|^dare$|debit/.test(t)) kind = 'debit';
    else if (/accredit|entrat|^avere$|credit/.test(t)) kind = 'credit';
    else if (/^importo|ammontare|amount/.test(t)) kind = 'amount';
    else if (/descrizion|causale|operazion|dettagl/.test(t)) kind = 'desc';
    return { ...it, kind };
  });
  const has = (k) => cols.some((c) => c.kind === k);
  if (!has('data') || !(has('debit') || has('credit') || has('amount'))) return null;
  return cols.filter((c) => c.kind);
}

// Descrizione breve: prima riga + negozio ("PRESSO ...") o beneficiario ("NOME: ...");
// se la prima riga è generica ("Pagamento tramite POS", "... a favore di:") aggiunge la riga dopo
function shortDesc(first, more) {
  const rest = more.join(' | ');
  const presso = rest.match(/PRESSO\s+([^|]+)/i);
  const nome = rest.match(/\bNOME:\s*(.+?)\s*(?:MANDATO|COD\.?\s*DISP|CAUSALE|$)/i);
  let extra = presso ? presso[1] : nome ? nome[1].replace(/\s*\|\s*/g, ' ') : '';
  if (!extra && more.length && (/:\s*$/.test(first) || /^pagamento( tramite)? pos$/i.test(first.trim()))) {
    extra = more[0].replace(/\d{2}\/\d{2}-.*$/, '').replace(/^(MITT|BENEF|ORD)\.?:\s*/i, '');
  }
  const giro = /giroconto/i.test(`${first} ${rest}`) && !/giroconto/i.test(`${first} ${extra}`) ? 'Giroconto' : '';
  return [first.replace(/:\s*$/, ''), extra.trim(), giro].filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim();
}

export async function readPdf(buffer) {
  const pdfjs = await loadPdfjs();
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
  } catch (e) {
    if (/password/i.test(e?.name || e?.message || '')) throw new Error('Il PDF è protetto da password');
    throw new Error('PDF non leggibile');
  }
  const out = [];
  let cols = null; // colonne della tabella attiva
  let current = null;
  let lastY = 0;
  const close = () => {
    if (current) {
      out.push([current.date, current.valuta, shortDesc(current.first, current.more), current.debit, current.credit, current.amount]);
      current = null;
    }
  };
  for (let p = 1; p <= doc.numPages; p++) {
    const lines = await pageLines(await doc.getPage(p));
    cols = null; // l'intestazione si ripete su ogni pagina
    close();
    for (const line of lines) {
      const h = headerOf(line);
      if (h) { close(); cols = h; lastY = line.y; continue; }
      if (!cols) continue;
      if (/^(totali?|saldo)\b/i.test(line.text) || /\bsaldo (finale|iniziale|contabile)\b/i.test(line.text)) { close(); if (/totali?|saldo finale/i.test(line.text)) cols = null; continue; }
      const first = line.items[0];
      if (DATE_RE.test(first.s)) {
        close();
        current = { date: first.s, valuta: '', first: '', more: [], debit: '', credit: '', amount: '' };
        const descParts = [];
        for (const it of line.items.slice(1)) {
          if (!current.valuta && DATE_RE.test(it.s) && !descParts.length) { current.valuta = it.s; continue; }
          if (isAmount(it.s)) {
            // colonna di importo più vicina (gli importi sono allineati a destra)
            const right = it.x + it.w;
            const money = cols.filter((c) => c.kind === 'debit' || c.kind === 'credit' || c.kind === 'amount');
            const best = money.reduce((a, c) => (Math.abs(c.x + c.w - right) < Math.abs(a.x + a.w - right) ? c : a), money[0]);
            if (best) current[best.kind] = it.s.replace(/\s/g, '');
            continue;
          }
          descParts.push(it.s);
        }
        current.first = descParts.join(' ');
        lastY = line.y;
        continue;
      }
      // riga di continuazione della descrizione (vicina alla precedente)
      if (current && lastY - line.y < line.h * 2.4 && !line.items.some((it) => isAmount(it.s))) {
        current.more.push(line.text);
        lastY = line.y;
        continue;
      }
      close();
    }
    close();
  }
  if (!out.length) throw new Error('Nel PDF non ho trovato la tabella dei movimenti (forse è una scansione)');
  // la colonna "Importo" solo se il PDF ne ha una (altrimenti si usano Addebiti e Accrediti)
  // Come data usa la valuta quando c'è: per i pagamenti con carta è il giorno dell'acquisto
  // (ed è la stessa data che la banca mette nell'export Excel, così niente doppioni tra i due)
  const rows = out.map((r) => [r[1] || r[0], r[0], r[2], r[3], r[4], r[5]]);
  const withAmount = rows.some((r) => r[5]);
  const head = ['Data', 'Registrata il', 'Descrizione', 'Addebiti', 'Accrediti', 'Importo'];
  return withAmount ? [head, ...rows] : [head.slice(0, 5), ...rows.map((r) => r.slice(0, 5))];
}
