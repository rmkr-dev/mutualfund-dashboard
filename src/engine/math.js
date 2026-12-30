// Math v2: a deterministic, explainable forecast engine (0 AI tokens).
//
// Expected median CAGR for horizon h (all inputs point-in-time at the forecast date):
//   cash      = 10Y G-Sec yield (seen >= 45 days earlier) - term spread
//   market    = 10Y + equity risk premium (ERP)
//   category  = cash + beta_cat * (market - cash)            CAPM on the category's equity beta
//             + size premium (mid/small, small and fixed)
//             + valuation regime: partial mean reversion of the segment's P/E & P/B toward their own
//               history (half-life set by tau), so a hot market is not extrapolated
//   fund      = category + (beta_f - 1)*(category - cash)     fund vs its category beta
//             + shrunk alpha vs leave-one-out category index (credibility x persistence rho)
//             + risk-adjusted 12-1 momentum (short horizons only)
// International: USD equity + INR drift. Gold/silver: USD gold + INR drift.
// Ranges: seeded 13-week block bootstrap of the fund's own weekly returns (keeps crash clustering),
// re-centred on the expectation, plus parameter uncertainty -> P10 / P90 and P(beat floor).
import { inrDriftAt, segmentOf, valuationAt, valueAt } from '../data/macro.js';
import { kv, loadSeries, stmt } from '../db.js';
import { dayFromYMD, todayIST } from '../util/dates.js';
import { navAt } from './metrics.js';

export const MATH_VER = 'v2';
export const HORIZONS = [1, 2, 5];
export const WPY = 52.1775;
const BLOCK = 13;
const GRID_START = dayFromYMD(2013, 0, 4);

export const DEFAULT_PARAMS = {
  erp: 4.5, // Indian equity premium over the 10Y G-Sec (long-run, not fitted to outcomes)
  term: 1.0, // 10Y minus short-term cash yield
  premSmall: 0.75,
  premMid: 0.5,
  rho: 0.25, // share of measured alpha expected to persist (tuned in-sample)
  kappa1: 0.75, // momentum weight, 1Y (2Y gets half, 5Y none) (tuned in-sample)
  tau: 8, // years: valuation mean-reversion time constant (tuned in-sample)
  intlUsd: 7.0, // expected USD return of global equity funds
  goldUsd: 4.0, // expected USD return of gold/silver
  fxDefault: 3.0, // INR drift when no FX history is available
};

export function getParams() {
  return { ...DEFAULT_PARAMS, ...(kv.get('math_params', null)?.values || {}) };
}

/* ------------------------------------------------------------------ utils */

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r1 = (x) => Math.round(x * 10) / 10;

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seedOf(...xs) {
  let h = 2166136261;
  for (const x of xs) {
    h ^= x | 0;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function gauss(rnd) {
  let u = 0;
  while (u === 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

function ols(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  if (sxx <= 0) return null;
  const beta = sxy / sxx;
  const alpha = my - beta * mx;
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (ys[i] - alpha - beta * xs[i]) ** 2;
  return { n, alpha, beta, sd: Math.sqrt(sse / Math.max(1, n - 2)) };
}

/* ------------------------------------------------------------------ panel */

/**
 * Weekly panel of every fund we know (live + closed), on a grid that ends exactly on the latest
 * NAV day. lr[f][i] = weekly log return into week i (NaN when the fund did not exist).
 * Category / bucket equal-weight index sums are kept so each fund can be compared with a
 * leave-one-out peer index that only uses funds alive at that week (no survivorship, no lookahead).
 */
export function buildPanel({ seriesOf } = {}) {
  const navDay = kv.get('nav_day', todayIST());
  const grid = [];
  for (let d = navDay; d >= GRID_START; d -= 7) grid.push(d);
  grid.reverse();
  const T = grid.length;
  const rows = stmt(`SELECT code, class_json, dead, in_universe FROM schemes WHERE hist_fetched_at IS NOT NULL AND (in_universe = 1 OR dead = 1)`).all();
  const extra = stmt(`SELECT code FROM holdings_snap WHERE code IS NOT NULL UNION SELECT code FROM trades WHERE code IS NOT NULL UNION SELECT code FROM watchlist UNION SELECT code FROM sandbox_holdings`).all();
  const want = new Map(rows.map((r) => [r.code, r]));
  for (const { code } of extra) if (!want.has(code)) want.set(code, { code, class_json: stmt('SELECT class_json FROM schemes WHERE code=?').get(code)?.class_json ?? null, dead: 0 });
  const codes = [];
  const cls = [];
  const dead = [];
  const lr = [];
  const first = [];
  const last = [];
  const series = new Map();
  for (const r of want.values()) {
    const s = seriesOf ? seriesOf(r.code) : loadSeries(r.code);
    if (s.d.length < 30) continue;
    series.set(r.code, s);
    const c = r.class_json ? JSON.parse(r.class_json) : null;
    const arr = new Float32Array(T).fill(NaN);
    let prev = null;
    let f = -1;
    let l = -1;
    for (let i = 0; i < T; i++) {
      const d = grid[i];
      if (d < s.d[0] - 3 || d > s.d[s.d.length - 1] + 10) {
        prev = null;
        continue;
      }
      const v = navAt(s, d, 10);
      if (v && prev) {
        arr[i] = Math.log(v / prev);
        if (f < 0) f = i;
        l = i;
      }
      prev = v || null;
    }
    if (f < 0) continue;
    codes.push(r.code);
    cls.push(c);
    dead.push(!!r.dead);
    lr.push(arr);
    first.push(f);
    last.push(l);
  }
  const idx = new Map(codes.map((c, i) => [c, i]));
  // Equal-weight group sums (subcategory and bucket)
  const groups = new Map();
  const groupOf = (key) => {
    let g = groups.get(key);
    if (!g) {
      g = { sum: new Float64Array(T), cnt: new Int32Array(T) };
      groups.set(key, g);
    }
    return g;
  };
  const subKey = [];
  const bucketKey = [];
  for (let f = 0; f < codes.length; f++) {
    const c = cls[f];
    const sk = c ? 'sub:' + c.subcat : null;
    const bk = c ? 'b:' + c.bucket : null;
    subKey.push(sk);
    bucketKey.push(bk);
    for (const key of [sk, bk]) {
      if (!key) continue;
      const g = groupOf(key);
      const a = lr[f];
      for (let i = first[f]; i <= last[f]; i++)
        if (Number.isFinite(a[i])) {
          g.sum[i] += a[i];
          g.cnt[i]++;
        }
    }
  }
  const benchI = idx.get(120716);
  return { grid, T, codes, cls, dead, lr, first, last, idx, groups, subKey, bucketKey, bench: benchI != null ? lr[benchI] : null, series, cache: new Map() };
}

/** Index of the last grid week on or before `day`. */
export function gridIndex(P, day) {
  let lo = 0;
  let hi = P.T - 1;
  let ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (P.grid[m] <= day) {
      ans = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return ans;
}

/** Peer group for fund f at week t: its subcategory if 3+ other funds are alive, else its bucket. */
function peerGroup(P, f, t) {
  const sk = P.subKey[f];
  const own = Number.isFinite(P.lr[f][t]) ? 1 : 0;
  if (sk) {
    const g = P.groups.get(sk);
    if (g && g.cnt[t] - own >= 3) return g;
  }
  const bk = P.bucketKey[f];
  return bk ? P.groups.get(bk) : null;
}

/** Category (full, not leave-one-out) beta vs the Nifty 50 index fund over the 3 years to t. Cached. */
function groupBeta(P, g, t) {
  const key = `beta:${t}`;
  g.betas ||= new Map();
  if (g.betas.has(key)) return g.betas.get(key);
  let out = null;
  if (P.bench) {
    const xs = [];
    const ys = [];
    for (let i = Math.max(1, t - 155); i <= t; i++) {
      const b = P.bench[i];
      if (!Number.isFinite(b) || g.cnt[i] < 2) continue;
      xs.push(b);
      ys.push(g.sum[i] / g.cnt[i]);
    }
    if (xs.length >= 52) out = ols(xs, ys)?.beta ?? null;
  }
  g.betas.set(key, out);
  return out;
}

function cachedAt(P, key, fn) {
  if (!P.cache.has(key)) P.cache.set(key, fn());
  return P.cache.get(key);
}

/* --------------------------------------------------------------- forecast */

/**
 * Math forecast for panel fund f as of grid week t.
 * opts: { floor, params, paths (0 = point estimates only), horizons }
 * Returns { 1:[p10,p50,p90,beat], 2:[...], 5:[...], conf, drivers, years } or null if too young.
 */
export function mathForecast(P, f, t, opts = {}) {
  const prm = opts.params || getParams();
  const floor = opts.floor ?? 7;
  const paths = opts.paths ?? 2000;
  const hs = opts.horizons || HORIZONS;
  if (f == null || !P.lr[f] || t < 1 || t >= P.T) return null; // unknown fund (e.g. < 30 NAVs) or week
  const a = P.lr[f];
  const c = P.cls[f] || { assetClass: 'other', subcat: 'Outside universe', bucket: 'flexi_multi', flags: {} };
  const day = P.grid[t];
  if (!Number.isFinite(a[t]) && !Number.isFinite(a[t - 1])) return null; // not alive at t

  // Fund vs leave-one-out peer index, 3 years (min 1 year)
  const g = peerGroup(P, f, t);
  const xs = [];
  const ys = [];
  let n = 0;
  for (let i = Math.max(1, t - 155); i <= t; i++) {
    const v = a[i];
    if (!Number.isFinite(v)) continue;
    n++;
    if (!g || g.cnt[i] < 2) continue;
    const peer = (g.sum[i] - v) / (g.cnt[i] - 1);
    xs.push(peer);
    ys.push(v);
  }
  if (n < 52) return null;
  const years = (t - P.first[f]) / WPY;
  const reg = xs.length >= 52 ? ols(xs, ys) : null;

  // Market inputs (point-in-time)
  const rfObs = cachedAt(P, `rf:${t}`, () => valueAt('rf10', day - 45, 140));
  const rf = rfObs?.v ?? 7.0;
  const cash = rf - prm.term;
  const mkt = rf + prm.erp;
  const betaCat = g ? groupBeta(P, g, t) : null;
  const b = clamp(betaCat ?? (c.assetClass === 'hybrid' ? 0.6 : 1), 0, 1.3);
  const flags = c.flags || {};
  const seg = segmentOf(c);
  const val = seg ? cachedAt(P, `val:${seg}:${t}`, () => valuationAt(seg, day)) : null;
  const fx = flags.intl || flags.gold ? cachedAt(P, `fx:${t}`, () => inrDriftAt(day)) : null;

  let catBase;
  let prem = 0;
  if (flags.intl) catBase = prm.intlUsd + clamp(fx ?? prm.fxDefault, 0, 5);
  else if (flags.gold) catBase = prm.goldUsd + clamp(fx ?? prm.fxDefault, 0, 5);
  else {
    prem = (c.bucket === 'small' ? prm.premSmall : c.bucket === 'mid' ? prm.premMid : 0) * Math.min(1, b);
    catBase = cash + b * (mkt - cash) + prem;
  }

  // Fund-specific terms
  // Half credit, capped: higher beta than peers earns less than CAPM implies (low-beta anomaly);
  // mainly separates hybrids with different equity levels
  const betaF = reg ? clamp(reg.beta, 0.6, 1.4) : 1;
  const betaAdj = flags.intl || flags.gold ? 0 : 0.5 * (betaF - 1) * Math.max(0, catBase - cash);
  const alphaRaw = reg ? (Math.exp(reg.alpha * WPY) - 1) * 100 : 0;
  const cred = reg ? reg.n / WPY / (reg.n / WPY + 3) : 0;
  const alpha = clamp(prm.rho * cred * alphaRaw, -3, 3);
  // Risk-adjusted 12-1 momentum vs peers (weeks t-51..t-4)
  let momZ = 0;
  if (reg && g) {
    let fs = 0;
    let ps = 0;
    let k = 0;
    for (let i = Math.max(1, t - 51); i <= t - 4; i++) {
      const v = a[i];
      if (!Number.isFinite(v) || g.cnt[i] < 2) continue;
      fs += v;
      ps += (g.sum[i] - v) / (g.cnt[i] - 1);
      k++;
    }
    if (k >= 40 && reg.sd > 0) momZ = clamp((fs - ps) / (reg.sd * Math.sqrt(k)), -2, 2);
  }
  // Downside capture vs peers (display driver)
  let dn = 0;
  let dp = 0;
  for (let i = 0; i < xs.length; i++)
    if (xs[i] < 0) {
      dn += ys[i];
      dp += xs[i];
    }
  const dcap = dp < 0 ? Math.round((dn / dp) * 100) : null;

  // Bootstrap pool: the fund's own weekly returns (up to 10y); young funds borrow peer history
  let pool = [];
  for (let i = Math.max(1, t - 519); i <= t; i++) if (Number.isFinite(a[i])) pool.push(a[i]);
  if (pool.length < 156 && g) {
    const own = pool;
    const peer = [];
    for (let i = Math.max(1, t - 519); i <= t; i++) if (g.cnt[i] >= 2) peer.push(g.sum[i] / g.cnt[i]);
    const sd = (arr) => {
      const m = arr.reduce((x, y) => x + y, 0) / arr.length;
      return Math.sqrt(arr.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, arr.length - 1));
    };
    const scale = own.length >= 26 && peer.length >= 26 ? clamp(sd(own) / sd(peer), 0.5, 2) : 1;
    if (peer.length >= 156) pool = peer.map((x) => x * scale);
  }
  const mean = pool.reduce((x, y) => x + y, 0) / pool.length;
  const N = pool.length;
  // Circular 13-week block sums of the centred pool
  const blocks = new Float64Array(N);
  if (paths > 0) {
    let s = 0;
    for (let j = 0; j < BLOCK; j++) s += pool[j % N] - mean;
    for (let i = 0; i < N; i++) {
      blocks[i] = s;
      s += pool[(i + BLOCK) % N] - pool[i];
    }
  }
  const sigmaE = (flags.intl || flags.gold ? 2.0 : 1.0 + Math.min(1, b)) / 100;
  const rnd = mulberry32(seedOf(P.codes[f], day, 1977));

  const out = { years: r1(years) };
  const drivers = { rf: r1(rf), cash: r1(cash), beta: Math.round(b * 100) / 100, mkt: r1(flags.intl || flags.gold ? catBase : b * (mkt - cash)), prem: r1(prem), betaF: Math.round(betaF * 100) / 100, betaAdj: r1(betaAdj), alpha: r1(alpha), alphaRaw: r1(alphaRaw), mom: {}, val: {}, dcap, fx: fx == null ? null : r1(fx), seg, valInfo: val ? { pe: val.pe ?? null, pb: val.pb ?? null, dev: Math.round(val.dev * 1000) / 1000 } : null, rfStale: !rfObs };
  // Raw, unrounded components (used by the in-sample tuner to recombine weights exactly)
  out._raw = { cred, alphaRaw, momZ, base: {} };
  for (const h of hs) {
    const lam = 1 - Math.exp(-h / prm.tau);
    const valAdj = val && !flags.intl && !flags.gold ? (Math.exp((-lam * val.dev) / h) - 1) * 100 * Math.min(1, b) : 0;
    const mom = (h === 1 ? prm.kappa1 : h === 2 ? prm.kappa1 / 2 : 0) * momZ;
    const E = catBase + valAdj + betaAdj + alpha + mom;
    out._raw.base[h] = catBase + valAdj + betaAdj;
    drivers.val[h] = r1(valAdj);
    drivers.mom[h] = r1(mom);
    if (paths <= 0) {
      out[h] = [null, r1(E), null, null];
      continue;
    }
    const mu = Math.log(1 + E / 100);
    const k = Math.round((WPY * h) / BLOCK);
    const res = new Float64Array(paths);
    let beat = 0;
    for (let p = 0; p < paths; p++) {
      let D = 0;
      for (let j = 0; j < k; j++) D += blocks[(rnd() * N) | 0];
      const cagr = (Math.exp(mu + sigmaE * gauss(rnd) + D / h) - 1) * 100;
      res[p] = cagr;
      if (cagr >= floor) beat++;
    }
    res.sort();
    const p10 = Math.min(E, res[Math.floor(paths * 0.1)]);
    const p90 = Math.max(E, res[Math.floor(paths * 0.9)]);
    out[h] = [r1(p10), r1(E), r1(p90), Math.round((beat / paths) * 100)];
  }
  out.drivers = drivers;
  // Confidence = data quality: long own history, a solid peer regression, enough own weeks to bootstrap
  const ownWeeks = pool === null ? 0 : Math.min(n, 520);
  out.conf = years >= 5 && reg && reg.n >= 150 && ownWeeks >= 156 ? 'high' : years >= 3 && reg ? 'medium' : 'low';
  out.ver = MATH_VER;
  return out;
}

/** Trailing CAGR (%) of fund f over `weeks` ending at t, or null. */
export function trailingAt(P, f, t, weeks) {
  const a = P.lr[f];
  let s = 0;
  let k = 0;
  for (let i = t - weeks + 1; i <= t; i++) {
    if (i < 1) return null;
    if (Number.isFinite(a[i])) {
      s += a[i];
      k++;
    }
  }
  if (k < weeks * 0.9) return null;
  return (Math.exp((s * WPY) / weeks) - 1) * 100;
}

/**
 * Realised CAGR (%) from week t over h years. If the fund closed or merged before the end, the
 * missing weeks earn its peer group's return (what merged-fund investors roughly received).
 */
export function realisedAt(P, f, t, h) {
  const W = Math.round(WPY * h);
  if (t + W >= P.T) return null;
  const a = P.lr[f];
  let s = 0;
  let own = 0;
  for (let i = t + 1; i <= t + W; i++) {
    if (Number.isFinite(a[i])) {
      s += a[i];
      own++;
      continue;
    }
    const g = peerGroup(P, f, i);
    if (g && g.cnt[i] > 0) s += g.sum[i] / g.cnt[i];
  }
  if (own < W * 0.25) return null; // mostly proxy: not a fair grade
  return (Math.exp(s / h) - 1) * 100;
}
