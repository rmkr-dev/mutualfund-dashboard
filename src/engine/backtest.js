// Walk-forward backtest of the Math engine with point-in-time inputs only.
// - Origins: every quarter-end from 2016. At each origin the universe is every fund alive then,
//   including funds that later closed or merged (no survivorship bias); a fund that dies before
//   the horizon ends earns its peer group's return for the missing weeks.
// - Macro inputs (10Y yield, P/E & P/B history) are read as they were known at the origin.
// - Tuning: only the two fund-selection weights (alpha persistence, momentum) are fitted, on
//   origins up to 2019 (1Y outcomes realised by end-2020). Scores are reported separately for
//   origins from 2021, whose outcomes never overlap the tuning window ("out of sample").
// - Baseline: the naive "last 3 years' return" forecast most investors use.
import { getSettings } from '../config.js';
import { kv, stmt, tx } from '../db.js';
import { log } from '../log.js';
import { dayFromYMD, isoFromDay } from '../util/dates.js';
import { DEFAULT_PARAMS, HORIZONS, MATH_VER, WPY, buildPanel, getParams, gridIndex, mathForecast, realisedAt, trailingAt } from './math.js';

const FIRST_ORIGIN = dayFromYMD(2016, 2, 31);
export const IS_END = dayFromYMD(2019, 11, 31);
export const OOS_START = dayFromYMD(2021, 0, 1);
const BT_PATHS = 400;
const yieldLoop = () => new Promise((r) => setImmediate(r));

function quarterOrigins(P) {
  const out = [];
  const lastDay = P.grid[P.T - 1];
  for (let y = 2016; y < 2100; y++)
    for (const m of [2, 5, 8, 11]) {
      const qe = dayFromYMD(y, m + 1, 1) - 1;
      if (qe > lastDay) return out;
      if (qe < FIRST_ORIGIN) continue;
      const t = gridIndex(P, qe);
      if (t > 0) out.push(t);
    }
  return out;
}

function eligibleAt(P, f, t) {
  const c = P.cls[f];
  if (!c || !c.subcat || c.subcat === 'Outside universe') return false;
  if (!Number.isFinite(P.lr[f][t]) && !Number.isFinite(P.lr[f][t - 1])) return false;
  return t - P.first[f] >= 156; // 3-year track record, as in the live ranking
}

function ranks(arr) {
  const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const r = new Array(arr.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const avg = (i + j) / 2;
    for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
    i = j + 1;
  }
  return r;
}
export function spearman(x, y) {
  const n = x.length;
  if (n < 3) return null;
  const rx = ranks(x);
  const ry = ranks(y);
  const mx = (n - 1) / 2;
  let c = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    c += (rx[i] - mx) * (ry[i] - mx);
    vx += (rx[i] - mx) ** 2;
    vy += (ry[i] - mx) ** 2;
  }
  return vx && vy ? c / Math.sqrt(vx * vy) : null;
}

/** Within-category rank correlation, averaged over (origin, category) cells with 5+ funds. */
function withinIC(points, key = 'p50') {
  const cells = new Map();
  for (const p of points) {
    const k = p.origin + '|' + p.cat;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(p);
  }
  let s = 0;
  let w = 0;
  let top = 0;
  let topW = 0;
  for (const list of cells.values()) {
    const xs = list.map((p) => p[key]).filter((v) => v != null);
    if (xs.length !== list.length || list.length < 5) continue;
    const ic = spearman(xs, list.map((p) => p.real));
    if (ic == null) continue;
    s += ic * list.length;
    w += list.length;
    if (list.length >= 10) {
      const sorted = [...list].sort((a, b) => b[key] - a[key]);
      const q = sorted.slice(0, Math.ceil(list.length / 5));
      const mean = (arr) => arr.reduce((x, p) => x + p.real, 0) / arr.length;
      top += (mean(q) - mean(list)) * list.length;
      topW += list.length;
    }
  }
  return { ic: w ? s / w : null, topq: topW ? top / topW : null, cells: w };
}

export function rollup(points, floor) {
  const n = points.length;
  if (!n) return null;
  let ae = 0;
  let bias = 0;
  let cover = 0;
  let nae = 0;
  let nn = 0;
  let brier = 0;
  let bn = 0;
  for (const p of points) {
    ae += Math.abs(p.p50 - p.real);
    bias += p.real - p.p50;
    if (p.p10 != null && p.real >= p.p10 && p.real <= p.p90) cover++;
    if (p.naive != null) {
      nae += Math.abs(p.naive - p.real);
      nn++;
    }
    if (p.beat != null) {
      brier += (p.beat / 100 - (p.real >= floor ? 1 : 0)) ** 2;
      bn++;
    }
  }
  const w = withinIC(points);
  const wn = withinIC(points.filter((p) => p.naive != null), 'naive');
  const r = (x, d = 2) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
  return { n, mae: r(ae / n, 2), bias: r(bias / n, 2), cover: r((cover / n) * 100, 1), ic: r(w.ic, 3), topq: r(w.topq, 2), brier: bn ? r(brier / bn, 3) : null, naive: nn ? { mae: r(nae / nn, 2), ic: r(wn.ic, 3) } : null };
}

/** Fit rho (alpha persistence) and kappa1 (momentum) on in-sample origins, maximising within-category IC. */
function tune(P, origins) {
  const cand = [];
  for (const t of origins) {
    if (P.grid[t] > IS_END) continue;
    for (let f = 0; f < P.codes.length; f++) {
      if (!eligibleAt(P, f, t)) continue;
      const real = realisedAt(P, f, t, 1);
      if (real == null) continue;
      const fc = mathForecast(P, f, t, { paths: 0, horizons: [1] });
      if (!fc) continue;
      cand.push({ origin: P.grid[t], cat: P.cls[f].subcat, real, base: fc._raw.base[1], ca: fc._raw.cred * fc._raw.alphaRaw, momZ: fc._raw.momZ });
    }
  }
  if (cand.length < 500) return null;
  let best = null;
  for (const rho of [0, 0.15, 0.25, 0.35, 0.5])
    for (const kappa1 of [0, 0.5, 0.75, 1.0]) {
      const pts = cand.map((c) => ({ origin: c.origin, cat: c.cat, real: c.real, p50: c.base + Math.max(-3, Math.min(3, rho * c.ca)) + kappa1 * c.momZ }));
      const { ic } = withinIC(pts);
      if (ic == null) continue;
      // prefer simpler (smaller) weights unless the gain is meaningful
      const score = ic - 0.002 * (rho * 2 + kappa1);
      if (!best || score > best.score) best = { rho, kappa1, ic, score };
    }
  return best && { rho: best.rho, kappa1: best.kappa1, isIC: Math.round(best.ic * 1000) / 1000, n: cand.length };
}

let running = null;
/** Run (or re-run) the full walk-forward backtest; stores points + compact rollups. */
export function runBacktest({ retune = false } = {}) {
  if (running) return running;
  running = (async () => {
    const t0 = Date.now();
    const floor = getSettings().floorPct;
    const P = buildPanel();
    await yieldLoop();
    const origins = quarterOrigins(P);
    // Tune once (or on request), then freeze
    let tuned = kv.get('math_params', null);
    if (!tuned || retune) {
      const fit = tune(P, origins);
      if (fit) {
        tuned = { values: { rho: fit.rho, kappa1: fit.kappa1 }, isIC: fit.isIC, n: fit.n, tunedOn: `origins ${isoFromDay(origins.length ? P.grid[origins[0]] : 0)} to ${isoFromDay(IS_END)}`, at: Date.now() };
        kv.set('math_params', tuned);
      }
    }
    const params = getParams();
    const pts = [];
    for (const t of origins) {
      for (let f = 0; f < P.codes.length; f++) {
        if (!eligibleAt(P, f, t)) continue;
        const hs = HORIZONS.filter((h) => t + Math.round(WPY * h) < P.T);
        if (!hs.length) continue;
        const fc = mathForecast(P, f, t, { paths: BT_PATHS, horizons: hs, params, floor });
        if (!fc) continue;
        const naive = trailingAt(P, f, t, 156);
        for (const h of hs) {
          const real = realisedAt(P, f, t, h);
          if (real == null || !fc[h]) continue;
          pts.push({ code: P.codes[f], origin: P.grid[t], h, p10: fc[h][0], p50: fc[h][1], p90: fc[h][2], beat: fc[h][3], real: Math.round(real * 10) / 10, naive: naive == null ? null : Math.round(naive * 10) / 10, cat: P.cls[f].subcat, dead: P.dead[f] });
        }
      }
      await yieldLoop();
    }
    tx(() => {
      stmt('DELETE FROM backtest_points').run();
      const ins = stmt('INSERT OR REPLACE INTO backtest_points(code, origin, horizon, p10, p50, p90, beat, real, naive, cat) VALUES(?,?,?,?,?,?,?,?,?,?)');
      for (const p of pts) ins.run(p.code, p.origin, p.h, p.p10, p.p50, p.p90, p.beat, p.real, p.naive, p.cat);
    });
    const out = { ver: MATH_VER, ranAt: Date.now(), ms: Date.now() - t0, params, tuned, floor, isEnd: IS_END, oosStart: OOS_START, origins: origins.length, deadFunds: new Set(pts.filter((p) => p.dead).map((p) => p.code)).size, funds: new Set(pts.map((p) => p.code)).size, h: {} };
    for (const h of HORIZONS) {
      const ph = pts.filter((p) => p.h === h);
      const byOrigin = [];
      for (const o of [...new Set(ph.map((p) => p.origin))].sort((a, b) => a - b)) {
        const po = ph.filter((p) => p.origin === o);
        const r = rollup(po, floor);
        byOrigin.push({ o, n: r.n, mae: r.mae, ic: r.ic, cover: r.cover, mkt: Math.round((po.reduce((x, p) => x + p.real, 0) / po.length) * 10) / 10, fc: Math.round((po.reduce((x, p) => x + p.p50, 0) / po.length) * 10) / 10 });
      }
      const byCat = {};
      for (const cat of [...new Set(ph.map((p) => p.cat))]) {
        const pc = ph.filter((p) => p.cat === cat);
        if (pc.length >= 20) byCat[cat] = rollup(pc, floor);
      }
      out.h[h] = { all: rollup(ph, floor), is: rollup(ph.filter((p) => p.origin <= IS_END), floor), oos: rollup(ph.filter((p) => p.origin >= OOS_START), floor), byOrigin, byCat };
    }
    kv.set('backtest_v2', out);
    log.info(`backtest v2: ${pts.length} graded forecasts, ${out.funds} funds (${out.deadFunds} closed), ${origins.length} origins in ${Math.round(out.ms / 1000)}s`);
    return out;
  })().finally(() => (running = null));
  return running;
}

export function backtestRunning() {
  return !!running;
}

/** Per-fund accuracy from the stored walk-forward points (for the fund drawer). */
export function fundBacktest(code) {
  const floor = getSettings().floorPct;
  const rows = stmt('SELECT origin, horizon h, p10, p50, p90, beat, real, naive, cat FROM backtest_points WHERE code=? ORDER BY origin').all(code);
  const out = { points: rows.filter((r) => r.h === 1).map((r) => ({ o: r.origin, p10: r.p10, p50: r.p50, p90: r.p90, real: r.real })) };
  for (const h of HORIZONS) {
    const ph = rows.filter((r) => r.h === h).map((r) => ({ ...r, origin: r.origin }));
    if (!ph.length) continue;
    const r = rollup(ph, floor);
    out[h] = { n: r.n, mae: r.mae, bias: r.bias, cover: r.cover, naiveMae: r.naive?.mae ?? null };
  }
  return out;
}

export { DEFAULT_PARAMS };
