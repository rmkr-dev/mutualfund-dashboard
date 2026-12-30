// One-time history backfill for honest backtests, trickled gently (~1 request / 14 s, ~2 hours):
//   1. NSE month-end index valuation files since 2012 -> point-in-time valuation regime
//   2. USD/INR history (FRED) -> INR drift for international funds
//   3. NAV histories of closed / merged direct-plan equity & hybrid funds (mfapi.in) -> removes
//      survivorship bias. Stored weekly only, flagged dead=1, never shown in Market.
// Resumable: progress lives in the DB, so restarts simply continue.
import { kv, stmt, tx } from '../db.js';
import { log } from '../log.js';
import { dayFromYMD, isoFromDay, parseAnyDate, todayIST, ymdFromDay } from '../util/dates.js';
import { fetchText, nseUrl, parseNseIndexCsv, putMacro, series } from './macro.js';
import { classify, displayName } from './universe.js';

const GAP_MS = 14000;
const FIRST_YEAR = 2012;
const EQUITYISH = /equity|cap|flexi|multi|value|contra|focus|elss|tax sav|hybrid|balanced|index|nifty|sensex|fof|fund of fund|opportunit|thematic|infra|bank|pharma|tech|consum|advantage|arbitrage|dividend yield/i;
const DEBTISH = /debt|liquid|overnight|gilt|bond|money market|duration|credit|fmp|fixed maturity|interval|banking & psu|banking and psu|corporate|ultra short|low duration|floater|\betf\b|capital protection|segregated/i;

const state = { running: false, stop: false };

export function backfillState() {
  return { ...kv.get('backfill', { status: 'pending', done: 0, total: 0 }), running: state.running };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function monthDone(y, m) {
  const from = dayFromYMD(y, m, 1);
  const to = dayFromYMD(y, m + 1, 1) - 1;
  const s = series('px.n50');
  return s.d.some((d) => d >= from && d <= to);
}

function lastWeekday(y, m) {
  let d = dayFromYMD(y, m + 1, 1) - 1;
  while ((d + 4) % 7 === 0 || (d + 4) % 7 === 6) d--;
  return d;
}

function buildQueue() {
  const missing = new Set(kv.get('nse_missing_months', []));
  const today = todayIST();
  const { y: ty, m: tm } = ymdFromDay(today);
  const q = [];
  for (let y = FIRST_YEAR; y <= ty; y++)
    for (let m = 0; m < 12; m++) {
      if (y === ty && m >= tm) break;
      const id = y * 12 + m;
      if (missing.has(id) || monthDone(y, m)) continue;
      q.push({ kind: 'nse', y, m, day: lastWeekday(y, m), tries: 0 });
    }
  if (series('usdinr').d.length < 1000) q.push({ kind: 'fx' });
  const cands = kv.get('dead_candidates', null);
  if (!cands) q.push({ kind: 'list' });
  else {
    const skip = new Set(kv.get('dead_skipped', []));
    const have = new Set(stmt('SELECT code FROM schemes WHERE dead=1').all().map((r) => r.code));
    for (const code of cands) if (!skip.has(code) && !have.has(code)) q.push({ kind: 'fund', code });
  }
  return q;
}

async function doItem(it, q) {
  if (it.kind === 'nse') {
    try {
      const { rows } = parseNseIndexCsv(await fetchText(nseUrl(it.day)));
      if (!rows.length) throw Object.assign(new Error('empty'), { status: 404 });
      putMacro(rows);
    } catch (e) {
      if (e.status !== 404) throw e;
      // Holiday or missing file: step back to the previous weekday (max 6 tries per month)
      if (it.tries < 5) {
        let d = it.day - 1;
        while ((d + 4) % 7 === 0 || (d + 4) % 7 === 6) d--;
        q.unshift({ ...it, day: d, tries: it.tries + 1 });
      } else kv.set('nse_missing_months', [...kv.get('nse_missing_months', []), it.y * 12 + it.m]);
    }
    return;
  }
  if (it.kind === 'fx') {
    const text = await fetchText('https://fred.stlouisfed.org/graph/fredgraph.csv?id=DEXINUS&cosd=2011-01-01');
    const rows = [];
    for (const line of text.trim().split(/\r?\n/).slice(1)) {
      const [date, val] = line.split(',');
      const d = parseAnyDate(date);
      const v = parseFloat(val);
      if (d != null && Number.isFinite(v)) rows.push(['usdinr', d, v]);
    }
    putMacro(rows);
    return;
  }
  if (it.kind === 'list') {
    const list = JSON.parse(await fetchText('https://api.mfapi.in/mf', 90000));
    const live = new Set(stmt('SELECT code FROM schemes').all().map((r) => r.code));
    const cands = list
      .filter((s) => /direct/i.test(s.schemeName) && /growth/i.test(s.schemeName) && !/idcw|dividend|bonus|payout/i.test(s.schemeName))
      .filter((s) => EQUITYISH.test(s.schemeName) && !DEBTISH.test(s.schemeName) && !live.has(Number(s.schemeCode)))
      .map((s) => Number(s.schemeCode));
    kv.set('dead_candidates', cands);
    for (const code of cands) q.push({ kind: 'fund', code });
    return;
  }
  if (it.kind === 'fund') {
    let j;
    try {
      j = JSON.parse(await fetchText(`https://api.mfapi.in/mf/${it.code}`, 60000));
    } catch (e) {
      if (e.status === 404 || e instanceof SyntaxError) return skip(it.code);
      throw e;
    }
    const meta = j?.meta || {};
    const cls = classify(meta.scheme_category || '', meta.scheme_name || '');
    const pts = (j?.data || [])
      .map((x) => [parseAnyDate(x.date), parseFloat(x.nav)])
      .filter(([d, v]) => d != null && v > 0)
      .sort((a, b) => a[0] - b[0]);
    if (!cls || pts.length < 260) return skip(it.code);
    // Weekly only (last NAV of each week) keeps the DB lean; the backtest runs on a weekly grid
    const weekly = [];
    for (let i = 0; i < pts.length; i++) if (i === pts.length - 1 || Math.floor((pts[i + 1][0] + 4) / 7) !== Math.floor((pts[i][0] + 4) / 7)) weekly.push(pts[i]);
    const last = pts[pts.length - 1];
    tx(() => {
      stmt(
        `INSERT INTO schemes(code, isin, name, display_name, amc, category, plan, option, status, nav, nav_day, in_universe, class_json, hist_fetched_at, hist_start, dead)
         VALUES(?,?,?,?,?,?,'Direct','Growth','closed',?,?,0,?,?,?,1)
         ON CONFLICT(code) DO NOTHING`,
      ).run(it.code, meta.isin_growth || null, meta.scheme_name || '', displayName(meta.scheme_name || ''), meta.fund_house || '', meta.scheme_category || '', last[1], last[0], JSON.stringify(cls), Date.now(), pts[0][0]);
      const ins = stmt('INSERT OR IGNORE INTO nav(code, d, nav) VALUES(?,?,?)');
      for (const [d, v] of weekly) ins.run(it.code, d, v);
    });
  }
}

function skip(code) {
  kv.set('dead_skipped', [...kv.get('dead_skipped', []), code]);
}

/** Start (or resume) the backfill in the background. onDone fires once when everything is in. */
export function startBackfill(onDone) {
  const st = kv.get('backfill', null);
  if (state.running || st?.status === 'done') return false;
  state.running = true;
  state.stop = false;
  (async () => {
    const q = buildQueue();
    const prev = kv.get('backfill', {});
    const startedAt = prev.startedAt || Date.now();
    let done = prev.done || 0;
    let errors = 0;
    const save = (extra = {}) => kv.set('backfill', { status: 'running', startedAt, done, total: done + q.length, errors, ...extra });
    save();
    log.info(`backfill: ${q.length} requests queued (~${Math.round((q.length * GAP_MS) / 60000)} min at 1 per ${GAP_MS / 1000}s)`);
    while (q.length && !state.stop) {
      const it = q.shift();
      try {
        await doItem(it, q);
      } catch (e) {
        errors++;
        log.warn(`backfill ${it.kind}${it.code ? ' ' + it.code : ''}: ${e.message}`);
        if (!it.retried) q.push({ ...it, retried: true }); // one retry at the end
      }
      done++;
      save({ phase: it.kind, lastAt: Date.now() });
      if (q.length) await sleep(GAP_MS);
    }
    if (!state.stop) {
      kv.set('backfill', { status: 'done', startedAt, finishedAt: Date.now(), done, total: done, errors });
      log.info(`backfill: complete (${done} requests, ${errors} errors)`);
      onDone?.();
    }
  })()
    .catch((e) => log.error('backfill crashed', e))
    .finally(() => (state.running = false));
  return true;
}

export function stopBackfill() {
  state.stop = true;
}

export { isoFromDay };
