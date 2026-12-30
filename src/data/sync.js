// Data pipeline: AMFI catalog + latest NAVs -> mfapi full history for new funds ->
// AMFI range report to fill any missed days -> recompute metrics & projections.
import { getSettings } from '../config.js';
import { getDb, kv, stmt, tx } from '../db.js';
import { BENCH_CODE, recomputeAll } from '../engine/market.js';
import { log } from '../log.js';
import { nowIST } from '../util/dates.js';
import { fetchNavAll, fetchNavRange, isDirectGrowth } from './amfi.js';
import { fetchHistory, pool } from './mfapi.js';
import { classify, displayName } from './universe.js';

const state = { running: false, phase: 'idle', done: 0, total: 0, message: '', startedAt: null, error: null };

export function getSyncState() {
  return { ...state, last: kv.get('last_sync', null), navDay: kv.get('nav_day', null) };
}

function phase(name, message, total = 0) {
  state.phase = name;
  state.message = message;
  state.done = 0;
  state.total = total;
  log.info(`sync: ${message}`);
}

function personalCodes() {
  return stmt(
    `SELECT code FROM holdings_snap WHERE code IS NOT NULL
     UNION SELECT code FROM trades WHERE code IS NOT NULL
     UNION SELECT code FROM watchlist`,
  )
    .all()
    .map((r) => r.code);
}

async function fetchAndStoreHistory(codes, label) {
  if (!codes.length) return;
  phase('history', `${label}: downloading NAV history for ${codes.length} funds`, codes.length);
  let failed = 0;
  const ins = stmt('INSERT OR REPLACE INTO nav(code, d, nav) VALUES(?,?,?)');
  const mark = stmt('UPDATE schemes SET hist_fetched_at=?, hist_start=? WHERE code=?');
  await pool(
    codes,
    6,
    async (code) => {
      try {
        const h = await fetchHistory(code);
        if (!h.rows.length) throw new Error('empty history');
        tx(() => {
          for (const r of h.rows) ins.run(code, r.day, r.nav);
          mark.run(Date.now(), h.rows[0].day, code);
        });
      } catch (e) {
        failed++;
        log.warn(`history ${code} failed: ${e.message}`);
      }
    },
    (done) => {
      state.done = done;
    },
  );
  if (failed) log.warn(`history: ${failed} funds failed; they will be retried on the next sync`);
}

/** Make sure specific funds (e.g. from a portfolio upload) have history + metrics. */
export async function ensureHistoryFor(codes) {
  const need = codes.filter((c) => c && !stmt('SELECT hist_fetched_at FROM schemes WHERE code=?').get(c)?.hist_fetched_at);
  if (!need.length) return 0;
  if (state.running) return need.length; // the running sync will pick them up
  state.running = true;
  state.startedAt = Date.now();
  try {
    await fetchAndStoreHistory(need, 'Your funds');
    phase('metrics', 'Computing returns & projections');
    await recomputeAll((d, t) => Object.assign(state, { done: d, total: t }));
  } finally {
    state.running = false;
    phase('idle', '');
  }
  return need.length;
}

export async function runSync(reason = 'manual') {
  if (state.running) return false;
  state.running = true;
  state.error = null;
  state.startedAt = Date.now();
  try {
    phase('catalog', 'Downloading the latest NAVs for all schemes from AMFI');
    const rows = await fetchNavAll();
    if (rows.length < 1000) throw new Error(`AMFI returned only ${rows.length} rows`);
    const maxDay = rows.reduce((a, r) => Math.max(a, r.day), 0);

    tx((db) => {
      db.exec('UPDATE schemes SET in_universe=0');
      const up = stmt(`INSERT INTO schemes(code, isin, isin2, name, display_name, amc, category, plan, option, status, nav, nav_day, in_universe, class_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(code) DO UPDATE SET isin=excluded.isin, isin2=excluded.isin2, name=excluded.name, display_name=excluded.display_name,
          amc=excluded.amc, category=excluded.category, plan=excluded.plan, option=excluded.option, status=excluded.status,
          nav=excluded.nav, nav_day=excluded.nav_day, in_universe=excluded.in_universe, class_json=excluded.class_json`);
      const seenIsin = new Set();
      for (const r of rows) {
        let inU = 0;
        let cls = null;
        if (r.status === 'open' && isDirectGrowth(r)) {
          cls = classify(r.category, r.name);
          if (cls && r.isin && !seenIsin.has(r.isin) && maxDay - r.day <= 10) {
            inU = 1;
            seenIsin.add(r.isin);
          }
        }
        up.run(r.code, r.isin, r.isin2, r.name, displayName(r.name), r.amc, r.category, r.plan, r.option, r.status, r.nav, r.day, inU, cls ? JSON.stringify(cls) : null);
      }
    });

    // Full history for anything tracked that we have not downloaded yet
    const personal = personalCodes();
    const need = stmt('SELECT code FROM schemes WHERE hist_fetched_at IS NULL AND in_universe=1')
      .all()
      .map((r) => r.code);
    for (const c of [BENCH_CODE, ...personal]) if (!need.includes(c) && !stmt('SELECT hist_fetched_at FROM schemes WHERE code=?').get(c)?.hist_fetched_at) need.push(c);
    await fetchAndStoreHistory(need, 'Setup');

    // Fill days missed while the app was off
    const filled = kv.get('nav_filled_through', null);
    const tracked = new Set(
      stmt('SELECT code FROM schemes WHERE hist_fetched_at IS NOT NULL')
        .all()
        .map((r) => r.code),
    );
    const ins = stmt('INSERT OR REPLACE INTO nav(code, d, nav) VALUES(?,?,?)');
    if (filled && maxDay - filled > 1) {
      if (maxDay - filled > 120) {
        getDb().exec('UPDATE schemes SET hist_fetched_at=NULL WHERE hist_fetched_at IS NOT NULL');
        await fetchAndStoreHistory([...tracked], 'Catch-up');
      } else {
        phase('gaps', 'Filling NAVs for days the app was off', 1);
        for (let from = filled + 1; from <= maxDay - 1; from += 60) {
          const to = Math.min(maxDay - 1, from + 59);
          try {
            const gap = await fetchNavRange(from, to);
            tx(() => {
              for (const r of gap) if (tracked.has(r.code)) ins.run(r.code, r.day, r.nav);
            });
          } catch (e) {
            log.warn(`gap fill ${from}-${to} failed: ${e.message}`);
          }
        }
      }
    }
    // Today's NAVs
    tx(() => {
      for (const r of rows) if (tracked.has(r.code)) ins.run(r.code, r.day, r.nav);
    });
    kv.set('nav_filled_through', maxDay);
    // The date most funds report (a few debt/overnight schemes post a day ahead)
    const common = stmt('SELECT nav_day d, COUNT(*) n FROM schemes WHERE in_universe=1 GROUP BY nav_day ORDER BY n DESC LIMIT 1').get();
    kv.set('nav_day', common?.d ?? maxDay);

    phase('metrics', 'Computing returns & projections', 1);
    await recomputeAll((d, t) => Object.assign(state, { done: d, total: t }));
    kv.set('last_sync', { at: Date.now(), navDay: kv.get('nav_day', maxDay), reason });
    log.info('sync: complete');
    runHooks(reason);
    return true;
  } catch (e) {
    state.error = e.message;
    log.error('sync failed', e);
    return false;
  } finally {
    state.running = false;
    phase('idle', '');
  }
}

// Post-sync hooks (macro feeds, ledger snapshots, alerts) registered by the server
const hooks = [];
export function onSyncDone(fn) {
  hooks.push(fn);
}
function runHooks(reason) {
  (async () => {
    for (const fn of hooks) {
      try {
        await fn(reason);
      } catch (e) {
        log.warn('post-sync hook failed: ' + e.message);
      }
    }
  })();
}

let timer = null;
/** Sync on start (if stale) and every evening after AMFI publishes NAVs; feeds refresh on their own TTLs. */
export function startScheduler(onTick) {
  const check = () => {
    onTick?.();
    const s = getSettings();
    const last = kv.get('last_sync', null);
    const age = last ? Date.now() - last.at : Infinity;
    const { hour } = nowIST();
    if (age > 24 * 3600e3 || (age > 6 * 3600e3 && hour >= s.sync.eveningHourIST)) runSync('scheduled');
  };
  if (getSettings().sync.autoOnStart) setTimeout(check, 1500);
  timer = setInterval(check, 30 * 60e3);
  timer.unref();
}
