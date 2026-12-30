// Reads Zerodha Console / Coin exports (holdings or tradebook, XLSX or CSV) and stores them.
// Each holdings upload becomes a dated snapshot; tradebook rows are de-duplicated into `trades`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR } from '../config.js';
import { stmt, tx } from '../db.js';
import { isoFromDay, parseAnyDate, todayIST } from '../util/dates.js';
import { readCsv, readXlsx } from '../util/xlsx.js';

const ISIN_RE = /^INF[A-Z0-9]{9}$/i;

// Ordered by preference: the first pattern that matches a header wins for that field.
const FIELDS = {
  isin: [/^isin$/, /^isin (code|no\.?|number)$/, /isin/],
  name: [/^(scheme|scheme name|fund|fund name)$/, /^(symbol|tradingsymbol|trading symbol|instrument|security|name)$/, /scheme|fund name/],
  units: [/^quantity available$/, /^available quantity$/, /^(balance units|units held|total units)$/, /^units$/, /^quantity$/, /^qty\.?$/, /^(no\.? of units|total quantity)$/],
  ltUnits: [/quantity long term/, /long term (qty|quantity|units)/, /^lt (qty|units)$/],
  avg: [/^average price$/, /^avg\.? ?(price|cost|nav)$/, /^average (cost|nav)$/, /^buy average$/, /^(purchase nav|cost price|average buy price)$/],
  invested: [/^invested( value| amount)?$/, /^(cost value|buy value|amount invested|total investment|investment value|purchase value)$/],
  curValue: [/^(current value|market value|present value|current amount)$/],
  date: [/^trade date$/, /^trade_date$/, /^(transaction date|order date|execution date)$/, /^order execution time$/, /^date$/],
  side: [/^trade type$/, /^trade_type$/, /^(transaction type|buy\/sell|side|type|transaction)$/],
  price: [/^(price|trade price|nav|rate|purchase price|average price)$/],
  amount: [/^(amount|trade value|net amount|value)$/],
  tradeId: [/^trade id$/, /^trade_id$/, /^transaction id$/],
  orderId: [/^order id$/, /^order_id$/],
};

function norm(c) {
  return String(c ?? '')
    .toLowerCase()
    .replace(/\(.*?\)|₹|rs\.?|inr/g, '')
    .replace(/[_\s]+/g, ' ')
    .replace(/[.:]+$/, '')
    .trim();
}

function mapHeader(row) {
  const cells = row.map(norm);
  const map = {};
  for (const [field, patterns] of Object.entries(FIELDS)) {
    for (const re of patterns) {
      const idx = cells.findIndex((c, i) => c && re.test(c) && !Object.values(map).includes(i));
      if (idx >= 0) {
        map[field] = idx;
        break;
      }
    }
  }
  return map;
}

export function num(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

function findAsOf(rows, headerIdx, filename) {
  for (let i = 0; i < Math.min(headerIdx, 25); i++) {
    const text = (rows[i] || []).filter((x) => x != null).join(' ');
    const m = text.match(/(?:as on|as of|as at|statement date|report date|date)\s*[:\-]?\s*([0-9]{1,4}[-/. ][0-9A-Za-z]{1,9}[-/. ,]+[0-9]{2,4})/i);
    if (m) {
      const d = parseAnyDate(m[1].replace(/,/g, ' ').replace(/\s+/g, ' '));
      if (d) return d;
    }
  }
  const fm = filename.match(/(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})/);
  if (fm) {
    const d = parseAnyDate(fm[1]);
    if (d) return d;
  }
  return todayIST();
}

/** Picks the best table in the workbook and returns parsed rows. */
export function parseUpload(buf, filename) {
  const ext = path.extname(filename).toLowerCase();
  let tables;
  if (buf[0] === 0x50 && buf[1] === 0x4b) tables = readXlsx(buf);
  else if (ext === '.xls') throw new Error('Old .xls format is not supported - please download the XLSX or CSV version from Console.');
  else tables = readCsv(buf.toString('utf8'));

  let best = null;
  for (const t of tables) {
    for (let i = 0; i < Math.min(t.rows.length, 40); i++) {
      const map = mapHeader(t.rows[i] || []);
      const isTrade = map.date != null && map.side != null && map.units != null;
      const isHold = map.units != null && (map.avg != null || map.invested != null) && map.side == null;
      if (!isTrade && !isHold) continue;
      if (map.isin == null && map.name == null) continue;
      const score = Object.keys(map).length + (/mutual|mf|fund/i.test(t.name) ? 2 : 0) + (map.isin != null ? 3 : 0);
      if (!best || score > best.score) best = { table: t, headerIdx: i, map, kind: isTrade ? 'tradebook' : 'holdings', score };
    }
  }
  if (!best) throw new Error('Could not find a holdings or tradebook table. Expected columns like ISIN, Quantity and Average price (holdings) or Trade date, Trade type, Quantity, Price (tradebook).');

  const { table, headerIdx, map, kind } = best;
  const out = [];
  const warnings = [];
  for (let i = headerIdx + 1; i < table.rows.length; i++) {
    const r = table.rows[i] || [];
    if (!r.some((x) => x != null && x !== '')) continue;
    let isin = map.isin != null ? String(r[map.isin] ?? '').trim().toUpperCase() : '';
    const name = map.name != null ? String(r[map.name] ?? '').trim() : '';
    if (!ISIN_RE.test(isin) && ISIN_RE.test(name)) isin = name.toUpperCase();
    if (!ISIN_RE.test(isin)) {
      if (/total/i.test(name) || !name) continue;
      isin = '';
    }
    const units = num(r[map.units]);
    if (units == null) continue;
    if (kind === 'holdings') {
      if (units <= 0) continue;
      const avg = map.avg != null ? num(r[map.avg]) : null;
      const invested = map.invested != null ? num(r[map.invested]) : null;
      out.push({ isin, name, units, ltUnits: map.ltUnits != null ? num(r[map.ltUnits]) : null, avg: avg ?? (invested != null ? invested / units : null), invested: invested ?? (avg != null ? avg * units : null) });
    } else {
      const d = parseAnyDate(r[map.date]);
      const sideRaw = String(r[map.side] ?? '').toLowerCase();
      const side = /sell|redeem|redemption|switch out|^s$/.test(sideRaw) ? 'sell' : /buy|purchase|sip|switch in|^b$/.test(sideRaw) ? 'buy' : null;
      if (d == null || !side) {
        warnings.push(`Row ${i + 1}: skipped (unreadable date or trade type)`);
        continue;
      }
      const price = map.price != null ? num(r[map.price]) : null;
      const amount = map.amount != null ? num(r[map.amount]) : price != null ? price * Math.abs(units) : null;
      out.push({
        isin,
        name,
        d,
        side,
        units: Math.abs(units),
        price: price ?? (amount != null ? amount / Math.abs(units) : null),
        amount: amount != null ? Math.abs(amount) : null,
        tradeId: map.tradeId != null ? String(r[map.tradeId] ?? '').trim() : '',
        orderId: map.orderId != null ? String(r[map.orderId] ?? '').trim() : '',
      });
    }
  }
  // A tradebook is "as of" its last trade; a holdings file as of the date in its header (or file name)
  const lastTrade = kind === 'tradebook' && out.length ? Math.max(...out.map((r) => r.d)) : null;
  return { kind, asOf: lastTrade ?? findAsOf(table.rows, headerIdx, filename), rows: out, warnings, sheet: table.name };
}

function codeForIsin(isin) {
  if (!isin) return null;
  const r = stmt(
    `SELECT code, display_name FROM schemes WHERE isin=? OR isin2=?
     ORDER BY in_universe DESC, (plan LIKE '%irect%') DESC, (option LIKE '%rowth%') DESC LIMIT 1`,
  ).get(isin, isin);
  return r || null;
}

function codeForName(name) {
  if (!name) return null;
  const key = name.toLowerCase().replace(/direct|growth|plan|option|regular|-/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  if (key.length < 6) return null;
  const like = '%' + key.split(' ').slice(0, 4).join('%') + '%';
  return stmt(`SELECT code, isin, display_name FROM schemes WHERE lower(name) LIKE ? ORDER BY in_universe DESC, (plan LIKE '%irect%') DESC LIMIT 1`).get(like) || null;
}

/** Parse + store. Returns a summary for the UI (including what changed since the previous snapshot). */
export function importUpload(buf, filename) {
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const dup = stmt('SELECT id, kind, filename, uploaded_at FROM uploads WHERE sha256=?').get(sha);
  if (dup) return { duplicate: true, uploadId: dup.id, kind: dup.kind, message: `This exact file was already imported (${dup.filename}).` };

  const parsed = parseUpload(buf, filename);
  if (!parsed.rows.length) throw new Error(`Found a ${parsed.kind} table but no usable rows.`);

  const unmatched = [];
  for (const r of parsed.rows) {
    let hit = codeForIsin(r.isin);
    if (!hit && !r.isin) {
      const byName = codeForName(r.name);
      if (byName) {
        hit = byName;
        r.isin = byName.isin;
      }
    }
    r.code = hit?.code ?? null;
    r.displayName = hit?.display_name || r.name;
    if (!r.code) unmatched.push(r.name || r.isin);
  }

  const now = Date.now();
  const safeName = filename.replace(/[^\w.\-]+/g, '_').slice(-80);
  let uploadId;
  let summary = {};
  tx(() => {
    const res = stmt('INSERT INTO uploads(filename, kind, sha256, as_of, uploaded_at, rows, stored_path) VALUES(?,?,?,?,?,?,?)').run(
      filename,
      parsed.kind,
      sha,
      parsed.asOf,
      now,
      parsed.rows.length,
      null,
    );
    uploadId = Number(res.lastInsertRowid);
    const stored = path.join(UPLOAD_DIR, `${uploadId}_${safeName}`);
    fs.writeFileSync(stored, buf);
    stmt('UPDATE uploads SET stored_path=? WHERE id=?').run(stored, uploadId);

    if (parsed.kind === 'holdings') {
      const agg = new Map();
      for (const r of parsed.rows) {
        const key = r.isin || 'NAME:' + r.name;
        const a = agg.get(key) || { ...r, units: 0, invested: 0, ltUnits: null };
        a.units += r.units;
        a.invested += r.invested ?? 0;
        if (r.ltUnits != null) a.ltUnits = (a.ltUnits ?? 0) + r.ltUnits;
        agg.set(key, a);
      }
      const ins = stmt('INSERT INTO holdings_snap(upload_id, isin, code, name, units, lt_units, avg_cost, invested) VALUES(?,?,?,?,?,?,?,?)');
      for (const [key, a] of agg) ins.run(uploadId, key, a.code, a.displayName, a.units, a.ltUnits, a.units ? a.invested / a.units : null, a.invested);
      summary = diffWithPrevious(uploadId, parsed.asOf);
    } else {
      const ins = stmt('INSERT OR IGNORE INTO trades(uid, upload_id, isin, code, name, d, side, units, price, amount) VALUES(?,?,?,?,?,?,?,?,?,?)');
      let added = 0;
      for (const r of parsed.rows) {
        const uid =
          r.tradeId ||
          (r.orderId ? `${r.orderId}:${r.isin}` : crypto.createHash('sha1').update(`${r.isin}|${r.name}|${r.d}|${r.side}|${r.units}|${r.price}`).digest('hex').slice(0, 20));
        const res = ins.run(uid, uploadId, r.isin || null, r.code, r.displayName, r.d, r.side, r.units, r.price, r.amount);
        if (res.changes) added++;
      }
      summary = { tradesAdded: added, tradesDuplicate: parsed.rows.length - added };
    }
  });

  return {
    uploadId,
    kind: parsed.kind,
    asOf: isoFromDay(parsed.asOf),
    sheet: parsed.sheet,
    rows: parsed.rows.length,
    unmatched,
    warnings: parsed.warnings.slice(0, 10),
    codes: [...new Set(parsed.rows.map((r) => r.code).filter(Boolean))],
    ...summary,
  };
}

function diffWithPrevious(uploadId, asOf) {
  const prev = stmt(`SELECT id FROM uploads WHERE kind='holdings' AND id<>? AND (as_of < ? OR (as_of = ? AND id < ?)) ORDER BY as_of DESC, id DESC LIMIT 1`).get(
    uploadId,
    asOf,
    asOf,
    uploadId,
  );
  const cur = stmt('SELECT isin, name, units FROM holdings_snap WHERE upload_id=?').all(uploadId);
  if (!prev) return { added: cur.map((c) => c.name), exited: [], changed: [], first: true };
  const old = new Map(stmt('SELECT isin, name, units FROM holdings_snap WHERE upload_id=?').all(prev.id).map((r) => [r.isin, r]));
  const added = [];
  const changed = [];
  for (const c of cur) {
    const o = old.get(c.isin);
    if (!o) added.push(c.name);
    else if (Math.abs(o.units - c.units) > 0.001) changed.push({ name: c.name, from: o.units, to: c.units });
    old.delete(c.isin);
  }
  return { added, changed, exited: [...old.values()].map((o) => o.name), first: false };
}

export function listUploads() {
  return stmt('SELECT id, filename, kind, as_of, uploaded_at, rows FROM uploads ORDER BY uploaded_at DESC').all();
}

export function deleteUpload(id) {
  const u = stmt('SELECT * FROM uploads WHERE id=?').get(id);
  if (!u) return false;
  tx(() => {
    stmt('DELETE FROM holdings_snap WHERE upload_id=?').run(id);
    stmt('DELETE FROM trades WHERE upload_id=?').run(id);
    stmt('DELETE FROM uploads WHERE id=?').run(id);
  });
  if (u.stored_path)
    try {
      fs.unlinkSync(u.stored_path);
    } catch {
      /* already gone */
    }
  return true;
}

export function setUploadAsOf(id, isoDate) {
  const d = parseAnyDate(isoDate);
  if (d == null) throw new Error('Invalid date');
  stmt('UPDATE uploads SET as_of=? WHERE id=?').run(d, id);
}
