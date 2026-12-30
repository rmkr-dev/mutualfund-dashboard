// Planners: monthly deployment split, tax-free LTCG harvest plan, and the tax-free income goal.
import { getSettings } from '../config.js';
import { BUCKETS } from '../data/universe.js';
import { finalProjection, getAi, getRows } from '../engine/market.js';
import { median } from '../engine/metrics.js';
import { fyOf, isoFromDay, todayIST } from '../util/dates.js';
import { allocation } from './health.js';
import { fyInfo, getPortfolio, ltThresholdDays, realizedForFy } from './portfolio.js';

function riskPenalty(row, profile) {
  if (profile === 'aggressive') return 0;
  const k = profile === 'balanced' ? 2 : 1;
  let p = 0;
  if (row.fl.hv) p += 1.5 * k;
  if (row.fl.dd) p += 1 * k;
  if (profile === 'balanced' && row.vol) p += Math.max(0, row.vol - 15) * 0.1;
  return p;
}

/** Ranked buy candidates for a target-mix bucket. */
export function bucketCandidates(bucket, settings = getSettings()) {
  return getRows()
    .filter((r) => r.el && r.b === bucket && !r.fl.elss)
    .map((r) => {
      const fp = finalProjection(r);
      const p5 = fp?.[5]?.[1];
      const p1 = fp?.[1]?.[1];
      const ai = getAi(r.c);
      // Claude's stance nudges the score; the model's own estimate breaks ties (Claude uses round numbers)
      const stance = { accumulate: 0.3, hold: 0, watch: -0.3, avoid: -5 }[ai?.stance] ?? 0;
      return { r, fp, p5, p1, score: p5 == null ? -99 : p5 - riskPenalty(r, settings.riskProfile) + stance + (r.q?.[5]?.[1] ?? 0) * 0.01 };
    })
    .filter((x) => x.p5 != null && x.p5 >= settings.floorPct)
    .sort((a, b) => b.score - a.score);
}

const roundTo = (x, step) => Math.round(x / step) * step;

export function monthlyPlan(amount) {
  const s = getSettings();
  amount = Math.max(0, Number(amount) || s.monthly.default);
  const pf = getPortfolio();
  const alloc = allocation(pf, s);
  const after = pf.totals.value + amount;
  let needs = alloc.map((a) => ({ ...a, need: Math.max(0, (a.target / 100) * after - a.value) })).filter((a) => a.target > 0);
  let needSum = needs.reduce((x, a) => x + a.need, 0);
  if (needSum <= 0) {
    needs = needs.map((a) => ({ ...a, need: a.target }));
    needSum = needs.reduce((x, a) => x + a.need, 0);
  }
  let lines = needs.map((a) => ({ bucket: a.bucket, label: a.label, pctNow: a.pct, target: a.target, amount: (amount * a.need) / needSum })).sort((a, b) => b.amount - a.amount);
  // Respect max funds per month and minimum ticket: fold small buckets into the biggest
  const keep = lines.slice(0, s.monthly.maxFundsPerMonth).filter((l) => l.amount >= s.monthly.minPerFund);
  const kept = keep.length ? keep : lines.slice(0, 1);
  const dropped = lines.filter((l) => !kept.includes(l)).reduce((x, l) => x + l.amount, 0);
  kept[0].amount += dropped;
  for (const l of kept) l.amount = Math.max(s.monthly.minPerFund, roundTo(l.amount, s.monthly.roundTo));
  const diff = amount - kept.reduce((x, l) => x + l.amount, 0);
  kept[0].amount += diff;
  lines = kept;

  const heldCodes = new Map(pf.holdings.map((h) => [h.code, h]));
  for (const l of lines) {
    const cands = bucketCandidates(l.bucket, s);
    const topN = Math.max(3, Math.ceil(cands.length * 0.25));
    const heldGood = cands.slice(0, topN).find((c) => heldCodes.has(c.r.c));
    const pick = heldGood || cands[0];
    if (!pick) {
      l.reason = 'No fund in this bucket clears your return floor right now.';
      continue;
    }
    const gap = l.target - l.pctNow;
    l.code = pick.r.c;
    l.name = pick.r.n;
    l.isin = pick.r.isin;
    l.cat = pick.r.cat;
    l.p5 = pick.p5;
    l.p1 = pick.p1;
    l.src = pick.fp.src;
    l.held = !!heldGood;
    l.flags = pick.r.fl;
    l.alternatives = cands
      .filter((c) => c.r.c !== pick.r.c)
      .slice(0, 3)
      .map((c) => ({ code: c.r.c, name: c.r.n, p5: c.p5, isin: c.r.isin }));
    l.reason = `${l.label} is ${gap > 0 ? `${gap.toFixed(0)} pts under` : 'at'} target. ${heldGood ? 'You already hold this and it still ranks in the top quarter of its bucket' : 'Top-ranked in this bucket'} (${pick.p5.toFixed(1)}% a year over 5Y, ${pick.fp.src === 'ai' ? 'Claude' : pick.fp.src === 'calibrated' ? 'Claude-adjusted model' : 'model'} estimate).`;
  }
  const allocAfter = alloc.map((a) => {
    const add = lines.filter((l) => l.bucket === a.bucket).reduce((x, l) => x + l.amount, 0);
    return { ...a, pctAfter: after ? ((a.value + add) / after) * 100 : 0 };
  });
  return { amount, lines, allocAfter, portfolioValue: pf.totals.value };
}

/**
 * Tax-free harvest plan for the current FY: redeem long-term units (FIFO) whose gains add up to
 * your annual target (default Rs 1.2L, inside the Rs 1.25L Sec 112A exemption), take the gain as
 * income, and reinvest the principal portion.
 */
export function harvestPlan() {
  const s = getSettings();
  const pf = getPortfolio();
  const fy = fyInfo();
  const realized = realizedForFy(fyOf(todayIST()), s);
  const limit = s.tax.ltcgExemption;
  const target = Math.min(s.goal.annualTaxFreeTarget, limit);
  const remaining = Math.max(0, target - realized.effectiveEquityLT);
  const today = todayIST();
  const funds = [];
  let harvestableTotal = 0;
  let unknown = 0;
  for (const h of pf.holdings) {
    if (h.tax !== 'equity' || !h.matched) continue;
    const ltDays = ltThresholdDays('equity', s);
    const lock = h.fl?.elss ? s.tax.elssLockYears * 365 : 0;
    // FIFO: only the oldest consecutive LT (and unlocked) lots can be redeemed tax-efficiently
    const sellable = [];
    for (const l of h.lots) {
      const isLT = l.d != null ? today - l.d > ltDays : l.lt === true;
      if (l.d == null && l.lt == null) {
        unknown += l.units;
        break;
      }
      if (!isLT || (lock && l.d != null && today - l.d < lock)) break;
      sellable.push({ ...l, gpu: h.nav - l.price });
    }
    const gain = sellable.reduce((a, l) => a + l.units * l.gpu, 0);
    if (sellable.length) harvestableTotal += Math.max(0, gain);
    if (sellable.length && gain > 0) funds.push({ h, sellable, gain, p5: h.proj?.[5]?.[1] ?? 99 });
  }
  // Harvest from the weakest outlook first (also nudges rebalancing), then the largest gain
  funds.sort((a, b) => a.p5 - b.p5 || b.gain - a.gain);
  const plan = [];
  let acc = 0;
  for (const f of funds) {
    if (acc >= remaining - 1) break;
    let units = 0;
    let gain = 0;
    let cost = 0;
    for (const l of f.sellable) {
      if (acc + gain >= remaining - 1) break;
      const lotGain = l.units * l.gpu;
      if (l.gpu > 0 && acc + gain + lotGain > remaining) {
        const u = (remaining - acc - gain) / l.gpu;
        units += u;
        gain += u * l.gpu;
        cost += u * l.price;
        break;
      }
      units += l.units;
      gain += lotGain;
      cost += l.units * l.price;
    }
    if (units > 0.0005) {
      plan.push({ code: f.h.code, name: f.h.name, isin: f.h.isin, units: Math.floor(units * 1000) / 1000, nav: f.h.nav, proceeds: units * f.h.nav, gain, cost, p5: f.p5 === 99 ? null : f.p5 });
      acc += gain;
    }
  }
  const totals = { proceeds: plan.reduce((a, p) => a + p.proceeds, 0), gain: acc, reinvest: plan.reduce((a, p) => a + p.cost, 0) };
  return {
    fy,
    realized,
    limit,
    target,
    remaining,
    harvestableTotal,
    unknownUnits: unknown,
    plan,
    totals,
    hasLots: pf.hasTrades,
    notes: [
      `Redemptions are FIFO: your oldest units go first, so the plan only uses units held over ${s.tax.ltMonthsEquity} months.`,
      `NAVs move daily, so keep a buffer under the exemption limit (your ₹${target.toLocaleString('en-IN')} target leaves ₹${Math.max(0, limit - target).toLocaleString('en-IN')}).`,
      `Complete redemptions before ${fy.endIso} (end of ${fy.label}). Reinvest the principal portion so your capital keeps compounding.`,
      'Tax rules here are the Budget 2024 rates; confirm with a tax professional if rules change.',
    ],
  };
}

/** When does the portfolio become a sustainable tax-free income engine? */
export function goalTracker() {
  const s = getSettings();
  const pf = getPortfolio();
  const target = s.goal.annualTaxFreeTarget;
  const years = s.goal.horizonYears;
  const monthly = s.monthly.default;
  let base = pf.totals.expected?.[5];
  if (base == null) {
    const top = getRows()
      .filter((r) => r.el)
      .map((r) => finalProjection(r)?.[5]?.[1])
      .filter((x) => x != null)
      .sort((a, b) => b - a)
      .slice(0, 30);
    base = median(top) ?? 12;
  }
  const v = pf.totals.value;
  const p5 = pf.totals.proj?.[5];
  const bear = p5 && v ? (Math.pow(p5[0] / v, 1 / 5) - 1) * 100 : base - 5;
  const bull = p5 && v ? (Math.pow(p5[2] / v, 1 / 5) - 1) * 100 : base + 4;
  const fy0 = fyOf(todayIST());
  const sim = (ratePct) => {
    const mr = Math.pow(1 + ratePct / 100, 1 / 12) - 1;
    let corpus = pf.totals.value;
    let principal = pf.totals.invested;
    let started = false;
    let cum = 0;
    const rows = [];
    let firstFy = null;
    for (let y = 1; y <= years; y++) {
      for (let m = 0; m < 12; m++) {
        corpus = corpus * (1 + mr) + monthly;
        principal += monthly;
      }
      const gainAvail = Math.max(0, corpus - principal);
      if (!started && corpus * (ratePct / 100) >= target && gainAvail >= target) {
        started = true;
        firstFy = `FY ${fy0.key + y}-${String((fy0.key + y + 1) % 100).padStart(2, '0')}`;
      }
      let withdrawn = 0;
      if (started) {
        withdrawn = Math.min(target, gainAvail);
        corpus -= withdrawn;
        cum += withdrawn;
      }
      rows.push({ year: y, fyLabel: `FY ${fy0.key + y}-${String((fy0.key + y + 1) % 100).padStart(2, '0')}`, corpus, principal, withdrawn, cum });
    }
    return { rate: ratePct, rows, firstFy };
  };
  return {
    target,
    monthly,
    requiredCorpus: base > 0 ? target / (base / 100) : null,
    current: { value: pf.totals.value, invested: pf.totals.invested, ltGainNow: pf.totals.ltGain },
    progressPct: base > 0 ? Math.min(100, ((pf.totals.value * base) / 100 / target) * 100) : null,
    scenarios: { bear: sim(bear), base: sim(base), bull: sim(bull) },
    buckets: BUCKETS,
    note: 'Assumes you keep investing the monthly default, withdraw only the gain each year and reinvest the principal portion. Projections, not guarantees.',
    asOf: isoFromDay(todayIST()),
  };
}
