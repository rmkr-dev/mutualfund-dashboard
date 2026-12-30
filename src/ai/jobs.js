// AI jobs: "quick" refresh (top picks + your funds, with live web research), "full" sweep of
// every ranked fund in batches, and "portfolio" review. One job at a time; cancellable.
import { getSettings } from '../config.js';
import { kv, stmt, tx } from '../db.js';
import { macroSnapshot } from '../data/macro.js';
import { BUCKETS } from '../data/universe.js';
import { writeLedger, ledgerSummary } from '../engine/ledger.js';
import { BENCH_CODE, blendInfo, finalProjection, getRow, getRows, refreshAiCache } from '../engine/market.js';
import { MATH_VER } from '../engine/math.js';
import { probAbove } from '../engine/tracks.js';
import { pushAlert, scanAlerts } from '../alerts.js';
import { TAX_RULES_SCHEMA, currentTaxYear, diffRules, flatRules, saneRules } from '../engine/taxcalc.js';
import { getSyncState, runSync } from '../data/sync.js';
import { log } from '../log.js';
import { healthReport } from '../portfolio/health.js';
import { goalTracker, harvestPlan, monthlyPlan } from '../portfolio/planner.js';
import { getPortfolio } from '../portfolio/portfolio.js';
import { todayIST } from '../util/dates.js';
import { authStatus, runClaude } from './claudeCli.js';
import { MARKET_SCHEMA, PORTFOLIO_SCHEMA, SWEEP_SCHEMA, SYSTEM_PROMPT, marketPrompt, portfolioPrompt, sweepPrompt } from './prompts.js';

const state = { job: null };
let currentChild = null;

export function aiState() {
  const j = state.job;
  return j ? { id: j.id, kind: j.kind, status: j.status, startedAt: j.startedAt, done: j.done, total: j.total, message: j.message } : null;
}

export function lastRuns(limit = 25) {
  return stmt('SELECT id, kind, status, started_at, finished_at, model, funds, batches, cost_usd, duration_ms, input_tokens, output_tokens, error FROM ai_runs ORDER BY id DESC LIMIT ?').all(limit);
}

export function lastMarketView() {
  return kv.get('ai_market_view', null);
}

export function lastPortfolioReview() {
  return kv.get('ai_portfolio_review', null);
}

export function cancelJob() {
  if (!state.job) return false;
  state.job.cancelled = true;
  state.job.message = 'Cancelling...';
  if (currentChild) {
    currentChild.cancelled = true;
    currentChild.kill();
  }
  return true;
}

function sanitizeRange(a) {
  if (!Array.isArray(a) || a.length < 3) return null;
  const v = a.slice(0, 3).map(Number);
  if (v.some((x) => !Number.isFinite(x))) return null;
  v.sort((x, y) => x - y);
  return v.map((x) => Math.round(Math.max(-80, Math.min(150, x)) * 10) / 10);
}

function storePredictions(runId, funds, allowed) {
  const now = Date.now();
  const navDay = kv.get('nav_day', todayIST());
  const floor = getSettings().floorPct;
  const w = blendInfo().w;
  const ledger = [];
  let n = 0;
  tx(() => {
    const ins = stmt('INSERT OR REPLACE INTO ai_predictions(code, run_id, created_at, p1, p2, p5, confidence, stance, why, risks) VALUES(?,?,?,?,?,?,?,?,?,?)');
    for (const f of funds || []) {
      const code = Number(f.code);
      if (!allowed.has(code)) continue;
      const p1 = sanitizeRange(f.p1);
      const p2 = sanitizeRange(f.p2);
      const p5 = sanitizeRange(f.p5);
      if (!p1 || !p5) continue;
      const stance = String(f.stance || 'hold');
      const conf = String(f.confidence || 'medium');
      ins.run(code, runId, now, JSON.stringify(p1), JSON.stringify(p2 || p1), JSON.stringify(p5), conf, stance, String(f.why || '').slice(0, 400), JSON.stringify((f.risks || []).slice(0, 4).map(String)));
      // Freeze AI + the paired Math forecast + the Blend for the same fund, date and horizon
      const row = getRow(code);
      const nav = row?.nav ?? null;
      for (const [h, p] of [
        [1, p1],
        [2, p2 || p1],
        [5, p5],
      ]) {
        const ai = [p[0], p[1], p[2], probAbove(floor, p[0], p[1], p[2])];
        ledger.push({ code, engine: 'ai', h, p: ai, nav, ver: 'blind-v2', runId, stance, conf });
        const m = row?.q?.[h];
        if (m && m[0] != null) {
          ledger.push({ code, engine: 'math', h, p: m, nav, ver: MATH_VER, runId, conf: row.q.conf });
          const b = [0, 1, 2].map((k) => Math.round((w * m[k] + (1 - w) * ai[k]) * 10) / 10).concat(Math.round(w * m[3] + (1 - w) * ai[3]));
          ledger.push({ code, engine: 'blend', h, p: b, nav, ver: `w${Math.round(w * 100)}`, runId, w });
        }
      }
      n++;
    }
  });
  writeLedger(navDay, ledger);
  return n;
}

function context() {
  const settings = getSettings();
  const rows = getRows();
  const funnel = { eligible: rows.filter((r) => r.el).length };
  let macro = null;
  try {
    macro = macroSnapshot();
  } catch {
    /* offline: prompts say so */
  }
  return { settings, bench: getRow(BENCH_CODE), categories: kv.get('category_summary', {}), navDay: kv.get('nav_day', todayIST()), today: todayIST(), macro, funnel };
}

/**
 * Stratified sample for Refresh AI: the top-ranked funds (max 4 per category), plus the best 2 of
 * every bucket so the market view always sees large caps, hybrids, gold and international funds,
 * plus everything you hold, watch or have in the sandbox.
 */
function quickSelection(settings) {
  const rows = getRows().filter((r) => r.el);
  const score = (r) => finalProjection(r)?.[5]?.[1] ?? -99;
  rows.sort((a, b) => score(b) - score(a));
  const perCat = {};
  const picked = new Map();
  const why = { top: 0, bucket: 0, yours: 0 };
  for (const r of rows) {
    if (picked.size >= settings.ai.quickTopN) break;
    perCat[r.cat] = (perCat[r.cat] || 0) + 1;
    if (perCat[r.cat] > 4) continue;
    picked.set(r.c, r);
    why.top++;
  }
  for (const b of Object.keys(BUCKETS)) {
    const best = rows.filter((r) => r.b === b && !picked.has(r.c)).slice(0, 2);
    const have = [...picked.values()].filter((r) => r.b === b).length;
    for (const r of best.slice(0, Math.max(0, 2 - have))) {
      picked.set(r.c, r);
      why.bucket++;
    }
  }
  const personal = stmt(
    `SELECT code FROM holdings_snap WHERE upload_id=(SELECT id FROM uploads WHERE kind='holdings' ORDER BY as_of DESC, id DESC LIMIT 1) AND code IS NOT NULL
     UNION SELECT code FROM watchlist UNION SELECT code FROM sandbox_holdings`,
  ).all();
  for (const { code } of personal) {
    const r = getRow(code);
    if (r && !picked.has(r.c)) {
      picked.set(r.c, r);
      why.yours++;
    }
  }
  const list = [...picked.values()];
  list.note = `${why.top} top-ranked (max 4 per category) + ${why.bucket} best-of-bucket so every bucket is covered + ${why.yours} you hold/watch`;
  return list;
}

async function callWithFallback(opts) {
  try {
    return await runClaude(opts);
  } catch (e) {
    if (opts.model && /model|not available|not found|invalid|access|permission/i.test(e.message) && !/Cancelled/.test(e.message)) {
      log.warn(`AI: model ${opts.model} failed (${e.message.slice(0, 120)}); retrying with Claude Code's default model`);
      return runClaude({ ...opts, model: undefined });
    }
    throw e;
  }
}

export async function startJob(kind, opts = {}) {
  if (state.job) throw Object.assign(new Error('An AI job is already running'), { status: 409 });
  const settings = getSettings();
  const auth = await authStatus(settings);
  if (!auth.installed) throw Object.assign(new Error('Claude Code is not installed on this PC.'), { status: 400 });
  if (!auth.loggedIn) throw Object.assign(new Error('Claude Code is not signed in. Ask Claude to open the sign-in, then approve it in your browser.'), { status: 400 });
  if (!getRows().length) throw Object.assign(new Error('Market data is still loading; try again in a minute.'), { status: 400 });

  const res = stmt('INSERT INTO ai_runs(kind, status, started_at, model) VALUES(?,?,?,?)').run(kind, 'running', Date.now(), kind === 'full' ? settings.ai.sweepModel : settings.ai.model);
  // Every run from here on is blind (prompts carry facts, never Math's numbers)
  if (kv.get('ai_blind_from_run', null) == null) kv.set('ai_blind_from_run', Number(res.lastInsertRowid));
  const job = { id: Number(res.lastInsertRowid), kind, status: 'running', startedAt: Date.now(), done: 0, total: 1, message: 'Starting Claude...', cancelled: false };
  state.job = job;
  run(job, opts).catch((e) => log.error('AI job crashed', e));
  return job.id;
}

/** "Refresh AI" means fresh data first: pull today's NAVs unless the last download is recent. */
async function freshenData(job) {
  if (getSyncState().running) {
    job.message = 'Waiting for the NAV download to finish...';
    while (getSyncState().running) await new Promise((r) => setTimeout(r, 2000));
    return;
  }
  const last = kv.get('last_sync', null);
  if (last && Date.now() - last.at < 3 * 3600 * 1000) return;
  job.message = 'Pulling the latest NAVs from AMFI before asking Claude...';
  try {
    await runSync('ai-refresh');
  } catch (e) {
    log.warn('AI refresh: NAV download failed, continuing with stored data: ' + e.message);
  }
}

async function run(job, opts) {
  if (job.kind === 'quick' || job.kind === 'portfolio') await freshenData(job);
  if (job.cancelled) {
    job.status = 'cancelled';
    state.last = { ...aiState(), error: null, funds: 0 };
    state.job = null;
    stmt('UPDATE ai_runs SET status=?, finished_at=? WHERE id=?').run('cancelled', Date.now(), job.id);
    return;
  }
  const ctx = context();
  const { settings } = ctx;
  const totals = { cost: 0, inTok: 0, outTok: 0, funds: 0, batches: 0, models: new Set() };
  const track = (r) => {
    totals.cost += r.costUsd || 0;
    totals.inTok += (r.usage?.input_tokens || 0) + (r.usage?.cache_read_input_tokens || 0) + (r.usage?.cache_creation_input_tokens || 0);
    totals.outTok += r.usage?.output_tokens || 0;
    totals.models.add(r.model);
    totals.batches++;
  };
  const common = { settings, systemPrompt: SYSTEM_PROMPT, timeoutMs: settings.ai.timeoutSec * 1000, maxTurns: settings.ai.maxTurns, effort: settings.ai.effort, onChild: (c) => (currentChild = c) };
  let summary = {};
  try {
    if (job.kind === 'quick') {
      const rows = quickSelection(settings);
      job.total = 1;
      job.message = `Claude is researching the market and reviewing ${rows.length} funds (2-6 min)...`;
      const r = await callWithFallback({ ...common, model: settings.ai.model, allowWeb: settings.ai.webSearch, jsonSchema: MARKET_SCHEMA, prompt: marketPrompt({ ...ctx, rows, sampleNote: rows.note, allowWeb: settings.ai.webSearch }) });
      track(r);
      if (!r.data?.funds) throw new Error('Claude replied without fund predictions');
      totals.funds = storePredictions(job.id, r.data.funds, new Set(rows.map((x) => x.c)));
      const market = { ...r.data.market, at: Date.now(), runId: job.id, model: r.model };
      kv.set('ai_market_view', market);
      summary = { market, requested: rows.length };
      job.done = 1;
    } else if (job.kind === 'full') {
      // Skip funds that already have a fresh BLIND forecast (older anchored ones don't count)
      const fresh = new Set(
        stmt('SELECT DISTINCT code FROM ai_predictions WHERE created_at >= ? AND run_id >= ?')
          .all(Date.now() - settings.ai.sweepSkipFreshDays * 86400000, kv.get('ai_blind_from_run', 1e12))
          .map((r) => r.code),
      );
      const all = getRows().filter((r) => r.el && (opts.force || !fresh.has(r.c)));
      all.sort((a, b) => (finalProjection(b)?.[5]?.[1] ?? -99) - (finalProjection(a)?.[5]?.[1] ?? -99));
      const size = Math.max(10, settings.ai.sweepBatchSize);
      const batches = [];
      for (let i = 0; i < all.length; i += size) batches.push(all.slice(i, i + size));
      job.total = batches.length;
      let failed = 0;
      const mv = lastMarketView();
      const marketSummary = mv ? `${mv.stance}: ${mv.summary} Drivers: ${(mv.drivers || []).join('; ')}` : null;
      for (let b = 0; b < batches.length; b++) {
        if (job.cancelled) break;
        job.message = `Batch ${b + 1} of ${batches.length}: Claude is estimating ${batches[b].length} funds...`;
        try {
          const r = await callWithFallback({ ...common, model: settings.ai.sweepModel, allowWeb: false, jsonSchema: SWEEP_SCHEMA, prompt: sweepPrompt({ ...ctx, rows: batches[b], marketSummary }) });
          track(r);
          totals.funds += storePredictions(job.id, r.data?.funds, new Set(batches[b].map((x) => x.c)));
          refreshAiCache();
        } catch (e) {
          if (job.cancelled) break;
          failed++;
          log.warn(`sweep batch ${b + 1} failed: ${e.message}`);
          if (/limit|rate|quota|usage/i.test(e.message)) throw new Error(`Stopped at batch ${b + 1}: ${e.message}. Finished batches are saved; run the sweep again later to continue.`);
        }
        job.done = b + 1;
      }
      if (failed) job.note = `${failed} of ${batches.length} batches failed. Run the sweep again to fill the gaps (finished funds are skipped).`;
      summary = { requested: all.length, skippedFresh: fresh.size, failedBatches: failed };
    } else if (job.kind === 'taxrules') {
      job.message = 'Claude is checking Indian tax rules against official sources (1-3 min)...';
      const cur = flatRules();
      const year = currentTaxYear();
      const r = await callWithFallback({ ...common, systemPrompt: TAX_SYSTEM, model: settings.ai.model, allowWeb: true, jsonSchema: TAX_RULES_SCHEMA, maxTurns: 16, prompt: taxRulesPrompt(cur, year) });
      track(r);
      const next = r.data;
      if (!next || !saneRules(next)) throw new Error('The tax-rules check returned values that look wrong; nothing changed.');
      const diff = diffRules(cur, next);
      const today = new Date().toISOString().slice(0, 10);
      const sources = (next.sources || []).map(String).slice(0, 10);
      kv.set('tax_rules_checked_at', Date.now());
      kv.set('tax_rules_last_result', { at: Date.now(), taxYear: next.taxYear, confidence: next.confidence, sources, changes: (next.changes || []).slice(0, 8), unverified: (next.unverified || []).slice(0, 8), diffCount: diff.length });
      if (!diff.length) {
        kv.set('tax_rules_verified_on', today);
        kv.del('tax_rules_pending');
        job.info = 'Tax rules verified: no changes';
      } else {
        kv.set('tax_rules_pending', { at: Date.now(), taxYear: next.taxYear, rules: next, diff, sources, confidence: next.confidence });
        pushAlert({ key: `taxrules:${today}`, kind: 'taxrules', level: 'warn', title: `Tax rules may have changed (${diff.length})`, detail: diff.slice(0, 3).map((d) => d.field).join(', '), tags: ['tax rules', 'review'] });
        job.info = `Tax rules: ${diff.length} change(s) found, review in Settings`;
      }
      summary = { taxYear: next.taxYear, diff: diff.length, confidence: next.confidence };
      job.done = 1;
    } else if (job.kind === 'portfolio') {
      const pf = getPortfolio();
      if (!pf.holdings.length) throw new Error('Upload your holdings first.');
      job.message = 'Claude is reviewing your portfolio, tax plan and goal (1-4 min)...';
      const health = healthReport(pf, settings);
      const plan = monthlyPlan(opts.amount || settings.monthly.default);
      const harvest = harvestPlan();
      const goal = goalTracker();
      const mv = lastMarketView();
      const r = await callWithFallback({
        ...common,
        model: settings.ai.model,
        allowWeb: settings.ai.webSearch,
        jsonSchema: PORTFOLIO_SCHEMA,
        prompt: portfolioPrompt({ pf, health, harvest, plan, goal, settings, today: ctx.today, bench: ctx.bench, macro: ctx.macro, allowWeb: settings.ai.webSearch, market: mv ? `${mv.stance}: ${mv.summary}` : null }),
      });
      track(r);
      if (!r.data?.headline) throw new Error('Claude replied without a review');
      const review = { ...r.data, at: Date.now(), runId: job.id, model: r.model, planAmount: plan.amount, asOf: pf.asOf };
      kv.set('ai_portfolio_review', review);
      summary = { review };
      totals.funds = pf.holdings.length;
      job.done = 1;
    }
    job.status = job.cancelled ? 'cancelled' : 'done';
  } catch (e) {
    job.status = job.cancelled ? 'cancelled' : 'failed';
    job.error = e.message;
    log.error(`AI ${job.kind} job failed: ${e.message}`);
  } finally {
    currentChild = null;
    stmt('UPDATE ai_runs SET status=?, finished_at=?, model=?, funds=?, batches=?, cost_usd=?, duration_ms=?, input_tokens=?, output_tokens=?, error=?, summary_json=? WHERE id=?').run(
      job.status,
      Date.now(),
      [...totals.models].join(', ') || null,
      totals.funds,
      totals.batches,
      totals.cost,
      Date.now() - job.startedAt,
      totals.inTok,
      totals.outTok,
      job.error || job.note || null,
      JSON.stringify(summary),
      job.id,
    );
    refreshAiCache();
    try {
      scanAlerts(); // conviction shifts, jumps and new divergences after every AI run
    } catch (e) {
      log.warn('alert scan after AI run failed: ' + e.message);
    }
    state.last = { ...aiState(), error: job.error || null, note: job.note || null, info: job.info || null, funds: totals.funds };
    state.job = null;
  }
}

const TAX_SYSTEM = `You verify Indian personal income-tax rules for a local personal-finance app. Use web search and rely on OFFICIAL sources only: incometaxindia.gov.in, the Income-tax Act 2025 and Finance Acts, indiabudget.gov.in, pib.gov.in (Ministry of Finance releases), egazette.gov.in and CBDT notifications. Never guess. Reply with JSON only, matching the schema.`;

function taxRulesPrompt(cur, year) {
  return `Check the income-tax rules in force for RESIDENT INDIVIDUALS for tax year ${year} (income earned 1 April ${year.slice(0, 4)} to 31 March ${Number(year.slice(0, 4)) + 1}).

The app currently uses these values:
${JSON.stringify(cur, null, 1)}

Return the same fields with the values that official sources show for tax year ${year}:
- newRegime: slab table from zero (upTo in rupees, null for the top slab; ratePct), Section 87A rebate (income limit and maximum rebate), standard deduction for salary/pension.
- oldRegime: basic exemption for below 60, 60-79 and 80+, slab table above the basic exemption (upTo, ratePct; null for the top), rebate limit and maximum, standard deduction, senior-citizen interest deduction (80TTB or its successor).
- capitalGains: equity-oriented fund LTCG rate and yearly exemption, STCG rate, months for long-term (equity and other funds), LTCG rate for other funds.
- cessPct.
List in "changes" anything that differs from the app's values (with the official source), in "unverified" anything you could not confirm officially (keep the app's value for those), and in "sources" the official URLs you actually used.`;
}

export function lastJobResult() {
  return state.last || null;
}

/** Accuracy of frozen forecasts (Math / AI / Blend), graded on exact windows; see engine/ledger.js. */
export function scorecard() {
  return ledgerSummary();
}
