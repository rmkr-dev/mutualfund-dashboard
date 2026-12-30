// One-time, Yearly and Withdraw simulations for the Simulate page (the monthly SIP tab lives in
// simulator.js and is untouched). Same basket maths as the SIP tab (weighted P50 of the chosen
// engine, fund volatility with correlations, uncertainty about the expected return itself),
// monthly Monte Carlo, seeded so the same inputs give the same answer, and common random numbers
// so baskets are compared on identical market paths. Taxes come from taxcalc.js. Estimates only.
import { getSettings } from '../config.js';
import { loadSeries } from '../db.js';
import { getRow, getRows, finalProjection } from './market.js';
import { navAt } from './metrics.js';
import { basketFunds } from './simulator.js';
import { taxProfile, taxRulesStatus } from './taxcalc.js';

const Y = 365.25;

/* ------------------------------------------------------------- baskets */

// Calm baskets built from categories (Simulate-only; tagged "below floor" when any fund projects
// under your Settings floor). Equity-taxed funds only, so the yearly exemption applies.
const LOW = {
  park: { name: 'Parking', desc: '100% arbitrage', mix: [['Arbitrage', 1]] },
  safe: { name: 'Capital-safe', desc: '60% arbitrage · 40% equity savings', mix: [['Arbitrage', 0.6], ['Equity Savings', 0.4]] },
  hyb: { name: 'Hybrid', desc: '60% balanced advantage · 40% equity savings', mix: [['Balanced Advantage', 0.6], ['Equity Savings', 0.4]] },
};
const PRESET_NAMES = {
  balanced: { name: 'Balanced', desc: 'SIP preset' },
  target: { name: 'Target mix', desc: 'your Settings mix' },
  aggressive: { name: 'Aggressive', desc: 'SIP preset' },
  watchlist: { name: 'Watchlist', desc: 'equal weights' },
  portfolio: { name: 'My portfolio', desc: 'current weights' },
  sample: { name: 'Sandbox sample', desc: 'sandbox' },
  draft: { name: 'Sandbox draft', desc: 'sandbox' },
};
export const STANDARD = ['park', 'safe', 'hyb', 'balanced', 'target', 'aggressive'];
const PERSONAL = ['watchlist', 'portfolio', 'sample', 'draft'];

const horizonFor = (years) => (years <= 1.5 ? 1 : years <= 3.5 ? 2 : 5);

function fundRow(row, w, engine, h) {
  const fp = finalProjection(row, engine) || finalProjection(row, 'math');
  if (!fp?.[h]) return null;
  return { code: row.c, name: row.n, isin: row.isin, bucket: row.b, w, E: fp[h][1], p10: fp[h][0], p90: fp[h][2], src: fp.src, sigma: row.vol ?? 15, risky: !(row.fl?.gold || row.fl?.intl), equityTax: row.tax === 'equity' };
}

/**
 * A representative, calm fund for a category: 5+ years of history (3+ if none), not a rising star,
 * volatility at least 60% of the category median (very young funds can look artificially calm),
 * then the best projected P50 minus half its volatility.
 */
function pickCalm(cat, engine, h) {
  const all = getRows().filter((r) => r.el && !r.fl?.out && r.cat === cat && r.vol != null);
  if (!all.length) return null;
  const vols = all.map((r) => r.vol).sort((a, b) => a - b);
  const medVol = vols[Math.floor(vols.length / 2)];
  const pick = (minAge) => {
    let best = null;
    for (const r of all) {
      if (r.fl?.rs || (r.age ?? 0) < minAge || r.vol < 0.6 * medVol) continue;
      const f = fundRow(r, 1, engine, h);
      if (!f) continue;
      const score = f.E - 0.5 * r.vol;
      if (!best || score > best.score || (score === best.score && r.c < best.f.code)) best = { f, score };
    }
    return best?.f || null;
  };
  return pick(5) || pick(3);
}

export function buildBasket(key, engine, s, years) {
  const h = horizonFor(years);
  let funds = [];
  if (LOW[key]) {
    for (const [cat, w] of LOW[key].mix) {
      const f = pickCalm(cat, engine, h);
      if (f) funds.push({ ...f, w });
    }
    const tw = funds.reduce((a, f) => a + f.w, 0) || 1;
    for (const f of funds) f.w /= tw;
  } else {
    funds = basketFunds(key === 'target' ? 'target' : key, engine, s, years).funds.map((f) => ({ ...f, isin: getRow(f.code)?.isin }));
  }
  if (!funds.length) return null;
  const meta = LOW[key] || PRESET_NAMES[key] || { name: key, desc: '' };
  return { key, name: meta.name, desc: meta.desc, funds, h, stats: basketStats(funds) };
}

/** Same risk maths as the SIP tab: weighted P50, volatility with correlations, drift uncertainty. */
export function basketStats(funds) {
  const E = funds.reduce((a, f) => a + f.w * f.E, 0) / 100;
  let v = 0;
  for (const a of funds)
    for (const b of funds) {
      const rho = a === b ? 1 : a.risky && b.risky ? (a.bucket === b.bucket ? 0.92 : 0.8) : 0.2;
      v += a.w * b.w * (a.sigma / 100) * (b.sigma / 100) * rho;
    }
  const sigma = Math.sqrt(v);
  const riskyShare = funds.reduce((a, f) => a + (f.risky ? f.w : 0), 0);
  return { E, sigma, sigmaE: 0.01 + 0.01 * riskyShare * Math.min(1, sigma / 0.15), equityShare: funds.reduce((a, f) => a + (f.equityTax ? f.w : 0), 0) };
}

/* ------------------------------------------------------------ Monte Carlo */

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normals(seed) {
  const rnd = mulberry32(seed);
  let spare = null;
  return () => {
    if (spare !== null) {
      const z = spare;
      spare = null;
      return z;
    }
    let u = 0;
    while (u === 0) u = rnd();
    const r = Math.sqrt(-2 * Math.log(u));
    const t = 2 * Math.PI * rnd();
    spare = r * Math.sin(t);
    return r * Math.cos(t);
  };
}

/**
 * Monthly Monte Carlo for one basket. Pure (no app state) so it can be unit-tested.
 * cfg: { mode 'lump'|'yearly'|'swp', A, T, E, sigma, sigmaE, paths, seed,
 *        stepUp, stpMonths, park:{E,sigma}, W (monthly, swp), wInfl, flex, harvestRoom, eqShare }
 */
export function runPaths(cfg) {
  const { mode, A, T, E, sigma, sigmaE, paths: N, seed } = cfg;
  const stepUp = cfg.stepUp || 0;
  const stp = mode === 'lump' ? Math.max(0, cfg.stpMonths || 0) : 0;
  const W = cfg.W || 0;
  const wInfl = cfg.wInfl || 0;
  const room = cfg.harvestRoom || 0;
  const eqShare = cfg.eqShare ?? 1;
  const M = 12 * T;
  const z = normals(seed);
  const z2 = normals((seed ^ 0x5bd1e995) >>> 0);
  const sd = sigma / Math.sqrt(12);
  const pMu = Math.log(1 + (cfg.park?.E ?? 0.065)) / 12;
  const pSd = (cfg.park?.sigma ?? 0.01) / Math.sqrt(12);
  const yv = Array.from({ length: T + 1 }, () => new Float64Array(N));
  const fin = new Float64Array(N);
  const hb = new Float64Array(N);
  const dip = new Float64Array(N);
  const dead = new Float64Array(N);
  const low = new Float64Array(N);
  const r0 = mode === 'swp' && A > 0 ? (W * 12) / A : 0;
  for (let p = 0; p < N; p++) {
    const e = E + sigmaE * z();
    const mu = Math.log(1 + Math.max(-0.9, e)) / 12;
    let v = mode === 'yearly' || stp ? 0 : A;
    let pv = stp ? A : 0;
    let h = mode === 'yearly' ? 0 : A;
    let u = 1;
    let pk = 1;
    let md = 0;
    let dy = 0;
    let Wy = W * 12;
    let lowest = Infinity;
    yv[0][p] = v + pv;
    for (let m = 0; m < M; m++) {
      const y = (m / 12) | 0;
      if (mode === 'yearly' && m % 12 === 0) {
        const c = A * Math.pow(1 + stepUp, y);
        v += c;
        h += c;
      }
      if (pv > 0 && m < stp) {
        const t = m < stp - 1 ? Math.min(pv, A / stp) : pv;
        pv -= t;
        v += t;
      }
      if (mode === 'swp' && !dy) {
        if (m % 12 === 0) {
          if (y > 0) {
            Wy *= 1 + wInfl;
            if (cfg.flex && v > 0) {
              // Guardrails: cut 10% when the withdrawal rate drifts 20% above the start, add 10%
              // when it drifts 20% below; never below 75% of the starting income in real terms
              const rate = Wy / v;
              if (rate > 1.2 * r0) Wy = Math.max(Wy * 0.9, 0.75 * W * 12 * Math.pow(1 + wInfl, y));
              else if (rate < 0.8 * r0) Wy *= 1.1;
            }
          }
          const real = Wy / Math.pow(1 + wInfl, y);
          if (real < lowest) lowest = real;
        }
        const w = Wy / 12;
        if (v <= w) {
          v = 0;
          dy = y + 1;
        } else v -= w;
      }
      const f = Math.exp(mu + sd * z());
      v *= f;
      u *= f;
      if (u > pk) pk = u;
      else if (1 - u / pk > md) md = 1 - u / pk;
      if (pv > 0) pv *= Math.exp(pMu + pSd * z2());
      if ((m + 1) % 12 === 0) {
        const yy = (m + 1) / 12;
        yv[yy][p] = v + pv;
        if (room > 0 && mode !== 'swp' && yy < T) {
          const g = (v + pv - h) * eqShare;
          if (g > 0) h += Math.min(g, room);
        }
      }
    }
    fin[p] = v + pv;
    hb[p] = h;
    dip[p] = md;
    dead[p] = dy;
    low[p] = dy ? 0 : lowest;
  }
  return { yv, fin, hb, dip, dead, low, N, T };
}

const sorted = (a) => Float64Array.from(a).sort();
const q = (s, f) => s[Math.min(s.length - 1, Math.max(0, Math.floor(f * s.length)))];

/** Contributions per year (yearly mode) and total invested. */
function contributions(mode, A, T, stepUp) {
  if (mode !== 'yearly') return { list: [A], total: A };
  const list = Array.from({ length: T }, (_, k) => A * Math.pow(1 + stepUp, k));
  return { list, total: list.reduce((a, b) => a + b, 0) };
}

/** Value that means "at least g a year": CAGR for a lump sum, money-weighted (XIRR) for yearly. */
function targetValue(mode, A, T, g, stepUp) {
  if (mode === 'lump') return A * Math.pow(1 + g, T);
  return contributions(mode, A, T, stepUp).list.reduce((a, c, k) => a + c * Math.pow(1 + g, T - k), 0);
}

/** Annual rate x with sum c_k (1+x)^(T-k) = V (CAGR for one contribution). */
function rateFor(list, T, V) {
  if (!(V > 0)) return -100;
  let lo = -0.99;
  let hi = 2;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const f = list.reduce((a, c, k) => a + c * Math.pow(1 + mid, T - k), 0);
    if (f > V) hi = mid;
    else lo = mid;
  }
  return ((lo + hi) / 2) * 100;
}

function exitTax(profile, gain, T, eqShare, mode) {
  if (!(gain > 0)) return 0;
  const eq = gain * eqShare;
  const ot = gain - eq;
  const otLong = mode === 'lump' ? T >= 2 : T >= 3; // non-equity is long-term after 24 months (yearly: most of the money)
  return profile.gainsTax({ eqLt: eq, otLt: otLong ? ot : 0, otSt: otLong ? 0 : ot });
}

function summarize(run, ctx) {
  const { mode, A, T, g, stepUp, profile, eqShare, defl } = ctx;
  const out = { dip: Math.round(q(sorted(run.dip), 0.5) * 100) };
  const fs = sorted(run.fin);
  if (mode === 'swp') {
    let lasts = 0;
    const deadYears = new Float64Array(run.N);
    for (let p = 0; p < run.N; p++) {
      if (!run.dead[p]) lasts++;
      deadYears[p] = run.dead[p] || 1e9;
    }
    const ds = sorted(deadYears);
    const runs = q(ds, 0.1);
    out.chance = Math.round((lasts / run.N) * 100);
    out.left = Math.round(q(fs, 0.5) / defl(T));
    out.leftBad = Math.round(q(fs, 0.1) / defl(T));
    out.runs = runs > T ? null : runs;
    out.low = Math.round(q(sorted(run.low), 0.1) / 12);
    return out;
  }
  const inv = contributions(mode, A, T, stepUp);
  const tv = targetValue(mode, A, T, g, stepUp);
  let hit = 0;
  let loss = 0;
  const post = new Float64Array(run.N);
  const postH = new Float64Array(run.N);
  for (let p = 0; p < run.N; p++) {
    const v = run.fin[p];
    if (v >= tv) hit++;
    if (v < inv.total) loss++;
    post[p] = v - exitTax(profile, v - inv.total, T, eqShare, mode);
    postH[p] = v - exitTax(profile, v - run.hb[p], T, eqShare, mode);
  }
  const p10 = q(fs, 0.1);
  const p50 = q(fs, 0.5);
  const p90 = q(fs, 0.9);
  Object.assign(out, {
    chance: Math.round((hit / run.N) * 100),
    loss: Math.round((loss / run.N) * 100),
    invested: Math.round(inv.total),
    targetValue: Math.round(tv),
    p10: Math.round(p10 / defl(T)),
    p50: Math.round(p50 / defl(T)),
    p90: Math.round(p90 / defl(T)),
    postTax: Math.round(q(sorted(post), 0.5) / defl(T)),
    postTaxHarvest: Math.round(q(sorted(postH), 0.5) / defl(T)),
    rate: { p10: +rateFor(inv.list, T, p10).toFixed(1), p50: +rateFor(inv.list, T, p50).toFixed(1), p90: +rateFor(inv.list, T, p90).toFixed(1) },
  });
  return out;
}

function bands(run, defl) {
  const b = { p10: [], p50: [], p90: [] };
  for (let y = 0; y <= run.T; y++) {
    const s = sorted(run.yv[y]);
    b.p10.push(Math.round(q(s, 0.1) / defl(y)));
    b.p50.push(Math.round(q(s, 0.5) / defl(y)));
    b.p90.push(Math.round(q(s, 0.9) / defl(y)));
  }
  return b;
}

/* ---------------------------------------------------------- deterministic */

/** FD with the same money: interest taxed every year with your tax profile. */
function fdPath(ctx) {
  const { mode, A, T, stepUp, W, wInfl, profile, fdRate, defl } = ctx;
  const out = [];
  let fv = mode === 'yearly' ? 0 : A;
  let deadYear = null;
  const taxes = [];
  out.push(Math.round(fv / defl(0)));
  for (let y = 1; y <= T; y++) {
    if (mode === 'yearly') fv += A * Math.pow(1 + stepUp, y - 1);
    if (mode === 'swp') {
      fv -= W * 12 * Math.pow(1 + wInfl, y - 1);
      if (fv <= 0) {
        if (deadYear == null) deadYear = y;
        fv = 0;
      }
    }
    const interest = Math.max(0, fv) * fdRate;
    const tax = profile.interestTax(interest);
    taxes.push(tax);
    fv += interest - tax;
    out.push(Math.round(Math.max(0, fv) / defl(y)));
  }
  return { path: out, deadYear, taxes };
}

/** Year-by-year tax on the middle (expected-return) path. */
function taxRows(ctx, basket, fd) {
  const { mode, A, T, stepUp, W, wInfl, profile, harvest } = ctx;
  const E = basket.stats.E;
  const eqShare = basket.stats.equityShare;
  const rows = [];
  if (mode === 'swp') {
    let v = A;
    let cost = A;
    for (let y = 1; y <= T; y++) {
      const want = W * 12 * Math.pow(1 + wInfl, y - 1);
      const w = Math.min(want, v);
      const gain = v > 0 ? w * (1 - cost / v) : 0;
      cost -= v > 0 ? (w * cost) / v : 0;
      v -= w;
      const eq = gain * eqShare;
      const ot = gain - eq;
      const tax = profile.gainsTax(y === 1 ? { eqSt: eq, otSt: ot } : y <= 2 ? { eqLt: eq, otSt: ot } : { eqLt: eq, otLt: ot });
      rows.push({ y, withdrawn: Math.round(w), gain: Math.round(gain), tax: Math.round(tax), net: Math.round(w - tax), fdTax: Math.round(fd.taxes[y - 1] || 0), left: Math.round(v * (1 + E)) });
      v *= 1 + E;
      if (v <= 1) break;
    }
    return rows;
  }
  let v = mode === 'yearly' ? 0 : A;
  let basis = v;
  for (let y = 1; y <= T; y++) {
    if (mode === 'yearly') {
      const c = A * Math.pow(1 + stepUp, y - 1);
      v += c;
      basis += c;
    }
    v *= 1 + E;
    let booked = 0;
    let tax = 0;
    if (y < T) {
      if (harvest) {
        booked = Math.min(Math.max(0, (v - basis) * eqShare), profile.room);
        basis += booked;
      }
    } else tax = exitTax(profile, v - basis, T, eqShare, mode);
    rows.push({ y, value: Math.round(v), booked: Math.round(booked), tax: Math.round(tax), fdTax: Math.round(fd.taxes[y - 1] || 0) });
  }
  return rows;
}

/** Highest starting monthly withdrawal with at least `conf`% chance of lasting T years. */
function safeMonthly(ctx, basket, conf = 80) {
  const st = basket.stats;
  let lo = 0;
  let hi = ctx.A * 0.015;
  for (let i = 0; i < 11; i++) {
    const mid = (lo + hi) / 2;
    const run = runPaths({ mode: 'swp', A: ctx.A, T: ctx.T, E: st.E, sigma: st.sigma, sigmaE: st.sigmaE, paths: 600, seed: ctx.seed, W: mid, wInfl: ctx.wInfl, flex: ctx.flex });
    let lasts = 0;
    for (let p = 0; p < run.N; p++) if (!run.dead[p]) lasts++;
    if ((lasts / run.N) * 100 >= conf) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo / 500) * 500;
}

/* -------------------------------------------------------------- history */

function cleanSeries(code) {
  const s = loadSeries(code);
  const v = Float64Array.from(s.v);
  // Face-value changes (NAV x100 overnight) are data artifacts: rescale the earlier history
  for (let i = v.length - 1; i > 0; i--) {
    const r = v[i] / v[i - 1];
    if (r > 20 || r < 0.05) for (let j = 0; j < i; j++) v[j] *= r;
  }
  return { d: s.d, v };
}

/** How the basket's actual funds did in past periods of the same length (Direct plans, app data). */
function historyCheck(ctx, basket) {
  const { mode, A, T, g, stepUp, W, wInfl } = ctx;
  const fs = basket.funds.map((f) => ({ w: f.w, s: cleanSeries(f.code) })).filter((x) => x.s.d.length > 60);
  if (!fs.length) return null;
  const start = Math.max(...fs.map((x) => x.s.d[0]));
  const end = Math.min(...fs.map((x) => x.s.d[x.s.d.length - 1]));
  const years = (end - start) / Y;
  const out = { from: start, to: end, yearsAvailable: Math.round(years * 10) / 10, n: 0 };
  const growth = (t0, t1) => {
    let r = 0;
    for (const x of fs) {
      const a = navAt(x.s, t0, 10);
      const b = navAt(x.s, t1, 10);
      if (!a || !b) return null;
      r += (x.w * b) / a;
    }
    return r;
  };
  if (mode === 'swp') {
    const H = Math.min(T, Math.floor(years - 0.5));
    if (H < 3) return out;
    out.years = H;
    let ok = 0;
    const left = [];
    for (let t = start; t + Math.round(Y * H) <= end; t += 30) {
      let v = A;
      let Wy = W * 12;
      let died = false;
      for (let m = 0; m < 12 * H; m++) {
        if (m > 0 && m % 12 === 0) Wy *= 1 + wInfl;
        v -= Wy / 12;
        if (v <= 0) {
          died = true;
          break;
        }
        const gr = growth(t + Math.round(m * 30.44), t + Math.round((m + 1) * 30.44));
        if (gr == null) {
          died = null;
          break;
        }
        v *= gr;
      }
      if (died === null) continue;
      out.n++;
      if (!died) {
        ok++;
        left.push(((v / Math.pow(1 + wInfl, H)) / A) * 100);
      } else left.push(0);
    }
    if (!out.n) return out;
    left.sort((a, b) => a - b);
    out.lastedPct = Math.round((ok / out.n) * 100);
    out.leftMedianPct = Math.round(left[Math.floor(left.length / 2)]);
    out.leftWorstPct = Math.round(left[0]);
    return out;
  }
  if (years < T + 0.25) return out;
  const res = [];
  for (let t = start; t + Math.round(Y * T) <= end; t += 7) {
    const tEnd = t + Math.round(Y * T);
    if (mode === 'lump') {
      const gr = growth(t, tEnd);
      if (gr != null) res.push({ rate: (Math.pow(gr, 1 / T) - 1) * 100, loss: gr < 1 });
    } else {
      let v = 0;
      let inv = 0;
      let tv = 0;
      let bad = false;
      for (let k = 0; k < T; k++) {
        const c = A * Math.pow(1 + stepUp, k);
        const gr = growth(t + Math.round(Y * k), tEnd);
        if (gr == null) {
          bad = true;
          break;
        }
        v += c * gr;
        inv += c;
        tv += c * Math.pow(1 + g, T - k);
      }
      if (!bad) res.push({ hit: v >= tv, loss: v < inv });
    }
  }
  out.n = res.length;
  if (!res.length) return out;
  out.years = T;
  out.beatPct = Math.round((res.filter((x) => (mode === 'lump' ? x.rate >= g * 100 : x.hit)).length / res.length) * 100);
  out.lossPct = Math.round((res.filter((x) => x.loss).length / res.length) * 100);
  if (mode === 'lump') {
    const rs = res.map((x) => x.rate).sort((a, b) => a - b);
    out.medianRate = +rs[Math.floor(rs.length / 2)].toFixed(1);
    out.worstRate = +rs[0].toFixed(1);
  }
  return out;
}

/* ----------------------------------------------------------------- main */

const num = (x, d) => (Number.isFinite(Number(x)) && x !== '' && x != null ? Number(x) : d);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function simulatePlan(opts = {}) {
  const s = getSettings();
  const mode = ['lump', 'yearly', 'swp'].includes(opts.mode) ? opts.mode : 'lump';
  const engine = ['math', 'ai', 'blend'].includes(opts.engine) ? opts.engine : s.engines.defaultEngine;
  const T = Math.round(clamp(num(opts.years, mode === 'swp' ? 30 : mode === 'yearly' ? 10 : 5), mode === 'swp' ? 3 : 1, 50));
  const A = clamp(num(opts.amount, mode === 'swp' ? 1e7 : mode === 'yearly' ? 2e5 : 1e6), 1000, 1e11);
  const g = clamp(num(opts.target, s.floorPct), 0, 40) / 100;
  const stepUp = mode === 'yearly' ? clamp(num(opts.stepUpPct, 0), 0, 30) / 100 : 0;
  const W = mode === 'swp' ? clamp(num(opts.wdMonthly, (A * 0.035) / 12), 0, A) : 0;
  const wInfl = clamp(num(opts.wdInflPct, 6), 0, 15) / 100;
  const flex = mode === 'swp' && !!opts.flex;
  const entry = mode === 'lump' && ['stp6', 'stp12'].includes(opts.entry) ? opts.entry : 'now';
  const stpMonths = entry === 'stp6' ? 6 : entry === 'stp12' ? 12 : 0;
  const harvest = opts.harvest !== false && mode !== 'swp';
  const real = opts.real !== false;
  const profile = taxProfile(opts.tax || {}, s);
  const infl = mode === 'swp' ? wInfl : s.sim.inflationPct / 100;
  const defl = (y) => (real ? Math.pow(1 + infl, y) : 1);
  const seed = (Math.imul(T * 7919 + ['lump', 'yearly', 'swp'].indexOf(mode) * 104729, 2654435761) ^ Math.round(A / 1000)) >>> 0;
  const ctx = { mode, A, T, g, stepUp, W, wInfl, flex, harvest, profile, defl, seed, fdRate: s.fdRatePct / 100 };

  const keys = [...STANDARD];
  if (PERSONAL.includes(opts.basket)) keys.push(opts.basket);
  const park = buildBasket('park', engine, s, 1);
  const built = keys.map((k) => buildBasket(k, engine, s, T)).filter(Boolean);
  if (!built.length) return { error: 'Market data is still loading', mode };

  const runs = new Map();
  const rows = built.map((b) => {
    const run = runPaths({
      mode,
      A,
      T,
      E: b.stats.E,
      sigma: b.stats.sigma,
      sigmaE: b.stats.sigmaE,
      paths: 1200,
      seed,
      stepUp,
      stpMonths,
      park: park ? { E: park.stats.E, sigma: Math.max(0.005, park.stats.sigma) } : null,
      W,
      wInfl,
      flex,
      harvestRoom: harvest ? profile.room : 0,
      eqShare: b.stats.equityShare,
    });
    runs.set(b.key, run);
    const sum = summarize(run, { ...ctx, eqShare: b.stats.equityShare });
    return {
      key: b.key,
      name: b.name,
      desc: b.desc,
      personal: PERSONAL.includes(b.key),
      E: +(b.stats.E * 100).toFixed(1),
      sigma: +(b.stats.sigma * 100).toFixed(1),
      equityShare: Math.round(b.stats.equityShare * 100),
      belowFloor: b.funds.some((f) => f.E < s.floorPct),
      funds: b.funds.map((f) => ({ code: f.code, name: f.name, isin: f.isin, w: +(f.w * 100).toFixed(1), E: f.E, src: f.src })),
      ...sum,
    };
  });
  const std = rows.filter((r) => !r.personal);
  const ok = std.filter((r) => r.chance >= 80).sort((a, b) => a.sigma - b.sigma)[0];
  const best = ok || [...std].sort((a, b) => b.chance - a.chance || a.sigma - b.sigma)[0];
  const selKey = rows.some((r) => r.key === opts.basket) ? opts.basket : best.key;
  const sel = built.find((b) => b.key === selKey);
  const run = runs.get(selKey);
  const fd = fdPath(ctx);
  const result = { band: bands(run, defl), fd: fd.path, fdDeadYear: fd.deadYear, taxRows: taxRows(ctx, sel, fd), history: historyCheck(ctx, sel) };
  if (mode !== 'swp') {
    // Lines measured at each year end, after that year's contribution (matches the bands)
    const inv = contributions(mode, A, T, stepUp);
    result.invested = [];
    result.targetPath = [];
    let c = 0;
    let tg = mode === 'yearly' ? 0 : A;
    for (let y = 0; y <= T; y++) {
      result.invested.push(Math.round((mode === 'yearly' ? c : A) / defl(y)));
      result.targetPath.push(Math.round(tg / defl(y)));
      if (y < T) {
        const add = mode === 'yearly' ? inv.list[y] : 0;
        c += add;
        tg = (tg + add) * (1 + g);
      }
    }
    const round = mode === 'lump' ? 1000 : 500;
    const lines = sel.funds.map((f) => ({ code: f.code, name: f.name, isin: f.isin, w: +(f.w * 100).toFixed(1), amount: Math.round((A * f.w) / round) * round }));
    const diff = A - lines.reduce((a, l) => a + l.amount, 0);
    if (lines.length) lines.sort((a, b) => b.amount - a.amount)[0].amount += diff;
    result.split = lines.filter((l) => l.amount > 0);
  }
  if (mode === 'swp') {
    result.safeMonthly = safeMonthly(ctx, sel, 80);
    result.safePct = +(((result.safeMonthly * 12) / A) * 100).toFixed(1);
    result.netYear1 = result.taxRows[0] ? Math.round(result.taxRows[0].net / 12) : null;
  }
  if (mode === 'lump') {
    result.stp = [0, 6, 12].map((k) => {
      const r = runPaths({ mode, A, T, E: sel.stats.E, sigma: sel.stats.sigma, sigmaE: sel.stats.sigmaE, paths: 1200, seed, stpMonths: k, park: park ? { E: park.stats.E, sigma: Math.max(0.005, park.stats.sigma) } : null, harvestRoom: 0, eqShare: sel.stats.equityShare });
      const sm = summarize(r, { ...ctx, eqShare: sel.stats.equityShare });
      return { months: k, chance: sm.chance, p50: sm.p50, p10: sm.p10, loss: sm.loss };
    });
  }
  return {
    mode,
    engine,
    years: T,
    amount: A,
    target: +(g * 100).toFixed(2),
    stepUpPct: stepUp * 100,
    wdMonthly: Math.round(W),
    wdInflPct: +(wInfl * 100).toFixed(2),
    flex,
    entry,
    harvest,
    real,
    inflationPct: +(infl * 100).toFixed(2),
    floorPct: s.floorPct,
    fdRatePct: s.fdRatePct,
    horizonUsed: horizonFor(T),
    profile: { mode: profile.mode, regime: profile.regime, slabPct: profile.slabPct, effectivePct: profile.effectivePct ?? null, compare: profile.compare ?? null, shield: Math.round(profile.shield), room: Math.round(profile.room), income: profile.income ?? null, ageBand: profile.ageBand ?? null },
    rules: taxRulesStatus(),
    baskets: rows,
    best: best.key,
    selected: selKey,
    result,
  };
}
