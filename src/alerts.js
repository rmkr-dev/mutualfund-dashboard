// Smart alerts. Generated after NAV refreshes and AI runs, stored once (de-duplicated by key),
// dismissible and snoozable. Only *transitions* fire (newly in the dip zone, a stance change
// between AI runs, a projection jump, newly diverging...), so the bell stays high-signal.
// Live system alerts (stale data, sign-in, offline feeds) are computed on every read.
import { getSettings } from './config.js';
import { macroSnapshot } from './data/macro.js';
import { kv, stmt, tx } from './db.js';
import { getAi, getRow, getRows, getTracks } from './engine/market.js';
import { healthReport } from './portfolio/health.js';
import { harvestPlan } from './portfolio/planner.js';
import { currentBook, getPortfolio } from './portfolio/portfolio.js';
import { isoFromDay, todayIST, ymdFromDay } from './util/dates.js';

function hash(s) {
  let h = 0;
  for (const ch of String(s)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}

function insertAlert(a) {
  const res = stmt('INSERT OR IGNORE INTO alerts(akey, kind, level, code, title, detail, tags, created_at) VALUES(?,?,?,?,?,?,?,?)').run(a.key, a.kind, a.level, a.code ?? null, a.title, a.detail ?? '', JSON.stringify(a.tags || []), Date.now());
  return Number(res.changes || 0);
}

/** Add one alert from elsewhere in the app (de-duplicated by key). */
export function pushAlert(a) {
  return insertAlert(a);
}

/** Scan for new alerts. Compares with the previous scan so only changes fire. Returns # new. */
export function scanAlerts() {
  const s = getSettings();
  const today = todayIST();
  const { y, m } = ymdFromDay(today);
  const ym = y * 12 + m;
  const week = Math.floor((today + 4) / 7);
  const prev = kv.get('alert_state', null);
  const first = !prev;
  const state = {};
  const out = [];
  const book = currentBook();
  const pf = getPortfolio();
  const held = new Set(pf.holdings.map((h) => h.code).filter(Boolean));
  const watch = new Set(stmt('SELECT code FROM watchlist').all().map((r) => r.code));
  const sbx = book !== 'real' ? ['sandbox'] : [];
  for (const code of new Set([...held, ...watch])) {
    const r = getRow(code);
    if (!r) continue;
    const tr = getTracks(code);
    const ai = getAi(code);
    const p = prev?.[code] || {};
    const cur = { dip: r.dip52 != null && r.dip52 >= s.alerts.dipFromHighPct, stance: ai?.stance ?? null, conf: ai?.conf ?? null, run: ai?.run ?? null, ai5: tr?.a?.[5]?.[1] ?? null, m5: tr?.m?.[5]?.[1] ?? null, div5: tr?.div?.[5]?.tag ?? null, d5: tr?.div?.[5]?.d ?? null };
    state[code] = cur;
    const tags0 = [held.has(code) ? 'held' : 'watch', ...(held.has(code) ? sbx : [])];
    if (cur.dip && (first || !p.dip)) out.push({ key: `dip:${code}:${week}`, kind: 'dip', level: 'info', code, title: `${r.n} −${r.dip52.toFixed(1)}% from 52W high`, tags: ['dip zone', ...tags0] });
    if (!first && cur.run && p.run && cur.run !== p.run) {
      if (cur.stance && p.stance && cur.stance !== p.stance)
        out.push({ key: `stance:${code}:${cur.run}`, kind: 'stance', level: ['avoid', 'watch'].includes(cur.stance) ? 'warn' : 'info', code, title: r.n, detail: (ai?.why || '').slice(0, 140), tags: [`${p.stance} → ${cur.stance}`, ...tags0] });
      if (cur.ai5 != null && p.ai5 != null && Math.abs(cur.ai5 - p.ai5) >= s.alerts.projJumpPts)
        out.push({ key: `jump:${code}:${cur.run}`, kind: 'jump', level: 'info', code, title: `${r.n}: AI 5Y ${p.ai5.toFixed(1)}% → ${cur.ai5.toFixed(1)}%`, tags: [`AI ${cur.ai5 > p.ai5 ? '↑' : '↓'}${Math.abs(cur.ai5 - p.ai5).toFixed(1)}`, ...tags0] });
      if (cur.conf && p.conf && cur.conf !== p.conf) out.push({ key: `conf:${code}:${cur.run}`, kind: 'conf', level: 'info', code, title: `${r.n}: confidence ${p.conf} → ${cur.conf}`, tags: ['conviction', ...tags0] });
    }
    if (cur.div5 === 'diverges' && (first || p.div5 !== 'diverges'))
      out.push({ key: `div:${code}:${cur.run ?? 0}`, kind: 'diverge', level: 'info', code, title: `${r.n}: Math ${cur.m5?.toFixed(1)}% vs AI ${cur.ai5?.toFixed(1)}%`, tags: ['diverges', cur.d5 < 0 ? 'AI cautious' : 'AI bullish', ...tags0] });
    if (held.has(code) && ai && Date.now() - ai.at > 0.8 * s.ai.maxAgeDaysForDisplay * 86400000)
      out.push({ key: `stale:${code}:${ai.run}`, kind: 'stale', level: 'info', code, title: `${r.n}: AI view ${Math.round((Date.now() - ai.at) / 86400000)}d old`, tags: ['stale', ...tags0] });
  }
  // Guardrails for the current book: breaches and near-misses
  if (pf.holdings.length) {
    const h = healthReport(pf, s);
    for (const i of h.items.filter((x) => x.level !== 'info')) {
      const t = `${i.title} ${i.detail}`;
      const tag = i.tags?.[0] || (/lagged/i.test(t) ? 'lagging' : /floor/i.test(t) ? 'below floor' : /match/i.test(t) ? 'unmatched' : /bad year|capital/i.test(t) ? 'capital risk' : 'cap breach');
      out.push({ key: `health:${book}:${hash(i.title)}:${ym}`, kind: 'health', level: i.level, code: i.code ?? null, title: i.title, detail: i.detail, tags: [tag, ...sbx] });
    }
    const cap = s.guardrails.maxSingleFundPct;
    for (const x of pf.holdings)
      if (x.weight <= cap && x.weight >= cap - s.alerts.guardrailNearPts) out.push({ key: `near:${book}:${x.code}:${ym}`, kind: 'guardrail', level: 'info', code: x.code, title: `${x.name} ${x.weight.toFixed(0)}% · cap ${cap}%`, tags: ['cap warning', ...sbx] });
    if (m === 1 || m === 2) {
      const hp = harvestPlan();
      if (hp.remaining > 1000 && hp.harvestableTotal > 1000)
        out.push({ key: `tax:${book}:${y}:${m}`, kind: 'tax', level: 'warn', title: `${hp.fy.daysLeft}d left to book tax-free LTCG`, detail: `≈ ₹${Math.round(Math.min(hp.remaining, hp.harvestableTotal)).toLocaleString('en-IN')} unused`, tags: ['tax window', ...sbx] });
    }
  }
  // Weekly market digest across all ranked funds
  const lastDigest = kv.get('digest_state', null);
  if (!lastDigest || lastDigest.week !== week) {
    const snap = {};
    let stance = 0;
    let div = 0;
    let dips = 0;
    for (const r of getRows()) {
      if (!r.el) continue;
      const ai = getAi(r.c);
      const tr = getTracks(r.c);
      snap[r.c] = [ai?.stance ?? null, tr?.div?.[5]?.tag ?? null];
      const was = lastDigest?.funds?.[r.c];
      if (was && was[0] && ai?.stance && was[0] !== ai.stance) stance++;
      if (tr?.div?.[5]?.tag === 'diverges' && (!was || was[1] !== 'diverges')) div++;
      if (r.dip52 != null && r.dip52 >= s.alerts.dipFromHighPct) dips++;
    }
    if (lastDigest && (stance || div)) out.push({ key: `digest:${week}`, kind: 'digest', level: 'info', title: 'Weekly market digest', detail: '', tags: [`${stance} stance changes`, `${div} newly diverging`, `${dips} in dip zone`] });
    kv.set('digest_state', { week, funds: snap });
  }
  let n = 0;
  tx(() => {
    for (const a of out) n += insertAlert(a);
    stmt('DELETE FROM alerts WHERE dismissed_at IS NOT NULL AND dismissed_at < ?').run(Date.now() - 90 * 86400000);
  });
  kv.set('alert_state', state);
  kv.set('alerts_scanned_at', Date.now());
  return n;
}

/** Live alerts that reflect current system state (not stored, not dismissible). */
function systemAlerts(claude) {
  const out = [];
  const today = todayIST();
  const navDay = kv.get('nav_day', null);
  if (navDay && today - navDay > 4) out.push({ kind: 'system', level: 'warn', title: 'NAV data is stale', detail: `Latest NAV ${isoFromDay(navDay)}`, tags: ['stale'] });
  if (claude && claude.installed && !claude.loggedIn) out.push({ kind: 'system', level: 'warn', title: 'Claude not signed in', detail: 'Ask Claude in chat to sign in Claude Code', tags: ['AI off'] });
  try {
    const m = macroSnapshot();
    const bad = m.feeds.filter((f) => f.stale);
    if (bad.length) out.push({ kind: 'system', level: 'info', title: `${bad.length} macro feed${bad.length > 1 ? 's' : ''} stale`, detail: bad.map((f) => f.label).join(', '), tags: ['stale', 'macro'] });
  } catch {
    /* ignore */
  }
  const mv = kv.get('ai_market_view', null);
  if (!mv) out.push({ kind: 'system', level: 'info', title: 'No AI market view yet', detail: 'Refresh AI on Market', tags: ['AI'] });
  else if (Date.now() - mv.at > 14 * 86400000) out.push({ kind: 'system', level: 'info', title: `AI market view ${Math.round((Date.now() - mv.at) / 86400000)}d old`, detail: 'Refresh AI on Market', tags: ['stale', 'AI'] });
  const lastUp = stmt('SELECT MAX(uploaded_at) t FROM uploads').get()?.t;
  if (lastUp && Date.now() - lastUp > 45 * 86400000) out.push({ kind: 'system', level: 'info', title: 'Portfolio upload is 45+ days old', detail: 'Upload a fresh Console export', tags: ['stale'] });
  return out;
}

export function listAlerts(claude) {
  const now = Date.now();
  const rows = stmt('SELECT * FROM alerts WHERE dismissed_at IS NULL AND (snooze_until IS NULL OR snooze_until < ?) ORDER BY created_at DESC LIMIT 120').all(now);
  const items = rows.map((r) => ({ id: r.id, kind: r.kind, level: r.level, code: r.code, title: r.title, detail: r.detail, tags: JSON.parse(r.tags || '[]'), at: r.created_at, unread: !r.read_at }));
  const sys = systemAlerts(claude);
  const order = { alert: 0, warn: 1, info: 2 };
  return { items: [...sys, ...items.sort((a, b) => order[a.level] - order[b.level] || b.at - a.at)], unread: items.filter((i) => i.unread).length + sys.filter((x) => x.level !== 'info').length };
}

export function dismissAlert(id) {
  stmt('UPDATE alerts SET dismissed_at=? WHERE id=?').run(Date.now(), Number(id));
}
export function snoozeAlert(id, days = 7) {
  stmt('UPDATE alerts SET snooze_until=?, read_at=COALESCE(read_at, ?) WHERE id=?').run(Date.now() + Number(days) * 86400000, Date.now(), Number(id));
}
export function dismissAll() {
  stmt('UPDATE alerts SET dismissed_at=? WHERE dismissed_at IS NULL').run(Date.now());
}
export function markAllRead() {
  stmt('UPDATE alerts SET read_at=? WHERE read_at IS NULL').run(Date.now());
}

/** Back-compat for older callers. */
export function buildAlerts(claude) {
  return listAlerts(claude).items;
}
