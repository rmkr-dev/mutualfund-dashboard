// Prompts and JSON schemas for every AI task. Fund forecasts are BLIND: Claude sees the same
// facts and macro snapshot as the Math engine, but never Math's numbers, so the two tracks are
// independent second opinions (divergence and "who was closer" stay meaningful).
import { isoFromDay } from '../util/dates.js';

export const SYSTEM_PROMPT = `You are the forecasting analyst inside MF Compass, a personal research dashboard for Indian mutual funds (Direct plan, Growth option, bought through Zerodha Coin).
You give calibrated, probabilistic estimates - not promises - and you are not a SEBI-registered investment adviser; the user makes their own decisions.
Calibration rules:
- Form your own view from the facts given (returns, risk, category, valuations, rates) and your knowledge. An independent statistical model also forecasts these funds; you are deliberately NOT shown its numbers.
- Long-run Indian equity returns have been roughly 11-13% a year; small/mid caps carry higher variance, not reliably higher returns. Rich valuations lower expected returns; do not extrapolate recent booms or crashes.
- Every estimate is an annualised return (CAGR, %) as [bear, base, bull] ~ [10th, 50th, 90th percentile]; keep bear <= base <= bull. One-year ranges for equity funds are wide (often -15 to +35); widen when uncertain.
- Be concise. Reply with JSON only, matching the provided schema exactly. No prose outside JSON.`;

const range = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };

const fundItem = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'p1', 'p2', 'p5', 'confidence', 'stance', 'why'],
  properties: {
    code: { type: 'integer' },
    p1: range,
    p2: range,
    p5: range,
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    stance: { type: 'string', enum: ['accumulate', 'hold', 'watch', 'avoid'] },
    why: { type: 'string' },
    risks: { type: 'array', items: { type: 'string' } },
  },
};

export const MARKET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['market', 'funds'],
  properties: {
    market: {
      type: 'object',
      additionalProperties: false,
      required: ['stance', 'summary', 'drivers'],
      properties: {
        stance: { type: 'string', enum: ['bullish', 'neutral', 'cautious', 'bearish'] },
        summary: { type: 'string' },
        drivers: { type: 'array', items: { type: 'string' } },
        categoryViews: {
          type: 'array',
          items: { type: 'object', additionalProperties: false, required: ['category', 'view'], properties: { category: { type: 'string' }, view: { type: 'string' } } },
        },
        sources: { type: 'array', items: { type: 'string' } },
      },
    },
    funds: { type: 'array', items: fundItem },
  },
};

export const SWEEP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['funds'],
  properties: { funds: { type: 'array', items: fundItem } },
};

export const PORTFOLIO_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'healthScore', 'summary', 'actions', 'capitalSafety', 'taxComment', 'monthPlanComment', 'warnings'],
  properties: {
    headline: { type: 'string' },
    healthScore: { type: 'integer' },
    summary: { type: 'string' },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'fund', 'detail'],
        properties: {
          type: { type: 'string', enum: ['add', 'trim', 'switch', 'hold', 'harvest', 'review'] },
          fund: { type: 'string' },
          detail: { type: 'string' },
        },
      },
    },
    capitalSafety: { type: 'string' },
    taxComment: { type: 'string' },
    monthPlanComment: { type: 'string' },
    goalComment: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string' } },
  },
};

const f1 = (x) => (x == null || !Number.isFinite(Number(x)) ? '-' : Number(x).toFixed(1));
const f2 = (x) => (x == null || !Number.isFinite(Number(x)) ? '-' : Number(x).toFixed(2));
const arr = (a) => (a ? `[${a.slice(0, 3).map(f1).join(',')}]` : '-');

/** Fact sheet per fund: no model forecasts, only observable facts. */
export function fundLines(rows) {
  return rows
    .map((r) => [r.c, r.n, r.cat + (r.fl.rs ? ' (rising star)' : ''), f1(r.age), f1(r.r.y1), f1(r.r.y3), f1(r.r.y5), f1(r.vol), f1(r.mdd), f2(r.beta), f2(r.sharpe), f1(r.dip52), r.catRank1y == null ? '-' : r.catRank1y].join(' | '))
    .join('\n');
}

const FUND_HEADER = 'code | name | category | age(y) | 1Y% | 3Y% CAGR | 5Y% CAGR | vol% | maxDD5y% | beta vs Nifty | Sharpe | % below 52w high | 1Y category percentile (100=best)';

function macroBlock(macro) {
  if (!macro) return 'Macro snapshot: unavailable.';
  const v = (x, suf = '') => (x?.v == null ? 'n/a' : `${f2(x.v)}${suf}${x.stale ? ' (stale)' : ''}`);
  const pe = (seg, label) => {
    const p = macro.pe?.[seg];
    return p ? `${label} P/E ${f1(p.v)}${p.pct != null ? ` (${p.pct}th percentile since 2012)` : ''}` : null;
  };
  return [
    `Macro snapshot (public sources): 10Y G-Sec ${v(macro.rf10, '%')}; RBI repo ${v(macro.repo, '%')}; CPI inflation (latest annual) ${v(macro.cpi, '%')}; USD/INR ${v(macro.usdinr)}${macro.usdinr?.chg1y != null ? ` (${f1(macro.usdinr.chg1y)}% in 1Y)` : ''}; Brent $${v(macro.brent)}${macro.brent?.chg1y != null ? ` (${f1(macro.brent.chg1y)}% in 1Y)` : ''}.`,
    'Valuations: ' + [pe('n50', 'Nifty 50'), pe('n500', 'Nifty 500'), pe('mid150', 'Midcap 150'), pe('sc250', 'Smallcap 250')].filter(Boolean).join('; ') + '.',
  ].join('\n');
}

function contextBlock({ bench, categories, navDay, settings, macro, funnel }) {
  const cats = Object.entries(categories || {})
    .filter(([, c]) => (c.eligible ?? c.n) >= 1)
    .sort((a, b) => (b[1].eligible ?? 0) - (a[1].eligible ?? 0))
    .map(([k, c]) => `${k}: ${c.eligible ?? c.n} ranked funds; median trailing 1Y ${f1(c.medY1)}%, 3Y ${f1(c.medY3)}%, 5Y ${f1(c.medY5)}%`)
    .join('\n');
  return `NAV data as of ${isoFromDay(navDay)}.
User: return floor ${settings.floorPct}% a year; risk profile "${settings.riskProfile.replace('_', ' with ')}"; invests Rs ${settings.monthly.min.toLocaleString('en-IN')}-${settings.monthly.max.toLocaleString('en-IN')} a month in ad-hoc lump sums; goal: harvest about Rs ${settings.goal.annualTaxFreeTarget.toLocaleString('en-IN')} of tax-free equity LTCG every financial year while keeping capital invested.
Benchmark (Nifty 50 index fund): 1Y ${f1(bench?.r?.y1)}%, 3Y ${f1(bench?.r?.y3)}%, 5Y ${f1(bench?.r?.y5)}%, 10Y ${f1(bench?.r?.y10)}%.
${macroBlock(macro)}

FULL CATALOGUE (all ${funnel?.eligible ?? '?'} ranked funds in the app, by category; the fund list further below is only a sample):
${cats}`;
}

export function marketPrompt({ rows, sampleNote, bench, categories, navDay, today, settings, allowWeb, macro, funnel }) {
  return `Today is ${isoFromDay(today)}.
${contextBlock({ bench, categories, navDay, settings, macro, funnel })}

TASK
${allowWeb ? '1. Use web search (at most 6 searches) to check current Indian market conditions: Nifty 50 / Midcap / Smallcap valuations, RBI policy and rates, inflation, FII/DII flows, earnings outlook, the rupee, gold and silver, US and global markets (for international funds), and notable news for the funds below (manager changes, mergers, SEBI actions).\n' : '1. Use your own knowledge of recent market conditions (no web access this run).\n'}2. For EVERY fund in the sample below (all ${rows.length} of them), return p1, p2, p5 = annualised return [bear, base, bull] in % for 1, 2 and 5 years, plus confidence, stance (accumulate | hold | watch | avoid, for a growth investor with guardrails), why (max 30 words) and up to 3 short risks.
3. Fill "market": overall stance, a summary of max 70 words, 3-6 key drivers, one-line views for the main categories of the FULL CATALOGUE above (not just the sample), and the sources you used. Category counts come from the catalogue list, never from the sample.

SAMPLE (${sampleNote}; ${FUND_HEADER}):
${fundLines(rows)}`;
}

export function sweepPrompt({ rows, bench, categories, navDay, today, settings, marketSummary, macro, funnel }) {
  return `Today is ${isoFromDay(today)}.
${contextBlock({ bench, categories, navDay, settings, macro, funnel })}
${marketSummary ? `\nLatest market view from this app's last web-researched run:\n${marketSummary}\n` : ''}
TASK: For EVERY fund below (all ${rows.length}), return p1, p2, p5 = annualised return [bear, base, bull] in % for 1, 2 and 5 years, plus confidence, stance (accumulate | hold | watch | avoid), why (max 25 words) and up to 2 short risks. Use the facts, the macro snapshot, the market view above and your own knowledge; no web access.

FUNDS (${FUND_HEADER}):
${fundLines(rows)}`;
}

export function portfolioPrompt({ pf, health, harvest, plan, goal, settings, today, bench, allowWeb, market, macro }) {
  const money = (x) => `Rs ${Math.round(x).toLocaleString('en-IN')}`;
  const holdings = pf.holdings
    .map(
      (h) =>
        `- ${h.name} [${h.cat}, ${h.tax === 'equity' ? 'equity-taxed' : 'non-equity tax'}]: value ${money(h.value)} (${h.weight.toFixed(1)}%), invested ${money(h.invested)}, gain ${f1(h.gainPct)}%, XIRR ${h.xirr == null ? 'n/a' : f1(h.xirr) + '%'}, LT units ${h.ltUnits.toFixed(2)}, ST units ${h.stUnits.toFixed(2)}, fund 1Y ${f1(h.r?.y1)}% 3Y ${f1(h.r?.y3)}%, vol ${f1(h.vol)}%, projection 5Y ${arr(h.proj?.[5])} (${h.proj?.src || 'none'}), stance ${h.stance || '-'}`,
    )
    .join('\n');
  const alloc = health.alloc.map((a) => `${a.label}: ${a.pct.toFixed(1)}% (target ${a.target}%)`).join('; ');
  const issues = health.items.map((i) => `[${i.level}] ${i.title} - ${i.detail}`).join('\n');
  const planLines = plan.lines.map((l) => `${money(l.amount)} -> ${l.name || '(none)'} [${l.label}] ${l.reason || ''}`).join('\n');
  const harvestLines = harvest.plan.map((p) => `redeem ${p.units} units of ${p.name}: proceeds ${money(p.proceeds)}, LTCG ${money(p.gain)}`).join('\n');
  return `Today is ${isoFromDay(today)}. Benchmark Nifty 50: 1Y ${f1(bench?.r?.y1)}%, 3Y ${f1(bench?.r?.y3)}%.
${macroBlock(macro)}
${market ? `Latest market view: ${market}\n` : ''}
INVESTOR
Risk profile: ${settings.riskProfile.replace('_', ' with ')}. Invests ${money(settings.monthly.min)}-${money(settings.monthly.max)} a month ad hoc. Return floor ${settings.floorPct}%. Income-tax slab ${settings.tax.slabPct}%.
Goal: take about ${money(settings.goal.annualTaxFreeTarget)} of equity LTCG every financial year tax-free (Sec 112A exemption ${money(settings.tax.ltcgExemption)}), keep capital safe and invested, keep investing monthly.

PORTFOLIO (as of ${pf.asOf || 'latest upload'}): value ${money(pf.totals.value)}, invested ${money(pf.totals.invested)}, gain ${f1(pf.totals.gainPct)}%, XIRR ${pf.totals.xirr == null ? 'n/a' : f1(pf.totals.xirr) + '%'}.
${holdings}

ALLOCATION vs TARGET: ${alloc}
HEALTH CHECKS (rule-based):
${issues || 'none'}

THIS MONTH'S RULE-BASED PLAN for ${money(plan.amount)}:
${planLines}

TAX (${harvest.fy.label}, ends ${harvest.fy.endIso}): realised equity LTCG so far ${money(harvest.realized.effectiveEquityLT)}; target ${money(harvest.target)}; remaining ${money(harvest.remaining)}; harvestable LT gains now ${money(harvest.harvestableTotal)}.
Rule-based harvest plan:
${harvestLines || 'nothing to harvest yet'}

GOAL TRACKER: base-case first FY with sustainable ${money(goal.target)} withdrawals: ${goal.scenarios.base.firstFy || 'not within horizon'}; corpus needed ~${goal.requiredCorpus ? money(goal.requiredCorpus) : 'n/a'}.

TASK
${allowWeb ? 'Optionally use web search (max 4 searches) for recent news on the funds held. ' : ''}Review this portfolio for the goal above. Return: headline (max 15 words); healthScore 0-100; summary (max 90 words); 3-7 concrete actions (type add | trim | switch | hold | harvest | review, the fund name, detail max 35 words); capitalSafety (max 50 words); taxComment on the harvest plan (max 50 words); monthPlanComment on this month's split (max 50 words); goalComment (max 40 words); warnings (short strings). Frame actions as considerations for the investor to decide on.`;
}
