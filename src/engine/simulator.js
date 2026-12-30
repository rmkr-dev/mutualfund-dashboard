// What-if SIP & goal simulator (Monte Carlo, seeded => same inputs, same answer).
// Basket expected return = weighted P50 of the chosen engine (Math / AI / Blend) at the matching
// horizon; risk = weighted fund volatility with sensible correlations, plus uncertainty about the
// expected return itself. Compared with a fixed deposit taxed every year at your slab.
import { getSettings } from '../config.js';
import { BUCKETS } from '../data/universe.js';
import { stmt } from '../db.js';
import { bucketCandidates } from '../portfolio/planner.js';
import { getPortfolio } from '../portfolio/portfolio.js';
import { finalProjection, getRow } from './market.js';

export const PRESETS = {
  conservative: { large_index: 30, flexi_multi: 15, hybrid: 50, gold_silver: 5 },
  balanced: { large_index: 30, flexi_multi: 30, mid: 10, hybrid: 25, gold_silver: 5 },
  aggressive: { large_index: 10, flexi_multi: 30, mid: 25, small: 25, thematic_intl: 10 },
};

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rnd) {
  let u = 0;
  while (u === 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

function horizonFor(years) {
  return years <= 1.5 ? 1 : years <= 3.5 ? 2 : 5;
}

/** Funds + weights for a basket. (Also used by the One-time / Yearly / Withdraw tabs in plan.js.) */
export function basketFunds(basket, engine, s, years) {
  const h = horizonFor(years);
  const fromRow = (row, w, bucket) => {
    const fp = finalProjection(row, engine) || finalProjection(row, 'math');
    if (!fp?.[h]) return null;
    return { code: row.c, name: row.n, bucket: bucket || row.b, w, E: fp[h][1], p10: fp[h][0], p90: fp[h][2], src: fp.src, sigma: row.vol ?? 15, risky: !(row.fl?.gold || row.fl?.intl), equityTax: row.tax === 'equity' };
  };
  let out = [];
  let startValue = 0;
  let startInvested = 0;
  if (basket === 'watchlist') {
    const codes = stmt('SELECT code FROM watchlist').all().map((r) => r.code);
    out = codes.map((c) => getRow(c)).filter(Boolean).map((r) => fromRow(r, 1 / codes.length));
  } else if (basket === 'portfolio' || basket === 'sample' || basket === 'draft') {
    const pf = getPortfolio({ book: basket === 'portfolio' ? 'real' : basket });
    const total = pf.totals.value || 0;
    out = pf.holdings.filter((x) => x.code && x.value > 0).map((x) => fromRow(getRow(x.code) || { c: x.code, n: x.name, b: x.bucket }, total ? x.value / total : 0));
    startValue = total;
    startInvested = pf.totals.invested || 0;
  } else {
    const mix = PRESETS[basket] || s.targetMix;
    const sum = Object.values(mix).reduce((a, b) => a + (b || 0), 0) || 1;
    for (const [bucket, pct] of Object.entries(mix)) {
      if (!(pct > 0)) continue;
      const pick = bucketCandidates(bucket, s)[0];
      if (pick) out.push(fromRow(pick.r, pct / sum, bucket));
    }
  }
  out = out.filter((x) => x && x.w > 0);
  const tw = out.reduce((a, x) => a + x.w, 0) || 1;
  for (const x of out) x.w /= tw;
  return { funds: out, startValue, startInvested, h };
}

/** Rounded monthly split of `amount` across basket weights. */
function splitAmount(funds, amount, roundTo) {
  const lines = funds.map((f) => ({ code: f.code, name: f.name, bucket: f.bucket, label: BUCKETS[f.bucket] || f.bucket, amount: Math.round((amount * f.w) / roundTo) * roundTo }));
  const diff = amount - lines.reduce((a, l) => a + l.amount, 0);
  if (lines.length) lines.sort((a, b) => b.amount - a.amount)[0].amount += diff;
  return lines.filter((l) => l.amount > 0).sort((a, b) => b.amount - a.amount);
}

export function simulate(opts = {}) {
  const s = getSettings();
  const monthly = Math.max(0, Number(opts.monthly ?? s.monthly.default));
  const stepUp = Number(opts.stepUpPct ?? s.sim.stepUpPct) / 100;
  const years = Math.min(40, Math.max(1, Math.round(Number(opts.years ?? s.goal.horizonYears))));
  const target = Math.max(0, Number(opts.target ?? s.sim.targetCorpus));
  const engine = ['math', 'ai', 'blend'].includes(opts.engine) ? opts.engine : s.engines.defaultEngine;
  const real = opts.real === true || opts.real === 'true';
  const infl = Number(opts.inflationPct ?? s.sim.inflationPct) / 100;
  const fdRate = Number(opts.fdRatePct ?? s.fdRatePct);
  const basket = String(opts.basket || 'target');
  const { funds, startValue, startInvested, h } = basketFunds(basket, engine, s, years);
  if (!funds.length) return { error: basket === 'watchlist' ? 'Your watchlist is empty' : 'No funds in this basket yet', basket };

  // Basket return & risk
  const E = funds.reduce((a, f) => a + f.w * f.E, 0);
  let varB = 0;
  for (const a of funds)
    for (const b of funds) {
      const rho = a === b ? 1 : a.risky && b.risky ? (a.bucket === b.bucket ? 0.92 : 0.8) : 0.2;
      varB += a.w * b.w * (a.sigma / 100) * (b.sigma / 100) * rho;
    }
  const sigma = Math.sqrt(varB);
  // Uncertainty about the expected return itself (~1-2% a year, more for riskier baskets)
  const riskyShare = funds.reduce((a, f) => a + (f.risky ? f.w : 0), 0);
  const sigmaE = 0.01 + 0.01 * riskyShare * Math.min(1, sigma / 0.15);
  const equityShare = funds.reduce((a, f) => a + (f.equityTax ? f.w : 0), 0);

  const months = years * 12;
  const PATHS = 2000;
  const rnd = mulberry32((Math.round(E * 100) * 31 + years * 7 + Math.round(monthly)) >>> 0);
  const atYear = Array.from({ length: years + 1 }, () => new Float64Array(PATHS));
  const finalPost = new Float64Array(PATHS);
  const muM = (e) => Math.log(1 + e) / 12;
  const sdM = sigma / Math.sqrt(12);
  const invested = [startInvested || startValue];
  let inv = startInvested || startValue;
  for (let y = 1; y <= years; y++) {
    inv += monthly * Math.pow(1 + stepUp, y - 1) * 12;
    invested.push(inv);
  }
  const tax = s.tax;
  for (let p = 0; p < PATHS; p++) {
    const e = E / 100 + sigmaE * gauss(rnd);
    const mu = muM(e);
    let c = startValue;
    atYear[0][p] = c;
    for (let k = 0; k < months; k++) {
      c += monthly * Math.pow(1 + stepUp, Math.floor(k / 12));
      c *= Math.exp(mu + sdM * gauss(rnd));
      if ((k + 1) % 12 === 0) atYear[(k + 1) / 12][p] = c;
    }
    // Post-tax if fully redeemed at the end (one FY): equity LTCG above the exemption, rest at 12.5%
    const gain = Math.max(0, c - inv);
    const eqGain = gain * equityShare;
    const t = (Math.max(0, eqGain - tax.ltcgExemption) * tax.ltcgRatePct + (gain - eqGain) * tax.otherLtcgRatePct) / 100;
    finalPost[p] = c - t * (1 + tax.cessPct / 100);
  }
  const defl = (y) => (real ? Math.pow(1 + infl, y) : 1);
  const q = (arr, f) => {
    const a = Float64Array.from(arr).sort();
    return a[Math.min(a.length - 1, Math.floor(f * a.length))];
  };
  const band = { p10: [], p50: [], p90: [] };
  for (let y = 0; y <= years; y++) {
    band.p10.push(Math.round(q(atYear[y], 0.1) / defl(y)));
    band.p50.push(Math.round(q(atYear[y], 0.5) / defl(y)));
    band.p90.push(Math.round(q(atYear[y], 0.9) / defl(y)));
  }
  // Fixed deposit: same money, interest taxed yearly at slab (+cess)
  const fdNet = (fdRate * (1 - (tax.slabPct / 100) * (1 + tax.cessPct / 100))) / 100;
  const fd = [Math.round(startValue)];
  let fv = startValue;
  for (let k = 0; k < months; k++) {
    fv += monthly * Math.pow(1 + stepUp, Math.floor(k / 12));
    fv *= Math.pow(1 + fdNet, 1 / 12);
    if ((k + 1) % 12 === 0) fd.push(Math.round(fv / defl((k + 1) / 12)));
  }
  const postReal = Array.from(finalPost, (v) => v / defl(years));
  const hit = target > 0 ? Math.round((postReal.filter((v) => v >= target).length / PATHS) * 100) : null;
  return {
    basket,
    engine,
    real,
    monthly,
    stepUpPct: stepUp * 100,
    years,
    target,
    horizonUsed: h,
    startValue: Math.round(startValue),
    E: Math.round(E * 10) / 10,
    sigma: Math.round(sigma * 1000) / 10,
    fdNetPct: Math.round(fdNet * 1000) / 10,
    inflationPct: infl * 100,
    band,
    invested: invested.map((v, y) => Math.round(v / defl(y))),
    fd,
    final: { p10: band.p10[years], p50: band.p50[years], p90: band.p90[years], postTaxP50: Math.round(q(postReal, 0.5)) },
    hit,
    beatFd: Math.round((postReal.filter((v) => v >= fd[years]).length / PATHS) * 100),
    funds: funds.map((f) => ({ code: f.code, name: f.name, bucket: f.bucket, w: Math.round(f.w * 1000) / 10, E: f.E, src: f.src })),
    split: splitAmount(funds, monthly, s.monthly.roundTo || 500),
  };
}
