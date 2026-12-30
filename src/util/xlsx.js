// Minimal, dependency-free XLSX reader: unzip (central directory + zlib) and parse the sheet XML.
// Returns [{ name, rows: [[cell, ...], ...] }]. Cells are strings or numbers.
import zlib from 'node:zlib';

function openZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This does not look like an XLSX file');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let k = 0; k < count && off + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    files.set(name, { method, csize, lho });
    off += 46 + nlen + elen + clen;
  }
  return {
    read(name) {
      const f = files.get(name) || files.get(name.replace(/^\//, ''));
      if (!f) return null;
      const ln = buf.readUInt16LE(f.lho + 26);
      const le = buf.readUInt16LE(f.lho + 28);
      const start = f.lho + 30 + ln + le;
      const data = buf.subarray(start, start + f.csize);
      const out = f.method === 0 ? data : zlib.inflateRawSync(data);
      return out.toString('utf8');
    },
    names: [...files.keys()],
  };
}

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] ?? m;
  });
}

function textOf(xml) {
  let out = '';
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(xml))) out += m[1];
  return decode(out);
}

function colIndex(ref) {
  const letters = ref.replace(/\d+/g, '');
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64);
  return n - 1;
}

export function readXlsx(buf) {
  const zip = openZip(buf);
  const shared = [];
  const ss = zip.read('xl/sharedStrings.xml');
  if (ss) {
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = re.exec(ss))) shared.push(textOf(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));
  }
  const wb = zip.read('xl/workbook.xml') || '';
  const rels = zip.read('xl/_rels/workbook.xml.rels') || '';
  const relMap = new Map();
  for (const m of rels.matchAll(/<Relationship\b[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"/g)) relMap.set(m[1], m[2]);
  for (const m of rels.matchAll(/<Relationship\b[^>]*?Target="([^"]+)"[^>]*?Id="([^"]+)"/g)) relMap.set(m[2], m[1]);
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = m[1];
    const name = decode(attrs.match(/name="([^"]*)"/)?.[1] || 'Sheet');
    const rid = attrs.match(/r:id="([^"]*)"/)?.[1];
    let target = relMap.get(rid) || '';
    target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    sheets.push({ name, target });
  }
  if (!sheets.length) for (const n of zip.names) if (/^xl\/worksheets\/sheet\d+\.xml$/.test(n)) sheets.push({ name: n, target: n });

  return sheets.map(({ name, target }) => {
    const xml = zip.read(target) || '';
    const rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const row = [];
      const body = rm[1] || '';
      let seq = 0;
      for (const cm of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1];
        const inner = cm[2] || '';
        const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
        const ci = ref ? colIndex(ref) : seq;
        seq = ci + 1;
        const t = attrs.match(/\bt="([^"]+)"/)?.[1];
        let val = null;
        if (t === 'inlineStr') val = textOf(inner);
        else {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
          if (v != null) {
            if (t === 's') val = shared[Number(v)] ?? '';
            else if (t === 'str' || t === 'e') val = decode(v);
            else if (t === 'b') val = v === '1';
            else {
              const num = Number(v);
              val = Number.isFinite(num) ? num : decode(v);
            }
          }
        }
        row[ci] = val;
      }
      rows.push(Array.from(row, (x) => (x === undefined ? null : x)));
    }
    return { name, rows };
  });
}

/** RFC-4180-ish CSV with delimiter auto-detection (comma, semicolon, tab). */
export function readCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const firstLines = text.split(/\r?\n/).slice(0, 15).join('\n');
  const counts = [',', ';', '\t'].map((d) => [d, (firstLines.match(new RegExp(d === '\t' ? '\t' : d, 'g')) || []).length]);
  const delim = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return [{ name: 'CSV', rows: rows.map((r) => r.map((c) => (c === '' ? null : c.trim()))) }];
}
