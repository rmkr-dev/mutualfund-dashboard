// Overlap proxy without scraping holdings: 3 years of weekly NAV returns.
//  raw    = do two funds move together? (almost all Indian equity funds are 0.85-0.97)
//  active = correlation of returns ABOVE Nifty 50: do they make the same bets? This separates
//           genuine clones (high active correlation) from funds that merely share the market.
// Weekly, not daily: international and gold FoFs price with a lag that corrupts daily figures.
import { kv, loadSeries } from '../db.js';
import { todayIST } from '../util/dates.js';
import { BENCH_CODE } from './market.js';
import { correlation, navAt } from './metrics.js';

const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

function weekly(s, days) {
  const out = new Array(days.length - 1).fill(null);
  let prev = navAt(s, days[0], 8);
  for (let i = 1; i < days.length; i++) {
    const v = navAt(s, days[i], 8);
    out[i - 1] = v && prev ? v / prev - 1 : null;
    prev = v;
  }
  return out;
}

export function pairTag(raw, active) {
  if (raw == null) return null;
  if (active != null && active >= 0.6 && raw >= 0.85) return 'high overlap';
  if (active != null && active >= 0.4 && raw >= 0.85) return 'similar bets';
  if (raw < 0.6) return 'diversifier';
  if (active != null && active < 0.15) return 'low overlap';
  return null;
}

/** Correlation matrices for 2+ funds over the last `weeks` weeks. */
export function overlapMatrix(codes, { weeks = 156 } = {}) {
  codes = [...new Set(codes.map(Number))];
  const end = kv.get('nav_day', todayIST());
  const days = [];
  for (let k = weeks; k >= 0; k--) days.push(end - 7 * k);
  const bench = weekly(loadSeries(BENCH_CODE), days);
  const ret = codes.map((c) => weekly(loadSeries(c), days));
  const act = ret.map((r) => r.map((x, i) => (x == null || bench[i] == null ? null : x - bench[i])));
  const n = codes.length;
  const raw = Array.from({ length: n }, () => new Array(n).fill(null));
  const active = Array.from({ length: n }, () => new Array(n).fill(null));
  const pairs = [];
  for (let i = 0; i < n; i++) {
    raw[i][i] = 1;
    active[i][i] = 1;
    for (let j = i + 1; j < n; j++) {
      const a = correlation(ret[i], ret[j]);
      const b = correlation(act[i], act[j]);
      raw[i][j] = raw[j][i] = r2(a);
      active[i][j] = active[j][i] = r2(b);
      pairs.push({ a: codes[i], b: codes[j], raw: r2(a), active: r2(b), tag: pairTag(a, b) });
    }
  }
  // Best diversifier: lowest average raw correlation with the others (3+ funds)
  let diversifier = null;
  if (n >= 3) {
    const avg = codes.map((c, i) => {
      const xs = raw[i].filter((x, j) => j !== i && x != null);
      return xs.length ? xs.reduce((p, q) => p + q, 0) / xs.length : 1;
    });
    const k = avg.indexOf(Math.min(...avg));
    if (avg[k] < 0.92) diversifier = { code: codes[k], avgRaw: r2(avg[k]) };
  }
  const coverage = ret.map((r) => r.filter((x) => x != null).length);
  return { codes, weeks, raw, active, pairs: pairs.sort((x, y) => (y.active ?? -1) - (x.active ?? -1)), diversifier, coverage };
}
