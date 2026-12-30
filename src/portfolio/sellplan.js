// Tax-smart sell planner: rule-based flags (with reasons), exact units to sell, zero-tax harvest
// combinations, and a least-tax optimizer for raising cash. Estimates, not advice.
//
// Indian rules modelled (Budget 2024 defaults, editable in Settings > Tax):
//  - Redemptions are FIFO within a scheme: you sell the oldest units first, you cannot pick lots.
//  - Equity-oriented funds: long-term after 12 months, 12.5% above the yearly Rs 1.25L exemption;
//    short-term 20%.
//  - Other funds (international/gold/multi-asset FoF etc.): long-term after 24 months at 12.5%,
//    no exemption; short-term at your slab. Debt-like funds bought on/after 1 Apr 2023: slab always.
//  - Losses: short-term losses offset any gain; long-term losses only long-term gains.
//  - 4% cess on all of it. Exit loads are not in the data: young units get a "check exit load" tag.
import { getSettings } from '../config.js';
import { finalProjection, getAi } from '../engine/market.js';
import { dayFromYMD, fyOf, isoFromDay, todayIST, ymdFromDay } from '../util/dates.js';
import { allocation, healthReport } from './health.js';
import { getPortfolio, ltThresholdDays, realizedForFy, sourceFor } from './portfolio.js';

const APR_2023 = dayFromYMD(2023, 3, 1);
const r0 = (x) => Math.round(x);
const r3 = (x) => Math.floor(x * 1000) / 1000;

function lotClass(taxClass, d) {
  if (taxClass === 'equity') return 'equity';
  if (taxClass === 'debt' && d != null && d >= APR_2023) return 'slab';
  return 'other';
}

/** FIFO segments of a holding that can be sold today. */
function segments(h, today, s) {
  const ltDays = ltThresholdDays(h.tax === 'equity' ? 'equity' : 'other', s);
  return (h.lots || []).map((l) => {
    const cls = lotClass(h.tax, l.d);
    const lt = cls === 'slab' ? false : l.lt === true ? true : l.lt === false ? false : l.d != null ? today - l.d > ltDays : false;
    return { d: l.d, units: l.units, cost: l.price, nav: h.nav, cls, lt, locked: !!l.locked, young: l.d != null && today - l.d < 365 };
  });
}

/** Exact tax (incl. cess) on a set of realised gains, applying set-off in the taxpayer-favourable order. */
export function computeTax(g, s, exemptionLeft) {
  const slab = s.tax.slabPct / 100;
  const b = { slabST: (g.oST || 0) + (g.slab || 0), eqST: g.eqST || 0, oLT: g.oLT || 0, eqLT: g.eqLT || 0 };
  let stl = 0;
  let ltl = 0;
  for (const k of ['slabST', 'eqST'])
    if (b[k] < 0) {
      stl -= b[k];
      b[k] = 0;
    }
  for (const k of ['oLT', 'eqLT'])
    if (b[k] < 0) {
      ltl -= b[k];
      b[k] = 0;
    }
  // ST losses: highest rate first (slab, 20%), then LT without exemption, then equity LT
  for (const k of ['slabST', 'eqST', 'oLT', 'eqLT']) {
    const use = Math.min(stl, b[k]);
    b[k] -= use;
    stl -= use;
  }
  for (const k of ['oLT', 'eqLT']) {
    const use = Math.min(ltl, b[k]);
    b[k] -= use;
    ltl -= use;
  }
  const exempt = Math.min(Math.max(0, exemptionLeft), b.eqLT);
  const parts = {
    slabST: b.slabST * slab,
    eqST: (b.eqST * s.tax.stcgRatePct) / 100,
    oLT: (b.oLT * s.tax.otherLtcgRatePct) / 100,
    eqLT: ((b.eqLT - exempt) * s.tax.ltcgRatePct) / 100,
  };
  const base = parts.slabST + parts.eqST + parts.oLT + parts.eqLT;
  const tax = base * (1 + s.tax.cessPct / 100);
  return { tax: r0(tax), parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r0(v)])), exemptUsed: r0(exempt), carryLoss: r0(stl + ltl) };
}

function addGain(acc, seg, gain) {
  const k = seg.cls === 'equity' ? (seg.lt ? 'eqLT' : 'eqST') : seg.cls === 'slab' ? 'slab' : seg.lt ? 'oLT' : 'oST';
  acc[k] = (acc[k] || 0) + gain;
}

/**
 * Least-tax way to raise `amount` in cash. Greedy over each scheme's FIFO front lot, picking the
 * cheapest marginal tax per rupee (losses and exemption-covered gains first).
 */
function initState(pf, today, s) {
  return pf.holdings.filter((h) => h.matched && h.nav > 0).map((h) => ({ h, segs: segments(h, today, s).map((x) => ({ ...x })), i: 0 }));
}

function optimise(state, amount, s, exLeft, outlook) {
  const slab = s.tax.slabPct / 100;
  const gains = {};
  const lines = new Map();
  let remaining = amount;
  let guard = 0;
  while (remaining > 0.5 && guard++ < 5000) {
    let best = null;
    for (const st of state) {
      while (st.i < st.segs.length && st.segs[st.i].units <= 1e-6) st.i++;
      const seg = st.segs[st.i];
      if (!seg || seg.locked) continue;
      const gpu = seg.nav - seg.cost;
      const gainFrac = gpu / seg.nav; // gain per rupee of proceeds
      let rate;
      let cap = seg.units * seg.nav;
      if (gpu <= 0) rate = -0.2;
      else if (seg.cls === 'equity' && seg.lt) {
        const room = exLeft - (gains.eqLT || 0);
        if (room > 1) {
          rate = 0;
          cap = Math.min(cap, room / gainFrac);
        } else rate = s.tax.ltcgRatePct / 100;
      } else if (seg.cls === 'equity') rate = s.tax.stcgRatePct / 100;
      else if (seg.cls === 'other' && seg.lt) rate = s.tax.otherLtcgRatePct / 100;
      else rate = slab;
      const cost = gpu <= 0 ? gainFrac * 0.2 : gainFrac * rate;
      const tie = outlook(st.h.code);
      if (!best || cost < best.cost - 1e-9 || (Math.abs(cost - best.cost) < 1e-9 && tie < best.tie)) best = { st, seg, cost, cap, tie };
    }
    if (!best) break;
    const take = Math.min(remaining, best.cap);
    const units = take / best.seg.nav;
    best.seg.units -= units;
    const gain = units * (best.seg.nav - best.seg.cost);
    addGain(gains, best.seg, gain);
    const line = lines.get(best.st.h.code) || { code: best.st.h.code, name: best.st.h.name, isin: best.st.h.isin, units: 0, proceeds: 0, gain: 0, ltGain: 0, stGain: 0, cost: 0, young: false };
    line.units += units;
    line.proceeds += take;
    line.gain += gain;
    line.cost += units * best.seg.cost;
    if (best.seg.lt) line.ltGain += gain;
    else line.stGain += gain;
    if (best.seg.young) line.young = true;
    lines.set(best.st.h.code, line);
    remaining -= take;
  }
  return { lines: [...lines.values()].map((l) => ({ ...l, units: r3(l.units), proceeds: r0(l.proceeds), gain: r0(l.gain), ltGain: r0(l.ltGain), stGain: r0(l.stGain), cost: r0(l.cost) })), gains, raised: r0(amount - remaining), shortfall: r0(Math.max(0, remaining)) };
}

/** Pro-rata comparison: the same % of every holding (what a naive redemption would do). */
function proRata(pf, amount, s, today) {
  const total = pf.holdings.reduce((a, h) => a + (h.matched ? h.value : 0), 0);
  const gains = {};
  for (const h of pf.holdings) {
    if (!h.matched || !total) continue;
    let need = (amount * h.value) / total;
    for (const seg of segments(h, today, s)) {
      if (need <= 0.5 || seg.locked) break;
      const take = Math.min(need, seg.units * seg.nav);
      addGain(gains, seg, (take / seg.nav) * (seg.nav - seg.cost));
      need -= take;
    }
  }
  return gains;
}

/** Zero-tax harvest combinations within the remaining exemption, by strategy. */
function zeroTaxCombos(pf, s, exLeft, today, outlook, alloc) {
  if (exLeft < 500) return [];
  const over = new Set(alloc.filter((a) => a.diff > 3).map((a) => a.bucket));
  const strategies = [
    { key: 'weak', label: 'weakest outlook first', sort: (a, b) => outlook(a.code) - outlook(b.code) },
    { key: 'over', label: 'over-target buckets first', sort: (a, b) => (over.has(b.bucket) ? 1 : 0) - (over.has(a.bucket) ? 1 : 0) || b.weight - a.weight },
    { key: 'fewest', label: 'fewest funds', sort: (a, b) => b.ltGain - a.ltGain },
  ];
  // Loss booking: short-term or long-term losses at the front of a scheme raise the tax-free room
  const lossLines = [];
  let lossTotal = 0;
  for (const h of pf.holdings) {
    if (!h.matched) continue;
    let units = 0;
    let loss = 0;
    for (const seg of segments(h, today, s)) {
      if (seg.locked || seg.nav >= seg.cost) break;
      units += seg.units;
      loss += seg.units * (seg.nav - seg.cost);
    }
    if (loss < -100) {
      lossLines.push({ code: h.code, name: h.name, isin: h.isin, units: r3(units), proceeds: r0(units * h.nav), gain: r0(loss), cost: r0(units * h.nav - loss), loss: true });
      lossTotal += -loss;
    }
  }
  const run = (sorted, room) => {
    const lines = [];
    let acc = 0;
    for (const h of sorted) {
      if (!h.matched || h.tax !== 'equity' || acc >= room - 1) continue;
      let units = 0;
      let gain = 0;
      let cost = 0;
      for (const seg of segments(h, today, s)) {
        if (seg.locked || !seg.lt || seg.cls !== 'equity') break;
        const gpu = seg.nav - seg.cost;
        if (gpu <= 0) {
          units += seg.units; // losses only help
          gain += seg.units * gpu;
          cost += seg.units * seg.cost;
          continue;
        }
        const left = room - acc - gain;
        if (left <= 1) break;
        const u = Math.min(seg.units, left / gpu);
        units += u;
        gain += u * gpu;
        cost += u * seg.cost;
        if (u < seg.units) break;
      }
      if (units > 1e-4 && gain > 1) {
        lines.push({ code: h.code, name: h.name, isin: h.isin, units: r3(units), proceeds: r0(units * h.nav), gain: r0(gain), cost: r0(cost) });
        acc += gain;
      }
    }
    return { lines, gain: r0(acc) };
  };
  const out = [];
  for (const st of strategies) {
    const r = run([...pf.holdings].sort(st.sort), exLeft);
    if (r.lines.length) out.push({ key: st.key, label: st.label, ...r, proceeds: r.lines.reduce((a, l) => a + l.proceeds, 0), funds: r.lines.length, tax: 0 });
  }
  if (lossLines.length) {
    // Book the losses, which lets the same exemption cover that much more gain
    const r = run([...pf.holdings].sort(strategies[0].sort), exLeft + lossTotal);
    out.push({ key: 'loss', label: 'book losses, harvest more', lines: [...lossLines, ...r.lines], gain: r0(r.gain - lossTotal), grossGain: r.gain, lossBooked: r0(lossTotal), proceeds: [...lossLines, ...r.lines].reduce((a, l) => a + l.proceeds, 0), funds: lossLines.length + r.lines.length, tax: 0 });
  }
  // De-duplicate identical plans
  const seen = new Set();
  return out.filter((c) => {
    const k = c.lines
      .map((l) => `${l.code}:${l.units}`)
      .sort()
      .join('|');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Rule-based per-holding flags, each with a short reason. */
function holdingFlags(h, s, today, exLeft, health, floor) {
  const flags = [];
  const segs = segments(h, today, s);
  const front = [];
  for (const seg of segs) {
    if (seg.locked) break;
    front.push(seg);
  }
  const ltGainFront = front.filter((x) => x.lt && x.cls === 'equity').reduce((a, x) => a + x.units * (x.nav - x.cost), 0);
  if (h.tax === 'equity' && exLeft > 500 && ltGainFront > 100) flags.push({ tag: 'tax-free now', tone: 'good', why: `LT gain ₹${r0(Math.min(ltGainFront, exLeft)).toLocaleString('en-IN')} fits the exemption` });
  const nextLt = segs.filter((x) => !x.lt && x.d != null && x.cls !== 'slab').sort((a, b) => a.d - b.d)[0];
  if (nextLt) {
    const ltDays = ltThresholdDays(h.tax === 'equity' ? 'equity' : 'other', s);
    const days = nextLt.d + ltDays + 1 - today;
    if (days > 0 && days <= 120) flags.push({ tag: `LT in ${days}d`, tone: 'info', why: `${r3(nextLt.units)} units turn long-term on ${isoFromDay(nextLt.d + ltDays + 1)}` });
  }
  if (h.weight > s.guardrails.maxSingleFundPct) {
    const excess = ((h.weight - s.guardrails.maxSingleFundPct) / 100) * (h.value / (h.weight / 100));
    flags.push({ tag: 'trim: over cap', tone: 'warn', why: `${h.weight.toFixed(0)}% vs ${s.guardrails.maxSingleFundPct}% cap; ~₹${r0(excess).toLocaleString('en-IN')} over` });
  }
  const st = getAi(h.code)?.stance;
  if (st === 'avoid') flags.push({ tag: 'review: AI avoid', tone: 'warn', why: 'Claude stance is avoid' });
  if (health?.underperformers?.some((u) => u.code === h.code)) flags.push({ tag: 'review: lagging', tone: 'warn', why: 'Below category median 2+ quarters' });
  const p5 = h.proj?.[5]?.[1];
  if (p5 != null && p5 < floor) flags.push({ tag: 'below floor', tone: 'warn', why: `5Y ${p5.toFixed(1)}% < ${floor}%` });
  // FIFO: only losing lots at the very front of the queue can be sold without first selling gains
  let loss = 0;
  for (const x of front) {
    if (x.nav >= x.cost) break;
    loss += x.units * (x.nav - x.cost);
  }
  if (loss < -100) flags.push({ tag: 'loss harvest', tone: 'info', why: `Oldest units sit at a ₹${r0(-loss).toLocaleString('en-IN')} loss; selling them offsets gains` });
  if (segs.some((x) => x.young)) flags.push({ tag: 'check exit load', tone: 'muted', why: 'Units under 1 year old (often 1% exit load)' });
  if (segs.some((x) => x.locked)) flags.push({ tag: 'ELSS lock', tone: 'muted', why: 'Some units still in the 3-year lock-in' });
  return flags;
}

/**
 * Full sell plan for a book. `raise` (optional, Rs) adds the least-tax redemption plan.
 */
export function sellPlan({ book, raise } = {}) {
  const s = getSettings();
  const today = todayIST();
  const src = sourceFor(book);
  const pf = getPortfolio({ book: src.book });
  const fy = fyOf(today);
  const realized = realizedForFy(fy, s, src);
  const exLeft = Math.max(0, s.tax.ltcgExemption - realized.effectiveEquityLT);
  const health = pf.holdings.length ? healthReport(pf, s) : null;
  const alloc = pf.holdings.length ? allocation(pf, s) : [];
  const outlook = (code) => {
    const row = code ? { c: code } : null;
    return finalProjection(row)?.[5]?.[1] ?? 99;
  };
  const holdings = pf.holdings.map((h) => {
    const segs = segments(h, today, s);
    const lt = segs.filter((x) => x.lt);
    const taxFree = [];
    let room = h.tax === 'equity' ? exLeft : 0;
    let tfUnits = 0;
    for (const seg of segs) {
      if (seg.locked || !seg.lt || seg.cls !== 'equity') break;
      const gpu = seg.nav - seg.cost;
      if (gpu <= 0) {
        tfUnits += seg.units;
        continue;
      }
      if (room <= 1) break;
      const u = Math.min(seg.units, room / gpu);
      tfUnits += u;
      room -= u * gpu;
      if (u < seg.units) break;
    }
    void taxFree;
    return {
      code: h.code,
      name: h.name,
      isin: h.isin,
      tax: h.tax,
      units: r3(h.units),
      nav: h.nav,
      value: r0(h.value),
      weight: h.weight,
      ltUnits: r3(lt.reduce((a, x) => a + x.units, 0)),
      stUnits: r3(segs.filter((x) => !x.lt).reduce((a, x) => a + x.units, 0)),
      ltGain: r0(lt.reduce((a, x) => a + x.units * (x.nav - x.cost), 0)),
      stGain: r0(segs.filter((x) => !x.lt).reduce((a, x) => a + x.units * (x.nav - x.cost), 0)),
      taxFreeUnits: r3(tfUnits),
      taxFreeValue: r0(tfUnits * h.nav),
      flags: holdingFlags(h, s, today, exLeft, health, s.floorPct),
    };
  });
  const out = {
    book: pf.book,
    fy: { label: fy.label, end: isoFromDay(fy.end), daysLeft: fy.end - today },
    exemption: { limit: s.tax.ltcgExemption, used: r0(realized.effectiveEquityLT), left: r0(exLeft), target: s.goal.annualTaxFreeTarget },
    rates: { ltcg: s.tax.ltcgRatePct, stcg: s.tax.stcgRatePct, otherLt: s.tax.otherLtcgRatePct, slab: s.tax.slabPct, cess: s.tax.cessPct },
    holdings,
    combos: zeroTaxCombos(pf, s, Math.min(exLeft, s.goal.annualTaxFreeTarget), today, outlook, alloc),
  };
  const amt = Number(raise);
  if (amt > 0) {
    const opt = optimise(initState(pf, today, s), amt, s, exLeft, outlook);
    const tax = computeTax(opt.gains, s, exLeft);
    const naive = computeTax(proRata(pf, amt, s, today), s, exLeft);
    const res = { amount: r0(amt), ...opt, tax, naive: { tax: naive.tax }, saves: Math.max(0, naive.tax - tax.tax) };
    // FY split: if tax is due and the year ends soon, raise the tax-free part before 31 March and
    // the rest after 1 April under a fresh exemption (same FIFO state carried across both sales)
    const { m } = ymdFromDay(today);
    if (tax.tax > 0 && (m === 1 || m === 2)) {
      let lo = 0;
      let hi = amt;
      for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) / 2;
        if (computeTax(optimise(initState(pf, today, s), mid, s, exLeft, outlook).gains, s, exLeft).tax === 0) lo = mid;
        else hi = mid;
      }
      const st = initState(pf, today, s);
      optimise(st, lo, s, exLeft, outlook);
      const later = optimise(st, amt - lo, s, s.tax.ltcgExemption, outlook);
      const t2 = computeTax(later.gains, s, s.tax.ltcgExemption);
      if (t2.tax < tax.tax) res.fySplit = { now: r0(lo), afterApril: r0(amt - lo), date: isoFromDay(fy.end + 1), tax: t2.tax, saves: tax.tax - t2.tax };
    }
    out.raise = res;
  }
  return out;
}
