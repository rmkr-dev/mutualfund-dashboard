import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schemes (
  code INTEGER PRIMARY KEY,
  isin TEXT, isin2 TEXT,
  name TEXT, display_name TEXT, amc TEXT,
  category TEXT, plan TEXT, option TEXT, status TEXT,
  nav REAL, nav_day INTEGER,
  in_universe INTEGER DEFAULT 0,
  class_json TEXT,
  hist_fetched_at INTEGER, hist_start INTEGER
);
CREATE INDEX IF NOT EXISTS ix_schemes_isin ON schemes(isin);
CREATE INDEX IF NOT EXISTS ix_schemes_isin2 ON schemes(isin2);

CREATE TABLE IF NOT EXISTS nav (
  code INTEGER NOT NULL, d INTEGER NOT NULL, nav REAL NOT NULL,
  PRIMARY KEY (code, d)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS metrics (
  code INTEGER PRIMARY KEY, json TEXT NOT NULL, computed_at INTEGER
);

CREATE TABLE IF NOT EXISTS ai_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT, status TEXT, started_at INTEGER, finished_at INTEGER,
  model TEXT, funds INTEGER, batches INTEGER, cost_usd REAL, duration_ms INTEGER,
  input_tokens INTEGER, output_tokens INTEGER, error TEXT, summary_json TEXT
);

CREATE TABLE IF NOT EXISTS ai_predictions (
  code INTEGER NOT NULL, run_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
  p1 TEXT, p2 TEXT, p5 TEXT, confidence TEXT, stance TEXT, why TEXT, risks TEXT,
  PRIMARY KEY (code, run_id)
);
CREATE INDEX IF NOT EXISTS ix_aipred_code ON ai_predictions(code, created_at);

CREATE TABLE IF NOT EXISTS predictions_log (
  code INTEGER NOT NULL, made_on INTEGER NOT NULL, source TEXT NOT NULL, horizon INTEGER NOT NULL,
  base REAL, bear REAL, bull REAL, nav_at REAL,
  PRIMARY KEY (code, made_on, source, horizon)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT, kind TEXT, sha256 TEXT UNIQUE, as_of INTEGER, uploaded_at INTEGER,
  rows INTEGER, stored_path TEXT, note TEXT
);

CREATE TABLE IF NOT EXISTS holdings_snap (
  upload_id INTEGER NOT NULL, isin TEXT NOT NULL, code INTEGER, name TEXT,
  units REAL, lt_units REAL, avg_cost REAL, invested REAL,
  PRIMARY KEY (upload_id, isin)
);

CREATE TABLE IF NOT EXISTS trades (
  uid TEXT PRIMARY KEY, upload_id INTEGER, isin TEXT, code INTEGER, name TEXT,
  d INTEGER, side TEXT, units REAL, price REAL, amount REAL
);
CREATE INDEX IF NOT EXISTS ix_trades_isin ON trades(isin, d);

CREATE TABLE IF NOT EXISTS watchlist (
  code INTEGER PRIMARY KEY, added_at INTEGER, note TEXT
);

CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);

-- v2: compact macro history (one number per key per day; month-end for backfilled history)
CREATE TABLE IF NOT EXISTS macro (
  key TEXT NOT NULL, d INTEGER NOT NULL, v REAL NOT NULL,
  PRIMARY KEY (key, d)
) WITHOUT ROWID;

-- v2: feed health for TTL + "stale" tags
CREATE TABLE IF NOT EXISTS feeds (
  feed TEXT PRIMARY KEY, checked_at INTEGER, ok_at INTEGER, status TEXT, error TEXT, info TEXT
);

-- v2: frozen, append-only forecasts (Math / AI / Blend) graded later against real NAVs
CREATE TABLE IF NOT EXISTS forecast_ledger (
  code INTEGER NOT NULL, made_on INTEGER NOT NULL, engine TEXT NOT NULL, horizon INTEGER NOT NULL,
  p10 REAL, p50 REAL, p90 REAL, beat REAL, floor REAL, nav_at REAL,
  ver TEXT, run_id INTEGER, w_math REAL, stance TEXT, conf TEXT,
  PRIMARY KEY (code, made_on, engine, horizon)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ix_ledger_made ON forecast_ledger(made_on, engine);

-- v2: walk-forward backtest of the Math engine (point-in-time inputs only)
CREATE TABLE IF NOT EXISTS backtest_points (
  code INTEGER NOT NULL, origin INTEGER NOT NULL, horizon INTEGER NOT NULL,
  p10 REAL, p50 REAL, p90 REAL, beat REAL, real REAL, naive REAL, cat TEXT,
  PRIMARY KEY (code, origin, horizon)
) WITHOUT ROWID;

-- v2: persistent, de-duplicated, dismissible alerts
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, akey TEXT UNIQUE, kind TEXT, level TEXT, code INTEGER,
  title TEXT, detail TEXT, tags TEXT, created_at INTEGER, read_at INTEGER, dismissed_at INTEGER, snooze_until INTEGER
);

-- v2: sandbox books (sample / manual draft), never mixed with real uploads
CREATE TABLE IF NOT EXISTS sandbox_holdings (
  book TEXT NOT NULL, code INTEGER NOT NULL, amount REAL, units REAL, since INTEGER, added_at INTEGER,
  PRIMARY KEY (book, code)
);
`;

/** Additive migrations for databases created by v1. */
function migrate(d) {
  const cols = d.prepare('PRAGMA table_info(schemes)').all().map((c) => c.name);
  if (!cols.includes('dead')) d.exec('ALTER TABLE schemes ADD COLUMN dead INTEGER DEFAULT 0');
  // v1 predictions_log -> v2 forecast_ledger (once). v1 rows were made from the previous day's NAVs.
  // Legacy v1 forecasts live on as their own tracks so they never block or mix with v2 rows
  d.exec("UPDATE OR IGNORE forecast_ledger SET engine='math_v1' WHERE engine='math' AND ver='v1'");
  d.exec("UPDATE OR IGNORE forecast_ledger SET engine='ai_anchored' WHERE engine='ai' AND ver='anchored'");
  const done = d.prepare("SELECT v FROM kv WHERE k='ledger_migrated'").get();
  if (!done) {
    const navDay = JSON.parse(d.prepare("SELECT v FROM kv WHERE k='nav_day'").get()?.v ?? 'null');
    d.exec('BEGIN');
    try {
      d.prepare(
        `INSERT OR IGNORE INTO forecast_ledger(code, made_on, engine, horizon, p10, p50, p90, nav_at, ver)
         SELECT code, CASE WHEN ? IS NOT NULL AND made_on > ? THEN ? ELSE made_on END,
                CASE source WHEN 'quant' THEN 'math_v1' ELSE 'ai_anchored' END, horizon, bear, base, bull, nav_at,
                CASE source WHEN 'quant' THEN 'v1' ELSE 'anchored' END
         FROM predictions_log`,
      ).run(navDay, navDay, navDay);
      d.prepare("INSERT OR REPLACE INTO kv(k, v) VALUES('ledger_migrated', 'true')").run();
      d.exec('COMMIT');
    } catch (e) {
      d.exec('ROLLBACK');
      throw e;
    }
  }
}

let db = null;

export function openDb() {
  if (db) return db;
  db = new DatabaseSync(path.join(DATA_DIR, 'mf.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function getDb() {
  return db || openDb();
}

export function closeDb() {
  if (db) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
    db = null;
  }
}

export function tx(fn) {
  const d = getDb();
  d.exec('BEGIN');
  try {
    const r = fn(d);
    d.exec('COMMIT');
    return r;
  } catch (e) {
    try {
      d.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw e;
  }
}

const stmtCache = new Map();
export function stmt(sql) {
  let s = stmtCache.get(sql);
  if (!s) {
    s = getDb().prepare(sql);
    stmtCache.set(sql, s);
  }
  return s;
}

export const kv = {
  get(k, def = null) {
    const r = stmt('SELECT v FROM kv WHERE k=?').get(k);
    if (!r) return def;
    try {
      return JSON.parse(r.v);
    } catch {
      return def;
    }
  },
  set(k, v) {
    stmt('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
  },
  del(k) {
    stmt('DELETE FROM kv WHERE k=?').run(k);
  },
};

/** Full NAV history of one scheme as typed arrays (ascending by day). */
export function loadSeries(code) {
  const rows = stmt('SELECT d, nav FROM nav WHERE code=? ORDER BY d').all(code);
  const d = new Int32Array(rows.length);
  const v = new Float64Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    d[i] = rows[i].d;
    v[i] = rows[i].nav;
  }
  return { d, v };
}
