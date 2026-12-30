// Market: every qualifying fund ranked by Math | AI | Blend on the chosen horizon.
import { lineChart, rangeBar, scatter, sparkline } from './charts.js';
import { api, badges, bindEngineSeg, BUCKETS, cls, coinUrl, debounce, divTags, engineSeg, ENGINES, esc, fmt, getCompare, getEngine, modal, openFund, state, tag, toast, toggleCompare, track } from './core.js';

const ui = { h: null, cat: '', q: '', rs: false, watch: false, held: false, div: false, safe: false, sort: 'proj', asc: false, view: 'table', limit: 100, solo: null, mapView: null };
const AC_GROUP = { equity: 0, hybrid: 1, index: 2, fof: 2 };
const AC_COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)'];
const AC_NAMES = ['Active equity', 'Hybrid', 'Index & FoF'];
const STANCE_RANK = { accumulate: 3, hold: 2, watch: 1, avoid: 0 };
let current = null;

export async function renderMarket(view) {
  if (!state.market) view.innerHTML = '<div class="card"><div class="skel" style="width:40%"></div><div class="skel mt" style="width:70%"></div><div class="skel mt"></div></div>';
  const data = await api('/market');
  state.market = data;
  state.settings = data.settings || state.settings || (await api('/settings'));
  if (ui.h == null) ui.h = state.settings.defaultHorizon || 5;
  current = { view, data };
  if (!data.rows.length) {
    view.innerHTML = `<div class="card empty"><h2>Getting market data ready</h2><p>First NAV download runs automatically (a few minutes).</p></div>`;
    return;
  }
  view.innerHTML = `
    <div class="page-head"><div><h1>Market</h1><div class="funnel mt-s" id="mkFunnel"></div></div></div>
    <div class="chips" id="mkMacro"></div>
    <div class="grid g4 mt" id="mkKpis"></div>
    <div class="card hero-ai mt" id="mkAi"></div>
    <div class="toolbar" id="mkTools"></div>
    <div id="mkNote" class="muted" style="margin:-4px 0 10px;font-size:12.5px"></div>
    <div id="mkList"></div>`;
  drawMacro(view, data);
  drawHead(view, data);
  drawAi(view, data);
  drawTools(view, data);
  drawList(view, data);
}

window.addEventListener('engine-changed', () => {
  if (!current || !document.body.contains(current.view.querySelector('#mkList'))) return;
  drawHead(current.view, current.data);
  drawList(current.view, current.data);
  current.view.querySelectorAll('.seg.engine [data-e]').forEach((b) => b.classList.toggle('on', b.dataset.e === getEngine()));
});
window.addEventListener('compare-changed', () => {
  const list = getCompare();
  document.querySelectorAll('[data-cmp]').forEach((b) => b.classList.toggle('on', list.includes(Number(b.dataset.cmp))));
});

const p50 = (r, h = ui.h) => track(r)?.[h]?.[1] ?? null;

/* ------------------------------------------------------------------ macro */

function drawMacro(view, data) {
  const m = data.macro || {};
  const chip = (label, val, sub, x, title) => `<span class="chip ${x?.stale ? 'stale' : ''}" title="${esc(title || '')}">${esc(label)} <b>${val}</b>${sub ? ` <span class="sub">${sub}</span>` : ''}${x?.stale ? ' ' + tag('stale', 'muted') : ''}</span>`;
  const pe = (seg, label) => {
    const p = m.pe?.[seg];
    if (!p) return '';
    // Tag from the same P/E + P/B composite the Math engine uses (log deviation from own history)
    const t = p.dev == null ? '' : p.dev >= 0.15 ? tag('pricey', 'warn', 'P/E+P/B above own history') : p.dev <= -0.15 ? tag('cheap', 'good', 'P/E+P/B below own history') : '';
    return chip(`${label} P/E`, fmt.num(p.v, 1), p.pct != null ? `p${p.pct}` : '', p, `P/E percentile vs month-ends since 2012 · composite ${p.dev == null ? '–' : (p.dev >= 0 ? '+' : '') + Math.round(p.dev * 100) + '%'} vs history · ${fmt.day(p.d)}`) + (t ? ' ' + t : '');
  };
  const arrow = (x) => (x == null ? '' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(0)}% 1Y`);
  view.querySelector('#mkMacro').innerHTML = [
    m.rf10 && chip('10Y', fmt.pct(m.rf10.v, 2), '', m.rf10, `India 10Y G-Sec (FRED) · ${fmt.day(m.rf10.d)}`),
    m.repo && chip('repo', fmt.pct(m.repo.v, 2), '', m.repo, `RBI policy repo · ${fmt.day(m.repo.d)}`),
    m.cpi && chip('CPI', fmt.pct(m.cpi.v, 1), new Date(m.cpi.d * 86400000).getUTCFullYear(), m.cpi, 'India CPI inflation, latest annual (World Bank)'),
    m.usdinr && chip('₹/$', fmt.num(m.usdinr.v, 2), arrow(m.usdinr.chg1y), m.usdinr, `USD/INR · ${fmt.day(m.usdinr.d)}`),
    m.brent && chip('Brent', '$' + fmt.num(m.brent.v, 0), arrow(m.brent.chg1y), m.brent, `Brent crude (FRED) · ${fmt.day(m.brent.d)}`),
    pe('n50', 'N50'),
    pe('mid150', 'Mid150'),
    pe('sc250', 'SC250'),
  ]
    .filter(Boolean)
    .join('');
}

/* ------------------------------------------------------------------ head */

function counts(data) {
  const floor = state.settings.floorPct;
  const elig = data.rows.filter((r) => r.el && !r.fl.out);
  const qual = elig.filter((r) => (p50(r) ?? -99) >= floor);
  return { elig, qual, floor };
}

function drawHead(view, data) {
  const { elig, qual, floor } = counts(data);
  const f = data.funnel || {};
  const eng = ENGINES[getEngine()].label;
  view.querySelector('#mkFunnel').innerHTML = `<b>${f.tracked ?? data.rows.length}</b> tracked<span class="arr">›</span><b>${f.eligible ?? elig.length}</b> eligible <span class="faint">(3y+ or ★)</span><span class="arr">›</span><b>${qual.length}</b> ≥ ${floor}% <span class="faint">(${ui.h}Y ${eng})</span> &nbsp;${tag(`${f.rising ?? 0} ★`, 'warn', 'Rising stars')} ${tag(`${f.young ?? 0} young`, 'muted', 'Under 3 years and not a rising star')} ${tag(`${elig.length - qual.length} below floor`, 'muted')}`;
  const b = data.bench;
  const bt = data.backtest;
  const o1 = bt?.h?.[1]?.oos;
  const o5 = bt?.h?.[5]?.oos;
  const led = data.ledger || {};
  const pend = (led.pending || []).filter((p) => ['math', 'ai', 'blend'].includes(p.engine));
  const firstDue = pend.length ? Math.min(...pend.map((p) => p.firstDue || Infinity)) : null;
  const frozen = (led.counts || []).filter((c) => ['math', 'ai', 'blend'].includes(c.engine)).reduce((a, c) => a + c.n, 0);
  const withAi = elig.filter((r) => r.t?.a);
  const blind = withAi.filter((r) => r.t.a.blind).length;
  const aligned = elig.filter((r) => r.t?.div?.[ui.h]?.tag === 'aligned').length;
  const diverging = elig.filter((r) => r.t?.div?.[ui.h]?.tag === 'diverges').length;
  const beats = o1 && o1.naive && o1.ic > o1.naive.ic && o1.mae < o1.naive.mae;
  const w = Math.round((data.blend?.w ?? 0.5) * 100);
  const kp = view.querySelector('#mkKpis');
  kp.innerHTML = `
    <div class="card stat">
      <div class="label">Nifty 50 · 1Y</div>
      <div class="value ${cls(b?.r?.y1)}">${fmt.spct(b?.r?.y1)}</div>
      <div class="delta ${cls(b?.dayChg)}">${fmt.spct(b?.dayChg, 2)} day</div>
      <div class="row mt-s" style="justify-content:space-between"><span class="note">3Y ${fmt.pct(b?.r?.y3)} · 5Y ${fmt.pct(b?.r?.y5)}</span>${sparkline(b?.spark, { w: 96, h: 26 })}</div>
    </div>
    <div class="card stat" id="mkReality" style="cursor:pointer" title="Click for the full reality report">
      <div class="label">Math vs reality</div>
      <div class="value sm">${o1 ? `IC ${fmt.num(o1.ic, 2)}` : '–'} <span class="muted" style="font-size:13px">${o1?.naive ? `vs ${fmt.num(o1.naive.ic, 2)} naive` : ''}</span></div>
      <div class="tags mt-s">${beats ? tag('math beats naive', 'good') : o1 ? tag('naive close', 'warn') : ''} ${o1 ? tag(`1Y MAE ${fmt.num(o1.mae, 1)}`, 'math') : ''} ${o5 ? tag(`5Y MAE ${fmt.num(o5.mae, 1)}`, 'math') : ''} ${o1 ? tag(`in-band ${fmt.num(o1.cover, 0)}%`, '') : ''}</div>
      <div class="tags mt-s">${tag('backtest', 'muted', 'Synthetic history, Math only')} ${bt ? tag(`${bt.origins} origins · ${bt.deadFunds} closed`, 'muted') : ''} ${frozen ? tag(`${frozen.toLocaleString('en-IN')} frozen`, 'muted', 'Live forward forecasts in the ledger') : ''} ${firstDue && Number.isFinite(firstDue) ? tag(`first grade ${fmt.mon(firstDue)}`, 'muted') : ''}</div>
    </div>
    <div class="card stat">
      <div class="label">Claude coverage</div>
      <div class="value">${withAi.length}<span class="muted" style="font-size:15px;font-weight:600"> / ${elig.length}</span></div>
      <div class="tags mt-s">${tag(`${blind} blind`, 'ai')} ${withAi.length - blind ? tag(`${withAi.length - blind} anchored`, 'muted', 'Older forecasts that saw the old model') : ''} ${tag(`${aligned} aligned`, 'blend')} ${tag(`${diverging} diverge`, 'warn')}</div>
      <div class="note">Blend ${w}/${100 - w} Math/AI${data.blend?.auto ? ' · auto' : ''}</div>
    </div>
    <div class="card stat">
      <div class="label">≥ ${floor}% · ${ui.h}Y ${eng}</div>
      <div class="value">${qual.length}</div>
      <div class="tags mt-s">${tag(`${elig.length - qual.length} hidden`, 'muted')} ${tag(`${qual.filter((r) => r.fl.rs).length} ★`, 'warn')}</div>
    </div>`;
  kp.querySelector('#mkReality').onclick = () => realityReport();
}

/* ------------------------------------------------------------ reality report */

async function realityReport() {
  const [bt, led] = await Promise.all([api('/backtest'), api('/ledger')]);
  let h = ui.h;
  modal('<div id="rr"></div>', (box) => {
    box.style.width = 'min(1000px, 95vw)';
    const draw = () => {
      const x = bt?.h?.[h];
      const eng = (e) => (led.engines || []).find((r) => r.engine === e && r.h === h);
      const pend = (e) => (led.pending || []).find((r) => r.engine === e && r.h === h);
      const hh = led.h2h?.[h];
      const row = (label, r, tone, note = '') => `<tr><td>${tag(label, tone)}</td><td class="n">${r ? r.n?.toLocaleString('en-IN') : '–'}</td><td class="n">${r ? fmt.num(r.mae, 1) : '–'}</td><td class="n">${r?.cover != null ? fmt.num(r.cover, 0) + '%' : r?.inBand != null ? fmt.num(r.inBand, 0) + '%' : '–'}</td><td class="n">${r?.ic != null ? fmt.num(r.ic, 2) : '–'}</td><td class="faint" style="font-size:12px">${note}</td></tr>`;
      const live = (e, label) => {
        const r = eng(e);
        const p = pend(e);
        return row(label, r, e, r ? 'live, frozen' : p ? `pending · ${p.n.toLocaleString('en-IN')} · first ${fmt.mon(p.firstDue)}${p.tracked ? ` · on track ${p.onTrack}/${p.tracked}` : ''}` : 'none yet');
      };
      const cats = Object.entries(x?.byCat || {}).sort((a, b) => b[1].n - a[1].n);
      box.querySelector('#rr').innerHTML = `
        <div class="card-head"><div><h2>Reality report</h2><div class="tags mt-s">${tag('backtest = synthetic history, Math only', 'muted')} ${tag('live = frozen forecasts', 'muted')} ${bt ? tag(`${bt.origins} origins · ${bt.funds} funds · ${bt.deadFunds} closed`, 'muted') : ''}</div></div>
          <div class="row"><div class="seg" id="rrH">${[1, 2, 5].map((k) => `<button data-h="${k}" class="${k === h ? 'on' : ''}">${k}Y</button>`).join('')}</div><button class="btn ghost sm" data-close>✕</button></div></div>
        <table><thead><tr><th></th><th class="n">n</th><th class="n">MAE</th><th class="n">in-band</th><th class="n">rank IC</th><th></th></tr></thead><tbody>
          ${row('Math · tuning window', x?.is, 'math', `origins ≤ ${fmt.day(bt?.isEnd)}`)}
          ${row('Math · out of sample', x?.oos, 'math', `origins ≥ ${fmt.day(bt?.oosStart)}`)}
          ${row('Naive past-3Y · out of sample', x?.oos?.naive ? { n: x.oos.n, mae: x.oos.naive.mae, ic: x.oos.naive.ic } : null, 'muted')}
          ${live('math', 'Math · live')}${live('ai', 'AI · live')}${live('blend', 'Blend · live')}
        </tbody></table>
        <div class="tags mt-s">${hh ? `${tag(`math closer ${hh.math}`, 'math')} ${tag(`AI closer ${hh.ai}`, 'ai')} ${tag(`blend wins ${hh.blend}`, 'blend')} ${tag(`of ${hh.n}`, 'muted')}` : tag('who was closer: first pairs mature ' + (pend('ai') ? fmt.mon(pend('ai').firstDue) : 'later'), 'muted')}</div>
        <div class="grid g-main mt">
          <div class="card flat"><div class="card-head"><div><h3>Forecast vs what happened · ${h}Y</h3><div class="sub tags mt-s">${tag('avg Math P50', 'math')} ${tag('avg realised', '')}</div></div></div><div id="rrChart"></div></div>
          <div class="card flat" style="max-height:340px;overflow:auto"><h3>By category · ${h}Y</h3><table class="mt-s"><thead><tr><th>Category</th><th class="n">n</th><th class="n">MAE</th><th class="n">in-band</th><th class="n">IC</th></tr></thead><tbody>${cats.map(([c, r]) => `<tr><td style="font-size:12.5px">${esc(c)}</td><td class="n">${r.n}</td><td class="n">${fmt.num(r.mae, 1)}</td><td class="n">${fmt.num(r.cover, 0)}%</td><td class="n">${fmt.num(r.ic, 2)}</td></tr>`).join('')}</tbody></table></div>
        </div>`;
      const o = x?.byOrigin || [];
      if (o.length)
        lineChart(box.querySelector('#rrChart'), {
          height: 240,
          xType: 'day',
          yFmt: (v) => v.toFixed(0) + '%',
          series: [
            { name: 'Math P50', x: o.map((r) => r.o), y: o.map((r) => r.fc), color: 'var(--math)' },
            { name: 'Realised', x: o.map((r) => r.o), y: o.map((r) => r.mkt), color: 'var(--neutral-series)' },
          ],
        });
      box.querySelectorAll('#rrH [data-h]').forEach((b) =>
        b.addEventListener('click', () => {
          h = Number(b.dataset.h);
          draw();
        }),
      );
    };
    draw();
  });
}

/* ------------------------------------------------------------------ AI card */

function drawAi(view, data) {
  const el = view.querySelector('#mkAi');
  const mv = data.marketView;
  const c = state.status?.claude;
  const busy = !!state.status?.ai?.job;
  const stanceTone = { bullish: 'good', neutral: '', cautious: 'warn', bearish: 'bad' };
  el.innerHTML = `
    <div class="card-head">
      <div><h2>✦ Claude's market view</h2><div class="sub tags mt-s">${mv ? `${tag(mv.stance, stanceTone[mv.stance] || '')} ${tag(fmt.ago(mv.at), 'muted')} ${tag('web research', 'ai')}` : tag('no view yet', 'muted')} ${c && c.installed && !c.loggedIn ? tag('sign-in needed', 'warn') : ''}</div></div>
      <div class="row">
        <button class="btn ai" id="aiQuick" ${busy ? 'disabled' : ''} title="Fresh NAVs, then Claude (web search) on top funds + best per bucket + yours">✦ Refresh AI</button>
        <button class="btn ghost" id="aiFull" ${busy ? 'disabled' : ''} title="Blind AI forecast for every fund, in batches">Full sweep</button>
      </div>
    </div>
    ${
      mv
        ? `<div class="row" style="align-items:flex-start;gap:20px">
            <div style="flex:2;min-width:280px">
              <p style="margin:0">${esc(mv.summary)}</p>
              ${mv.drivers?.length ? `<ul style="margin:8px 0 0;padding-left:18px;color:var(--text-2);font-size:13px">${mv.drivers.slice(0, 4).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
            </div>
            ${mv.categoryViews?.length ? `<div style="flex:1;min-width:240px"><div class="tags">${mv.categoryViews.slice(0, 8).map((v) => `<span class="tag" title="${esc(v.view)}" style="cursor:help">${esc(v.category)}</span>`).join('')}</div><div class="faint mt-s" style="font-size:11.5px">Hover a category</div></div>` : ''}
          </div>
          ${mv.sources?.length ? `<div class="faint mt-s" style="font-size:12px">${mv.sources.slice(0, 6).map((s) => (/^https?:\/\//.test(s) ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(new URL(s).hostname.replace(/^www\./, ''))}</a>` : esc(s))).join(' · ')}</div>` : ''}`
        : ''
    }`;
  el.querySelector('#aiQuick').onclick = () => startAi('quick');
  el.querySelector('#aiFull').onclick = () => {
    const fresh = Date.now() - state.settings.ai.sweepSkipFreshDays * 86400000;
    const n = data.rows.filter((r) => r.el && !(r.ai?.blind && r.ai.at >= fresh)).length;
    const batches = Math.ceil(n / state.settings.ai.sweepBatchSize);
    modal(
      `<h2>Full AI sweep</h2><div class="tags mt-s">${tag(`${n} funds`, 'ai')} ${tag(`${batches} batches`, '')} ${tag(`~${Math.max(5, Math.round(batches * 0.75))}–${Math.max(10, Math.round(batches * 1.5))} min`, '')} ${tag('Pro usage', 'muted')} ${tag('blind', 'ai')}</div>
       <div class="row mt" style="justify-content:flex-end"><button class="btn ghost" data-close>Not now</button><button class="btn ai" id="goFull">Start</button></div>`,
      (box, close) => {
        box.querySelector('#goFull').onclick = () => {
          close();
          startAi('full');
        };
      },
    );
  };
}

async function startAi(kind) {
  try {
    await api('/ai/' + kind, { method: 'POST', body: {} });
    document.querySelectorAll('#aiQuick, #aiFull').forEach((b) => (b.disabled = true));
    toast(kind === 'quick' ? 'Claude is researching (2–6 min)' : 'Sweep started');
    window.dispatchEvent(new Event('kick-poll'));
  } catch (e) {
    toast(e.message, 'err', 9000);
  }
}

/* ------------------------------------------------------------------ tools */

function drawTools(view, data) {
  const el = view.querySelector('#mkTools');
  const byBucket = {};
  for (const r of data.rows) {
    if (!r.el || r.fl.out) continue;
    (byBucket[r.b] ||= new Map()).set(r.cat, (byBucket[r.b].get(r.cat) || 0) + 1);
  }
  const catOpts = Object.keys(BUCKETS)
    .filter((b) => byBucket[b])
    .map((b) => `<optgroup label="${esc(BUCKETS[b])}"><option value="b:${b}">All ${esc(BUCKETS[b].toLowerCase())}</option>${[...byBucket[b]].sort().map(([c, n]) => `<option value="${esc(c)}">${esc(c)} (${n})</option>`).join('')}</optgroup>`)
    .join('');
  const chk = (k, label, title) => `<label class="chk" title="${esc(title)}"><input type="checkbox" data-k="${k}" ${ui[k] ? 'checked' : ''}/> ${label}</label>`;
  el.innerHTML = `
    <div class="seg" role="group" aria-label="Horizon">${[1, 2, 5].map((h) => `<button data-h="${h}" class="${ui.h === h ? 'on' : ''}">${h}Y</button>`).join('')}</div>
    ${engineSeg()}
    <select id="mkCat" aria-label="Category"><option value="">All categories</option>${catOpts}</select>
    <input type="search" id="mkQ" placeholder="Search fund / AMC" value="${esc(ui.q)}" aria-label="Search funds" style="width:200px"/>
    ${chk('rs', '★', 'Rising stars only')}
    ${chk('watch', '☆', 'Watchlist only')}
    ${chk('held', '● held', 'Held only')}
    ${chk('div', 'diverges', 'Math and AI disagree')}
    ${chk('safe', 'calm', 'Hide high-volatility, deep-drawdown and sectoral funds')}
    <span class="spacer"></span>
    <div class="seg" role="group" aria-label="View"><button data-v="table" class="${ui.view === 'table' ? 'on' : ''}">Table</button><button data-v="map" class="${ui.view === 'map' ? 'on' : ''}">Risk map</button></div>`;
  el.querySelector('#mkCat').value = ui.cat;
  bindEngineSeg(el);
  el.querySelectorAll('[data-h]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.h = Number(b.dataset.h);
      ui.limit = 100;
      el.querySelectorAll('[data-h]').forEach((x) => x.classList.toggle('on', x === b));
      drawHead(view, data);
      drawList(view, data);
    }),
  );
  el.querySelectorAll('[data-v]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.view = b.dataset.v;
      el.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === b));
      drawList(view, data);
    }),
  );
  el.querySelector('#mkCat').addEventListener('change', (e) => {
    ui.cat = e.target.value;
    ui.limit = 100;
    drawList(view, data);
  });
  el.querySelector('#mkQ').addEventListener(
    'input',
    debounce((e) => {
      ui.q = e.target.value;
      ui.limit = 100;
      drawList(view, data);
    }, 180),
  );
  el.querySelectorAll('input[type=checkbox]').forEach((c) =>
    c.addEventListener('change', () => {
      ui[c.dataset.k] = c.checked;
      ui.limit = 100;
      drawList(view, data);
    }),
  );
}

/* ------------------------------------------------------------------ list */

function filtered(data) {
  const floor = state.settings.floorPct;
  const h = ui.h;
  const q = ui.q.trim().toLowerCase();
  let hidden = 0;
  const out = [];
  for (const r of data.rows) {
    const own = (ui.watch && r.w) || (ui.held && r.h);
    if ((!r.el || r.fl.out) && !own) continue;
    if (ui.cat && (ui.cat.startsWith('b:') ? r.b !== ui.cat.slice(2) : r.cat !== ui.cat)) continue;
    if (q && !`${r.n} ${r.amc || ''} ${r.cat}`.toLowerCase().includes(q)) continue;
    if (ui.rs && !r.fl.rs) continue;
    if (ui.watch && !r.w) continue;
    if (ui.held && !r.h) continue;
    if (ui.div && r.t?.div?.[h]?.tag !== 'diverges') continue;
    if (ui.safe && (r.fl.hv || r.fl.dd || r.fl.sec)) continue;
    const p = track(r);
    const pr = p?.[h];
    const below = !pr || pr[1] < floor;
    if (below && !own) {
      hidden++;
      continue;
    }
    out.push({ r, p, pr, below });
  }
  const k = ui.sort;
  const val = (x) => {
    const r = x.r;
    switch (k) {
      case 'proj':
        return x.pr?.[1];
      case 'prob':
        return x.pr?.[3];
      case 'y1':
        return r.r?.y1;
      case 'y3':
        return r.r?.y3;
      case 'y5':
        return r.r?.y5;
      case 'vol':
        return r.vol;
      case 'mdd':
        return r.mdd;
      default:
        return null;
    }
  };
  if (k === 'name') out.sort((a, b) => (ui.asc ? 1 : -1) * a.r.n.localeCompare(b.r.n));
  else
    out.sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      if (va == null) return 1;
      if (vb == null) return -1;
      if (va !== vb) return ui.asc ? va - vb : vb - va;
      const t = (x) => (STANCE_RANK[x.r.ai?.stance] ?? 1) * 100 + (x.r.t?.m?.[h]?.[1] ?? 0);
      return t(b) - t(a);
    });
  return { list: out, hidden };
}

function trio(r, h) {
  const t = r.t || {};
  const v = (x) => (x?.[h] ? fmt.num(x[h][1], 1) : '–');
  return `<span class="trio"><span class="m" title="Math">M ${v(t.m)}</span> · <span class="a" title="AI">AI ${v(t.a)}</span> · <span class="b" title="Blend">B ${v(t.b)}</span></span>`;
}

function drawList(view, data) {
  const { list, hidden } = filtered(data);
  const floor = state.settings.floorPct;
  const eng = getEngine();
  const color = ENGINES[eng].color;
  view.querySelector('#mkNote').innerHTML = `${list.length} shown${hidden ? ` · ${hidden} under ${floor}% hidden` : ''}`;
  const el = view.querySelector('#mkList');
  if (!list.length) {
    el.innerHTML = '<div class="card empty">No funds match.</div>';
    return;
  }
  if (ui.view === 'map') return drawMap(el, list, floor, data);
  const bears = list.map((x) => x.pr?.[0]).filter(Number.isFinite).sort((a, b) => a - b);
  const bulls = list.map((x) => x.pr?.[2]).filter(Number.isFinite).sort((a, b) => a - b);
  const min = Math.floor(Math.min(floor, bears[Math.floor(bears.length * 0.02)] ?? 0) / 5) * 5;
  const max = Math.ceil((bulls[Math.ceil(bulls.length * 0.98) - 1] ?? 30) / 5) * 5;
  const cmp = getCompare();
  const th = (k, label, title, extra = '', numeric = true) => `<th class="sortable ${extra} ${numeric ? 'n' : ''} ${ui.sort === k ? 'sorted' + (ui.asc ? ' asc' : '') : ''}" data-sort="${k}" title="${esc(title || '')}">${label}</th>`;
  const rows = list
    .slice(0, ui.limit)
    .map((x, i) => {
      const r = x.r;
      return `<tr class="click ${x.below ? 'dim' : ''}" data-code="${r.c}">
        <td class="rank sc sc1">${i + 1}</td>
        <td class="sc sc2"><button class="star ${r.w ? 'on' : ''}" data-star="${r.c}" aria-label="Watchlist">${r.w ? '★' : '☆'}</button></td>
        <td class="fund-cell sc sc3"><div class="nm" title="${esc(r.full)}">${esc(r.n)}</div><div class="meta">${esc(r.cat)} · ${esc(shortAmc(r.amc))}</div><div class="cell-tags">${badges(r, { held: r.h })} ${divTags(r, ui.h)}${x.below ? ' ' + tag('below floor', 'warn') : ''}${!r.el ? ' ' + tag('young', 'muted') : ''}</div></td>
        <td class="n"><div class="proj-main" style="color:${color}">${fmt.pct(x.pr?.[1])}</div><div class="mt-s">${trio(r, ui.h)}</div></td>
        <td>${x.pr ? rangeBar([x.pr[0], x.pr[1], x.pr[2]], { min, max, floor, color }) : ''}<div class="mini-proj">${fmt.pct(x.pr?.[0])} to ${fmt.pct(x.pr?.[2])}</div></td>
        <td class="n">${x.pr?.[3] != null ? x.pr[3] + '%' : '–'}</td>
        <td class="n ${cls(r.r?.y1)}">${fmt.pct(r.r?.y1)}</td>
        <td class="n ${cls(r.r?.y3)}">${fmt.pct(r.r?.y3)}</td>
        <td class="n ${cls(r.r?.y5)}">${fmt.pct(r.r?.y5)}</td>
        <td class="n">${fmt.pct(r.vol)}</td>
        <td class="n">${r.mdd != null ? '−' + fmt.pct(r.mdd, 0) : '–'}</td>
        <td>${sparkline(r.spark)}</td>
        <td><button class="cmp-btn ${cmp.includes(r.c) ? 'on' : ''}" data-cmp="${r.c}" title="Compare" aria-label="Add to compare">⊕</button></td>
        <td class="last"><a class="coin-link" href="${coinUrl(r.isin)}" target="_blank" rel="noopener noreferrer" title="Open on Zerodha Coin">Coin ↗</a></td>
      </tr>`;
    })
    .join('');
  el.innerHTML = `<div class="table-wrap sticky-cols" style="max-height:calc(100vh - 150px)"><table>
    <thead><tr><th class="sc sc1">#</th><th class="sc sc2"></th>${th('name', 'Fund', 'Sort by name', 'sc sc3', false)}
      ${th('proj', `${ui.h}Y ${ENGINES[eng].label}`, `Projected annual return, ${ui.h}Y, ${ENGINES[eng].label}`)}
      <th title="Bear (P10) to bull (P90); dashed tick = your floor">Range</th>
      ${th('prob', `≥ ${floor}%`, 'Chance of beating your floor')}
      ${th('y1', '1Y')}${th('y3', '3Y')}${th('y5', '5Y')}
      ${th('vol', 'Vol', '3Y annualised volatility')}${th('mdd', 'Max fall', '5Y max drawdown')}
      <th>1Y</th><th title="Compare">⊕</th><th class="last">Buy</th></tr></thead>
    <tbody>${rows}</tbody></table>
    ${list.length > ui.limit ? `<div class="more-row"><button class="btn ghost" id="mkMore">+${Math.min(100, list.length - ui.limit)} more (${list.length - ui.limit} left)</button></div>` : ''}</div>`;
  el.querySelectorAll('th.sortable').forEach((t) =>
    t.addEventListener('click', () => {
      const k = t.dataset.sort;
      if (ui.sort === k) ui.asc = !ui.asc;
      else {
        ui.sort = k;
        ui.asc = k === 'vol' || k === 'mdd' || k === 'name';
      }
      drawList(view, data);
    }),
  );
  el.querySelector('#mkMore')?.addEventListener('click', () => {
    ui.limit += 100;
    drawList(view, data);
  });
  el.querySelector('tbody').addEventListener('click', async (e) => {
    const star = e.target.closest('[data-star]');
    const cmpB = e.target.closest('[data-cmp]');
    if (cmpB) {
      e.stopPropagation();
      const code = Number(cmpB.dataset.cmp);
      toggleCompare(code, data.rows.find((x) => x.c === code)?.n);
      return;
    }
    if (star) {
      e.stopPropagation();
      const code = Number(star.dataset.star);
      const r = data.rows.find((x) => x.c === code);
      try {
        if (r.w) await api('/watchlist/' + code, { method: 'DELETE' });
        else await api('/watchlist', { method: 'POST', body: { code } });
        r.w = !r.w || undefined;
        star.classList.toggle('on', !!r.w);
        star.textContent = r.w ? '★' : '☆';
        toast(r.w ? `Watching · dip alert at −${state.settings.alerts.dipFromHighPct}%` : 'Removed from watchlist');
      } catch (err) {
        toast(err.message, 'err');
      }
      return;
    }
    if (e.target.closest('a')) return;
    const tr = e.target.closest('tr[data-code]');
    if (tr) openFund(tr.dataset.code);
  });
}

/* ------------------------------------------------------------------ risk map */

function drawMap(el, list, floor, data) {
  const eng = ENGINES[getEngine()];
  el.innerHTML = `<div class="card">
    <div class="map-tools">
      <h3 style="margin-right:8px">Return vs volatility · ${ui.h}Y ${eng.label}</h3>
      ${AC_NAMES.map((n, i) => `<button class="lchip ${ui.solo == null ? '' : ui.solo === i ? 'on' : 'off'}" data-solo="${i}"><i style="display:inline-block;width:9px;height:9px;border-radius:3px;background:${AC_COLORS[i]}"></i>${n}</button>`).join('')}
      <span class="lchip" style="cursor:default"><i style="display:inline-block;width:9px;height:9px;border-radius:50%;box-shadow:inset 0 0 0 2px var(--text)"></i>held</span>
      <span style="flex:1"></span>
      <button class="btn ghost sm" data-z="0.75" title="Zoom in">＋</button><button class="btn ghost sm" data-z="1.33" title="Zoom out">−</button><button class="btn ghost sm" data-z="0" title="Reset (double-click)">Reset</button>
    </div>
    <div class="faint" style="font-size:11.5px;margin:-2px 0 6px">Scroll zoom · drag pan · click dot to open</div>
    <div id="mkMap"></div></div>`;
  const map = el.querySelector('#mkMap');
  scatter(map, {
    height: 480,
    xLabel: 'Volatility, % a year (3Y)',
    yLabel: `${eng.label} ${ui.h}Y, % a year`,
    xFmt: (v) => v + '%',
    yFmt: (v) => v + '%',
    refY: floor,
    refLabel: `Floor ${floor}%`,
    view: ui.mapView,
    onView: (v) => (ui.mapView = v),
    points: list
      .filter((x) => x.r.vol != null && x.pr)
      .map((x) => {
        const g = AC_GROUP[x.r.ac] ?? 0;
        const t = x.r.t || {};
        const v = (k) => (t[k]?.[ui.h] ? fmt.pct(t[k][ui.h][1]) : '–');
        return {
          x: x.r.vol,
          y: x.pr[1],
          color: AC_COLORS[g],
          dim: ui.solo != null && ui.solo !== g,
          ring: !!x.r.h,
          onClick: () => openFund(x.r.c),
          tip: `<div class="tt-title">${esc(x.r.n)}</div><div class="tt-row"><span>${esc(x.r.cat)}</span></div><div class="tt-row"><span style="color:var(--math)">Math</span><b>${v('m')}</b></div><div class="tt-row"><span style="color:var(--ai)">AI</span><b>${v('a')}</b></div><div class="tt-row"><span style="color:var(--blend)">Blend</span><b>${v('b')}</b></div><div class="tt-row"><span>Vol · max fall</span><b>${fmt.pct(x.r.vol)} · −${fmt.pct(x.r.mdd, 0)}</b></div>`,
        };
      }),
  });
  el.querySelectorAll('[data-solo]').forEach((b) =>
    b.addEventListener('click', () => {
      const i = Number(b.dataset.solo);
      ui.solo = ui.solo === i ? null : i;
      drawMap(el, list, floor, data);
    }),
  );
  el.querySelectorAll('[data-z]').forEach((b) => b.addEventListener('click', () => map._zoom?.(Number(b.dataset.z))));
}

function shortAmc(a) {
  return String(a || '')
    .replace(/\s*Mutual Fund\s*$/i, '')
    .replace(/\s*Asset Management.*$/i, '')
    .trim();
}
