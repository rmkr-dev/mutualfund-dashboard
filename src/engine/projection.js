// Quant projection model: a transparent, deterministic baseline for every fund.
//
// For each horizon h (1, 2, 5 years):
//   own      = median of the fund's own rolling h-year CAGRs (shorter windows if history is short;
//              the 1-year view adds a small momentum tilt from the trailing 1-year return)
//   catHist  = median "own" across the fund's category
//   catExp   = L[h]*catHist + (1-L[h])*anchor     (category expectation, pulled toward the
//              long-run asset-class return so a recent boom is not extrapolated)
//   w        = age / (age + K[h])                 (track-record credibility)
//   base     = catExp + B[h]*w*(own - catHist)    (only part of a fund's past edge persists)
//   bear/bull = base -/+ the fund's (shrunk, capped) p10/p90 spread of rolling returns
//   prob     = P(return >= floor), normal approximation using that spread
import { anchorReturn } from '../data/universe.js';
import { median } from './metrics.js';

const K = { 1: 1.5, 2: 2.5, 5: 4 };
const L = { 1: 0.5, 2: 0.4, 5: 0.3 }; // weight on recent category history vs long-run anchor
const B = { 1: 0.35, 2: 0.35, 5: 0.4 }; // share of a fund's excess over its category that persists (backtests show weak persistence)
const CAP = { 1: [30, 35], 2: [20, 24], 5: [10, 11] }; // max downside/upside spread (pts)
export const HORIZONS = [1, 2, 5];

function erf(x) {
  // Abramowitz-Stegun 7.1.26
  const s = Math.sign(x);
  x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
export const phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
const r1 = (x) => Math.round(x * 10) / 10;

export function ownEstimate(m, h) {
  const R = m.rolling || {};
  const pick = (...hs) => {
    for (const x of hs) if (R[x] && R[x].n >= 26) return [x, R[x]];
    for (const x of hs) if (R[x]) return [x, R[x]];
    return [null, null];
  };
  const [win, d] = h === 1 ? pick(1) : h === 2 ? pick(2, 1) : pick(5, 3, 2, 1);
  if (!d) {
    if (m.ret?.y1 != null) return { mid: m.ret.y1, down: 14 / Math.sqrt(h), up: 14 / Math.sqrt(h), win: null };
    return null;
  }
  let mid = d.med;
  if (h === 1 && m.ret?.y1 != null) mid = 0.8 * d.med + 0.2 * m.ret.y1;
  const scale = Math.sqrt(win / h);
  return { mid, down: Math.max(0.5, d.med - d.p10) * scale, up: Math.max(0.5, d.p90 - d.med) * scale, win };
}

/** Category-level priors per horizon from mature funds. rows: [{m, cls}] */
export function categoryStats(rows) {
  const groups = new Map();
  const add = (key, item) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  };
  for (const r of rows) {
    if (!r.m || !r.cls) continue;
    add('sub:' + r.cls.subcat, r);
    add('ac:' + r.cls.assetClass, r);
  }
  const out = new Map();
  for (const [key, items] of groups) {
    const st = { n: items.length, h: {}, y1: [] };
    for (const it of items) if (it.m.ret?.y1 != null) st.y1.push(it.m.ret.y1);
    st.y1.sort((a, b) => a - b);
    for (const h of HORIZONS) {
      const mids = [];
      const downs = [];
      const ups = [];
      for (const it of items) {
        if ((it.m.age ?? 0) < Math.max(1, h) + 0.5) continue;
        const e = ownEstimate(it.m, h);
        if (!e) continue;
        mids.push(e.mid);
        downs.push(e.down);
        ups.push(e.up);
      }
      if (mids.length) st.h[h] = { n: mids.length, mid: median(mids), down: median(downs), up: median(ups) };
    }
    st.medY1 = median(st.y1);
    st.medY3 = median(items.map((i) => i.m.ret?.y3));
    st.medY5 = median(items.map((i) => i.m.ret?.y5));
    out.set(key, st);
  }
  return out;
}

export function percentileRank(sortedArr, x) {
  if (!sortedArr.length || x == null) return null;
  let below = 0;
  for (const v of sortedArr) if (v < x) below++;
  return (below / sortedArr.length) * 100;
}

/**
 * Projection for one fund. Returns {1:[bear,base,bull,probPct], 2:[...], 5:[...], conf}
 */
export function project(m, cls, cats, floorPct) {
  if (!m) return null;
  const sub = cats.get('sub:' + cls.subcat);
  const ac = cats.get('ac:' + cls.assetClass);
  const anchor = anchorReturn(cls);
  const out = {};
  for (const h of HORIZONS) {
    const own = ownEstimate(m, h);
    const cp = sub?.h[h] && sub.h[h].n >= 3 ? sub.h[h] : ac?.h[h];
    if (!own && !cp) continue;
    const w = own ? m.age / (m.age + K[h]) : 0;
    const catHist = cp ? cp.mid : own.mid;
    const catExp = L[h] * catHist + (1 - L[h]) * anchor;
    const base = catExp + (own ? B[h] * w * (own.mid - catHist) : 0);
    const down = Math.min(CAP[h][0], 0.9 * (own ? w * own.down + (1 - w) * (cp?.down ?? own.down) : cp.down));
    const up = Math.min(CAP[h][1], 0.9 * (own ? w * own.up + (1 - w) * (cp?.up ?? own.up) : cp.up));
    const sigma = Math.max(0.5, (down + up) / 2 / 1.2816);
    const prob = 1 - phi((floorPct - base) / sigma);
    out[h] = [r1(base - down), r1(base), r1(base + up), Math.round(prob * 100)];
  }
  // Confidence from track length, dispersion and number of rolling windows
  let score = 0;
  if (m.age >= 7) score += 2;
  else if (m.age >= 4) score += 1;
  if (out[5] && out[5][2] - out[5][0] < 12) score += 1;
  if ((m.rolling?.[3]?.n ?? 0) >= 100) score += 1;
  out.conf = score >= 3 ? 'high' : score === 2 ? 'medium' : 'low';
  return out;
}
