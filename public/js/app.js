// App shell: routing, status polling, progress strip, alerts, compare tray, theme, fund drawer.
import { renderCompare } from './compare.js';
import { api, compareName, esc, fmt, getCompare, openFund, setCompare, state, tag, toast } from './core.js';
import { closeDrawer, openFundDrawer } from './fund.js';
import { renderMarket } from './market.js';
import { renderPortfolio } from './portfolio.js';
import { renderSettings } from './settings.js';
import { renderSimulate } from './simulate.js';

const routes = { market: renderMarket, compare: renderCompare, simulate: renderSimulate, portfolio: renderPortfolio, settings: renderSettings };

function route() {
  const name = location.hash.replace(/^#\/?/, '').split('?')[0] || 'market';
  const r = routes[name] ? name : 'market';
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.route === r));
  const view = document.getElementById('view');
  routes[r](view).catch((e) => {
    view.innerHTML = `<div class="card empty">Could not load: ${esc(e.message)}</div>`;
  });
  drawTray();
}
window.addEventListener('hashchange', route);
window.addEventListener('data-changed', () => route());

function setPill(id, dot, text, title) {
  const el = document.getElementById(id);
  el.innerHTML = `<span class="dot ${dot}"></span><span class="lbl">${esc(text)}</span>`;
  if (title) el.title = title;
}

function renderStatus(s) {
  const fresh = s.navDay != null && s.today - s.navDay <= 4;
  if (s.sync.running) setPill('dataPill', 'busy', 'Syncing…', s.sync.message);
  else setPill('dataPill', fresh ? 'ok' : 'warn', s.navDay ? `NAV ${fmt.day(s.navDay)}` : 'No data yet', s.sync.error ? `Last sync error: ${s.sync.error}` : `Synced ${fmt.ago(s.sync.last?.at)}`);
  const c = s.claude || {};
  if (s.ai.job) setPill('aiPill', 'busy', 'Claude working…', s.ai.job.message);
  else if (!c.installed) setPill('aiPill', 'bad', 'No Claude Code', 'Claude Code CLI not found');
  else if (!c.loggedIn) setPill('aiPill', 'warn', 'Claude sign-in', 'Ask Claude in chat to sign in Claude Code');
  else setPill('aiPill', 'ok', 'Claude', `Signed in (${c.method || 'Claude account'})`);

  const bar = document.getElementById('progress');
  const job = s.ai.job;
  if (s.sync.running || job) {
    bar.hidden = false;
    const p = job || s.sync;
    document.getElementById('progressText').textContent = job ? job.message : s.sync.message || 'Working…';
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 5;
    document.getElementById('progressFill').style.width = Math.max(4, pct) + '%';
    document.getElementById('cancelAi').hidden = !job;
  } else bar.hidden = true;
}

let lastBusy = false;
let pollTimer = null;
let seenAiId;
async function poll() {
  clearTimeout(pollTimer);
  try {
    const s = await api('/status');
    state.status = s;
    renderStatus(s);
    const busy = s.sync.running || !!s.ai.job;
    const last = s.ai.last;
    if (seenAiId === undefined) seenAiId = last?.id ?? null;
    if (lastBusy && !busy) {
      if (last && last.id !== seenAiId) {
        if (last.status === 'failed') toast('Claude: ' + (last.error || 'job failed'), 'err', 12000);
        else if (last.status === 'cancelled') toast('AI job cancelled');
        else if (last.kind === 'taxrules') toast(last.info || 'Tax rules checked', 'info', 8000);
        else toast(`Claude done · ${last.funds} ${last.kind === 'portfolio' ? 'holdings' : 'funds'}${last.note ? ' · ' + last.note : ''}`, last.note ? 'err' : 'info', last.note ? 12000 : 4500);
      } else toast('Data refreshed');
      seenAiId = last?.id ?? null;
      window.dispatchEvent(new Event('data-changed'));
      refreshAlerts();
    }
    lastBusy = busy;
    pollTimer = setTimeout(poll, busy ? 2500 : 15000);
  } catch {
    setPill('dataPill', 'bad', 'App offline', 'The MF Compass server is not responding');
    pollTimer = setTimeout(poll, 5000);
  }
}
window.addEventListener('kick-poll', () => {
  lastBusy = true;
  poll();
});

/* ------------------------------------------------------------- alerts */

async function refreshAlerts() {
  try {
    const a = await api('/alerts');
    state.alerts = a;
    const b = document.getElementById('bellCount');
    b.hidden = !a.unread;
    b.textContent = String(a.unread);
    const p = document.getElementById('alertsPanel');
    if (!p.hidden) drawAlerts();
  } catch {
    /* offline */
  }
}

const levelIcon = (l) => `<span class="status-icon ${l === 'alert' ? 'alert' : l === 'warn' ? 'warn' : 'info'}">${l === 'info' ? 'i' : '!'}</span>`;
const toneOf = (t) => (/diverge|cautious|breach|lagging|below|avoid|→ avoid|→ watch/i.test(t) ? 'warn' : /bullish|aligned|accumulate/i.test(t) ? 'good' : /sandbox/.test(t) ? 'sandbox' : /stale|system|macro/i.test(t) ? 'muted' : /dip/.test(t) ? 'warn' : /AI/.test(t) ? 'ai' : '');

function drawAlerts() {
  const p = document.getElementById('alertsPanel');
  const a = state.alerts || { items: [], unread: 0 };
  p.innerHTML = `<div class="al-head"><b>Alerts</b><div class="row" style="gap:4px">${a.unread ? tag(`${a.unread} new`, 'blend') : ''}<button class="btn ghost sm" id="alRead">Mark read</button><button class="btn ghost sm" id="alClear">Clear all</button></div></div>
    ${
      a.items.length
        ? a.items
            .map(
              (x, i) => `<div class="alert-item ${x.unread ? 'unread' : ''}" data-i="${i}" style="${x.code ? 'cursor:pointer' : ''}">${levelIcon(x.level)}<div style="min-width:0"><div class="t">${esc(x.title)}</div>${x.detail ? `<div class="d">${esc(x.detail)}</div>` : ''}<div class="tags mt-s">${(x.tags || []).map((t) => tag(t, toneOf(t))).join(' ')} ${x.at ? `<span class="faint" style="font-size:11px">${fmt.ago(x.at)}</span>` : ''}</div></div>
                ${x.id ? `<div class="acts"><button data-snooze="${x.id}" title="Snooze 7 days">7d</button><button data-dismiss="${x.id}" title="Dismiss">✕</button></div>` : ''}</div>`,
            )
            .join('')
        : '<div class="empty" style="padding:24px">All quiet.</div>'
    }`;
  p.querySelector('#alRead').onclick = async (e) => {
    e.stopPropagation();
    await api('/alerts/read', { method: 'POST' });
    refreshAlerts();
  };
  p.querySelector('#alClear').onclick = async (e) => {
    e.stopPropagation();
    await api('/alerts/dismiss-all', { method: 'POST' });
    refreshAlerts();
  };
  p.onclick = async (e) => {
    const sn = e.target.closest('[data-snooze]');
    const di = e.target.closest('[data-dismiss]');
    if (sn || di) {
      e.stopPropagation();
      await api(`/alerts/${(sn || di).dataset[sn ? 'snooze' : 'dismiss']}/${sn ? 'snooze' : 'dismiss'}`, { method: 'POST', body: { days: 7 } });
      refreshAlerts();
      return;
    }
    const it = e.target.closest('.alert-item');
    if (!it) return;
    const x = a.items[Number(it.dataset.i)];
    if (x.code) openFund(x.code);
    else if (['health', 'tax', 'guardrail'].includes(x.kind)) location.hash = '#/portfolio';
    else if (x.kind === 'taxrules') location.hash = '#/settings';
    else if (x.kind === 'digest') location.hash = '#/market';
    p.hidden = true;
  };
}

document.getElementById('bellBtn').addEventListener('click', async (e) => {
  e.stopPropagation();
  const p = document.getElementById('alertsPanel');
  if (!p.hidden) {
    p.hidden = true;
    return;
  }
  drawAlerts();
  p.hidden = false;
  await refreshAlerts();
});
document.addEventListener('click', (e) => {
  const p = document.getElementById('alertsPanel');
  if (!p.hidden && !p.contains(e.target)) p.hidden = true;
});

/* ------------------------------------------------------------- compare tray */

function drawTray() {
  const tray = document.getElementById('ctray');
  const list = getCompare();
  // The tray lives where you build a comparison: the Market page
  const onMarket = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'market') === 'market';
  if (!list.length || !onMarket) {
    tray.hidden = true;
    document.body.classList.remove('has-tray');
    return;
  }
  tray.hidden = false;
  document.body.classList.add('has-tray');
  tray.innerHTML = `${list.map((c) => `<span class="cchip"><span>${esc(compareName(c))}</span><button data-x="${c}" aria-label="Remove">✕</button></span>`).join('')}
    <button class="btn primary sm" id="trayGo" ${list.length < 2 ? 'disabled title="Pick at least 2"' : ''}>Compare ${list.length}</button>
    <button class="btn ghost sm" id="trayClr" title="Clear">✕</button>`;
  tray.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => setCompare(getCompare().filter((c) => c !== Number(b.dataset.x)))));
  tray.querySelector('#trayGo').onclick = () => {
    closeDrawer();
    location.hash = '#/compare';
  };
  tray.querySelector('#trayClr').onclick = () => setCompare([]);
}
window.addEventListener('compare-changed', drawTray);

/* ------------------------------------------------------------- misc */

document.getElementById('themeBtn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('mf-theme', next);
  } catch {
    /* private mode */
  }
  route();
});
document.getElementById('syncBtn').addEventListener('click', async () => {
  try {
    const r = await api('/sync', { method: 'POST' });
    toast(r.started ? 'Downloading latest NAVs…' : r.message);
    window.dispatchEvent(new Event('kick-poll'));
  } catch (e) {
    toast(e.message, 'err');
  }
});
document.getElementById('cancelAi').addEventListener('click', async () => {
  await api('/ai/cancel', { method: 'POST' });
  toast('Cancelling…');
});

window.addEventListener('open-fund', (e) => openFundDrawer(e.detail));
document.getElementById('backdrop').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeDrawer();
    document.getElementById('modal').hidden = true;
    document.getElementById('alertsPanel').hidden = true;
  }
});

route();
poll();
refreshAlerts();
setInterval(refreshAlerts, 120000);
