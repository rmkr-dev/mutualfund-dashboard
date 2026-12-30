// Sandbox books, fully isolated from your real Zerodha uploads (they never touch uploads,
// holdings_snap or trades):
//  - "sample": a deterministic Rs 6L demo portfolio: 36 monthly SIPs into one top-ranked fund per
//    target-mix bucket, bought at real historical NAVs. Fund picks are frozen on first use.
//  - "draft": your manual what-if holdings (fund + amount + since date, or units).
import { getSettings } from '../config.js';
import { loadSeries, stmt, tx } from '../db.js';
import { finalProjection, getRows } from '../engine/market.js';
import { dayFromYMD, todayIST, ymdFromDay } from '../util/dates.js';

export const SAMPLE_TOTAL = 600000;
const SAMPLE_MONTHS = 36;

/** First NAV on or after `day` (within a week): the price a purchase on that day gets. */
function navOnOrAfter(s, day) {
  let lo = 0;
  let hi = s.d.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (s.d[m] >= day) {
      ans = m;
      hi = m - 1;
    } else lo = m + 1;
  }
  if (ans < 0 || s.d[ans] - day > 7) return null;
  return { d: s.d[ans], v: s.v[ans] };
}

/** Create the sample book once (frozen picks), using the deterministic Math engine for selection. */
export function ensureSample() {
  const have = stmt("SELECT COUNT(*) n FROM sandbox_holdings WHERE book='sample'").get().n;
  if (have) return have;
  const s = getSettings();
  const { y, m } = ymdFromDay(todayIST());
  const since = dayFromYMD(y, m - SAMPLE_MONTHS, 1);
  const rows = getRows().filter((r) => r.el && !r.fl.elss && !r.fl.out && r.age >= 4.2);
  const picks = [];
  const amcs = new Set();
  for (const [bucket, pct] of Object.entries(s.targetMix)) {
    if (!(pct > 0)) continue;
    // Top Math pick per bucket, one fund house per pick (a realistic, diversified sample)
    const ranked = rows
      .filter((r) => r.b === bucket)
      .map((r) => ({ r, p: finalProjection(r, 'math')?.[5]?.[1] ?? -99 }))
      .sort((a, b) => b.p - a.p || a.r.c - b.r.c);
    const best = ranked.find((x) => !amcs.has(x.r.amc)) || ranked[0];
    if (best) {
      amcs.add(best.r.amc);
      picks.push({ code: best.r.c, amount: Math.round((SAMPLE_TOTAL * pct) / 100) });
    }
  }
  tx(() => {
    const ins = stmt('INSERT OR REPLACE INTO sandbox_holdings(book, code, amount, units, since, added_at) VALUES(?,?,?,?,?,?)');
    for (const p of picks) ins.run('sample', p.code, p.amount, null, since, Date.now());
  });
  return picks.length;
}

export function resetSample() {
  stmt("DELETE FROM sandbox_holdings WHERE book='sample'").run();
  return ensureSample();
}

function sampleTrades(code, amount, since) {
  const s = loadSeries(code);
  const per = amount / SAMPLE_MONTHS;
  const { y, m } = ymdFromDay(since);
  const out = [];
  for (let k = 0; k < SAMPLE_MONTHS; k++) {
    const nav = navOnOrAfter(s, dayFromYMD(y, m + k, 5));
    if (!nav) continue;
    out.push({ d: nav.d, side: 'buy', units: per / nav.v, price: nav.v, amount: per });
  }
  return out;
}

function draftTrades(r) {
  const s = loadSeries(r.code);
  const nav = navOnOrAfter(s, r.since ?? todayIST() - 1) || (s.d.length ? { d: s.d[s.d.length - 1], v: s.v[s.v.length - 1] } : null);
  if (!nav) return [];
  const units = r.units > 0 ? r.units : r.amount > 0 ? r.amount / nav.v : 0;
  if (!(units > 0)) return [];
  return [{ d: nav.d, side: 'buy', units, price: nav.v, amount: units * nav.v }];
}

/** A portfolio data source for a sandbox book (same shape as the real one in portfolio.js). */
export function sandboxSource(book) {
  if (book === 'sample') ensureSample();
  const rows = stmt('SELECT code, amount, units, since FROM sandbox_holdings WHERE book=?').all(book);
  const tradesBy = new Map();
  for (const r of rows) {
    const tr = book === 'sample' ? sampleTrades(r.code, r.amount, r.since) : draftTrades(r);
    if (tr.length) tradesBy.set(r.code, tr);
  }
  const info = (code) => stmt('SELECT isin, display_name, name FROM schemes WHERE code=?').get(code) || {};
  const holdingsRows = [];
  for (const [code, tr] of tradesBy) {
    const units = tr.reduce((a, t) => a + t.units, 0);
    const invested = tr.reduce((a, t) => a + t.amount, 0);
    const i = info(code);
    holdingsRows.push({ isin: i.isin || `CODE:${code}`, code, name: i.display_name || i.name || String(code), units, lt_units: null, avg_cost: invested / units, invested });
  }
  return {
    book,
    baseHoldings: () => ({ snap: null, rows: holdingsRows }),
    tradesFor: (isin, code) => tradesBy.get(code) || [],
    tradeGroups: () => [...tradesBy.keys()].map((code) => ({ isin: info(code).isin || `CODE:${code}`, code })),
    hasTrades: () => tradesBy.size > 0,
    exited: () => [],
  };
}

/* ------------------------------------------------------------ draft editing */

export function draftRows() {
  return stmt("SELECT code, amount, units, since FROM sandbox_holdings WHERE book='draft' ORDER BY added_at").all();
}

export function saveDraftRow({ code, amount, units, since }) {
  code = Number(code);
  if (!stmt('SELECT 1 FROM schemes WHERE code=?').get(code)) throw Object.assign(new Error('Unknown fund'), { status: 404 });
  const a = Number(amount) || null;
  const u = Number(units) || null;
  if (!(a > 0) && !(u > 0)) throw Object.assign(new Error('Give an amount or units'), { status: 400 });
  const d = since == null || since === '' ? todayIST() - 365 : Number.isFinite(Number(since)) ? Number(since) : Math.round(Date.parse(String(since) + 'T00:00:00Z') / 86400000);
  stmt('INSERT OR REPLACE INTO sandbox_holdings(book, code, amount, units, since, added_at) VALUES(?,?,?,?,?,?)').run('draft', code, a, u, d, Date.now());
  return draftRows();
}

export function deleteDraftRow(code) {
  stmt("DELETE FROM sandbox_holdings WHERE book='draft' AND code=?").run(Number(code));
  return draftRows();
}

export function clearDraft() {
  stmt("DELETE FROM sandbox_holdings WHERE book='draft'").run();
  return [];
}
