// Shared helpers: API client, formatting, engines (Math | AI | Blend), micro-tags, compare
// selection, toasts, modal, tooltip, fund search.

export const state = { status: null, settings: null, market: null, horizon: null };

export async function api(path, opts = {}) {
  const o = { ...opts, headers: { ...(opts.headers || {}) } };
  const method = (o.method || 'GET').toUpperCase();
  if (o.body !== undefined && !(o.body instanceof Blob) && !(o.body instanceof ArrayBuffer) && typeof o.body !== 'string') {
    o.body = JSON.stringify(o.body);
    o.headers['Content-Type'] = 'application/json';
  }
  if (method !== 'GET') o.headers['x-mf'] = '1';
  let r;
  try {
    r = await fetch('/api' + path, o);
  } catch {
    throw new Error('App offline');
  }
  let j = null;
  try {
    j = await r.json();
  } catch {
    /* empty */
  }
  if (!r.ok) throw new Error(j?.error || `Request failed (${r.status})`);
  return j;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const fmt = {
  inr(x, d = 0) {
    if (x == null || !Number.isFinite(x)) return '–';
    return (x < 0 ? '−₹' : '₹') + Math.abs(x).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
  },
  inrShort(x) {
    if (x == null || !Number.isFinite(x)) return '–';
    const a = Math.abs(x);
    const s = x < 0 ? '−₹' : '₹';
    if (a >= 1e7) return s + (a / 1e7).toFixed(a >= 1e8 ? 1 : 2) + ' Cr';
    if (a >= 1e5) return s + (a / 1e5).toFixed(a >= 1e6 ? 1 : 2) + ' L';
    if (a >= 1e3) return s + (a / 1e3).toFixed(1) + 'K';
    return s + a.toFixed(0);
  },
  pct(x, d = 1) {
    if (x == null || !Number.isFinite(x)) return '–';
    return (x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%';
  },
  spct(x, d = 1) {
    if (x == null || !Number.isFinite(x)) return '–';
    return (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%';
  },
  sn(x, d = 1) {
    if (x == null || !Number.isFinite(x)) return '–';
    return (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
  },
  num(x, d = 2) {
    if (x == null || !Number.isFinite(x)) return '–';
    return x.toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
  },
  day(day) {
    if (day == null) return '–';
    return new Date(day * 86400000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  },
  mon(day) {
    if (day == null) return '–';
    return new Date(day * 86400000).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  },
  iso(iso) {
    if (!iso) return '–';
    return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  },
  ago(ms) {
    if (!ms) return 'never';
    const s = (Date.now() - ms) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  },
  dur(ms) {
    if (!ms) return '–';
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  },
};

export const cls = (x) => (x == null ? '' : x >= 0 ? 'up' : 'down');

export const BUCKETS = {
  large_index: 'Large cap & index',
  flexi_multi: 'Flexi / multi / value',
  mid: 'Mid cap',
  small: 'Small cap',
  hybrid: 'Hybrid',
  thematic_intl: 'Thematic & international',
  gold_silver: 'Gold & silver',
};

export const coinUrl = (isin) => `https://coin.zerodha.com/mf/fund/${encodeURIComponent(isin || '')}`;

/* -------------------------------------------------------------- engines */

export const ENGINES = {
  blend: { label: 'Blend', color: 'var(--blend)', cls: 'blend' },
  math: { label: 'Math', color: 'var(--math)', cls: 'math' },
  ai: { label: 'AI', color: 'var(--ai)', cls: 'ai' },
};

export function getEngine() {
  try {
    const e = localStorage.getItem('mf-engine');
    if (e && ENGINES[e]) return e;
  } catch {
    /* private mode */
  }
  return state.settings?.engines?.defaultEngine || 'blend';
}
export function setEngine(e) {
  try {
    localStorage.setItem('mf-engine', e);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event('engine-changed'));
}

/** Projection for a market row under an engine: {src, 1:[p10,p50,p90,beat], 2, 5, conf}. Blend falls back to Math. */
export function track(row, engine = getEngine()) {
  const t = row?.t;
  if (!t) return null;
  if (engine === 'math') return t.m ? { ...t.m, src: 'math' } : null;
  if (engine === 'ai') return t.a ? { ...t.a, src: 'ai' } : null;
  if (t.b) return { ...t.b, src: 'blend' };
  if (t.m) return { ...t.m, src: 'math' };
  return t.a ? { ...t.a, src: 'ai' } : null;
}
export const finalProj = (row) => track(row);

export function engineSeg(cur = getEngine()) {
  return `<div class="seg engine" role="group" aria-label="Forecast engine">${Object.entries(ENGINES)
    .map(([k, e]) => `<button data-e="${k}" class="${k === cur ? 'on' : ''}" title="${k === 'blend' ? 'Math + AI consensus' : k === 'math' ? 'Statistical engine (0 tokens)' : 'Claude, blind'}">${e.label}</button>`)
    .join('')}</div>`;
}
export function bindEngineSeg(root) {
  root.querySelectorAll('.seg.engine [data-e]').forEach((b) =>
    b.addEventListener('click', () => {
      root.querySelectorAll('.seg.engine [data-e]').forEach((x) => x.classList.toggle('on', x === b));
      setEngine(b.dataset.e);
    }),
  );
}

/* ------------------------------------------------------------- micro-tags */

export const tag = (text, tone = '', title = '') => `<span class="tag ${tone}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;

export function stanceTag(st) {
  if (!st) return '';
  const tone = { accumulate: 'good', hold: '', watch: 'warn', avoid: 'bad' }[st] ?? '';
  return tag(st, tone, 'Claude stance');
}

/** Divergence tags for a market row at horizon h. */
export function divTags(row, h) {
  const d = row?.t?.div?.[h];
  if (!d) return row?.t?.m && !row?.t?.a ? tag('math only', 'muted', 'No fresh AI forecast') : '';
  if (d.tag === 'aligned') return tag('aligned', 'blend', `AI − Math ${fmt.sn(d.d)} pts`);
  if (d.tag === 'diverges') return tag('diverges', 'warn', `AI − Math ${fmt.sn(d.d)} pts`) + ' ' + tag(d.d < 0 ? 'AI cautious' : 'AI bullish', 'ai');
  return '';
}

export function badges(row, { held } = {}) {
  const b = [];
  if (held) b.push(tag('held', 'blend'));
  if (row.ai?.stance) b.push(stanceTag(row.ai.stance));
  if (row.fl?.rs) b.push(tag('★ rising star', 'warn', 'Under 3 years old, top quarter of its category last year'));
  if (row.fl?.hv) b.push(tag('high volatility', 'bad', `Volatility ${fmt.pct(row.vol)}`));
  else if (row.fl?.dd) b.push(tag('deep drawdown', 'bad', `5Y max fall ${fmt.pct(row.mdd)}`));
  if (row.fl?.elss) b.push(tag('ELSS lock', 'muted', '3-year lock-in per purchase'));
  if (row.tax && row.tax !== 'equity') b.push(tag('non-equity tax', 'muted', 'No ₹1.25L LTCG exemption'));
  if (row.dip52 != null && state.settings && row.dip52 >= state.settings.alerts.dipFromHighPct) b.push(tag('dip zone', 'warn', `${fmt.pct(row.dip52)} below 52W high`));
  return b.join(' ');
}

/* ------------------------------------------------------------- compare */

export function getCompare() {
  try {
    const v = JSON.parse(localStorage.getItem('mf-compare') || '[]');
    return Array.isArray(v) ? v.map(Number).filter(Boolean).slice(0, 4) : [];
  } catch {
    return [];
  }
}
export function setCompare(list) {
  try {
    localStorage.setItem('mf-compare', JSON.stringify(list.slice(0, 4)));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event('compare-changed'));
}
export function toggleCompare(code, name) {
  code = Number(code);
  const list = getCompare();
  const i = list.indexOf(code);
  if (i >= 0) list.splice(i, 1);
  else if (list.length >= 4) {
    toast('Compare holds 4 funds max');
    return false;
  } else list.push(code);
  if (name) {
    try {
      const names = JSON.parse(localStorage.getItem('mf-compare-names') || '{}');
      names[code] = name;
      localStorage.setItem('mf-compare-names', JSON.stringify(names));
    } catch {
      /* ignore */
    }
  }
  setCompare(list);
  return list.includes(code);
}
export function compareName(code) {
  try {
    return JSON.parse(localStorage.getItem('mf-compare-names') || '{}')[code] || state.market?.rows?.find((r) => r.c === code)?.n || String(code);
  } catch {
    return String(code);
  }
}

/* ------------------------------------------------------------- ui bits */

export function toast(msg, kind = 'info', ms = 4500) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'err' ? ' err' : '');
  el.textContent = msg;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export function modal(html, onMount) {
  const m = document.getElementById('modal');
  m.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  const close = () => {
    m.hidden = true;
    m.innerHTML = '';
  };
  m.onclick = (e) => {
    if (e.target === m || e.target.closest('[data-close]')) close();
  };
  onMount?.(m.querySelector('.box'), close);
  return close;
}

const tt = () => document.getElementById('tooltip');
export function showTip(html, x, y) {
  const t = tt();
  t.innerHTML = html;
  t.hidden = false;
  const r = t.getBoundingClientRect();
  let left = x + 14;
  let top = y + 14;
  if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > window.innerHeight - 8) top = y - r.height - 14;
  t.style.left = Math.max(8, left) + 'px';
  t.style.top = Math.max(8, top) + 'px';
}
export function hideTip() {
  tt().hidden = true;
}

export function openFund(code) {
  window.dispatchEvent(new CustomEvent('open-fund', { detail: Number(code) }));
}

export function stanceText(s) {
  return { accumulate: 'Accumulate', hold: 'Hold', watch: 'Watch', avoid: 'Avoid' }[s] || s || '–';
}

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

/** Fund search box: calls onPick({c, n}) when a result is chosen. */
export function searchBox(input, onPick) {
  const list = document.createElement('div');
  list.className = 'popover';
  list.style.cssText = 'position:absolute;top:calc(100% + 4px);left:0;right:auto;width:380px;max-height:320px;z-index:60';
  list.hidden = true;
  input.parentElement.style.position = 'relative';
  input.parentElement.appendChild(list);
  const run = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) {
      list.hidden = true;
      return;
    }
    const res = await api('/search?q=' + encodeURIComponent(q)).catch(() => []);
    list.innerHTML = res.length
      ? res.map((r) => `<div class="alert-item" data-c="${r.c}" style="cursor:pointer"><div><div class="t">${esc(r.n)}</div><div class="d">${esc(r.cat)}${r.el ? '' : ' · young'}</div></div></div>`).join('')
      : '<div class="empty" style="padding:14px">No match</div>';
    list.hidden = false;
  }, 220);
  input.addEventListener('input', run);
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 200));
  list.addEventListener('mousedown', (e) => {
    const it = e.target.closest('[data-c]');
    if (!it) return;
    onPick({ c: Number(it.dataset.c), n: it.querySelector('.t').textContent });
    input.value = '';
    list.hidden = true;
  });
}
