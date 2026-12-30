// Builds and caches the Market dataset: metrics + Math v2 forecasts for every tracked fund, merged
// with Claude's latest (blind) forecasts into Math | AI | Blend tracks with divergence tags.
import { getSettings } from '../config.js';
import { macroSnapshot, valuationAt, segmentOf } from '../data/macro.js';
import { getDb, kv, loadSeries, stmt, tx } from '../db.js';
import { log } from '../log.js';
import { todayIST } from '../util/dates.js';
import { backtestRunning, fundBacktest, runBacktest } from './backtest.js';
import { blendWeight, fundLedger, gradeLedger, ledgerSummary, maybeMonthlyMathSnapshot } from './ledger.js';
import { buildPanel, getParams, mathForecast } from './math.js';
import { computeMetrics, navAt, rollingStats, toWeekly } from './metrics.js';
import { categoryStats, percentileRank } from './projection.js';
import { H, pickTrack, tracksFor } from './tracks.js';

export const BENCH_CODE = 120716; // UTI Nifty 50 Index Fund - Direct - Growth (Nifty 50 TRI proxy)

let cache = { rows: [], byCode: new Map(), builtAt: 0, ai: new Map(), tracks: new Map(), weight: { w: 0.5, auto: false } };

const yieldLoop = () => new Promise((r) => setImmediate(r));

/** Codes the app must track: the market universe plus anything you hold, watch or sandbox. */
export function trackedCodes() {
  const rows = stmt(
    `SELECT code FROM schemes WHERE in_universe=1 AND hist_fetched_at IS NOT NULL
     UNION SELECT code FROM holdings_snap WHERE code IS NOT NULL
     UNION SELECT code FROM trades WHERE code IS NOT NULL
     UNION SELECT code FROM watchlist
     UNION SELECT code FROM sandbox_holdings`,
  ).all();
  return rows.map((r) => r.code);
}

function schemeInfo(code) {
  return stmt('SELECT code, isin, name, display_name, amc, category, nav, nav_day, in_universe, class_json, dead FROM schemes WHERE code=?').get(code);
}

/** Recompute metrics + Math forecasts for all tracked funds; snapshot Math monthly into the ledger. */
export async function recomputeAll(onProgress) {
  const settings = getSettings();
  const P = buildPanel();
  await yieldLoop();
  const codes = trackedCodes();
  const bench = P.series.get(BENCH_CODE) || loadSeries(BENCH_CODE);
  const items = [];
  let i = 0;
  for (const code of codes) {
    const info = schemeInfo(code);
    if (!info) continue;
    const cls = info.class_json ? JSON.parse(info.class_json) : null;
    const s = P.series.get(code) || loadSeries(code);
    if (s.d.length < 30) continue;
    const m = computeMetrics(s, { bench, rf: settings.riskFreePct });
    if (!m) continue;
    items.push({ code, info, cls, m });
    if (++i % 40 === 0) {
      onProgress?.(i, codes.length);
      await yieldLoop();
    }
  }

  const universeItems = items.filter((x) => x.cls && x.info.in_universe);
  const cats = categoryStats(universeItems);
  const floor = settings.floorPct;
  const rs = settings.risingStar;
  const g = settings.guardrails;
  const params = getParams();
  const tLive = P.T - 1;

  const now = Date.now();
  const rows = [];
  for (const it of items) {
    const cls = it.cls || { assetClass: 'other', subcat: 'Outside universe', bucket: 'flexi_multi', taxClass: 'other', flags: {} };
    const f = P.idx.get(it.code);
    const q = f != null ? mathForecast(P, f, tLive, { floor, params }) : null;
    if (q) delete q._raw;
    const sub = cats.get('sub:' + cls.subcat);
    const pctRank1y = sub ? percentileRank(sub.y1, it.m.ret.y1) : null;
    const risingStar = rs.enabled && it.m.age >= rs.minHistoryYears && it.m.age < settings.minHistoryYears && pctRank1y != null && pctRank1y >= 100 - rs.topPercentile;
    const eligible = !!it.info.in_universe && !!it.cls && (it.m.age >= settings.minHistoryYears || risingStar);
    rows.push({
      c: it.code,
      n: it.info.display_name || it.info.name,
      full: it.info.name,
      isin: it.info.isin,
      amc: it.info.amc,
      cat: cls.subcat,
      ac: cls.assetClass,
      b: cls.bucket,
      tax: cls.taxClass,
      fl: {
        rs: risingStar,
        hv: it.m.vol != null && it.m.vol > g.highVolPct,
        dd: it.m.mdd != null && it.m.mdd > g.deepDrawdownPct,
        sec: !!cls.flags?.sectoral,
        intl: !!cls.flags?.intl,
        gold: !!cls.flags?.gold,
        elss: !!cls.flags?.elss,
        small: !!cls.flags?.small,
        idx: !!cls.flags?.index,
        out: !it.info.in_universe || !it.cls,
      },
      el: eligible,
      nav: it.m.nav,
      navDay: it.m.last,
      age: it.m.age,
      r: it.m.ret,
      vol: it.m.vol,
      mdd: it.m.mdd,
      sharpe: it.m.sharpe,
      sortino: it.m.sortino,
      beta: it.m.beta,
      dip52: it.m.dip52,
      dayChg: it.m.dayChg,
      catRank1y: pctRank1y == null ? null : Math.round(pctRank1y),
      q,
      spark: it.m.spark,
    });
  }

  tx(() => {
    getDb().exec('DELETE FROM metrics');
    const ins = stmt('INSERT INTO metrics(code, json, computed_at) VALUES(?,?,?)');
    for (const r of rows) ins.run(r.c, JSON.stringify(r), now);
  });
  const catSummary = {};
  for (const [k, st] of cats)
    if (k.startsWith('sub:')) {
      const members = rows.filter((r) => r.el && r.cat === k.slice(4));
      const med = (arr) => {
        const a = arr.filter((x) => x != null).sort((x, y) => x - y);
        return a.length ? a[Math.floor(a.length / 2)] : null;
      };
      catSummary[k.slice(4)] = { n: st.n, eligible: members.length, medY1: st.medY1, medY3: st.medY3, medY5: st.medY5, math5: med(members.map((r) => r.q?.[5]?.[1])), math1: med(members.map((r) => r.q?.[1]?.[1])) };
    }
  kv.set('category_summary', catSummary);
  setCache(rows);
  try {
    const n = maybeMonthlyMathSnapshot(rows, kv.get('nav_day', todayIST()));
    if (n) log.info(`ledger: froze ${n} monthly Math forecasts`);
  } catch (e) {
    log.warn('ledger snapshot failed: ' + e.message);
  }
  log.info(`metrics: ${rows.length} funds computed (${rows.filter((r) => r.el).length} eligible)`);
  if (!kv.get('backtest_v2', null) && !backtestRunning()) runBacktest().catch((e) => log.error('backtest failed', e));
  return rows.length;
}

function setCache(rows) {
  cache.rows = rows;
  cache.byCode = new Map(rows.map((r) => [r.c, r]));
  cache.builtAt = Date.now();
  refreshAiCache();
}

export function loadCacheFromDb() {
  const rows = stmt('SELECT json FROM metrics').all().map((r) => JSON.parse(r.json));
  setCache(rows);
  return rows.length;
}

/** Latest AI prediction per fund (within the display window), then rebuild every fund's tracks. */
export function refreshAiCache() {
  const s = getSettings();
  const since = Date.now() - s.ai.maxAgeDaysForDisplay * 86400000;
  const blindFrom = kv.get('ai_blind_from_run', Infinity);
  const rows = stmt(
    `SELECT p.* FROM ai_predictions p
     JOIN (SELECT code, MAX(created_at) mc FROM ai_predictions WHERE created_at >= ? GROUP BY code) x
       ON x.code = p.code AND x.mc = p.created_at`,
  ).all(since);
  const m = new Map();
  for (const r of rows) {
    m.set(r.code, {
      1: JSON.parse(r.p1 || 'null'),
      2: JSON.parse(r.p2 || 'null'),
      5: JSON.parse(r.p5 || 'null'),
      conf: r.confidence,
      stance: r.stance,
      why: r.why,
      risks: JSON.parse(r.risks || '[]'),
      at: r.created_at,
      run: r.run_id,
      blind: r.run_id >= blindFrom,
    });
  }
  cache.ai = m;
  rebuildTracks();
}

/** Recompute Math | AI | Blend tracks with the current blend weight (call after settings change). */
export function rebuildTracks() {
  const s = getSettings();
  try {
    gradeLedger(); // keeps the auto-reweighting input fresh (cached per NAV day)
  } catch (e) {
    log.warn('ledger grading failed: ' + e.message);
  }
  const weight = blendWeight(s);
  cache.weight = weight;
  const t = new Map();
  for (const r of cache.rows) t.set(r.c, tracksFor(r, cache.ai.get(r.c), s, weight.w));
  cache.tracks = t;
}

export function getRows() {
  return cache.rows;
}
export function getRow(code) {
  return cache.byCode.get(Number(code));
}
export function getAi(code) {
  return cache.ai.get(Number(code)) || null;
}
export function getTracks(code) {
  return cache.tracks.get(Number(code)) || null;
}
export function blendInfo() {
  return cache.weight;
}

/** Projection to act on for a fund (default engine from Settings; Blend falls back to Math). */
export function finalProjection(row, engine) {
  if (!row) return null;
  const tr = cache.tracks.get(row.c) || tracksFor(row, getAi(row.c), getSettings(), cache.weight.w);
  return pickTrack(tr, engine || getSettings().engines.defaultEngine);
}

const lite = (t) => (t ? { 1: t[1], 2: t[2], 5: t[5], conf: t.conf } : null);

/** Funnel: tracked -> universe -> eligible (3y+ or rising star). The floor cut happens client-side per engine/horizon. */
function funnel() {
  const rows = cache.rows;
  const uni = rows.filter((r) => !r.fl.out);
  return {
    tracked: rows.length,
    universe: uni.length,
    eligible: rows.filter((r) => r.el).length,
    young: uni.filter((r) => !r.el).length,
    rising: rows.filter((r) => r.el && r.fl.rs).length,
    outside: rows.length - uni.length,
    noMath: rows.filter((r) => r.el && !r.q).length,
  };
}

export function marketPayload(extra = {}) {
  const watch = new Set(stmt('SELECT code FROM watchlist').all().map((r) => r.code));
  const rows = cache.rows.map((r) => {
    const tr = cache.tracks.get(r.c);
    const ai = getAi(r.c);
    return {
      ...r,
      q: undefined,
      t: tr ? { m: lite(tr.m), a: tr.a ? { ...lite(tr.a), stance: tr.a.stance, blind: tr.a.blind } : null, b: lite(tr.b), div: tr.div } : null,
      ai: ai ? { stance: ai.stance, conf: ai.conf, at: ai.at, blind: ai.blind } : null,
      w: watch.has(r.c) || undefined,
      ...(extra[r.c] || {}),
    };
  });
  const bt = kv.get('backtest_v2', null);
  return {
    builtAt: cache.builtAt,
    rows,
    funnel: funnel(),
    blend: cache.weight,
    categories: kv.get('category_summary', {}),
    backtest: bt ? { ranAt: bt.ranAt, origins: bt.origins, funds: bt.funds, deadFunds: bt.deadFunds, tuned: bt.tuned, isEnd: bt.isEnd, oosStart: bt.oosStart, h: Object.fromEntries(Object.entries(bt.h).map(([h, x]) => [h, { all: x.all, is: x.is, oos: x.oos, byOrigin: x.byOrigin }])) } : null,
    ledger: ledgerSummary(),
    macro: macroSnapshot(),
    bench: getRow(BENCH_CODE) || null,
  };
}

/** Everything the fund drawer needs. */
export function fundDetail(code) {
  code = Number(code);
  const row = getRow(code);
  const info = schemeInfo(code);
  if (!info) return null;
  const s = loadSeries(code);
  const w = toWeekly(s);
  const bench = loadSeries(BENCH_CODE);
  const benchW = w.d.map((d) => navAt(bench, d));
  const from = s.d.length ? s.d[s.d.length - 1] - 400 : 0;
  const daily = { d: [], v: [] };
  for (let i = 0; i < s.d.length; i++)
    if (s.d[i] >= from) {
      daily.d.push(s.d[i]);
      daily.v.push(s.v[i]);
    }
  const roll1 = rollingStats(w.v, 1, 10, true);
  const roll3 = rollingStats(w.v, 3, 10, true);
  const hist = (st) => {
    if (!st?.values) return null;
    const lo = Math.floor(st.min / 5) * 5;
    const hi = Math.ceil(st.max / 5) * 5;
    const bins = [];
    for (let b = lo; b < hi; b += 5) bins.push({ from: b, to: b + 5, n: 0 });
    for (const v of st.values) {
      const k = Math.min(bins.length - 1, Math.floor((v - lo) / 5));
      if (bins[k]) bins[k].n++;
    }
    return { bins, med: st.med, p10: st.p10, p90: st.p90, n: st.n };
  };
  const peers = row
    ? cache.rows
        .filter((r) => r.cat === row.cat && r.el && r.c !== code)
        .map((r) => {
          const fp = finalProjection(r);
          return { c: r.c, n: r.n, p5: fp?.[5]?.[1] ?? null, src: fp?.src, y1: r.r.y1, y3: r.r.y3, vol: r.vol, stance: getAi(r.c)?.stance || null };
        })
        .sort((a, b) => (b.p5 ?? -99) - (a.p5 ?? -99))
        .slice(0, 8)
    : [];
  const aiHistory = stmt('SELECT run_id, created_at, p1, p2, p5, stance, confidence, why FROM ai_predictions WHERE code=? ORDER BY created_at DESC LIMIT 12')
    .all(code)
    .map((r) => ({ run: r.run_id, at: r.created_at, 1: JSON.parse(r.p1 || 'null'), 2: JSON.parse(r.p2 || 'null'), 5: JSON.parse(r.p5 || 'null'), stance: r.stance, conf: r.confidence, why: r.why }));
  const m = s.d.length >= 30 ? computeMetrics(s, { bench }) : null;
  const tr = cache.tracks.get(code) || null;
  const cls = info.class_json ? JSON.parse(info.class_json) : null;
  const seg = segmentOf(cls);
  return {
    info: { ...info, class_json: undefined, cls },
    row: row ? { ...row, q: undefined, ai: getAi(code) } : null,
    tracks: tr ? { m: tr.m, a: tr.a, b: tr.b, w: tr.w, div: tr.div } : null,
    blend: cache.weight,
    valuation: seg ? { seg, ...valuationAt(seg) } : null,
    weekly: { d: w.d, v: w.v, bench: benchW },
    daily,
    cal: m?.cal || {},
    rolling: { 1: hist(roll1), 3: hist(roll3) },
    peers,
    aiHistory,
    ledger: fundLedger(code),
    backtest: fundBacktest(code),
    watch: !!stmt('SELECT 1 FROM watchlist WHERE code=?').get(code),
  };
}

export { H };
