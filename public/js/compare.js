// Compare 2-4 funds head to head: Math | AI | Blend, risk, returns, tags, growth overlay and a
// 3Y weekly overlap matrix (raw co-movement vs active-return correlation = shared bets).
import { heatColor, lineChart } from './charts.js';
import { api, badges, coinUrl, compareName, esc, fmt, getCompare, openFund, searchBox, setCompare, stanceTag, state, tag } from './core.js';

const ui = { h: 5, mode: 'active', range: '3Y' };
const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];

export async function renderCompare(view) {
  const fromHash = new URLSearchParams(location.hash.split('?')[1] || '').get('c');
  if (fromHash) setCompare(fromHash.split(',').map(Number).filter(Boolean));
  const codes = getCompare();
  if (!state.settings) state.settings = await api('/settings');
  view.innerHTML = `
    <div class="page-head"><div><h1>Compare</h1><div class="tags mt-s" id="cpChips"></div></div>
      <div class="row"><div><input type="search" id="cpAdd" placeholder="+ add fund" style="width:220px" ${codes.length >= 4 ? 'disabled' : ''}/></div>
      <div class="seg" id="cpH">${[1, 2, 5].map((h) => `<button data-h="${h}" class="${ui.h === h ? 'on' : ''}">${h}Y</button>`).join('')}</div></div></div>
    <div id="cpBody"></div>`;
  view.querySelector('#cpChips').innerHTML = codes.length
    ? codes.map((c, i) => `<span class="cchip" style="border-color:${COLORS[i]}"><span>${esc(compareName(c))}</span><button data-x="${c}" aria-label="Remove">✕</button></span>`).join('')
    : tag('pick 2–4 funds: ⊕ on Market, or search', 'muted');
  view.querySelectorAll('[data-x]').forEach((b) =>
    b.addEventListener('click', () => {
      setCompare(getCompare().filter((c) => c !== Number(b.dataset.x)));
      renderCompare(view);
    }),
  );
  searchBox(view.querySelector('#cpAdd'), ({ c, n }) => {
    const list = getCompare();
    if (!list.includes(c) && list.length < 4) {
      try {
        const names = JSON.parse(localStorage.getItem('mf-compare-names') || '{}');
        names[c] = n;
        localStorage.setItem('mf-compare-names', JSON.stringify(names));
      } catch {
        /* ignore */
      }
      setCompare([...list, c]);
      renderCompare(view);
    }
  });
  view.querySelectorAll('#cpH [data-h]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.h = Number(b.dataset.h);
      renderCompare(view);
    }),
  );
  const body = view.querySelector('#cpBody');
  if (codes.length < 2) {
    body.innerHTML = '<div class="card empty">Add at least 2 funds.</div>';
    return;
  }
  body.innerHTML = '<div class="card"><span class="spinner"></span></div>';
  const d = await api('/compare?codes=' + codes.join(','));
  drawBody(body, d);
}

function drawBody(body, d) {
  const h = ui.h;
  const floor = state.settings.floorPct;
  const F = d.funds;
  const v = (f, k) => f.tracks?.[k]?.[h] || null;
  // Row definitions: [label, getter(f) -> number|null, format, better: 'hi'|'lo'|null, html?]
  const rows = [
    ['Math P50', (f) => v(f, 'm')?.[1], (x) => fmt.pct(x), 'hi', 'math'],
    ['AI P50', (f) => v(f, 'a')?.[1], (x) => fmt.pct(x), 'hi', 'ai'],
    ['Blend P50', (f) => v(f, 'b')?.[1], (x) => fmt.pct(x), 'hi', 'blend'],
    ['Bear (P10)', (f) => (v(f, 'b') || v(f, 'm'))?.[0], (x) => fmt.pct(x), 'hi'],
    ['Bull (P90)', (f) => (v(f, 'b') || v(f, 'm'))?.[2], (x) => fmt.pct(x), 'hi'],
    [`≥ ${floor}% odds`, (f) => (v(f, 'b') || v(f, 'm'))?.[3], (x) => (x == null ? '–' : x + '%'), 'hi'],
    ['1Y', (f) => f.row?.r?.y1, (x) => fmt.pct(x), 'hi'],
    ['3Y', (f) => f.row?.r?.y3, (x) => fmt.pct(x), 'hi'],
    ['5Y', (f) => f.row?.r?.y5, (x) => fmt.pct(x), 'hi'],
    ['Vol', (f) => f.row?.vol, (x) => fmt.pct(x), 'lo'],
    ['Max fall', (f) => f.row?.mdd, (x) => (x == null ? '–' : '−' + fmt.pct(x, 0)), 'lo'],
    ['Sharpe', (f) => f.row?.sharpe, (x) => fmt.num(x, 2), 'hi'],
    ['Sortino', (f) => f.row?.sortino, (x) => fmt.num(x, 2), 'hi'],
    ['Beta', (f) => f.row?.beta, (x) => fmt.num(x, 2), null],
    ['52W dip', (f) => f.row?.dip52, (x) => (x == null ? '–' : '−' + fmt.pct(x)), null],
    [`Math MAE ${h}Y`, (f) => f.backtest?.[h]?.mae, (x) => fmt.num(x, 1), 'lo'],
  ];
  const cells = rows
    .map(([label, get, f, better, eng]) => {
      const vals = F.map(get);
      const finite = vals.filter((x) => x != null && Number.isFinite(x));
      const best = better && finite.length > 1 ? (better === 'hi' ? Math.max(...finite) : Math.min(...finite)) : null;
      return `<tr><td class="${eng ? '' : 'muted'}" style="${eng ? `color:var(--${eng});font-weight:650` : ''}">${label}</td>${vals.map((x) => `<td class="n"><span class="${best != null && x === best ? 'best' : ''}" style="padding:2px 6px">${f(x)}</span></td>`).join('')}</tr>`;
    })
    .join('');
  const tagsRow = `<tr><td class="muted">Tags</td>${F.map((f) => `<td><div class="tags">${f.row ? badges(f.row) : ''} ${stanceTag(f.row?.ai?.stance)} ${f.tracks?.div?.[h]?.tag === 'diverges' ? tag('diverges', 'warn') : f.tracks?.div?.[h]?.tag === 'aligned' ? tag('aligned', 'blend') : ''}</div></td>`).join('')}</tr>`;
  body.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr><th>${h}Y</th>${F.map((f, i) => `<th style="border-bottom:2px solid ${COLORS[i]};white-space:normal;min-width:170px"><a href="#" data-open="${f.code}" style="color:var(--text)">${esc(f.info.name)}</a><div class="faint" style="font-weight:500;text-transform:none;letter-spacing:0">${esc(f.info.cat || '')}</div></th>`).join('')}</tr></thead>
      <tbody>${cells}${tagsRow}<tr><td></td>${F.map((f) => `<td><a class="coin-link" href="${coinUrl(f.info.isin)}" target="_blank" rel="noopener noreferrer">Coin ↗</a></td>`).join('')}</tr></tbody>
    </table></div>
    <div class="grid g-main mt">
      <div class="card"><div class="card-head"><div><h3>Growth of ₹10,000</h3></div><div class="seg" id="cpRange">${['1Y', '3Y', '5Y'].map((k) => `<button data-r="${k}" class="${k === ui.range ? 'on' : ''}">${k}</button>`).join('')}</div></div>
        <div class="legend">${F.map((f, i) => `<span><i style="background:${COLORS[i]}"></i>${esc(short(f.info.name))}</span>`).join('')}</div><div id="cpGrowth"></div></div>
      <div class="card"><div class="card-head"><div><h3>Overlap · 3Y weekly</h3><div class="sub tags mt-s" id="cpOvTags"></div></div>
        <div class="seg" id="cpMode"><button data-m="active" class="${ui.mode === 'active' ? 'on' : ''}" title="Returns above Nifty 50: shared bets">Active</button><button data-m="raw" class="${ui.mode === 'raw' ? 'on' : ''}" title="Plain co-movement">Raw</button></div></div>
        <div id="cpHeat" style="overflow:auto"></div></div>
    </div>`;
  body.querySelectorAll('[data-open]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      openFund(a.dataset.open);
    }),
  );
  const drawGrowth = () => {
    const yrs = { '1Y': 1, '3Y': 3, '5Y': 5 }[ui.range];
    const lastDay = Math.max(...F.map((f) => f.weekly.d[f.weekly.d.length - 1]));
    const start = lastDay - yrs * 365;
    const commonStart = Math.max(start, ...F.map((f) => f.weekly.d[0]));
    const series = F.map((f, i) => {
      const idx = f.weekly.d.findIndex((x) => x >= commonStart);
      const xs = f.weekly.d.slice(idx);
      const vs = f.weekly.v.slice(idx);
      return { name: short(f.info.name, 16), x: xs, y: vs.map((x) => (x / vs[0]) * 10000), color: COLORS[i] };
    });
    lineChart(body.querySelector('#cpGrowth'), { height: 260, xType: 'day', yFmt: (x) => fmt.inrShort(x), endLabels: true, series });
  };
  drawGrowth();
  body.querySelectorAll('#cpRange [data-r]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.range = b.dataset.r;
      body.querySelectorAll('#cpRange [data-r]').forEach((x) => x.classList.toggle('on', x === b));
      drawGrowth();
    }),
  );
  const drawHeat = () => {
    const ov = d.overlap;
    if (!ov) return;
    const M = ui.mode === 'active' ? ov.active : ov.raw;
    const idx = new Map(ov.codes.map((c, i) => [c, i]));
    const name = (c) => short(F.find((f) => f.code === c)?.info.name || String(c), 18);
    body.querySelector('#cpHeat').innerHTML = `<table class="heat"><tr><th></th>${ov.codes.map((c) => `<th>${esc(name(c))}</th>`).join('')}</tr>${ov.codes
      .map((c, i) => `<tr><th style="text-align:right">${esc(name(c))}</th>${ov.codes.map((c2, j) => (i === j ? `<td style="background:var(--surface-3);color:var(--text-3)">–</td>` : `<td style="background:${heatColor(M[i][j], ui.mode === 'active' ? 'div' : 'seq')}" title="${ui.mode} corr">${M[i][j] == null ? '–' : M[i][j].toFixed(2)}</td>`)).join('')}</tr>`)
      .join('')}</table>`;
    const pt = ov.pairs.filter((p) => p.tag).map((p) => tag(`${p.tag}: ${short(F.find((f) => f.code === p.a)?.info.name, 12)} × ${short(F.find((f) => f.code === p.b)?.info.name, 12)}`, p.tag === 'high overlap' ? 'warn' : p.tag === 'diversifier' || p.tag === 'low overlap' ? 'good' : ''));
    if (ov.diversifier) pt.unshift(tag(`best diversifier: ${short(F.find((f) => f.code === ov.diversifier.code)?.info.name, 18)}`, 'good'));
    body.querySelector('#cpOvTags').innerHTML = pt.join(' ') || tag('no strong overlap', 'muted');
    void idx;
  };
  drawHeat();
  body.querySelectorAll('#cpMode [data-m]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.mode = b.dataset.m;
      body.querySelectorAll('#cpMode [data-m]').forEach((x) => x.classList.toggle('on', x === b));
      drawHeat();
    }),
  );
}

function short(n, max = 22) {
  const s = String(n || '')
    .replace(/\s+Fund$/i, '')
    .replace(/\s+Fund of Fund(s)?$/i, ' FoF');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
