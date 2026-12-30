// v2 tests: Math engine sanity + zero hindsight, frozen ledger grading, blend/divergence,
// tax set-off, macro feed TTL/offline fallback, and sandbox isolation from real uploads.
// Runs on a throwaway synthetic database; never touches data/ or the network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-v2-'));
process.env.MF_DATA_DIR = TMP;
const ROOT = path.resolve(import.meta.dirname, '..');

const { openDb, stmt, kv, tx, loadSeries } = await import('../src/db.js');
openDb();
const { classify, displayName } = await import('../src/data/universe.js');
const { dayFromYMD, todayIST } = await import('../src/util/dates.js');
const { buildPanel, mathForecast, realisedAt, gridIndex } = await import('../src/engine/math.js');
const { writeLedger, gradeLedger } = await import('../src/engine/ledger.js');
const { tracksFor, divergence } = await import('../src/engine/tracks.js');
const { computeTax } = await import('../src/portfolio/sellplan.js');
const { refreshFeeds, macroSnapshot, putMacro } = await import('../src/data/macro.js');
const { navAt } = await import('../src/engine/metrics.js');
const { getSettings } = await import('../src/config.js');

/* --------------------------------------------------------- synthetic market */
function rng(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const START = dayFromYMD(2014, 0, 3);
const END = dayFromYMD(2026, 11, 18);
const FUNDS = [
  { code: 120716, name: 'UTI Nifty 50 Index Fund - Direct Plan - Growth', cat: 'Other Scheme - Index Funds', beta: 1, alpha: 0, idio: 0.001 },
  ...[1, 2, 3, 4, 5].map((i) => ({ code: 900000 + i, name: `Test Large Cap Fund ${i} - Direct Plan - Growth`, cat: 'Equity Scheme - Large Cap Fund', beta: 0.9 + i * 0.03, alpha: (i - 3) * 0.0002, idio: 0.006 })),
  ...[1, 2, 3, 4, 5].map((i) => ({ code: 900010 + i, name: `Test Small Cap Fund ${i} - Direct Plan - Growth`, cat: 'Equity Scheme - Small Cap Fund', beta: 1.15, alpha: (i - 3) * 0.0003, idio: 0.01, small: true })),
  { code: 900020, name: 'Test Young Small Cap Fund - Direct Plan - Growth', cat: 'Equity Scheme - Small Cap Fund', beta: 1.2, alpha: 0, idio: 0.01, small: true, from: END - 200 },
  { code: 900030, name: 'Test Closed Large Cap Fund - Direct Plan - Growth', cat: 'Equity Scheme - Large Cap Fund', beta: 1, alpha: -0.001, idio: 0.006, to: dayFromYMD(2020, 5, 30), dead: true },
  { code: 900040, name: 'Test Outlier Large Cap Fund - Direct Plan - Growth', cat: 'Equity Scheme - Large Cap Fund', beta: 1, alpha: 0, idio: 0.006, outlier: true },
];
{
  const r = rng(42);
  const mkt = [];
  const small = [];
  for (let d = START; d <= END; d += 7) {
    mkt.push(0.0022 + 0.024 * gauss(r));
    small.push(0.0005 + 0.012 * gauss(r));
  }
  tx(() => {
    const insS = stmt(`INSERT INTO schemes(code, isin, name, display_name, amc, category, plan, option, status, nav, nav_day, in_universe, class_json, hist_fetched_at, dead) VALUES(?,?,?,?,?,?,'Direct','Growth',?,?,?,?,?,?,?)`);
    const insN = stmt('INSERT INTO nav(code, d, nav) VALUES(?,?,?)');
    for (const f of FUNDS) {
      const fr = rng(f.code);
      let v = 10;
      let k = 0;
      let last = null;
      for (let d = START; d <= END; d += 7, k++) {
        const lr = f.alpha + f.beta * mkt[k] + (f.small ? small[k] : 0) + f.idio * gauss(fr) + (f.outlier && k === 300 ? Math.log(4) : 0);
        v *= Math.exp(lr);
        if ((f.from && d < f.from) || (f.to && d > f.to)) continue;
        insN.run(f.code, d, v);
        last = [d, v];
      }
      const cls = classify(f.cat, f.name);
      insS.run(f.code, 'INF' + f.code, f.name, displayName(f.name), 'Test AMC', f.cat, f.dead ? 'closed' : 'open', last[1], last[0], f.dead ? 0 : 1, JSON.stringify(cls), Date.now(), f.dead ? 1 : 0);
    }
  });
  kv.set('nav_day', END);
}

/* ------------------------------------------------------------------- math */
test('math: deterministic, ordered bands, edge cases', () => {
  const P = buildPanel();
  const t = P.T - 1;
  const f = P.idx.get(900003);
  const a = mathForecast(P, f, t, { floor: 7, paths: 800 });
  const b = mathForecast(P, f, t, { floor: 7, paths: 800 });
  assert.deepEqual(a[1], b[1]);
  assert.deepEqual(a[5], b[5]);
  for (const h of [1, 2, 5]) {
    const [p10, p50, p90, beat] = a[h];
    assert.ok(p10 <= p50 && p50 <= p90, `ordered ${h}Y`);
    assert.ok(beat >= 0 && beat <= 100);
    assert.ok(p90 - p10 > 0);
  }
  assert.ok(a[1][2] - a[1][0] > a[5][2] - a[5][0], 'annualised ranges narrow with horizon');
  // Young fund (< 1 year): no Math forecast
  assert.equal(mathForecast(P, P.idx.get(900020), t, { paths: 100 }), null);
  // Closed fund: not alive today -> no forecast
  assert.equal(mathForecast(P, P.idx.get(900030), t, { paths: 100 }), null);
  // Missing macro: defaults used and flagged; no valuation adjustment
  assert.equal(a.drivers.rfStale, true);
  assert.equal(a.drivers.val[5], 0);
  // Extreme outlier week: alpha stays capped, outputs finite
  const o = mathForecast(P, P.idx.get(900040), t, { paths: 400 });
  assert.ok(Math.abs(o.drivers.alpha) <= 3.0001);
  for (const h of [1, 2, 5]) assert.ok(o[h].every((x) => Number.isFinite(x)));
});

test('math: zero hindsight (forecast from a truncated history is identical)', () => {
  const full = buildPanel();
  const t = gridIndex(full, dayFromYMD(2019, 2, 31));
  const cut = full.grid[t];
  const trunc = buildPanel({
    seriesOf: (code) => {
      const s = loadSeries(code);
      let n = 0;
      while (n < s.d.length && s.d[n] <= cut) n++;
      return { d: s.d.slice(0, n), v: s.v.slice(0, n) };
    },
  });
  for (const code of [900002, 900013, 120716]) {
    const a = mathForecast(full, full.idx.get(code), t, { floor: 7, paths: 500 });
    const b = mathForecast(trunc, trunc.idx.get(code), t, { floor: 7, paths: 500 });
    assert.ok(a && b, `forecast exists for ${code}`);
    for (const h of [1, 2, 5]) assert.deepEqual(a[h], b[h], `${code} ${h}Y uses no future data`);
  }
  // The closed fund is graded with peer returns after it disappears (no survivorship gap)
  const tc = gridIndex(full, dayFromYMD(2019, 11, 31));
  assert.ok(Number.isFinite(realisedAt(full, full.idx.get(900030), tc, 1)));
});

/* ------------------------------------------------------------------ ledger */
test('ledger: append-only and graded on the exact window', () => {
  const madeOn = END - 400;
  const s = loadSeries(900001);
  const nav = navAt(s, madeOn, 10);
  writeLedger(madeOn, [{ code: 900001, engine: 'math', h: 1, p: [-5, 10, 25, 60], nav, ver: 'v2' }]);
  writeLedger(madeOn, [{ code: 900001, engine: 'math', h: 1, p: [-1, 99, 120, 99], nav, ver: 'v2' }]);
  const row = stmt("SELECT p50 FROM forecast_ledger WHERE code=900001 AND engine='math' AND horizon=1").get();
  assert.equal(row.p50, 10, 'first frozen forecast is kept');
  const g = gradeLedger().graded.find((x) => x.code === 900001 && x.engine === 'math' && x.horizon === 1);
  const expected = (navAt(s, madeOn + Math.round(365.25), 10) / nav - 1) * 100;
  assert.ok(g.matured);
  assert.ok(Math.abs(g.real - expected) < 1e-9, 'realised uses the NAV at maturity, not today');
  const today = (s.v[s.v.length - 1] / nav - 1) * 100;
  assert.notEqual(Math.round(g.real * 100), Math.round(today * 100));
});

/* ------------------------------------------------------------------ tracks */
test('tracks: blend and divergence thresholds', () => {
  const s = getSettings();
  const row = { q: { 1: [0, 10, 20, 70], 2: [2, 10, 18, 75], 5: [5, 10, 15, 85], conf: 'high' } };
  const ai = { 1: [-2, 7, 16], 2: [3, 12.4, 20], 5: [6, 10.5, 14], conf: 'high', stance: 'hold', at: Date.now(), run: 1 };
  const tr = tracksFor(row, ai, s, 0.5);
  assert.deepEqual(tr.b[1].slice(0, 3), [-1, 8.5, 18]);
  assert.equal(tr.div[1].tag, 'diverges'); // -3.0 >= 3
  assert.equal(tr.div[2].tag, null); // 2.4 < 2.5
  assert.equal(tr.div[5].tag, 'aligned'); // 0.5 < 1
  assert.equal(divergence(row.q, null, s)[1], undefined);
});

/* --------------------------------------------------------------------- tax */
test('tax: set-off rules, exemption and cess', () => {
  const s = getSettings();
  // ST loss offsets equity LT gain; the exemption covers the first 1.25L
  assert.equal(computeTax({ eqLT: 200000, eqST: -50000 }, s, 125000).tax, Math.round(25000 * 0.125 * 1.04));
  // LT loss can NOT offset short-term gains
  assert.equal(computeTax({ eqST: 100000, eqLT: -50000 }, s, 125000).tax, Math.round(100000 * 0.2 * 1.04));
  // Non-equity LT gains get no exemption
  assert.equal(computeTax({ oLT: 10000 }, s, 125000).tax, Math.round(10000 * 0.125 * 1.04));
  // Fully inside the exemption: zero
  assert.equal(computeTax({ eqLT: 120000 }, s, 125000).tax, 0);
});

/* ------------------------------------------------------------------- feeds */
test('feeds: offline keeps last values, flags stale, respects TTL', async () => {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('offline');
  };
  try {
    putMacro([['rf10', todayIST() - 200, 7.1]]);
    await refreshFeeds({ force: true });
    const first = calls;
    assert.ok(first >= 5, 'every feed tried once');
    const snap = macroSnapshot();
    assert.ok(snap.feeds.every((f) => f.status === 'error'));
    assert.equal(snap.rf10.v, 7.1, 'last value kept');
    assert.equal(snap.rf10.stale, true);
    await refreshFeeds();
    assert.equal(calls, first, 'TTL: no refetch inside the window');
  } finally {
    globalThis.fetch = realFetch;
  }
});

/* ------------------------------------------------------- sandbox isolation */
test('sandbox: real uploads exit the sandbox and never mix with it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-sbx-'));
  fs.copyFileSync(path.join(TMP, 'mf.db'), path.join(dir, 'mf.db'));
  for (const ext of ['-wal', '-shm']) if (fs.existsSync(path.join(TMP, 'mf.db' + ext))) fs.copyFileSync(path.join(TMP, 'mf.db' + ext), path.join(dir, 'mf.db' + ext));
  const PORT = 4398;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: { ...process.env, MF_DATA_DIR: dir, PORT: String(PORT), MF_OFFLINE: '1' }, stdio: 'ignore' });
  const base = `http://localhost:${PORT}/api`;
  const call = async (p, opts = {}) => {
    const r = await fetch(base + p, { ...opts, headers: { 'x-mf': '1', ...(opts.json ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) }, body: opts.json ? JSON.stringify(opts.json) : opts.body });
    return r.json();
  };
  try {
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(base + '/status');
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    await call('/portfolio/book', { method: 'POST', json: { book: 'draft' } });
    await call('/sandbox/draft', { method: 'POST', json: { code: 900003, amount: 50000, since: '2024-01-15' } });
    let pf = await call('/portfolio');
    assert.equal(pf.book, 'draft');
    assert.equal(pf.pf.holdings.length, 1);
    const fixture = fs.readFileSync(path.join(ROOT, 'test/fixtures/holdings_2026-12-22.xlsx'));
    const up = await call('/portfolio/upload', { method: 'POST', headers: { 'x-filename': 'holdings_2026-12-22.xlsx' }, body: fixture });
    assert.equal(up.kind, 'holdings');
    pf = await call('/portfolio');
    assert.equal(pf.book, 'real', 'a real upload exits the sandbox');
    assert.equal(pf.pf.holdings.length, 3, 'real book shows only uploaded holdings');
    const draft = await call('/sandbox/draft');
    assert.equal(draft.length, 1, 'draft kept, untouched');
    await call('/admin/shutdown', { method: 'POST' });
    await new Promise((r) => setTimeout(r, 400));
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(dir, 'mf.db'));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM holdings_snap WHERE code = 900003').get().n, 0, 'no sandbox rows in real tables');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sandbox_holdings WHERE book='draft'").get().n, 1);
    db.close();
  } finally {
    child.kill();
  }
});
