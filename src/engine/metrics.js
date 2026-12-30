// Per-fund statistics computed from NAV history. All returns are in percent.
import { dayFromYMD, ymdFromDay } from '../util/dates.js';

export const WEEKS_PER_YEAR = 52.1775;

/** NAV on or before `day` (within `tol` days, to skip holidays). */
export function navAt(s, day, tol = 10) {
  const d = s.d;
  const n = d.length;
  if (!n || day < d[0]) return null;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (d[mid] <= day) lo = mid;
    else hi = mid - 1;
  }
  if (day - d[lo] > tol) return null;
  return s.v[lo];
}

/** Series truncated to days <= endDay (shares memory). */
export function truncate(s, endDay) {
  let n = s.d.length;
  while (n > 0 && s.d[n - 1] > endDay) n--;
  return { d: s.d.subarray(0, n), v: s.v.subarray(0, n) };
}

/** Weekly resample anchored on the last NAV date, walking back 7 days at a time. */
export function toWeekly(s) {
  const n = s.d.length;
  const wd = [];
  const wv = [];
  if (n < 2) return { d: wd, v: wv };
  let idx = n - 1;
  for (let t = s.d[n - 1]; t >= s.d[0]; t -= 7) {
    while (idx > 0 && s.d[idx] > t) idx--;
    if (s.d[idx] > t) break;
    wd.push(t);
    wv.push(s.v[idx]);
  }
  wd.reverse();
  wv.reverse();
  return { d: wd, v: wv };
}

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function median(arr) {
  const a = arr.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  return quantile(a, 0.5);
}

/** Return (absolute for < 1 year, annualised CAGR otherwise) ending at the last NAV. */
export function trailing(s, years, endDay) {
  const n = s.d.length;
  if (n < 2) return null;
  const end = endDay ?? s.d[n - 1];
  const vEnd = navAt(s, end);
  const vStart = navAt(s, end - Math.round(365.25 * years), 12);
  if (!vEnd || !vStart) return null;
  const abs = vEnd / vStart - 1;
  return (years >= 1 ? Math.pow(1 + abs, 1 / years) - 1 : abs) * 100;
}

/** Distribution of rolling `years`-long CAGRs over the last `backYears` of weekly data. */
export function rollingStats(wv, years, backYears = 10, keepValues = false) {
  const W = Math.round(WEEKS_PER_YEAR * years);
  const n = wv.length;
  const start = Math.max(W, n - Math.round(WEEKS_PER_YEAR * backYears));
  if (n - start < 13) return null;
  const arr = [];
  for (let i = start; i < n; i++) {
    const a = wv[i - W];
    const b = wv[i];
    if (a > 0 && b > 0) arr.push((Math.pow(b / a, 1 / years) - 1) * 100);
  }
  if (arr.length < 13) return null;
  arr.sort((x, y) => x - y);
  const pos = arr.filter((x) => x > 0).length / arr.length;
  const out = {
    n: arr.length,
    med: quantile(arr, 0.5),
    p10: quantile(arr, 0.1),
    p25: quantile(arr, 0.25),
    p75: quantile(arr, 0.75),
    p90: quantile(arr, 0.9),
    min: arr[0],
    max: arr[arr.length - 1],
    pos: pos * 100,
  };
  if (keepValues) out.values = arr;
  return out;
}

function std(arr) {
  if (arr.length < 2) return null;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1));
}

const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

/**
 * @param s  {d: Int32Array, v: Float64Array}
 * @param opts {bench?: series, rf?: number(%), light?: boolean}
 */
export function computeMetrics(s, opts = {}) {
  const n = s.d.length;
  if (n < 30) return null;
  const last = s.d[n - 1];
  const nav = s.v[n - 1];
  const age = (last - s.d[0]) / 365.25;
  const w = toWeekly(s);
  const ret = {};
  for (const [k, y] of [
    ['m1', 1 / 12],
    ['m3', 0.25],
    ['m6', 0.5],
    ['y1', 1],
    ['y2', 2],
    ['y3', 3],
    ['y5', 5],
    ['y7', 7],
    ['y10', 10],
  ])
    ret[k] = r2(trailing(s, y));
  ret.si = age >= 1 ? r2((Math.pow(nav / s.v[0], 1 / age) - 1) * 100) : null;

  const rolling = {};
  for (const y of [1, 2, 3, 5]) {
    const st = rollingStats(w.v, y);
    if (st) rolling[y] = Object.fromEntries(Object.entries(st).map(([k, v]) => [k, k === 'n' ? v : r2(v)]));
  }

  const m = { last, nav, age: r2(age), ret, rolling };
  if (opts.light) return m;

  // Volatility from the last 3 years of weekly log returns
  const lr = [];
  for (let i = Math.max(1, w.v.length - 157); i < w.v.length; i++) lr.push(Math.log(w.v[i] / w.v[i - 1]));
  const sd = lr.length >= 26 ? std(lr) : null;
  m.vol = sd == null ? null : r2(sd * Math.sqrt(WEEKS_PER_YEAR) * 100);
  const down = lr.filter((x) => x < 0);
  const dsd = down.length >= 8 ? Math.sqrt(down.reduce((a, b) => a + b * b, 0) / lr.length) * Math.sqrt(WEEKS_PER_YEAR) * 100 : null;

  // Max drawdown over the last 5 years (daily)
  let peak = 0;
  let mdd = 0;
  const from = last - 5 * 365;
  for (let i = 0; i < n; i++) {
    if (s.d[i] < from) continue;
    if (s.v[i] > peak) peak = s.v[i];
    const dd = s.v[i] / peak - 1;
    if (dd < mdd) mdd = dd;
  }
  m.mdd = r2(-mdd * 100);

  // 52-week high and current dip
  let hi52 = 0;
  for (let i = n - 1; i >= 0 && s.d[i] >= last - 365; i--) if (s.v[i] > hi52) hi52 = s.v[i];
  m.hi52 = hi52;
  m.dip52 = r2((1 - nav / hi52) * 100);
  m.dayChg = n >= 2 ? r2((nav / s.v[n - 2] - 1) * 100) : null;
  m.prevNav = n >= 2 ? s.v[n - 2] : null;

  const rf = opts.rf ?? 6.5;
  const baseRet = ret.y3 ?? ret.y1;
  m.sharpe = m.vol && baseRet != null ? r2((baseRet - rf) / m.vol) : null;
  m.sortino = dsd && baseRet != null ? r2((baseRet - rf) / dsd) : null;

  // Beta / correlation vs benchmark (Nifty 50 index fund) on aligned weekly returns
  if (opts.bench && opts.bench.d.length > 60) {
    const fr = [];
    const br = [];
    const startI = Math.max(1, w.d.length - 157);
    let prevB = navAt(opts.bench, w.d[startI - 1]);
    for (let i = startI; i < w.d.length; i++) {
      const b = navAt(opts.bench, w.d[i]);
      if (b && prevB) {
        fr.push(w.v[i] / w.v[i - 1] - 1);
        br.push(b / prevB - 1);
      }
      prevB = b;
    }
    if (fr.length >= 52) {
      const mf = fr.reduce((a, b) => a + b, 0) / fr.length;
      const mb = br.reduce((a, b) => a + b, 0) / br.length;
      let cov = 0;
      let vb = 0;
      let vf = 0;
      for (let i = 0; i < fr.length; i++) {
        cov += (fr[i] - mf) * (br[i] - mb);
        vb += (br[i] - mb) ** 2;
        vf += (fr[i] - mf) ** 2;
      }
      m.beta = r2(cov / vb);
      m.corr = r2(cov / Math.sqrt(vb * vf));
    }
  }

  // Calendar-year returns (last 5 full years + YTD)
  const { y: ly } = ymdFromDay(last);
  m.cal = {};
  for (let y = ly - 5; y <= ly; y++) {
    const endV = y === ly ? nav : navAt(s, dayFromYMD(y, 11, 31));
    const startV = navAt(s, dayFromYMD(y - 1, 11, 31));
    if (endV && startV) m.cal[y] = r2((endV / startV - 1) * 100);
  }

  // Sparkline: last ~52 weeks, normalised to 100
  const sp = w.v.slice(-53);
  m.spark = sp.length ? sp.map((x) => Math.round((x / sp[0]) * 1000) / 10) : [];
  return m;
}

/** Weekly returns aligned on a common calendar (for correlation between funds). */
export function weeklyReturnsOn(s, days) {
  const out = new Array(days.length - 1);
  let prev = navAt(s, days[0]);
  for (let i = 1; i < days.length; i++) {
    const v = navAt(s, days[i]);
    out[i - 1] = v && prev ? v / prev - 1 : null;
    prev = v;
  }
  return out;
}

export function correlation(a, b) {
  const x = [];
  const y = [];
  for (let i = 0; i < a.length; i++)
    if (a[i] != null && b[i] != null) {
      x.push(a[i]);
      y.push(b[i]);
    }
  if (x.length < 40) return null;
  const mx = x.reduce((p, c) => p + c, 0) / x.length;
  const my = y.reduce((p, c) => p + c, 0) / y.length;
  let c = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < x.length; i++) {
    c += (x[i] - mx) * (y[i] - my);
    vx += (x[i] - mx) ** 2;
    vy += (y[i] - my) ** 2;
  }
  return c / Math.sqrt(vx * vy);
}
