// Portfolio health checks: allocation vs target, concentration guardrails, return overlap
// between funds, funds lagging their category, and capital-safety indicators.
import { getSettings } from '../config.js';
import { overlapMatrix } from '../engine/overlap.js';
import { BUCKETS } from '../data/universe.js';
import { loadSeries } from '../db.js';
import { getRows } from '../engine/market.js';
import { correlation, median, trailing, weeklyReturnsOn } from '../engine/metrics.js';
import { dayFromYMD, isoFromDay, todayIST, ymdFromDay } from '../util/dates.js';

export function allocation(pf, settings = getSettings()) {
  const total = pf.totals.value || 0;
  const by = Object.fromEntries(Object.keys(BUCKETS).map((k) => [k, 0]));
  for (const h of pf.holdings) by[h.bucket] = (by[h.bucket] || 0) + h.value;
  return Object.keys(BUCKETS).map((k) => {
    const pct = total ? (by[k] / total) * 100 : 0;
    const target = settings.targetMix[k] ?? 0;
    return { bucket: k, label: BUCKETS[k], value: by[k], pct, target, diff: pct - target };
  });
}

function lastQuarterEnds(n) {
  const today = todayIST();
  const { y } = ymdFromDay(today);
  const out = [];
  for (let yy = y; yy >= y - 3; yy--) for (const [m, d] of [[11, 31], [8, 30], [5, 30], [2, 31]]) out.push(dayFromYMD(yy, m, d));
  return out.filter((d) => d < today - 3).slice(0, n);
}

let underCache = { key: '', at: 0, result: [] };

/** Funds below their category median 1-year return at the last 2+ quarter-ends. */
function underperformers(pf) {
  const held = pf.holdings.filter((h) => h.code && h.cat && h.cat !== 'Unmatched');
  const key = held.map((h) => h.code).sort().join(',') + '|' + todayIST();
  if (underCache.key === key) return underCache.result;
  const qs = lastQuarterEnds(4);
  const rows = getRows();
  const peerSeries = new Map();
  const result = [];
  for (const h of held) {
    const peers = rows.filter((r) => r.el && r.cat === h.cat && r.c !== h.code);
    if (peers.length < 4) continue;
    const s = loadSeries(h.code);
    const marks = [];
    for (const q of qs) {
      const mine = trailing(s, 1, q);
      if (mine == null) continue;
      const peerVals = [];
      for (const p of peers) {
        if (!peerSeries.has(p.c)) peerSeries.set(p.c, loadSeries(p.c));
        const v = trailing(peerSeries.get(p.c), 1, q);
        if (v != null) peerVals.push(v);
      }
      if (peerVals.length < 4) continue;
      const med = median(peerVals);
      const below = peerVals.filter((v) => v < mine).length / peerVals.length;
      marks.push({ q: isoFromDay(q), mine, med, pctile: Math.round(below * 100), lag: mine < med });
    }
    let streak = 0;
    for (const m of marks) {
      if (m.lag) streak++;
      else break;
    }
    if (streak >= 2) result.push({ code: h.code, name: h.name, cat: h.cat, quarters: streak, marks, bottomQuartile: marks.slice(0, streak).every((m) => m.pctile < 25) });
  }
  underCache = { key, at: Date.now(), result };
  return result;
}

/** Held fund pairs that make the same bets: 3Y weekly active-return correlation (vs Nifty 50). */
function overlaps(pf) {
  const held = pf.holdings.filter((h) => h.code && h.value > 0);
  if (held.length < 2) return [];
  const mx = overlapMatrix(held.map((h) => h.code));
  const name = new Map(held.map((h) => [h.code, h.name]));
  const cat = new Map(held.map((h) => [h.code, h.cat]));
  return mx.pairs
    .filter((p) => p.tag === 'high overlap' || p.tag === 'similar bets')
    .map((p) => ({ a: name.get(p.a), b: name.get(p.b), codeA: p.a, codeB: p.b, corr: p.raw, active: p.active, tag: p.tag, sameCat: cat.get(p.a) === cat.get(p.b) }));
}

export function healthReport(pf, settings = getSettings()) {
  const g = settings.guardrails;
  const items = [];
  const alloc = allocation(pf, settings);
  const total = pf.totals.value || 0;
  if (!pf.holdings.length) return { score: null, items: [], alloc, overlaps: [], underperformers: [], safety: null };

  const pctOf = (f) => (total ? (pf.holdings.filter(f).reduce((a, h) => a + h.value, 0) / total) * 100 : 0);
  const sectoral = pctOf((h) => h.fl?.sec);
  const small = pctOf((h) => h.bucket === 'small');
  const intl = pctOf((h) => h.fl?.intl);
  if (sectoral > g.maxSectoralPct) items.push({ level: 'warn', title: `Sectoral/thematic funds are ${sectoral.toFixed(0)}% of your portfolio`, detail: `Your guardrail is ${g.maxSectoralPct}%. Sector bets can lag for years.` });
  if (small > g.maxSmallCapPct) items.push({ level: 'warn', title: `Small caps are ${small.toFixed(0)}% of your portfolio`, detail: `Your guardrail is ${g.maxSmallCapPct}%. Small caps can fall 40-60% in a bear market.` });
  if (intl > g.maxIntlPct) items.push({ level: 'warn', title: `International funds are ${intl.toFixed(0)}%`, detail: `Your guardrail is ${g.maxIntlPct}%. They are taxed as non-equity (no ₹1.25L exemption).` });
  for (const h of pf.holdings)
    if (h.weight > g.maxSingleFundPct) items.push({ level: 'warn', title: `${h.name} is ${h.weight.toFixed(0)}% of your portfolio`, detail: `Single-fund guardrail is ${g.maxSingleFundPct}%.`, code: h.code });
  const byAmc = {};
  for (const h of pf.holdings) byAmc[h.amc] = (byAmc[h.amc] || 0) + h.value;
  for (const [amc, v] of Object.entries(byAmc)) {
    const p = total ? (v / total) * 100 : 0;
    if (amc && p > g.maxSingleAmcPct && pf.holdings.length > 1) items.push({ level: 'warn', title: `${p.toFixed(0)}% sits with one fund house (${amc})`, detail: `AMC guardrail is ${g.maxSingleAmcPct}%.` });
  }
  for (const a of alloc)
    if (a.target > 0 && Math.abs(a.diff) >= 8)
      items.push({ level: 'info', title: `${a.label}: ${a.pct.toFixed(0)}% vs target ${a.target}%`, detail: a.diff > 0 ? 'Over target - the monthly planner will steer new money elsewhere.' : 'Under target - the monthly planner will prioritise it.' });

  const ov = overlaps(pf);
  for (const o of ov.slice(0, 5))
    items.push({ level: o.tag === 'high overlap' ? 'warn' : 'info', title: `${o.a} & ${o.b}: ${o.tag}`, detail: `Active corr ${o.active} · raw ${o.corr} (3Y weekly)`, tags: [o.tag] });

  const up = underperformers(pf);
  for (const u of up)
    items.push({
      level: u.bottomQuartile ? 'alert' : 'warn',
      title: `${u.name} has lagged its category for ${u.quarters} quarters`,
      detail: `1-year return below the ${u.cat} median at each of the last ${u.quarters} quarter-ends${u.bottomQuartile ? ' (bottom quartile)' : ''}.`,
      code: u.code,
    });

  for (const h of pf.holdings) {
    if (!h.matched) items.push({ level: 'alert', title: `Could not match "${h.name}" to an AMFI scheme`, detail: 'Its value uses the uploaded cost. Check the ISIN in your export.' });
    else if (h.proj && h.proj[5] && h.proj[5][1] < settings.floorPct)
      items.push({ level: 'warn', title: `${h.name} projects below your ${settings.floorPct}% floor over 5 years`, detail: `Base case ${h.proj[5][1].toFixed(1)}% a year.`, code: h.code });
    if (h.dip52 != null && h.dip52 >= settings.alerts.dipFromHighPct)
      items.push({ level: 'info', title: `${h.name} is ${h.dip52.toFixed(1)}% below its 52-week high`, detail: 'A dip in a fund you already rate well can be a top-up opportunity - or a signal to review.', code: h.code });
  }

  // Capital safety
  const bear1 = pf.totals.proj?.[1]?.[0] ?? null;
  const invested = pf.totals.invested;
  const wVol = total ? pf.holdings.reduce((a, h) => a + (h.vol ?? 15) * h.value, 0) / total : null;
  const wDd = total ? pf.holdings.reduce((a, h) => a + (h.mdd ?? 25) * h.value, 0) / total : null;
  const core = alloc.filter((a) => ['large_index', 'flexi_multi', 'hybrid'].includes(a.bucket)).reduce((x, a) => x + a.pct, 0);
  const safety = { bear1, invested, belowCapital: bear1 != null ? Math.min(0, bear1 - invested) : null, weightedVol: wVol, weightedMaxDD: wDd, coreShare: core, cushion: pf.totals.gain };
  if (bear1 != null && bear1 < invested)
    items.push({ level: 'warn', title: 'A bad year could take you below the money you put in', detail: `Bear-case 1-year value is about ₹${Math.round(invested - bear1).toLocaleString('en-IN')} below your invested capital.` });
  if (core < 50) items.push({ level: 'info', title: `Diversified core is ${core.toFixed(0)}% of the portfolio`, detail: 'Large/index, flexi/multi and hybrid funds cushion drawdowns; a satellite-heavy mix swings harder.' });

  const penalty = items.reduce((a, i) => a + (i.level === 'alert' ? 12 : i.level === 'warn' ? 6 : 1), 0);
  const order = { alert: 0, warn: 1, info: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  return { score: Math.max(0, 100 - penalty), items, alloc, overlaps: ov, underperformers: up, safety };
}
