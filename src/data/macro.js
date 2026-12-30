// Live macro & valuation context from free public sources, cached compactly in the local DB.
// Every feed has a TTL (never polled faster than settings.macro.minRefreshHours, min 2 h) and a
// freshness limit; when a source is offline the last value is kept and tagged "stale".
// No scraping behind logins, no anti-bot workarounds: plain GETs with an honest user agent.
import { getSettings } from '../config.js';
import { kv, stmt, tx } from '../db.js';
import { log } from '../log.js';
import { dayFromYMD, isoFromDay, parseAnyDate, todayIST, ymdFromDay } from '../util/dates.js';

export const UA = 'MF-Compass/2.0 (personal local app)';

export async function fetchText(url, timeoutMs = 30000) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} from ${new URL(url).host}`), { status: r.status });
  return r.text();
}

/* ------------------------------------------------------------------ storage */

const seriesCache = new Map();

export function putMacro(rows) {
  if (!rows.length) return 0;
  tx(() => {
    const ins = stmt('INSERT OR REPLACE INTO macro(key, d, v) VALUES(?,?,?)');
    for (const [k, d, v] of rows) if (Number.isFinite(v) && d != null) ins.run(k, d, v);
  });
  for (const [k] of rows) seriesCache.delete(k);
  return rows.length;
}

/** Whole series for a key, ascending: {d: number[], v: number[]}. */
export function series(key) {
  let s = seriesCache.get(key);
  if (!s) {
    const rows = stmt('SELECT d, v FROM macro WHERE key=? ORDER BY d').all(key);
    s = { d: rows.map((r) => r.d), v: rows.map((r) => r.v) };
    seriesCache.set(key, s);
  }
  return s;
}

/** Last value on or before `day` (point-in-time), optionally no older than maxAgeDays. */
export function valueAt(key, day = Infinity, maxAgeDays = Infinity) {
  const s = series(key);
  let lo = 0;
  let hi = s.d.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s.d[mid] <= day) {
      idx = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (idx < 0) return null;
  if (day !== Infinity && day - s.d[idx] > maxAgeDays) return null;
  return { d: s.d[idx], v: s.v[idx] };
}

/** Month-end points strictly before `day` (one per calendar month: the last one seen). */
function monthlyBefore(key, day) {
  const s = series(key);
  const byMonth = new Map();
  for (let i = 0; i < s.d.length && s.d[i] < day; i++) {
    const { y, m } = ymdFromDay(s.d[i]);
    byMonth.set(y * 12 + m, s.v[i]);
  }
  return [...byMonth.values()];
}

/* ------------------------------------------------------------- NSE indices */

// NSE renamed its indices over the years; every alias seen maps onto one consistent series.
const NSE_ALIASES = {
  n50: ['nifty 50', 'cnx nifty', 's&p cnx nifty'],
  next50: ['nifty next 50', 'cnx nifty junior'],
  n500: ['nifty 500', 'cnx 500', 's&p cnx 500'],
  mid100: ['nifty midcap 100', 'nifty free float midcap 100', 'cnx midcap'],
  sc100: ['nifty smallcap 100', 'nifty free float smallcap 100', 'cnx smallcap'],
  mid150: ['nifty midcap 150'],
  sc250: ['nifty smallcap 250'],
};
const ALIAS = new Map(Object.entries(NSE_ALIASES).flatMap(([k, list]) => list.map((a) => [a, k])));

export function nseUrl(day) {
  const { y, m, d } = ymdFromDay(day);
  return `https://nsearchives.nseindia.com/content/indices/ind_close_all_${String(d).padStart(2, '0')}${String(m + 1).padStart(2, '0')}${y}.csv`;
}

/** Parse NSE's daily "ind_close_all" CSV into rows for the macro table. */
export function parseNseIndexCsv(text) {
  const lines = String(text).trim().split(/\r?\n/);
  const head = (lines[0] || '').split(',').map((h) => h.trim().toLowerCase());
  const col = (name) => head.findIndex((h) => h.startsWith(name));
  const iDate = col('index date');
  const iClose = col('closing');
  const iPE = head.indexOf('p/e');
  const iPB = head.indexOf('p/b');
  const iDY = col('div yield');
  if (iDate < 0 || iClose < 0 || iPE < 0) throw new Error('Unexpected NSE index file format');
  const num = (x) => {
    const v = parseFloat(String(x ?? '').trim());
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const rows = [];
  const seen = new Set();
  let day = null;
  for (const line of lines.slice(1)) {
    const c = line.split(',');
    const key = ALIAS.get(String(c[0] || '').trim().toLowerCase());
    if (!key || seen.has(key)) continue;
    const d = parseAnyDate(String(c[iDate] || '').trim());
    if (d == null) continue;
    day = d;
    seen.add(key);
    for (const [k, i] of [
      ['px', iClose],
      ['pe', iPE],
      ['pb', iPB],
      ['dy', iDY],
    ]) {
      const v = i >= 0 ? num(c[i]) : null;
      if (v != null) rows.push([`${k}.${key}`, d, v]);
    }
  }
  return { day, rows };
}

/* ------------------------------------------------------------------ feeds */

const FRED = (id, cosd) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${cosd}`;

function parseFredCsv(text) {
  const out = [];
  for (const line of String(text).trim().split(/\r?\n/).slice(1)) {
    const [date, val] = line.split(',');
    const d = parseAnyDate(date);
    const v = parseFloat(val);
    if (d != null && Number.isFinite(v)) out.push([d, v]);
  }
  return out;
}

async function fredInto(id, key, startIso) {
  const last = series(key).d.at(-1);
  const cosd = last ? isoFromDay(last - 45) : startIso;
  const rows = parseFredCsv(await fetchText(FRED(id, cosd))).map(([d, v]) => [key, d, v]);
  putMacro(rows);
  return rows.length;
}

const FEEDS = {
  nse: {
    label: 'NSE valuations',
    ttlH: 2,
    maxAgeDays: 6,
    key: 'pe.n50',
    async run() {
      const navDay = kv.get('nav_day', todayIST());
      if (valueAt('px.n50', navDay, 0)) return 'up to date';
      // Try the NAV day's file, then the previous weekday (holidays / late publication)
      for (let d = navDay, tries = 0; tries < 2; d--) {
        const wd = (d + 4) % 7; // 0 = Sunday
        if (wd === 0 || wd === 6) continue;
        tries++;
        if (valueAt('px.n50', d, 0)) return 'up to date';
        try {
          const { day, rows } = parseNseIndexCsv(await fetchText(nseUrl(d)));
          putMacro(rows);
          return `${rows.length} values for ${isoFromDay(day)}`;
        } catch (e) {
          if (e.status !== 404) throw e;
        }
      }
      return 'not published yet';
    },
  },
  rf10: { label: '10Y G-Sec yield', ttlH: 12, maxAgeDays: 75, key: 'rf10', run: () => fredInto('INDIRLTLT01STM', 'rf10', '2011-01-01').then((n) => `${n} rows`) },
  brent: { label: 'Brent crude', ttlH: 12, maxAgeDays: 21, key: 'brent', run: () => fredInto('DCOILBRENTEU', 'brent', '2012-01-01').then((n) => `${n} rows`) },
  fx: {
    label: 'USD/INR',
    ttlH: 2,
    maxAgeDays: 6,
    key: 'usdinr',
    async run() {
      const j = JSON.parse(await fetchText('https://api.frankfurter.app/latest?from=USD&to=INR'));
      const d = parseAnyDate(j.date);
      const v = Number(j.rates?.INR);
      if (d == null || !Number.isFinite(v)) throw new Error('Unexpected FX response');
      putMacro([['usdinr', d, v]]);
      return `${v} on ${j.date}`;
    },
  },
  repo: {
    label: 'RBI repo rate',
    ttlH: 12,
    maxAgeDays: 60,
    key: 'repo',
    async run() {
      const html = await fetchText('https://www.rbi.org.in/');
      const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
      const m = text.match(/Policy Repo Rate\s*:?\s*([\d.]+)\s*%/i);
      if (!m) throw new Error('Repo rate not found on the RBI page');
      const v = parseFloat(m[1]);
      if (!(v > 0 && v < 20)) throw new Error('Implausible repo rate');
      putMacro([['repo', todayIST(), v]]);
      return `${v}%`;
    },
  },
  cpi: {
    label: 'CPI inflation (annual)',
    ttlH: 168,
    maxAgeDays: 550,
    key: 'cpi',
    async run() {
      const j = JSON.parse(await fetchText('https://api.worldbank.org/v2/country/IND/indicator/FP.CPI.TOTL.ZG?format=json&per_page=20'));
      const rows = (j?.[1] || []).filter((x) => x.value != null).map((x) => ['cpi', dayFromYMD(Number(x.date), 11, 31), Number(x.value)]);
      putMacro(rows);
      return `${rows.length} years`;
    },
  },
};

const feedState = (f) => stmt('SELECT * FROM feeds WHERE feed=?').get(f) || null;

let refreshing = null;
/** Refresh every feed whose TTL has expired (sequential, gentle). force=true ignores TTLs (still >= 2 min apart per feed). */
export function refreshFeeds({ force = false } = {}) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const minH = Math.max(2, getSettings().macro.minRefreshHours);
    const out = {};
    for (const [name, f] of Object.entries(FEEDS)) {
      const st = feedState(name);
      const ttlMs = Math.max(minH, f.ttlH) * 3600000;
      if (st?.checked_at && Date.now() - st.checked_at < (force ? 120000 : ttlMs)) {
        out[name] = 'cached';
        continue;
      }
      try {
        const info = await f.run();
        stmt('INSERT OR REPLACE INTO feeds(feed, checked_at, ok_at, status, error, info) VALUES(?,?,?,?,?,?)').run(name, Date.now(), Date.now(), 'ok', null, String(info));
        out[name] = info;
      } catch (e) {
        stmt('INSERT OR REPLACE INTO feeds(feed, checked_at, ok_at, status, error, info) VALUES(?,?,?,?,?,?)').run(name, Date.now(), st?.ok_at ?? null, 'error', String(e.message).slice(0, 200), st?.info ?? null);
        out[name] = 'error: ' + e.message;
        log.warn(`macro feed ${name}: ${e.message}`);
      }
    }
    kv.set('macro_checked_at', Date.now());
    return out;
  })().finally(() => (refreshing = null));
  return refreshing;
}

/* ------------------------------------------------------------ valuation */

// Which index describes each category's market (for the valuation regime)
export function segmentOf(cls) {
  if (!cls) return null;
  if (cls.flags?.intl || cls.flags?.gold) return null;
  if (cls.bucket === 'small') return 'sc100';
  if (cls.bucket === 'mid') return 'mid100';
  if (cls.bucket === 'large_index') return 'n50';
  if (cls.assetClass === 'hybrid' || cls.bucket === 'hybrid') return 'n50';
  return 'n500';
}

/**
 * Point-in-time valuation regime for a segment at `day`: how far today's P/E and P/B sit from
 * their own history before `day` (log deviation from the expanding median; needs 36+ months).
 */
export function valuationAt(seg, day = Infinity) {
  if (!seg) return null;
  const now = day === Infinity ? todayIST() + 1 : day + 1;
  const parts = [];
  const info = { seg };
  for (const metric of ['pe', 'pb']) {
    const cur = valueAt(`${metric}.${seg}`, now - 1, 45);
    const hist = monthlyBefore(`${metric}.${seg}`, now - 20);
    if (!cur || hist.length < 36) continue;
    const sorted = [...hist].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const pct = (sorted.filter((x) => x < cur.v).length / sorted.length) * 100;
    parts.push(Math.log(cur.v / med));
    info[metric] = { v: cur.v, med, pct: Math.round(pct), n: hist.length };
  }
  if (!parts.length) return null;
  info.dev = parts.reduce((a, b) => a + b, 0) / parts.length; // >0 = pricier than usual
  return info;
}

/** Annualised USD/INR depreciation over the 10 years before `day` (INR drift for overseas funds). */
export function inrDriftAt(day = Infinity) {
  const now = valueAt('usdinr', day);
  const then = now ? valueAt('usdinr', now.d - 3652, 60) : null;
  if (!now || !then) return null;
  return (Math.pow(now.v / then.v, 365.25 / (now.d - then.d)) - 1) * 100;
}

/* ------------------------------------------------------------- snapshot */

/** Compact, UI-ready macro snapshot with stale flags. */
export function macroSnapshot() {
  const today = todayIST();
  const out = { feeds: [], at: kv.get('macro_checked_at', null) };
  const latest = (key, maxAge) => {
    const v = valueAt(key);
    if (!v) return null;
    return { v: v.v, d: v.d, stale: today - v.d > maxAge };
  };
  for (const [name, f] of Object.entries(FEEDS)) {
    const st = feedState(name);
    const lv = valueAt(f.key);
    const stale = !lv || today - lv.d > f.maxAgeDays;
    out.feeds.push({ feed: name, label: f.label, status: st?.status || 'never', error: st?.error || null, checkedAt: st?.checked_at || null, okAt: st?.ok_at || null, lastDay: lv?.d ?? null, stale });
  }
  out.rf10 = latest('rf10', 75);
  out.repo = latest('repo', 60);
  out.usdinr = latest('usdinr', 6);
  out.brent = latest('brent', 21);
  out.cpi = latest('cpi', 550);
  out.pe = {};
  for (const seg of ['n50', 'n500', 'mid150', 'sc250', 'mid100', 'sc100']) {
    const pe = latest(`pe.${seg}`, 6);
    const v = valuationAt(seg);
    if (pe) out.pe[seg] = { ...pe, pct: v?.pe?.pct ?? null, dev: v?.dev ?? null };
  }
  const usd1y = out.usdinr ? valueAt('usdinr', out.usdinr.d - 365, 30) : null;
  if (usd1y) out.usdinr.chg1y = (out.usdinr.v / usd1y.v - 1) * 100;
  const br1y = out.brent ? valueAt('brent', out.brent.d - 365, 30) : null;
  if (br1y) out.brent.chg1y = (out.brent.v / br1y.v - 1) * 100;
  out.inrDrift = inrDriftAt();
  return out;
}

export { FEEDS };
