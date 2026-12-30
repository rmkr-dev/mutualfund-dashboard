// MF Compass - single-process local web server (Node built-ins only).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { authStatus } from './src/ai/claudeCli.js';
import { aiState, cancelJob, lastJobResult, lastMarketView, lastPortfolioReview, lastRuns, scorecard, startJob } from './src/ai/jobs.js';
import { dismissAlert, dismissAll, listAlerts, markAllRead, scanAlerts, snoozeAlert } from './src/alerts.js';
import { fundBacktest } from './src/engine/backtest.js';
import { overlapMatrix } from './src/engine/overlap.js';
import { simulatePlan } from './src/engine/plan.js';
import { simulate } from './src/engine/simulator.js';
import { getTaxRules, storedRules, taxProfile, taxRulesStatus } from './src/engine/taxcalc.js';
import { clearDraft, deleteDraftRow, draftRows, resetSample, saveDraftRow } from './src/portfolio/sandbox.js';
import { sellPlan } from './src/portfolio/sellplan.js';
import { APP_NAME, DATA_DIR, HOST, PORT, PUBLIC_DIR, getSettings, resetSettings, updateSettings } from './src/config.js';
import { backfillState, startBackfill } from './src/data/backfill.js';
import { macroSnapshot, refreshFeeds } from './src/data/macro.js';
import { ensureHistoryFor, getSyncState, onSyncDone, runSync, startScheduler } from './src/data/sync.js';
import { closeDb, kv, openDb, stmt } from './src/db.js';
import { runBacktest } from './src/engine/backtest.js';
import { ledgerSummary } from './src/engine/ledger.js';
import { fundDetail, getRow, getRows, getTracks, loadCacheFromDb, marketPayload, rebuildTracks, recomputeAll } from './src/engine/market.js';
import { log } from './src/log.js';
import { healthReport } from './src/portfolio/health.js';
import { deleteUpload, importUpload, listUploads, setUploadAsOf } from './src/portfolio/importer.js';
import { goalTracker, harvestPlan, monthlyPlan } from './src/portfolio/planner.js';
import { currentBook, fyInfo, getPortfolio, setBook, snapshotHistory } from './src/portfolio/portfolio.js';
import { fyOf, todayIST } from './src/util/dates.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url))).version;
const PID_FILE = path.join(DATA_DIR, 'app.pid');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

openDb();
const cached = loadCacheFromDb();
log.info(`${APP_NAME} ${VERSION}: loaded ${cached} funds from cache`);

// Claude Code sign-in status, refreshed in the background
let claude = { installed: false, loggedIn: false, checkedAt: 0 };
async function refreshClaude() {
  try {
    claude = { ...(await authStatus(getSettings())), checkedAt: Date.now() };
  } catch (e) {
    claude = { installed: false, loggedIn: false, error: e.message, checkedAt: Date.now() };
  }
  return claude;
}
refreshClaude();
setInterval(refreshClaude, 60000).unref();

function send(res, status, body, req) {
  const json = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (json.length > 4096 && /\bgzip\b/.test(req?.headers['accept-encoding'] || '')) {
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(status, headers);
    res.end(zlib.gzipSync(json));
  } else {
    res.writeHead(status, headers);
    res.end(json);
  }
}

function readBody(req, limit = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Upload too large (15 MB max)'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function json(req) {
  const b = await readBody(req, 1024 * 1024);
  if (!b.length) return {};
  try {
    return JSON.parse(b.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

/** Funds new to the app (e.g. from an upload) need history + metrics before the portfolio can value them. */
async function prepareCodes(codes) {
  const missing = codes.filter((c) => !getRow(c));
  if (!missing.length) return;
  const fetched = await ensureHistoryFor(missing);
  if (!fetched) await recomputeAll();
}

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

route('GET', '/api/status', async () => ({
  app: APP_NAME,
  version: VERSION,
  today: todayIST(),
  navDay: kv.get('nav_day', null),
  funds: stmt('SELECT COUNT(*) n FROM metrics').get().n,
  sync: getSyncState(),
  ai: { job: aiState(), last: lastJobResult() },
  claude,
  fy: fyInfo(),
  backfill: backfillState(),
}));
route('POST', '/api/sync', async () => {
  if (getSyncState().running) return { started: false, message: 'A sync is already running' };
  runSync('manual');
  return { started: true };
});
route('GET', '/api/market', async () => {
  const held = stmt(`SELECT code FROM holdings_snap WHERE code IS NOT NULL AND upload_id=(SELECT id FROM uploads WHERE kind='holdings' ORDER BY as_of DESC, id DESC LIMIT 1)`).all();
  const extra = Object.fromEntries(held.map((h) => [h.code, { h: 1 }]));
  return { ...marketPayload(extra), marketView: lastMarketView(), settings: getSettings(), scorecard: scorecard() };
});
route('GET', '/api/macro', async () => macroSnapshot());
route('POST', '/api/macro/refresh', async () => {
  await refreshFeeds({ force: true });
  return macroSnapshot();
});
route('GET', '/api/backfill', async () => backfillState());
route('GET', '/api/backtest', async () => kv.get('backtest_v2', null));
route('POST', '/api/backtest/run', async ({ body }) => {
  runBacktest({ retune: !!body.retune })
    .then(() => rebuildTracks())
    .catch((e) => log.error('backtest failed', e));
  return { started: true };
});
route('GET', '/api/ledger', async () => ledgerSummary());
route('GET', '/api/fund/:code', async ({ params }) => fundDetail(params.code) || Promise.reject(Object.assign(new Error('Fund not found'), { status: 404 })));

route('GET', '/api/watchlist', async () => stmt('SELECT code, added_at, note FROM watchlist ORDER BY added_at DESC').all());
route('POST', '/api/watchlist', async ({ body }) => {
  const code = Number(body.code);
  if (!stmt('SELECT 1 FROM schemes WHERE code=?').get(code)) throw Object.assign(new Error('Unknown fund'), { status: 404 });
  stmt('INSERT OR IGNORE INTO watchlist(code, added_at, note) VALUES(?,?,?)').run(code, Date.now(), String(body.note || ''));
  prepareCodes([code]).catch((e) => log.warn(e.message));
  return { ok: true };
});
route('DELETE', '/api/watchlist/:code', async ({ params }) => {
  stmt('DELETE FROM watchlist WHERE code=?').run(Number(params.code));
  return { ok: true };
});

route('GET', '/api/portfolio', async () => {
  const pf = getPortfolio();
  const realCount = stmt('SELECT COUNT(*) n FROM uploads').get().n;
  return { pf, health: healthReport(pf), review: pf.book === 'real' ? lastPortfolioReview() : null, uploads: listUploads(), book: pf.book, books: { real: realCount, draft: draftRows().length } };
});
route('POST', '/api/portfolio/book', async ({ body }) => {
  const book = setBook(String(body.book));
  scanAlerts();
  return { book };
});
route('GET', '/api/sandbox/draft', async () => draftRows());
route('POST', '/api/sandbox/draft', async ({ body }) => {
  const rows = saveDraftRow(body);
  prepareCodes([Number(body.code)]).catch((e) => log.warn(e.message));
  return rows;
});
route('DELETE', '/api/sandbox/draft/:code', async ({ params }) => deleteDraftRow(params.code));
route('POST', '/api/sandbox/draft/clear', async () => clearDraft());
route('POST', '/api/sandbox/sample/reset', async () => ({ funds: resetSample() }));
route('GET', '/api/plan/sell', async ({ url }) => sellPlan({ raise: url.searchParams.get('raise') }));
route('POST', '/api/simulate', async ({ body }) => simulate(body));
// One-time / Yearly / Withdraw tabs (the monthly SIP route above is untouched)
route('POST', '/api/simulate/plan', async ({ body }) => simulatePlan(body));
route('POST', '/api/tax/profile', async ({ body }) => {
  const p = taxProfile(body || {});
  return { mode: p.mode, regime: p.regime, slabPct: p.slabPct, effectivePct: p.effectivePct ?? null, compare: p.compare ?? null, shield: p.shield, room: p.room, rules: taxRulesStatus() };
});
route('GET', '/api/taxrules', async () => ({ ...taxRulesStatus(), active: getTaxRules() }));
route('POST', '/api/taxrules/check', async () => ({ started: true, id: await startJob('taxrules') }));
route('POST', '/api/taxrules/apply', async () => {
  const p = kv.get('tax_rules_pending', null);
  if (!p) throw Object.assign(new Error('No tax-rule change is waiting'), { status: 404 });
  const today = new Date().toISOString().slice(0, 10);
  kv.set('tax_rules', storedRules(p.rules, { verifiedOn: today, sources: p.sources }));
  const cg = p.rules.capitalGains;
  updateSettings({ tax: { ltcgExemption: cg.equityLtcgExemption, ltcgRatePct: cg.equityLtcgRatePct, stcgRatePct: cg.equityStcgRatePct, otherLtcgRatePct: cg.otherLtcgRatePct, ltMonthsEquity: cg.equityLtMonths, ltMonthsOther: cg.otherLtMonths, cessPct: p.rules.cessPct } });
  kv.set('tax_rules_verified_on', today);
  kv.del('tax_rules_pending');
  stmt(`UPDATE alerts SET dismissed_at=? WHERE kind='taxrules' AND dismissed_at IS NULL`).run(Date.now());
  return taxRulesStatus();
});
route('POST', '/api/taxrules/dismiss', async () => {
  kv.del('tax_rules_pending');
  stmt(`UPDATE alerts SET dismissed_at=? WHERE kind='taxrules' AND dismissed_at IS NULL`).run(Date.now());
  return taxRulesStatus();
});
route('GET', '/api/search', async ({ url }) => {
  const q = String(url.searchParams.get('q') || '').toLowerCase().trim();
  if (q.length < 2) return [];
  return getRows()
    .filter((r) => !r.fl.out && `${r.n} ${r.amc || ''} ${r.cat}`.toLowerCase().includes(q))
    .sort((a, b) => (b.el ? 1 : 0) - (a.el ? 1 : 0) || a.n.localeCompare(b.n))
    .slice(0, 12)
    .map((r) => ({ c: r.c, n: r.n, cat: r.cat, el: r.el }));
});
route('GET', '/api/compare', async ({ url }) => {
  const codes = String(url.searchParams.get('codes') || '')
    .split(',')
    .map(Number)
    .filter((c) => c > 0)
    .slice(0, 4);
  if (codes.length < 1) throw Object.assign(new Error('Pick 2-4 funds'), { status: 400 });
  const funds = codes.map((c) => {
    const d = fundDetail(c);
    if (!d) return null;
    return { code: c, info: { name: d.row?.n || d.info.display_name, amc: d.info.amc, cat: d.row?.cat, isin: d.info.isin }, row: d.row, tracks: d.tracks, backtest: fundBacktest(c), weekly: d.weekly, cal: d.cal };
  }).filter(Boolean);
  return { funds, overlap: codes.length >= 2 ? overlapMatrix(codes) : null, blend: getTracks(codes[0])?.w ?? null };
});
route('GET', '/api/portfolio/history', async () => snapshotHistory());
route('POST', '/api/portfolio/upload', async ({ req }) => {
  const filename = decodeURIComponent(req.headers['x-filename'] || 'upload.xlsx');
  const buf = await readBody(req);
  if (!buf.length) throw Object.assign(new Error('Empty file'), { status: 400 });
  const result = importUpload(buf, filename);
  // A real upload always exits the sandbox; sandbox books are never touched
  if (currentBook() !== 'real' && !result.duplicate) setBook('real');
  if (result.codes?.length) prepareCodes(result.codes).catch((e) => log.warn('prepare after upload failed: ' + e.message));
  return result;
});
route('GET', '/api/uploads', async () => listUploads());
route('DELETE', '/api/uploads/:id', async ({ params }) => ({ ok: deleteUpload(Number(params.id)) }));
route('PATCH', '/api/uploads/:id', async ({ params, body }) => {
  setUploadAsOf(Number(params.id), body.asOf);
  return { ok: true };
});

route('GET', '/api/plan/monthly', async ({ url }) => monthlyPlan(url.searchParams.get('amount')));
route('GET', '/api/plan/harvest', async () => harvestPlan());
route('GET', '/api/plan/goal', async () => goalTracker());
route('POST', '/api/plan/realized', async ({ body }) => {
  const fy = fyOf(todayIST());
  if (body.amount == null || body.amount === '') kv.del(`realized_ltcg_${fy.key}`);
  else kv.set(`realized_ltcg_${fy.key}`, Number(body.amount));
  return { ok: true };
});

route('POST', '/api/ai/cancel', async () => ({ ok: cancelJob() }));
route('POST', '/api/ai/check', async () => refreshClaude());
route('POST', '/api/ai/:kind', async ({ params, body }) => {
  if (!['quick', 'full', 'portfolio'].includes(params.kind)) throw Object.assign(new Error('Unknown AI job'), { status: 404 });
  const id = await startJob(params.kind, body);
  return { started: true, id };
});
route('GET', '/api/ai/runs', async () => lastRuns());
route('GET', '/api/ai/scorecard', async () => scorecard());

route('GET', '/api/alerts', async () => listAlerts(claude));
route('POST', '/api/alerts/scan', async () => ({ added: scanAlerts() }));
route('POST', '/api/alerts/read', async () => (markAllRead(), { ok: true }));
route('POST', '/api/alerts/dismiss-all', async () => (dismissAll(), { ok: true }));
route('POST', '/api/alerts/:id/dismiss', async ({ params }) => (dismissAlert(params.id), { ok: true }));
route('POST', '/api/alerts/:id/snooze', async ({ params, body }) => (snoozeAlert(params.id, body.days || 7), { ok: true }));

route('GET', '/api/settings', async () => getSettings());
route('PUT', '/api/settings', async ({ body }) => {
  const before = JSON.stringify([getSettings().floorPct, getSettings().minHistoryYears, getSettings().risingStar, getSettings().guardrails, getSettings().riskFreePct]);
  const next = updateSettings(body);
  const after = JSON.stringify([next.floorPct, next.minHistoryYears, next.risingStar, next.guardrails, next.riskFreePct]);
  if (before !== after && !getSyncState().running) recomputeAll().catch((e) => log.error(e));
  else rebuildTracks(); // blend weight / divergence thresholds / engine changes are instant
  return next;
});
route('POST', '/api/settings/reset', async () => resetSettings());

route('POST', '/api/admin/shutdown', async () => {
  setTimeout(() => shutdown('api'), 200);
  return { ok: true, message: 'Shutting down' };
});

function allowedHost(h) {
  return h === `127.0.0.1:${PORT}` || h === `localhost:${PORT}`;
}

const server = http.createServer(async (req, res) => {
  try {
    // DNS-rebinding guard: only answer to localhost
    if (!allowedHost(req.headers.host || '')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) {
      // CSRF guard: state-changing calls must come from the app (custom header forces a CORS preflight)
      if (req.method !== 'GET' && req.headers['x-mf'] !== '1') return send(res, 403, { error: 'Forbidden' }, req);
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        const body = ['POST', 'PUT', 'PATCH'].includes(req.method) && !url.pathname.endsWith('/upload') ? await json(req) : {};
        const out = await r.handler({ req, url, params: m.groups || {}, body });
        return send(res, 200, out ?? { ok: true }, req);
      }
      return send(res, 404, { error: 'Not found' }, req);
    }
    // Static files (SPA)
    let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    if (p === '/' || p === '\\') p = '/index.html';
    let file = path.join(PUBLIC_DIR, p);
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) log.error(`${req.method} ${req.url}`, e);
    send(res, status, { error: e.message || 'Server error' }, req);
  }
});

/** Once the history backfill lands: recompute everything with the fuller, survivorship-free history. */
async function afterBackfill() {
  await runBacktest({ retune: true }); // closed funds + valuation history now in: tune once, then freeze
  await recomputeAll();
}

/** Weekly Claude check of tax rules against official sources (changes wait for the owner's Apply). */
const bootAt = Date.now();
async function maybeTaxRulesCheck() {
  if (Date.now() - bootAt < 10 * 60e3) return; // let the app settle after a start
  const now = Date.now();
  if (now - kv.get('tax_rules_checked_at', 0) < 7 * 86400e3) return;
  if (now - kv.get('tax_rules_tried_at', 0) < 24 * 3600e3) return; // failures retry a day later
  if (aiState().job || !claude.loggedIn) return;
  kv.set('tax_rules_tried_at', now);
  await startJob('taxrules');
}

let shuttingDown = false;
function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`Shutting down (${reason})`);
  cancelJob();
  server.close();
  closeDb();
  try {
    fs.unlinkSync(PID_FILE);
  } catch {
    /* gone */
  }
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') log.error(`Port ${PORT} is already in use - is MF Compass already running? (npm run status)`);
  else log.error('server error', e);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, port: PORT, startedAt: new Date().toISOString() }));
  log.info(`${APP_NAME} running at http://localhost:${PORT}`);
  if (process.env.MF_OFFLINE) {
    log.info('offline mode: no scheduler, feeds or backfill');
    return;
  }
  onSyncDone(async () => {
    await refreshFeeds();
    scanAlerts();
  });
  setTimeout(() => {
    try {
      scanAlerts();
    } catch (e) {
      log.warn('alert scan failed: ' + e.message);
    }
  }, 4000);
  startScheduler(() => {
    refreshFeeds().catch(() => {});
    maybeTaxRulesCheck().catch((e) => log.warn('tax-rules check: ' + e.message));
  });
  // One-time, gently paced history backfill (resumes after restarts)
  setTimeout(() => startBackfill(() => afterBackfill().catch((e) => log.error('after-backfill failed', e))), 8000);
});
