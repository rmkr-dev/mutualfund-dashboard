// Indian individual income tax for Simulate's One-time / Yearly / Withdraw tabs.
// Built-in rules for tax year 2026-27 (Income-tax Act 2025; Budget 2026 left slabs unchanged).
// A weekly Claude check against official sources can propose newer rules; they apply only after
// the owner clicks Apply (see ai/jobs.js 'taxrules'). Capital-gains rates and the exemption come
// from Settings (one source of truth for the whole app). Estimates, not tax advice.
import { getSettings } from '../config.js';
import { kv } from '../db.js';

export const BUILTIN_TAX_RULES = {
  taxYear: '2026-27',
  verifiedOn: '2026-12-24',
  sources: [
    'https://www.incometaxindia.gov.in/w/tax-rates',
    'https://www.indiabudget.gov.in/',
    'https://upstox.com/news/personal-finance/tax/income-tax-slab-rate-2026-27-union-budget-changes-live-updates/liveblog-188650/',
  ],
  newRegime: {
    // [up to (₹, null = no limit), rate %], from zero
    slabs: [
      [400000, 0],
      [800000, 5],
      [1200000, 10],
      [1600000, 15],
      [2000000, 20],
      [2400000, 25],
      [null, 30],
    ],
    rebateUpTo: 1200000, // Sec 87A: no tax on normal income up to this (not on special-rate gains)
    rebateMax: 60000,
    stdDeduction: 75000,
  },
  oldRegime: {
    basic: { below60: 250000, age60to79: 300000, age80plus: 500000 },
    // [up to, rate %] above the basic exemption
    slabs: [
      [500000, 5],
      [1000000, 20],
      [null, 30],
    ],
    rebateUpTo: 500000,
    rebateMax: 12500,
    stdDeduction: 50000,
    seniorInterestDeduction: 50000, // 80TTB, age 60+
  },
  cessPct: 4,
};

/** Active rules: owner-approved update if any, else built-in. */
export function getTaxRules() {
  const r = kv.get('tax_rules', null);
  return r?.newRegime?.slabs?.length && r?.oldRegime?.slabs?.length ? r : BUILTIN_TAX_RULES;
}

function bandTax(income, bands) {
  let t = 0;
  let prev = 0;
  for (const [upTo, rate] of bands) {
    const top = upTo == null ? Infinity : upTo;
    if (income > prev) t += ((Math.min(income, top) - prev) * rate) / 100;
    prev = top;
    if (income <= top) break;
  }
  return t;
}

export function newRegimeTax(income, R = getTaxRules()) {
  const n = R.newRegime;
  const t = bandTax(income, n.slabs);
  if (income <= n.rebateUpTo) return Math.max(0, t - n.rebateMax);
  // Marginal relief just above the rebate limit: tax can't exceed the income above it
  const atLimit = Math.max(0, bandTax(n.rebateUpTo, n.slabs) - n.rebateMax);
  return Math.min(t, income - n.rebateUpTo + atLimit);
}

const AGE_KEYS = ['below60', 'age60to79', 'age80plus'];
export function oldBasic(ageBand, R = getTaxRules()) {
  return R.oldRegime.basic[AGE_KEYS[ageBand] || 'below60'];
}

export function oldRegimeTax(income, ageBand = 0, R = getTaxRules()) {
  const o = R.oldRegime;
  const be = oldBasic(ageBand, R);
  const bands = [[be, 0], ...o.slabs.filter(([u]) => u == null || u > be)];
  const t = bandTax(income, bands);
  return income <= o.rebateUpTo ? Math.max(0, t - o.rebateMax) : t;
}

/** Nominal slab (marginal rate before any rebate) for an income. */
function slabOf(income, bands) {
  for (const [upTo, rate] of bands) if (upTo == null || income <= upTo) return rate;
  return 0;
}

/**
 * A tax profile for one person and year.
 *   p.mode 'slab'  : flat slab (default: Settings tax.slabPct)
 *   p.mode 'income': yearly income (pension, interest, rent; after deductions) + age band (0 <60, 1 60-79, 2 80+)
 *                    -> compares new and old regime and uses the cheaper.
 * Returns { regime, slabPct, shield, room, compare, interestTax(x), gainsTax({eqLt, eqSt, otLt, otSt}) }.
 */
export function taxProfile(p = {}, settings = getSettings(), R = getTaxRules()) {
  const t = settings.tax;
  const cess = 1 + (t.cessPct ?? R.cessPct) / 100;
  const ex = t.ltcgExemption;
  const ltR = t.ltcgRatePct / 100;
  const stR = t.stcgRatePct / 100;
  const otR = t.otherLtcgRatePct / 100;
  if (p.mode !== 'income') {
    const slab = Number.isFinite(Number(p.slabPct)) && p.slabPct !== '' && p.slabPct != null ? Math.min(45, Math.max(0, Number(p.slabPct))) : t.slabPct;
    const sr = slab / 100;
    return {
      mode: 'slab',
      regime: 'slab',
      slabPct: slab,
      shield: 0,
      room: ex,
      interestTax: (x) => Math.max(0, x) * sr * cess,
      gainsTax: ({ eqLt = 0, eqSt = 0, otLt = 0, otSt = 0 } = {}) => (Math.max(0, eqSt) * stR + Math.max(0, Math.max(0, eqLt) - ex) * ltR + Math.max(0, otLt) * otR + Math.max(0, otSt) * sr) * cess,
    };
  }
  const income = Math.max(0, Number(p.income) || 0);
  const age = [0, 1, 2].includes(Number(p.ageBand)) ? Number(p.ageBand) : 0;
  const tn = newRegimeTax(income, R) * cess;
  const to = oldRegimeTax(income, age, R) * cess;
  const regime = tn <= to ? 'new' : 'old';
  const tax = (x) => (regime === 'new' ? newRegimeTax(x, R) : oldRegimeTax(x, age, R));
  const be = regime === 'new' ? R.newRegime.slabs[0][0] : oldBasic(age, R);
  const bands = regime === 'new' ? R.newRegime.slabs : [[be, 0], ...R.oldRegime.slabs.filter(([u]) => u == null || u > be)];
  const shieldFor = (normal) => Math.max(0, be - normal);
  return {
    mode: 'income',
    regime,
    income,
    ageBand: age,
    slabPct: slabOf(income, bands),
    effectivePct: income > 0 ? ((regime === 'new' ? tn : to) / income) * 100 : 0,
    compare: { newTax: Math.round(tn), oldTax: Math.round(to) },
    shield: shieldFor(income),
    room: ex + shieldFor(income),
    interestTax: (x) => {
      x = Math.max(0, x);
      const d = regime === 'old' && age > 0 ? Math.min(R.oldRegime.seniorInterestDeduction, x) : 0;
      return Math.max(0, tax(income + x - d) - tax(income)) * cess;
    },
    gainsTax: ({ eqLt = 0, eqSt = 0, otLt = 0, otSt = 0 } = {}) => {
      // Non-equity short-term gains are normal income (slab); special-rate gains can use any unused
      // basic exemption (residents), highest rate first, then the yearly equity-LTCG exemption.
      const normal = income + Math.max(0, otSt);
      const normalTax = Math.max(0, tax(normal) - tax(income)) * cess;
      let sh = shieldFor(normal);
      let s = Math.max(0, eqSt);
      let o = Math.max(0, otLt);
      let l = Math.max(0, eqLt);
      const a = Math.min(sh, s);
      s -= a;
      sh -= a;
      const b = Math.min(sh, o);
      o -= b;
      sh -= b;
      l -= Math.min(sh, l);
      l = Math.max(0, l - ex);
      return normalTax + (s * stR + o * otR + l * ltR) * cess;
    },
  };
}

/* ------------------------------------------------- weekly official-source check */

export const TAX_RULES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['taxYear', 'newRegime', 'oldRegime', 'capitalGains', 'cessPct', 'sources', 'confidence'],
  properties: {
    taxYear: { type: 'string' },
    newRegime: {
      type: 'object',
      additionalProperties: false,
      required: ['slabs', 'rebateUpTo', 'rebateMax', 'stdDeduction'],
      properties: {
        slabs: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['upTo', 'ratePct'], properties: { upTo: { type: ['number', 'null'] }, ratePct: { type: 'number' } } } },
        rebateUpTo: { type: 'number' },
        rebateMax: { type: 'number' },
        stdDeduction: { type: 'number' },
      },
    },
    oldRegime: {
      type: 'object',
      additionalProperties: false,
      required: ['basicBelow60', 'basic60to79', 'basic80plus', 'slabs', 'rebateUpTo', 'rebateMax', 'stdDeduction', 'seniorInterestDeduction'],
      properties: {
        basicBelow60: { type: 'number' },
        basic60to79: { type: 'number' },
        basic80plus: { type: 'number' },
        slabs: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['upTo', 'ratePct'], properties: { upTo: { type: ['number', 'null'] }, ratePct: { type: 'number' } } } },
        rebateUpTo: { type: 'number' },
        rebateMax: { type: 'number' },
        stdDeduction: { type: 'number' },
        seniorInterestDeduction: { type: 'number' },
      },
    },
    capitalGains: {
      type: 'object',
      additionalProperties: false,
      required: ['equityLtcgRatePct', 'equityLtcgExemption', 'equityStcgRatePct', 'equityLtMonths', 'otherLtcgRatePct', 'otherLtMonths'],
      properties: {
        equityLtcgRatePct: { type: 'number' },
        equityLtcgExemption: { type: 'number' },
        equityStcgRatePct: { type: 'number' },
        equityLtMonths: { type: 'number' },
        otherLtcgRatePct: { type: 'number' },
        otherLtMonths: { type: 'number' },
      },
    },
    cessPct: { type: 'number' },
    changes: { type: 'array', items: { type: 'string' } },
    unverified: { type: 'array', items: { type: 'string' } },
    sources: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
};

/** Current rules in the flat shape the check returns (for the prompt and for diffs). */
export function flatRules(R = getTaxRules(), settings = getSettings()) {
  const t = settings.tax;
  return {
    taxYear: R.taxYear,
    newRegime: { slabs: R.newRegime.slabs.map(([upTo, ratePct]) => ({ upTo, ratePct })), rebateUpTo: R.newRegime.rebateUpTo, rebateMax: R.newRegime.rebateMax, stdDeduction: R.newRegime.stdDeduction },
    oldRegime: {
      basicBelow60: R.oldRegime.basic.below60,
      basic60to79: R.oldRegime.basic.age60to79,
      basic80plus: R.oldRegime.basic.age80plus,
      slabs: R.oldRegime.slabs.map(([upTo, ratePct]) => ({ upTo, ratePct })),
      rebateUpTo: R.oldRegime.rebateUpTo,
      rebateMax: R.oldRegime.rebateMax,
      stdDeduction: R.oldRegime.stdDeduction,
      seniorInterestDeduction: R.oldRegime.seniorInterestDeduction,
    },
    capitalGains: { equityLtcgRatePct: t.ltcgRatePct, equityLtcgExemption: t.ltcgExemption, equityStcgRatePct: t.stcgRatePct, equityLtMonths: t.ltMonthsEquity, otherLtcgRatePct: t.otherLtcgRatePct, otherLtMonths: t.ltMonthsOther },
    cessPct: t.cessPct,
  };
}

/** Field-by-field differences between two flat rule sets (empty = identical). */
export function diffRules(cur, next) {
  const out = [];
  const walk = (a, b, path) => {
    if (Array.isArray(a) || Array.isArray(b)) {
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ field: path, from: a, to: b });
      return;
    }
    if (a && typeof a === 'object') {
      for (const k of Object.keys(a)) if (k !== 'taxYear') walk(a[k], b?.[k], path ? `${path}.${k}` : k);
      return;
    }
    if (Number(a) !== Number(b)) out.push({ field: path, from: a, to: b });
  };
  walk(cur, next, '');
  return out;
}

/** Validate a proposed rule set enough to refuse obvious nonsense. */
export function saneRules(f) {
  const ok = (x, lo, hi) => Number.isFinite(Number(x)) && Number(x) >= lo && Number(x) <= hi;
  const slabsOk = (s) => Array.isArray(s) && s.length >= 2 && s.length <= 10 && s.every((x, i) => ok(x.ratePct, 0, 50) && (x.upTo == null ? i === s.length - 1 : ok(x.upTo, 1, 1e9)));
  return (
    slabsOk(f?.newRegime?.slabs) &&
    slabsOk(f?.oldRegime?.slabs) &&
    ok(f.newRegime.rebateUpTo, 0, 5e7) &&
    ok(f.oldRegime.basicBelow60, 1e5, 2e6) &&
    ok(f.capitalGains?.equityLtcgRatePct, 0, 40) &&
    ok(f.capitalGains?.equityLtcgExemption, 0, 1e7) &&
    ok(f.capitalGains?.equityStcgRatePct, 0, 50) &&
    ok(f.cessPct, 0, 10)
  );
}

/** Convert a flat rule set into the stored shape. */
export function storedRules(f, meta = {}) {
  return {
    taxYear: f.taxYear,
    verifiedOn: meta.verifiedOn || new Date().toISOString().slice(0, 10),
    sources: meta.sources || [],
    newRegime: { slabs: f.newRegime.slabs.map((x) => [x.upTo, x.ratePct]), rebateUpTo: f.newRegime.rebateUpTo, rebateMax: f.newRegime.rebateMax, stdDeduction: f.newRegime.stdDeduction },
    oldRegime: {
      basic: { below60: f.oldRegime.basicBelow60, age60to79: f.oldRegime.basic60to79, age80plus: f.oldRegime.basic80plus },
      slabs: f.oldRegime.slabs.map((x) => [x.upTo, x.ratePct]),
      rebateUpTo: f.oldRegime.rebateUpTo,
      rebateMax: f.oldRegime.rebateMax,
      stdDeduction: f.oldRegime.stdDeduction,
      seniorInterestDeduction: f.oldRegime.seniorInterestDeduction,
    },
    cessPct: f.cessPct,
  };
}

/** Status for the UI: active rules, last check, any change waiting for the owner. */
export function taxRulesStatus() {
  const R = getTaxRules();
  return {
    taxYear: R.taxYear,
    verifiedOn: kv.get('tax_rules_verified_on', R.verifiedOn),
    checkedAt: kv.get('tax_rules_checked_at', null),
    lastResult: kv.get('tax_rules_last_result', null),
    pending: kv.get('tax_rules_pending', null),
    sources: R.sources,
    builtin: !kv.get('tax_rules', null),
  };
}

/** Current financial (tax) year label, e.g. '2026-27'. */
export function currentTaxYear(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600e3);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}
