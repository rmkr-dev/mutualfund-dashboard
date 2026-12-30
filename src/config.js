import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.MF_DATA_DIR || path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const LOG_DIR = path.join(DATA_DIR, 'logs');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const PORT = Number(process.env.PORT || 4321);
export const HOST = '127.0.0.1';
export const APP_NAME = 'MF Compass';

for (const d of [DATA_DIR, UPLOAD_DIR, LOG_DIR]) fs.mkdirSync(d, { recursive: true });

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

/**
 * Every tunable lives here. The Settings page edits these; anything missing from
 * data/settings.json falls back to these defaults.
 */
export const DEFAULT_SETTINGS = {
  floorPct: 5, // funds projected below this (p.a.) on the selected horizon are hidden
  defaultHorizon: 5, // 1 | 2 | 5 years
  minHistoryYears: 3, // track record needed to be ranked
  risingStar: { enabled: true, minHistoryYears: 1, topPercentile: 25 }, // young funds in the top X% of their category (1Y) still get ranked
  riskProfile: 'growth_guardrails', // aggressive | growth_guardrails | balanced
  guardrails: {
    highVolPct: 22, // annualised volatility above this gets a "High volatility" flag
    deepDrawdownPct: 35, // 5Y max drawdown deeper than this gets a flag
    maxSectoralPct: 20, // portfolio share caps (health checks)
    maxSmallCapPct: 30,
    maxSingleFundPct: 25,
    maxSingleAmcPct: 40,
    maxIntlPct: 15,
  },
  monthly: { min: 20000, max: 50000, default: 35000, maxFundsPerMonth: 4, roundTo: 500, minPerFund: 1000 },
  // Starter target mix (percent, sums to 100). Yours to change in Settings.
  targetMix: { large_index: 20, flexi_multi: 30, mid: 20, small: 15, hybrid: 10, thematic_intl: 5, gold_silver: 0 },
  tax: {
    ltcgExemption: 125000, // Sec 112A annual exemption on equity LTCG (verify after each Union Budget)
    ltcgRatePct: 12.5,
    stcgRatePct: 20,
    otherLtcgRatePct: 12.5, // non-equity funds (international, gold, multi-asset FoF) held > 24 months
    ltMonthsEquity: 12,
    ltMonthsOther: 24,
    elssLockYears: 3,
    slabPct: 30, // your income-tax slab: FD interest and non-equity short-term gains
    cessPct: 4, // health & education cess on all of the above
  },
  goal: { annualTaxFreeTarget: 120000, horizonYears: 15 },
  fdRatePct: 7,
  riskFreePct: 6.5,
  alerts: { dipFromHighPct: 10, projJumpPts: 2, guardrailNearPts: 2 },
  // v2 dual-track engines
  engines: {
    blendMathPct: 50, // Math's share of the Blended Consensus (AI gets the rest)
    autoReweight: true, // once enough forecasts have matured, lean toward the more accurate engine
    autoMinMatured: 200,
    divergePts: { 1: 3, 2: 2.5, 5: 2 }, // |AI - Math| base gap that earns a "diverges" tag
    alignedPts: 1,
    defaultEngine: 'blend', // blend | math | ai
  },
  sim: { inflationPct: 5, stepUpPct: 5, targetCorpus: 5000000 },
  macro: { minRefreshHours: 2 },
  ai: {
    provider: 'claude-code', // uses your Claude Pro login through the locally installed Claude Code CLI
    claudePath: '', // blank = auto-detect
    model: 'claude-opus-5-6',
    sweepModel: 'claude-opus-5-6',
    effort: 'medium',
    quickTopN: 40,
    sweepBatchSize: 40,
    sweepSkipFreshDays: 7,
    webSearch: true,
    timeoutSec: 900,
    maxTurns: 24,
    maxAgeDaysForDisplay: 45, // AI predictions older than this fall back to the quant model
  },
  sync: { autoOnStart: true, eveningHourIST: 21 },
};

function isObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

/** Merge `patch` into `base`, keeping only keys that exist in `shape` and coercing to the shape's type. */
function mergeShaped(shape, base, patch) {
  const out = {};
  for (const k of Object.keys(shape)) {
    const s = shape[k];
    const b = base?.[k];
    const p = patch?.[k];
    if (isObj(s)) {
      // targetMix-style maps keep exactly the default keys
      out[k] = mergeShaped(s, isObj(b) ? b : s, isObj(p) ? p : undefined);
    } else if (p !== undefined) {
      if (typeof s === 'number') {
        const n = Number(p);
        out[k] = Number.isFinite(n) ? n : b ?? s;
      } else if (typeof s === 'boolean') out[k] = p === true || p === 'true';
      else out[k] = String(p);
    } else out[k] = b !== undefined ? b : s;
  }
  return out;
}

let current = null;

export function getSettings() {
  if (current) return current;
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    /* first run */
  }
  current = mergeShaped(DEFAULT_SETTINGS, DEFAULT_SETTINGS, saved);
  return current;
}

export function updateSettings(patch) {
  const next = mergeShaped(DEFAULT_SETTINGS, getSettings(), patch);
  if (![1, 2, 5].includes(next.defaultHorizon)) next.defaultHorizon = 5;
  if (!['aggressive', 'growth_guardrails', 'balanced'].includes(next.riskProfile)) next.riskProfile = 'growth_guardrails';
  if (!['blend', 'math', 'ai'].includes(next.engines.defaultEngine)) next.engines.defaultEngine = 'blend';
  next.engines.blendMathPct = Math.min(100, Math.max(0, next.engines.blendMathPct));
  next.macro.minRefreshHours = Math.max(2, next.macro.minRefreshHours); // owner's rule: never poll faster than every 2 hours
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2));
  current = next;
  return next;
}

export function resetSettings() {
  try {
    fs.unlinkSync(SETTINGS_FILE);
  } catch {
    /* none */
  }
  current = null;
  return getSettings();
}
