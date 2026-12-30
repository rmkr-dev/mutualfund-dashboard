// Your portfolio as of the latest upload: holdings, FIFO tax lots, XIRR, realised gains,
// projections, snapshot history and funds you have exited.
import { getSettings } from '../config.js';
import { kv, loadSeries, stmt } from '../db.js';
import { finalProjection, getAi, getRow } from '../engine/market.js';
import { navAt } from '../engine/metrics.js';
import { fyOf, isoFromDay, todayIST } from '../util/dates.js';
import { sandboxSource } from './sandbox.js';

/* --------------------------------------------------------------- books */
// "real" = your Zerodha Console uploads. "sample" / "draft" = sandbox books that live only in
// sandbox_holdings or in memory. Every function below reads through one source, so the two
// can never mix.
export const BOOKS = ['real', 'sample', 'draft'];
export function currentBook() {
  const b = kv.get('pf_mode', 'real');
  return BOOKS.includes(b) ? b : 'real';
}
export function setBook(book) {
  if (!BOOKS.includes(book)) throw Object.assign(new Error('Unknown portfolio book'), { status: 400 });
  kv.set('pf_mode', book);
  // Leaving a book: drop its portfolio alerts (guardrails, tax windows); fund alerts stay
  stmt(`UPDATE alerts SET dismissed_at=? WHERE dismissed_at IS NULL AND kind IN ('health','guardrail','tax') AND akey NOT LIKE ?`).run(Date.now(), `%:${book}:%`);
  // Back to the real book: sandbox-tagged fund alerts no longer apply
  if (book === 'real') stmt(`UPDATE alerts SET dismissed_at=? WHERE dismissed_at IS NULL AND tags LIKE '%"sandbox"%'`).run(Date.now());
  return book;
}
function realSource() {
  return {
    book: 'real',
    baseHoldings,
    tradesFor,
    tradeGroups: () => stmt('SELECT DISTINCT isin, code FROM trades').all(),
    hasTrades: () => !!stmt('SELECT 1 FROM trades LIMIT 1').get(),
    exited: (snap) => exitedFunds(snap),
  };
}
export function sourceFor(book = currentBook()) {
  return book === 'real' ? realSource() : sandboxSource(book);
}

/** XIRR (% p.a.) for cash flows [{d: day, amt}] where outflows are negative. */
export function xirr(flows) {
  if (flows.length < 2 || !flows.some((f) => f.amt < 0) || !flows.some((f) => f.amt > 0)) return null;
  const d0 = Math.min(...flows.map((f) => f.d));
  const f = (r) => flows.reduce((a, x) => a + x.amt / Math.pow(1 + r, (x.d - d0) / 365), 0);
  let lo = -0.99;
  let hi = 10;
  let flo = f(lo);
  const fhi = f(hi);
  if (flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (Math.abs(fm) < 1e-6) return mid * 100;
    if (fm * flo < 0) hi = mid;
    else {
      lo = mid;
      flo = fm;
    }
  }
  return ((lo + hi) / 2) * 100;
}

export function ltThresholdDays(taxClass, settings = getSettings()) {
  const months = taxClass === 'equity' ? settings.tax.ltMonthsEquity : settings.tax.ltMonthsOther;
  return Math.round((months * 365) / 12);
}

function taxClassOf(code) {
  const row = code ? getRow(code) : null;
  if (row) return row.tax;
  const s = code ? stmt('SELECT class_json FROM schemes WHERE code=?').get(code) : null;
  return s?.class_json ? JSON.parse(s.class_json).taxClass : 'other';
}

/** FIFO over a fund's trades (Indian MF redemptions are FIFO). */
export function fifo(trades, taxClass, settings = getSettings()) {
  const lots = [];
  const realized = [];
  const ltDays = ltThresholdDays(taxClass, settings);
  for (const t of [...trades].sort((a, b) => a.d - b.d || (a.side === 'buy' ? -1 : 1))) {
    const price = t.price ?? (t.amount && t.units ? t.amount / t.units : 0);
    if (t.side === 'buy') lots.push({ d: t.d, units: t.units, price, known: true });
    else {
      let left = t.units;
      while (left > 1e-6 && lots.length) {
        const lot = lots[0];
        const take = Math.min(left, lot.units);
        realized.push({ d: t.d, buyD: lot.d, units: take, buy: lot.price, sell: price, gain: take * (price - lot.price), lt: t.d - lot.d > ltDays, taxClass });
        lot.units -= take;
        left -= take;
        if (lot.units <= 1e-6) lots.shift();
      }
    }
  }
  return { lots, realized };
}

function tradesFor(isin, code) {
  return stmt('SELECT d, side, units, price, amount FROM trades WHERE (isin=? AND isin IS NOT NULL) OR (code=? AND code IS NOT NULL) ORDER BY d').all(isin || '', code || -1);
}

/** Lots that reconcile the tradebook with the holdings snapshot. */
function lotsFor(h, taxClass, settings, src) {
  const trades = src.tradesFor(h.isin, h.code);
  if (!trades.length) {
    const lots = [];
    if (h.lt_units != null && h.lt_units > 0) {
      lots.push({ d: null, units: Math.min(h.lt_units, h.units), price: h.avg_cost, known: false, assumedLT: true });
      if (h.units - h.lt_units > 1e-6) lots.push({ d: null, units: h.units - h.lt_units, price: h.avg_cost, known: false, assumedLT: false });
    } else lots.push({ d: null, units: h.units, price: h.avg_cost, known: false });
    return { lots, realized: [], source: 'snapshot', trades };
  }
  const { lots, realized } = fifo(trades, taxClass, settings);
  const sum = lots.reduce((a, l) => a + l.units, 0);
  const tol = Math.max(0.01, h.units * 0.005);
  if (Math.abs(sum - h.units) <= tol) return { lots, realized, source: 'trades', trades };
  if (sum > h.units) {
    // Snapshot shows fewer units: assume the oldest were redeemed (FIFO)
    let extra = sum - h.units;
    while (extra > 1e-6 && lots.length) {
      const take = Math.min(extra, lots[0].units);
      lots[0].units -= take;
      extra -= take;
      if (lots[0].units <= 1e-6) lots.shift();
    }
    return { lots, realized, source: 'partial', trades };
  }
  // Snapshot has more units than the tradebook explains: add an undated lot for the rest
  const missing = h.units - sum;
  const knownCost = lots.reduce((a, l) => a + l.units * l.price, 0);
  const missingCost = (h.invested ?? h.units * (h.avg_cost ?? 0)) - knownCost;
  lots.unshift({ d: null, units: missing, price: missingCost > 0 ? missingCost / missing : h.avg_cost ?? 0, known: false });
  return { lots, realized, source: 'partial', trades };
}

export function latestSnapshot() {
  return stmt(`SELECT * FROM uploads WHERE kind='holdings' ORDER BY as_of DESC, id DESC LIMIT 1`).get() || null;
}

/** Holdings rows of the latest snapshot, or (if only tradebooks were uploaded) derived from trades. */
function baseHoldings() {
  const snap = latestSnapshot();
  if (snap) return { snap, rows: stmt('SELECT * FROM holdings_snap WHERE upload_id=?').all(snap.id) };
  const byIsin = new Map();
  for (const t of stmt('SELECT * FROM trades ORDER BY d').all()) {
    const k = t.isin || 'CODE:' + t.code;
    if (!byIsin.has(k)) byIsin.set(k, { isin: k, code: t.code, name: t.name, trades: [] });
    byIsin.get(k).trades.push(t);
  }
  const rows = [];
  for (const g of byIsin.values()) {
    const { lots } = fifo(g.trades, taxClassOf(g.code));
    const units = lots.reduce((a, l) => a + l.units, 0);
    if (units < 0.001) continue;
    const invested = lots.reduce((a, l) => a + l.units * l.price, 0);
    rows.push({ isin: g.isin, code: g.code, name: g.name, units, lt_units: null, avg_cost: invested / units, invested });
  }
  return { snap: null, rows };
}

export function realizedGains(settings = getSettings(), src = sourceFor()) {
  const out = [];
  const groups = src.tradeGroups();
  for (const g of groups) {
    const tc = taxClassOf(g.code);
    const { realized } = fifo(src.tradesFor(g.isin, g.code), tc, settings);
    for (const r of realized) out.push({ ...r, code: g.code, isin: g.isin });
  }
  return out;
}

export function realizedForFy(fy, settings = getSettings(), src = sourceFor()) {
  const all = realizedGains(settings, src).filter((r) => r.d >= fy.start && r.d <= fy.end);
  const sum = (f) => all.filter(f).reduce((a, r) => a + r.gain, 0);
  const computed = {
    equityLT: sum((r) => r.taxClass === 'equity' && r.lt),
    equityST: sum((r) => r.taxClass === 'equity' && !r.lt),
    otherLT: sum((r) => r.taxClass !== 'equity' && r.lt),
    otherST: sum((r) => r.taxClass !== 'equity' && !r.lt),
    count: all.length,
  };
  const manual = src.book === 'real' ? kv.get(`realized_ltcg_${fy.key}`, null) : null;
  return { ...computed, manualEquityLT: manual, effectiveEquityLT: manual != null ? manual : computed.equityLT };
}

export function getPortfolio({ book } = {}) {
  const settings = getSettings();
  const today = todayIST();
  const src = sourceFor(book);
  const { snap, rows } = src.baseHoldings();
  const holdings = [];
  let allFlows = [];
  let flowsComplete = rows.length > 0;
  for (const h of rows) {
    const row = h.code ? getRow(h.code) : null;
    const scheme = h.code ? stmt('SELECT nav, nav_day, display_name, amc FROM schemes WHERE code=?').get(h.code) : null;
    const nav = row?.nav ?? scheme?.nav ?? h.avg_cost ?? 0;
    const tc = row?.tax ?? taxClassOf(h.code);
    const avg = h.avg_cost ?? (h.invested && h.units ? h.invested / h.units : 0);
    const invested = h.invested ?? h.units * avg;
    const value = h.units * nav;
    const { lots, source, trades } = lotsFor({ ...h, avg_cost: avg, invested }, tc, settings, src);
    const ltDays = ltThresholdDays(tc, settings);
    const elssLock = row?.fl?.elss ? settings.tax.elssLockYears * 365 : 0;
    let ltUnits = 0;
    let stUnits = 0;
    let unknownUnits = 0;
    let ltGain = 0;
    let stGain = 0;
    let lockedUnits = 0;
    const lotView = lots.map((l) => {
      const age = l.d != null ? today - l.d : null;
      const isLT = l.d != null ? age > ltDays : l.assumedLT === true ? true : l.assumedLT === false ? false : null;
      const locked = elssLock && l.d != null ? age < elssLock : false;
      const g = l.units * (nav - l.price);
      if (isLT === true) {
        ltUnits += l.units;
        ltGain += g;
      } else if (isLT === false) {
        stUnits += l.units;
        stGain += g;
      } else unknownUnits += l.units;
      if (locked) lockedUnits += l.units;
      return { d: l.d, date: isoFromDay(l.d), units: l.units, price: l.price, gain: g, lt: isLT, locked, ltOn: l.d != null ? isoFromDay(l.d + ltDays + 1) : null };
    });
    let fx = null;
    if (source === 'trades' && trades.length) {
      const flows = trades.map((t) => ({ d: t.d, amt: (t.side === 'buy' ? -1 : 1) * (t.amount ?? t.units * (t.price ?? 0)) }));
      flows.push({ d: today, amt: value });
      fx = xirr(flows);
      allFlows = allFlows.concat(flows);
    } else flowsComplete = false;
    const proj = row ? finalProjection(row) : null;
    const projValue = {};
    if (proj) for (const y of [1, 2, 5]) if (proj[y]) projValue[y] = proj[y].slice(0, 3).map((r) => value * Math.pow(1 + r / 100, y));
    const ai = h.code ? getAi(h.code) : null;
    holdings.push({
      code: h.code,
      isin: h.isin,
      name: row?.n || scheme?.display_name || h.name,
      amc: row?.amc || scheme?.amc || '',
      cat: row?.cat || 'Unmatched',
      bucket: row?.b || 'flexi_multi',
      tax: tc,
      fl: row?.fl || {},
      units: h.units,
      avg,
      invested,
      nav,
      navDay: row?.navDay ?? scheme?.nav_day,
      value,
      gain: value - invested,
      gainPct: invested ? ((value - invested) / invested) * 100 : null,
      dayChange: row?.dayChg != null ? value - value / (1 + row.dayChg / 100) : 0,
      ltUnits,
      stUnits,
      unknownUnits,
      ltGain,
      stGain,
      lockedUnits,
      lots: lotView,
      lotsSource: source,
      xirr: fx,
      proj,
      projValue,
      stance: ai?.stance || null,
      why: ai?.why || null,
      r: row?.r || null,
      vol: row?.vol ?? null,
      mdd: row?.mdd ?? null,
      dip52: row?.dip52 ?? null,
      catRank1y: row?.catRank1y ?? null,
      matched: !!h.code,
    });
  }
  const totalValue = holdings.reduce((a, h) => a + h.value, 0);
  for (const h of holdings) h.weight = totalValue ? (h.value / totalValue) * 100 : 0;
  holdings.sort((a, b) => b.value - a.value);

  const totals = {
    invested: holdings.reduce((a, h) => a + h.invested, 0),
    value: totalValue,
    dayChange: holdings.reduce((a, h) => a + h.dayChange, 0),
    ltGain: holdings.reduce((a, h) => a + (h.tax === 'equity' ? h.ltGain : 0), 0),
    funds: holdings.length,
  };
  totals.gain = totals.value - totals.invested;
  totals.gainPct = totals.invested ? (totals.gain / totals.invested) * 100 : null;
  if (allFlows.length) {
    // merge today's terminal values into one flow
    totals.xirr = xirr(allFlows);
    totals.xirrComplete = flowsComplete;
  }
  totals.proj = {};
  for (const y of [1, 2, 5]) {
    const t = [0, 0, 0];
    let ok = false;
    for (const h of holdings) {
      const pv = h.projValue[y];
      if (pv) {
        ok = true;
        for (let k = 0; k < 3; k++) t[k] += pv[k];
      } else for (let k = 0; k < 3; k++) t[k] += h.value;
    }
    if (ok) totals.proj[y] = t;
  }
  const weightedBase = (y) => {
    let w = 0;
    let s = 0;
    for (const h of holdings)
      if (h.proj?.[y]) {
        w += h.value;
        s += h.value * h.proj[y][1];
      }
    return w ? s / w : null;
  };
  totals.expected = { 1: weightedBase(1), 2: weightedBase(2), 5: weightedBase(5) };

  return {
    asOf: snap ? isoFromDay(snap.as_of) : null,
    snapshotId: snap?.id ?? null,
    snapshotFile: snap?.filename ?? null,
    source: snap ? 'holdings' : holdings.length ? 'tradebook' : 'none',
    hasTrades: src.hasTrades(),
    book: src.book,
    holdings,
    totals,
    exited: src.exited(snap),
    navDay: kv.get('nav_day', null),
  };
}

function exitedFunds(latest) {
  if (!latest) return [];
  const snaps = stmt(`SELECT id, as_of FROM uploads WHERE kind='holdings' ORDER BY as_of, id`).all();
  const current = new Set(stmt('SELECT isin FROM holdings_snap WHERE upload_id=?').all(latest.id).map((r) => r.isin));
  const lastSeen = new Map();
  for (const s of snaps) for (const r of stmt('SELECT isin, code, name, units, invested FROM holdings_snap WHERE upload_id=?').all(s.id)) lastSeen.set(r.isin, { ...r, asOf: s.as_of, snapId: s.id });
  const out = [];
  for (const [isin, r] of lastSeen) {
    if (current.has(isin)) continue;
    const confirmed = snaps.find((s) => s.as_of > r.asOf || (s.as_of === r.asOf && s.id > r.snapId));
    out.push({ isin, code: r.code, name: r.name, lastUnits: r.units, lastInvested: r.invested, lastSeen: isoFromDay(r.asOf), exitConfirmed: confirmed ? isoFromDay(confirmed.as_of) : null });
  }
  return out;
}

/** Invested vs value at each snapshot date, plus today. */
export function snapshotHistory() {
  const snaps = stmt(`SELECT id, filename, as_of, uploaded_at FROM uploads WHERE kind='holdings' ORDER BY as_of, id`).all();
  const seriesCache = new Map();
  const series = (code) => {
    if (!seriesCache.has(code)) seriesCache.set(code, loadSeries(code));
    return seriesCache.get(code);
  };
  return snaps.map((s) => {
    const rows = stmt('SELECT code, name, units, invested FROM holdings_snap WHERE upload_id=?').all(s.id);
    let value = 0;
    let invested = 0;
    for (const r of rows) {
      invested += r.invested ?? 0;
      const nav = r.code ? navAt(series(r.code), s.as_of, 15) : null;
      value += nav ? nav * r.units : r.invested ?? 0;
    }
    return { id: s.id, file: s.filename, asOf: isoFromDay(s.as_of), funds: rows.length, invested, value, holdings: rows };
  });
}

export function fyInfo() {
  const fy = fyOf(todayIST());
  return { ...fy, startIso: isoFromDay(fy.start), endIso: isoFromDay(fy.end), daysLeft: fy.end - todayIST() };
}
