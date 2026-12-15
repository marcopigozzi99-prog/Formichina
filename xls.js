// Lettura dei file Excel dell'home banking (.xlsx e .xls), tutto in locale nel browser.
// Nessuna libreria esterna: il file non lascia mai il telefono.
// Restituisce le righe del foglio come testo (array di array), come parseCSV.

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

// ---------- Riconoscimento del tipo di file ----------
export function sniffKind(bytes) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'xlsx';
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return 'xls';
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 4000)).toLowerCase();
  if (head.includes('urn:schemas-microsoft-com:office:spreadsheet')) return 'xml2003';
  if (/<table|<html/.test(head)) return 'html';
  return 'text';
}

// ---------- Date e numeri delle celle ----------
const pad2 = (n) => String(n).padStart(2, '0');
function serialToDate(v, date1904) {
  const ms = Math.round((v + (date1904 ? 1462 : 0)) * 864e5) + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}
const numText = (v) => String(+v.toFixed(10)).replace('.', ',');

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
function isDateFormat(id, code) {
  if (BUILTIN_DATE.has(id)) return true;
  if (!code) return false;
  const c = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[dy]/i.test(c) || /mm?\/|\/mm?/i.test(c);
}

function cellText(v, isDate, date1904) {
  if (typeof v !== 'number') return v == null ? '' : String(v);
  if (isDate && v > 1 && v < 110000) return serialToDate(v, date1904);
  return numText(v);
}

// Righe sparse -> array denso, senza righe vuote in coda
function toRows(map) {
  const rows = [];
  const idx = [...map.keys()].sort((a, b) => a - b);
  for (const r of idx) {
    const cells = map.get(r);
    const n = Math.max(...cells.keys()) + 1;
    const row = Array.from({ length: n }, (_, c) => (cells.get(c) ?? '').replace(/\s+/g, ' ').trim());
    if (row.some((c) => c)) rows.push(row);
  }
  return rows;
}
function put(map, r, c, v) {
  if (!map.has(r)) map.set(r, new Map());
  map.get(r).set(c, v);
}
// Tra più fogli sceglie quello con più righe (gli estratti conto ne hanno di solito uno)
const biggest = (sheets) => sheets.reduce((a, b) => (b.length > a.length ? b : a), []);

// ---------- .xlsx (zip + XML) ----------
async function unzip(bytes) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('File Excel danneggiato');
  const count = u16(bytes, eocd + 10);
  let p = u32(bytes, eocd + 16);
  const files = new Map();
  for (let k = 0; k < count; k++) {
    if (u32(bytes, p) !== 0x02014b50) break;
    const method = u16(bytes, p + 10);
    const csize = u32(bytes, p + 20);
    const nlen = u16(bytes, p + 28);
    const xlen = u16(bytes, p + 30);
    const clen = u16(bytes, p + 32);
    const off = u32(bytes, p + 42);
    const name = new TextDecoder().decode(bytes.slice(p + 46, p + 46 + nlen));
    files.set(name.replace(/^\/+/, ''), { method, csize, off });
    p += 46 + nlen + xlen + clen;
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.off + 30 + u16(bytes, f.off + 26) + u16(bytes, f.off + 28);
    const data = bytes.slice(start, start + f.csize);
    if (f.method === 0) return new TextDecoder().decode(data);
    if (f.method !== 8) throw new Error('Compressione non supportata');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).text();
  };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1));
  return ENT[e] ?? m;
});
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? m[1] : null; };
const texts = (xml) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unxml(m[1])).join('');
const colIndex = (ref) => {
  const letters = (ref.match(/^[A-Z]+/i) || [''])[0].toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};

async function readXlsx(bytes) {
  const get = await unzip(bytes);
  const wb = (await get('xl/workbook.xml')) || '';
  const date1904 = /date1904="(1|true)"/.test(wb);
  const ss = [];
  const sst = await get('xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)) ss.push(texts(m[1].replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, '')));
  // stili: quali celle sono date
  const dateXf = [];
  const styles = await get('xl/styles.xml');
  if (styles) {
    const codes = new Map();
    for (const m of styles.matchAll(/<(?:\w+:)?numFmt\s[^>]*>/g)) codes.set(+attr(m[0], 'numFmtId'), unxml(attr(m[0], 'formatCode') || ''));
    const xfs = (styles.match(/<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/) || [''])[0];
    for (const m of xfs.matchAll(/<(?:\w+:)?xf\s[^>]*>/g)) {
      const id = +(attr(m[0], 'numFmtId') || 0);
      dateXf.push(isDateFormat(id, codes.get(id)));
    }
  }
  // fogli nell'ordine del file
  const rels = (await get('xl/_rels/workbook.xml.rels')) || '';
  const targets = [];
  for (const m of wb.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)) {
    const rid = attr(m[0], 'r:id');
    const rel = [...rels.matchAll(/<Relationship\s[^>]*>/g)].find((r) => attr(r[0], 'Id') === rid);
    if (rel) {
      const t = attr(rel[0], 'Target');
      targets.push(t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''));
    }
  }
  if (!targets.length) targets.push('xl/worksheets/sheet1.xml');
  const sheets = [];
  for (const path of targets) {
    const xml = await get(path);
    if (!xml) continue;
    const map = new Map();
    let rowN = -1;
    for (const rm of xml.matchAll(/<(?:\w+:)?row(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
      const rAttr = rm[1] ? attr(rm[1], 'r') : null;
      rowN = rAttr ? +rAttr - 1 : rowN + 1;
      let colN = -1;
      for (const cm of (rm[2] || '').matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const a = cm[1] || '';
        const ref = attr(a, 'r');
        colN = ref ? colIndex(ref) : colN + 1;
        const t = attr(a, 't');
        const inner = cm[2] || '';
        const vm = inner.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/);
        const v = vm ? unxml(vm[1]) : '';
        let out;
        if (t === 's') out = ss[+v] ?? '';
        else if (t === 'inlineStr') out = texts(inner);
        else if (t === 'str' || t === 'e') out = v;
        else if (t === 'b') out = v === '1' ? 'VERO' : 'FALSO';
        else if (t === 'd') out = v.slice(0, 10).split('-').reverse().join('/');
        else if (v !== '') out = cellText(+v, dateXf[+(attr(a, 's') || 0)], date1904);
        else out = '';
        put(map, rowN, colN, out);
      }
    }
    sheets.push(toRows(map));
  }
  return biggest(sheets);
}

// ---------- .xls (Excel 97-2003: contenitore OLE + record BIFF8) ----------
function cfbStream(b) {
  const secSize = 1 << u16(b, 0x1e);
  const miniSize = 1 << u16(b, 0x20);
  const cutoff = u32(b, 0x38);
  const sec = (s) => b.subarray((s + 1) * secSize, (s + 2) * secSize);
  // tabella di allocazione (FAT), anche oltre le prime 109 voci
  const fatSecs = [];
  for (let i = 0; i < 109; i++) { const s = u32(b, 0x4c + i * 4); if (s < 0xfffffffa) fatSecs.push(s); }
  let dif = u32(b, 0x44);
  let guard = 0;
  while (dif < 0xfffffffa && guard++ < 10000) {
    const d = sec(dif);
    for (let i = 0; i < secSize / 4 - 1; i++) { const s = u32(d, i * 4); if (s < 0xfffffffa) fatSecs.push(s); }
    dif = u32(d, secSize - 4);
  }
  const fat = [];
  for (const s of fatSecs) { const d = sec(s); for (let i = 0; i < secSize / 4; i++) fat.push(u32(d, i * 4)); }
  const chain = (start, table) => {
    const out = [];
    for (let s = start, n = 0; s < 0xfffffffa && n < table.length + 1; s = table[s], n++) out.push(s);
    return out;
  };
  const join = (parts, size) => {
    const out = new Uint8Array(parts.length * parts[0]?.length || 0);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out.subarray(0, size);
  };
  const dirBytes = join(chain(u32(b, 0x30), fat).map(sec), Infinity);
  const entries = [];
  for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
    const nlen = u16(dirBytes, o + 0x40);
    let name = '';
    for (let i = 0; i < Math.max(0, nlen - 2); i += 2) name += String.fromCharCode(u16(dirBytes, o + i));
    entries.push({ name, type: dirBytes[o + 0x42], start: u32(dirBytes, o + 0x74), size: u32(dirBytes, o + 0x78) });
  }
  const e = entries.find((x) => x.type === 2 && /^(workbook|book)$/i.test(x.name));
  if (!e) {
    if (entries.some((x) => /encrypt/i.test(x.name))) throw new Error('Il file Excel è protetto da password');
    throw new Error('Foglio Excel non trovato nel file');
  }
  if (e.size >= cutoff) return join(chain(e.start, fat).map(sec), e.size);
  // flusso piccolo: sta nella "mini stream"
  const root = entries[0];
  const mini = join(chain(root.start, fat).map(sec), root.size);
  const minifat = [];
  for (const s of chain(u32(b, 0x3c), fat)) { const d = sec(s); for (let i = 0; i < secSize / 4; i++) minifat.push(u32(d, i * 4)); }
  return join(chain(e.start, minifat).map((s) => mini.subarray(s * miniSize, (s + 1) * miniSize)), e.size);
}

// Lettore di testi BIFF8 che può attraversare i record CONTINUE
class Segs {
  constructor(parts) { this.parts = parts; this.i = 0; this.p = 0; }
  fix() { while (this.i < this.parts.length && this.p >= this.parts[this.i].length) { this.i++; this.p = 0; } }
  byte() { this.fix(); const s = this.parts[this.i]; return s ? s[this.p++] : 0; }
  u16() { return this.byte() | (this.byte() << 8); }
  u32() { return (this.u16() | (this.u16() << 16)) >>> 0; }
  skip(n) { for (let k = 0; k < n; k++) this.byte(); }
  str(cch) {
    let flags = this.byte();
    const rich = flags & 8 ? this.u16() : 0;
    const ext = flags & 4 ? this.u32() : 0;
    let s = '';
    for (let k = 0; k < cch; k++) {
      if (this.p >= (this.parts[this.i]?.length ?? 0)) { this.i++; this.p = 0; flags = this.byte(); }
      s += String.fromCharCode(flags & 1 ? this.u16() : this.byte());
    }
    this.skip(rich * 4 + ext);
    return s;
  }
}

function readXls(bytes) {
  const wb = cfbStream(bytes);
  const recs = [];
  for (let o = 0; o + 4 <= wb.length;) {
    const type = u16(wb, o);
    const len = u16(wb, o + 2);
    recs.push({ type, data: wb.subarray(o + 4, o + 4 + len) });
    o += 4 + len;
  }
  const sst = [];
  const formats = new Map();
  const xfDate = [];
  let date1904 = false;
  const sheets = [];
  let map = null;
  let depth = 0;
  let pendingStr = null;
  for (let k = 0; k < recs.length; k++) {
    const { type, data } = recs[k];
    switch (type) {
      case 0x0809: { // BOF
        if (u16(data, 0) !== 0x0600) throw new Error('Formato Excel troppo vecchio: salvalo come .xlsx o .csv');
        depth++;
        if (u16(data, 2) === 0x0010) map = new Map();
        break;
      }
      case 0x000a: // EOF
        if (map && depth >= 1) { sheets.push(toRows(map)); map = null; }
        depth--;
        break;
      case 0x002f: throw new Error('Il file Excel è protetto da password');
      case 0x0022: date1904 = u16(data, 0) === 1; break;
      case 0x041e: { // FORMAT
        const r = new Segs([data]);
        const id = r.u16();
        formats.set(id, r.str(r.u16()));
        break;
      }
      case 0x00e0: { // XF
        const id = u16(data, 2);
        xfDate.push(() => isDateFormat(id, formats.get(id)));
        break;
      }
      case 0x00fc: { // SST (+ CONTINUE)
        const parts = [data.subarray(8)];
        while (recs[k + 1] && recs[k + 1].type === 0x003c) parts.push(recs[++k].data);
        const r = new Segs(parts);
        const n = u32(data, 4);
        for (let j = 0; j < n; j++) sst.push(r.str(r.u16()));
        break;
      }
      default:
        if (!map) break;
        if (type === 0x00fd) put(map, u16(data, 0), u16(data, 2), sst[u32(data, 6)] ?? '');
        else if (type === 0x0204 || type === 0x00d6) { const r = new Segs([data.subarray(6)]); put(map, u16(data, 0), u16(data, 2), r.str(r.u16())); }
        else if (type === 0x0203) put(map, u16(data, 0), u16(data, 2), cellText(new DataView(data.buffer, data.byteOffset + 6, 8).getFloat64(0, true), xfDate[u16(data, 4)]?.(), date1904));
        else if (type === 0x027e) put(map, u16(data, 0), u16(data, 2), cellText(rk(u32(data, 6)), xfDate[u16(data, 4)]?.(), date1904));
        else if (type === 0x00bd) {
          const row = u16(data, 0);
          const first = u16(data, 2);
          const cnt = (data.length - 6) / 6;
          for (let j = 0; j < cnt; j++) put(map, row, first + j, cellText(rk(u32(data, 4 + j * 6 + 2)), xfDate[u16(data, 4 + j * 6)]?.(), date1904));
        } else if (type === 0x0006) { // FORMULA: valore già calcolato
          const row = u16(data, 0);
          const col = u16(data, 2);
          if (u16(data, 12) === 0xffff) {
            if (data[6] === 0) pendingStr = { row, col };
            else if (data[6] === 1) put(map, row, col, data[8] ? 'VERO' : 'FALSO');
          } else put(map, row, col, cellText(new DataView(data.buffer, data.byteOffset + 6, 8).getFloat64(0, true), xfDate[u16(data, 4)]?.(), date1904));
        } else if (type === 0x0207 && pendingStr) {
          const r = new Segs([data]);
          put(map, pendingStr.row, pendingStr.col, r.str(r.u16()));
          pendingStr = null;
        }
    }
  }
  return biggest(sheets);
}

function rk(v) {
  let n;
  if (v & 2) n = (v | 0) >> 2;
  else {
    const dv = new DataView(new ArrayBuffer(8));
    dv.setUint32(4, v & 0xfffffffc, true);
    n = dv.getFloat64(0, true);
  }
  return v & 1 ? n / 100 : n;
}

// ---------- .xls che in realtà è una pagina HTML o XML (molte banche fanno così) ----------
function readHtml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const tables = [...doc.querySelectorAll('table')].map((t) => [...t.rows]
    .map((tr) => [...tr.cells].flatMap((c) => [c.textContent.replace(/\s+/g, ' ').trim(), ...Array(Math.max(0, (c.colSpan || 1) - 1)).fill('')]))
    .filter((r) => r.some((c) => c)));
  return biggest(tables);
}

function readXml2003(text) {
  const sheets = [];
  for (const ws of text.matchAll(/<(?:ss:)?Worksheet[\s\S]*?<\/(?:ss:)?Worksheet>/g)) {
    const map = new Map();
    let r = -1;
    for (const rm of ws[0].matchAll(/<(?:ss:)?Row(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:ss:)?Row>)/g)) {
      const ri = rm[1] && attr(rm[1], 'ss:Index');
      r = ri ? +ri - 1 : r + 1;
      let c = -1;
      for (const cm of (rm[2] || '').matchAll(/<(?:ss:)?Cell(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell>)/g)) {
        const ci = cm[1] && attr(cm[1], 'ss:Index');
        c = ci ? +ci - 1 : c + 1;
        const dm = (cm[2] || '').match(/<(?:ss:)?Data(\s[^>]*)?>([\s\S]*?)<\/(?:ss:)?Data>/);
        if (!dm) continue;
        const type = dm[1] ? attr(dm[1], 'ss:Type') : '';
        let v = unxml(dm[2].replace(/<[^>]+>/g, ''));
        if (type === 'DateTime') v = v.slice(0, 10).split('-').reverse().join('/');
        else if (type === 'Number') v = numText(+v);
        put(map, r, c, v);
      }
    }
    sheets.push(toRows(map));
  }
  return biggest(sheets);
}

// Punto d'ingresso: buffer del file e funzione per decodificare il testo
export async function readSpreadsheet(buffer, decodeText) {
  const bytes = new Uint8Array(buffer);
  const kind = sniffKind(bytes);
  if (kind === 'xlsx') return { kind, rows: await readXlsx(bytes) };
  if (kind === 'xls') return { kind, rows: readXls(bytes) };
  if (kind === 'html') return { kind, rows: readHtml(decodeText(buffer)) };
  if (kind === 'xml2003') return { kind, rows: readXml2003(decodeText(buffer)) };
  return { kind, rows: null };
}
