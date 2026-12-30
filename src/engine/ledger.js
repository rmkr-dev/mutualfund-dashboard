// Frozen forecast ledger: append-only snapshots of what Math, AI and the Blend predicted, graded
// later against real NAVs over exactly the forecast window (zero hindsight). Before a forecast
// matures it is tracked against its own cone: "on track", "ahead" or "behind".
import { getSettings } from '../config.js';
import { kv, loadSeries, stmt, tx } from '../db.js';
import { todayIST, ymdFromDay } from '../util/dates.js';
import { MATH_VER } from './math.js';
import { navAt } from './metrics.js';

const DAYS = (h) => Math.round(365.25 * h);
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

const insSql = `INSERT OR IGNORE INTO forecast_ledger(code, made_on, engine, horizon, p10, p50, p90, beat, floor, nav_at, ver, run_id, w_math, stance, conf)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

/** Write rows: [{code, engine, h, p:[p10,p50,p90,beat], nav, ver, runId, w, stance, conf}] at madeOn. */
export function writeLedger(madeOn, rows) {
  const floor = getSettings().floorPct;
  let n = 0;
  tx(() => {
    const ins = stmt(insSql);
    for (const r of rows) {
      if (!r.p || r.p[1] == null || !r.nav) continue;
      const res = ins.run(r.code, madeOn, r.engine, r.h, r.p[0], r.p[1], r.p[2], r.p[3] ?? null, floor, r.nav, r.ver, r.runId ?? null, r.w ?? null, r.stance ?? null, r.conf ?? null);
      n += Number(res.changes || 0);
    }
  });
  return n;
}

/** Monthly Math snapshot of every eligible fund (once per calendar month, on the first recompute). */
export function maybeMonthlyMathSnapshot(rows, navDay) {
  const { y, m } = ymdFromDay(navDay);
  const month = y * 12 + m;
  const last = kv.get('ledger_math_month', null);
  if (last === month) return 0;
  const out = [];
  for (const r of rows) {
    if (!r.el || !r.q) continue;
    for (const h of [1, 2, 5]) if (r.q[h]) out.push({ code: r.c, engine: 'math', h, p: r.q[h], nav: r.nav, ver: MATH_VER, conf: r.q.conf });
  }
  const n = writeLedger(navDay, out);
  kv.set('ledger_math_month', month);
  return n;
}

/* ---------------------------------------------------------------- grading */

let gradeCache = { key: null, value: null };

function zTrack(p, h, elapsedY, growth) {
  // Annual log sd implied by the frozen P10..P90 band, then the expected cone at the elapsed time
  const sdH = (Math.log(1 + p.p90 / 100) - Math.log(1 + p.p10 / 100)) / (2 * 1.2816);
  const sdAnnual = sdH * Math.sqrt(h);
  const exp = elapsedY * Math.log(1 + p.p50 / 100);
  const sd = Math.max(0.01, sdAnnual * Math.sqrt(elapsedY));
  return (Math.log(growth) - exp) / sd;
}

/**
 * Grade every ledger row: matured rows get their realised CAGR over exactly made_on..made_on+h;
 * open rows get an interim z-score against their own cone. Cached per NAV day.
 */
export function gradeLedger() {
  const navDay = kv.get('nav_day', todayIST());
  const key = `${navDay}:${stmt('SELECT COUNT(*) n FROM forecast_ledger').get().n}`;
  if (gradeCache.key === key) return gradeCache.value;
  const rows = stmt('SELECT * FROM forecast_ledger').all();
  const series = new Map();
  const ser = (c) => {
    if (!series.has(c)) series.set(c, loadSeries(c));
    return series.get(c);
  };
  const graded = [];
  for (const r of rows) {
    const s = ser(r.code);
    if (!s.d.length) continue;
    const end = r.made_on + DAYS(r.horizon);
    if (end <= navDay) {
      const v = navAt(s, end, 10);
      if (!v || !r.nav_at) continue;
      const real = (Math.pow(v / r.nav_at, 1 / r.horizon) - 1) * 100;
      graded.push({ ...r, real, matured: true });
    } else {
      const elapsed = (navDay - r.made_on) / 365.25;
      const v = navAt(s, navDay, 10);
      if (elapsed >= 30 / 365.25 && v && r.nav_at && r.p10 != null && r.p90 != null) graded.push({ ...r, z: zTrack(r, r.horizon, elapsed, v / r.nav_at), matured: false });
      else graded.push({ ...r, matured: false });
    }
  }
  // Rollups per engine and horizon (matured only)
  const engines = {};
  for (const g of graded.filter((x) => x.matured)) {
    const k = `${g.engine}:${g.horizon}`;
    const e = (engines[k] ||= { engine: g.engine, h: g.horizon, n: 0, ae: 0, bias: 0, inBand: 0 });
    e.n++;
    e.ae += Math.abs(g.real - g.p50);
    e.bias += g.real - g.p50;
    if (g.p10 != null && g.real >= g.p10 && g.real <= g.p90) e.inBand++;
  }
  // Head-to-head on the same fund, same date, same horizon
  const byKey = new Map();
  for (const g of graded.filter((x) => x.matured)) {
    const k = `${g.code}:${g.made_on}:${g.horizon}`;
    if (!byKey.has(k)) byKey.set(k, {});
    byKey.get(k)[g.engine] = g;
  }
  const h2h = {};
  for (const set of byKey.values()) {
    if (!set.math || !set.ai) continue;
    const h = set.math.horizon;
    const e = (h2h[h] ||= { n: 0, math: 0, ai: 0, blend: 0 });
    e.n++;
    const em = Math.abs(set.math.real - set.math.p50);
    const ea = Math.abs(set.ai.real - set.ai.p50);
    if (em < ea) e.math++;
    else if (ea < em) e.ai++;
    if (set.blend && Math.abs(set.blend.real - set.blend.p50) < Math.min(em, ea)) e.blend++;
  }
  const pending = {};
  for (const g of graded.filter((x) => !x.matured)) {
    const k = `${g.engine}:${g.horizon}`;
    const p = (pending[k] ||= { engine: g.engine, h: g.horizon, n: 0, firstDue: Infinity, onTrack: 0, ahead: 0, behind: 0, tracked: 0 });
    p.n++;
    p.firstDue = Math.min(p.firstDue, g.made_on + DAYS(g.horizon));
    if (g.z != null) {
      p.tracked++;
      if (g.z >= 1) p.ahead++;
      else if (g.z <= -1) p.behind++;
      else p.onTrack++;
    }
  }
  const value = {
    navDay,
    engines: Object.values(engines).map((e) => ({ engine: e.engine, h: e.h, n: e.n, mae: r2(e.ae / e.n), bias: r2(e.bias / e.n), inBand: r2((e.inBand / e.n) * 100) })),
    h2h,
    pending: Object.values(pending).map((p) => ({ ...p, firstDue: Number.isFinite(p.firstDue) ? p.firstDue : null })),
    graded,
  };
  gradeCache = { key, value };
  return value;
}

/** Accuracy-based blend weight once enough Math/AI pairs have matured, else the configured weight. */
export function blendWeight(settings = getSettings()) {
  const base = settings.engines.blendMathPct / 100;
  if (!settings.engines.autoReweight) return { w: base, auto: false };
  const g = gradeCache.value || null;
  if (!g) return { w: base, auto: false };
  let em = 0;
  let ea = 0;
  let n = 0;
  for (const e of g.engines) {
    if (e.engine === 'math') em += e.mae * e.n;
    if (e.engine === 'ai') {
      ea += e.mae * e.n;
      n += e.n;
    }
  }
  if (n < settings.engines.autoMinMatured || !em || !ea) return { w: base, auto: false, matured: n };
  // inverse-error weights, kept within 30..70%
  const w = Math.min(0.7, Math.max(0.3, ea / (em + ea)));
  return { w, auto: true, matured: n };
}

/** Everything the drawer timeline needs for one fund. */
export function fundLedger(code) {
  const g = gradeCache.value || gradeLedger();
  return g.graded
    .filter((x) => x.code === code)
    .map((x) => ({ on: x.made_on, e: x.engine, h: x.horizon, p10: x.p10, p50: x.p50, p90: x.p90, beat: x.beat, ver: x.ver, stance: x.stance, conf: x.conf, w: x.w_math, real: x.real == null ? null : r2(x.real), z: x.z == null ? null : r2(x.z), matured: x.matured }))
    .sort((a, b) => a.on - b.on);
}

/** Compact summary for the UI (no per-row data). */
export function ledgerSummary() {
  const g = gradeLedger();
  const counts = stmt('SELECT engine, ver, COUNT(*) n, MIN(made_on) first, MAX(made_on) last FROM forecast_ledger GROUP BY engine, ver').all();
  return { navDay: g.navDay, engines: g.engines, h2h: g.h2h, pending: g.pending, counts };
}
