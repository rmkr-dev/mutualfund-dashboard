// Fund drawer: Math | AI | Blend per horizon (with a live blend slider), Math drivers, Claude's
// rationale, reality check (walk-forward backtest + frozen ledger), conviction timeline,
// growth vs Nifty, projection fan, rolling distributions, risk, calendar years, peers.
import { histogram, lineChart } from './charts.js';
import { api, badges, cls, coinUrl, ENGINES, esc, fmt, getCompare, hideTip, openFund, stanceTag, state, tag, toast, toggleCompare } from './core.js';

const drawer = () => document.getElementById('drawer');
let currentCode = null;
let growthRange = '3Y';

export function closeDrawer() {
  const d = drawer();
  if (!d.classList.contains('open')) return;
  d.classList.remove('open');
  d.setAttribute('aria-hidden', 'true');
  document.getElementById('backdrop').hidden = true;
  currentCode = null;
  hideTip();
}

export async function openFundDrawer(code) {
  currentCode = code;
  const d = drawer();
  const body = document.getElementById('drawerBody');
  body.innerHTML = '<div class="skel" style="width:55%;height:22px"></div><div class="skel mt"></div><div class="skel mt" style="height:180px"></div>';
  d.classList.add('open');
  d.setAttribute('aria-hidden', 'false');
  document.getElementById('backdrop').hidden = false;
  d.scrollTop = 0;
  let f;
  try {
    f = await api('/fund/' + code);
  } catch (e) {
    body.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  if (currentCode !== code) return;
  render(body, f);
}

const H = [1, 2, 5];

function engineCell(p, color, floor) {
  if (!p) return `<div class="eng-cell"><div class="v faint">–</div></div>`;
  return `<div class="eng-cell"><div class="v" style="color:${color}">${fmt.pct(p[1])}</div><div class="r">${fmt.pct(p[0], 0)} → ${fmt.pct(p[2], 0)} · ${p[3] != null ? p[3] + '% ≥' + floor : ''}</div></div>`;
}

function blendOf(m, a, w) {
  if (!m || !a) return null;
  const out = {};
  for (const h of H) {
    if (!m[h] || !a[h]) continue;
    out[h] = [0, 1, 2].map((k) => Math.round((w * m[h][k] + (1 - w) * a[h][k]) * 10) / 10).concat(Math.round(w * m[h][3] + (1 - w) * a[h][3]));
  }
  return out;
}

function render(body, f) {
  const r = f.row;
  const info = f.info;
  const s = state.settings || {};
  const floor = s.floorPct ?? 7;
  const held = state.market?.rows?.find((x) => x.c === info.code)?.h;
  const tr = f.tracks || {};
  const m = tr.m;
  const a = tr.a;
  const name = r?.n || info.display_name || info.name;
  const inCmp = getCompare().includes(info.code);
  body.innerHTML = `
    <div class="drawer-head">
      <div style="min-width:0">
        <h2>${esc(name)}</h2>
        <div class="muted mt-s" style="font-size:13px">${esc(r?.cat || info.category || '')} · ${esc(info.amc || '')}${r ? ` · ${fmt.num(r.age, 1)}y` : ''}</div>
        <div class="tags mt-s">${r ? badges(r, { held }) : ''} ${H.map((h) => (tr.div?.[h]?.tag === 'diverges' ? tag(`${h}Y diverges`, 'warn', `AI − Math ${fmt.sn(tr.div[h].d)}`) : '')).join(' ')}</div>
      </div>
      <div class="row" style="flex-wrap:nowrap">
        <button class="btn ghost sm" id="fdWatch">${f.watch ? '★ Watching' : '☆ Watch'}</button>
        <button class="btn ghost sm" id="fdCmp">${inCmp ? '⊕ In compare' : '⊕ Compare'}</button>
        <a class="btn primary sm" href="${coinUrl(info.isin)}" target="_blank" rel="noopener noreferrer">Coin ↗</a>
        <button class="icon-btn" id="fdClose" aria-label="Close">✕</button>
      </div>
    </div>
    <div class="kv">
      <div><div class="k">NAV · ${fmt.day(r?.navDay ?? info.nav_day)}</div><div class="v">₹${fmt.num(r?.nav ?? info.nav, 2)} <span class="${cls(r?.dayChg)}" style="font-size:12px">${fmt.spct(r?.dayChg, 2)}</span></div></div>
      <div><div class="k">1Y</div><div class="v ${cls(r?.r?.y1)}">${fmt.pct(r?.r?.y1)}</div></div>
      <div><div class="k">3Y a yr</div><div class="v ${cls(r?.r?.y3)}">${fmt.pct(r?.r?.y3)}</div></div>
      <div><div class="k">5Y a yr</div><div class="v ${cls(r?.r?.y5)}">${fmt.pct(r?.r?.y5)}</div></div>
      <div><div class="k">From 52W high</div><div class="v">${r?.dip52 != null ? '−' + fmt.pct(r.dip52) : '–'}</div></div>
      <div><div class="k">1Y vs peers</div><div class="v">${r?.catRank1y != null ? `beat ${r.catRank1y}%` : '–'}</div></div>
    </div>

    <div class="card mt">
      <div class="card-head"><div><h3>Math · AI · Blend</h3><div class="sub">P50 · P10→P90 · chance ≥ ${floor}%</div></div>
        <div class="row" style="gap:8px"><span class="faint" style="font-size:12px">Math</span><input type="range" class="slim" id="fdW" min="0" max="100" step="5" value="${Math.round((tr.w ?? 0.5) * 100)}" aria-label="Math weight in blend" ${m && a ? '' : 'disabled'}/><span class="tag blend" id="fdWl">${Math.round((tr.w ?? 0.5) * 100)}/${100 - Math.round((tr.w ?? 0.5) * 100)}</span></div></div>
      <div class="eng-grid" id="fdEng"></div>
    </div>

    <div class="grid g2 mt">
      <div class="card"><div class="card-head"><div><h3>Why Math says this</h3><div class="sub">${tag('0 tokens', 'math')} ${m?.conf ? tag(m.conf + ' confidence', '') : ''} ${m?.drivers?.rfStale ? tag('rf stale', 'muted') : ''}</div></div></div><div class="tags" id="fdDrv"></div></div>
      <div class="card" id="fdWhy"></div>
    </div>

    <div class="card mt"><div class="card-head"><div><h3>Reality check</h3><div class="sub" id="fdRealSub"></div></div></div><div id="fdReal"></div></div>

    <div class="card mt" id="fdAiHist"></div>

    <div class="card mt">
      <div class="card-head"><div><h3>₹10,000 vs Nifty 50</h3></div>
        <div class="seg" id="fdRange">${['1Y', '3Y', '5Y', 'Max'].map((k) => `<button data-r="${k}" class="${k === growthRange ? 'on' : ''}">${k}</button>`).join('')}</div></div>
      <div id="fdGrowth"></div>
    </div>
    <div class="card mt"><div class="card-head"><div><h3>What ₹10,000 could become</h3><div class="sub">${tag('Blend', 'blend')} base · P10–P90 band</div></div></div><div id="fdFan"></div></div>
    <div class="grid g2 mt">
      <div class="card"><div class="card-head"><div><h3>Every 1Y holding period</h3><div class="sub" id="fdR1s"></div></div></div><div id="fdR1"></div></div>
      <div class="card"><div class="card-head"><div><h3>Every 3Y holding period</h3><div class="sub" id="fdR3s"></div></div></div><div id="fdR3"></div></div>
    </div>
    <div class="grid g2 mt">
      <div class="card"><h3>Risk & quality</h3><div class="kv mt-s" id="fdRisk"></div></div>
      <div class="card"><h3>Calendar years</h3><div class="mt-s" id="fdCal"></div></div>
    </div>
    <div class="card mt"><div class="card-head"><div><h3>Peers · ${esc(r?.cat || '')}</h3><div class="sub">by 5Y outlook</div></div></div><div id="fdPeers"></div></div>`;

  body.querySelector('#fdClose').onclick = closeDrawer;
  body.querySelector('#fdCmp').onclick = (e) => {
    const on = toggleCompare(info.code, name);
    e.target.textContent = on ? '⊕ In compare' : '⊕ Compare';
  };
  body.querySelector('#fdWatch').onclick = async (e) => {
    try {
      if (f.watch) await api('/watchlist/' + info.code, { method: 'DELETE' });
      else await api('/watchlist', { method: 'POST', body: { code: info.code } });
      f.watch = !f.watch;
      e.target.textContent = f.watch ? '★ Watching' : '☆ Watch';
      const mr = state.market?.rows?.find((x) => x.c === info.code);
      if (mr) mr.w = f.watch || undefined;
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  // Engines grid (blend recomputed live from the slider)
  const drawEngines = (w) => {
    const b = blendOf(m, a, w) || tr.b;
    const head = `<div></div><div class="eng-head math">Math</div><div class="eng-head ai">AI ${a ? (a.blind ? tag('blind', 'ai') : tag('anchored', 'muted')) : ''}</div><div class="eng-head blend">Blend</div>`;
    body.querySelector('#fdEng').innerHTML =
      head +
      H.map((h) => {
        const d = tr.div?.[h];
        const dt = d ? (d.tag === 'diverges' ? tag(d.d < 0 ? 'AI cautious' : 'AI bullish', 'warn') : d.tag === 'aligned' ? tag('aligned', 'blend') : tag(`Δ ${fmt.sn(d.d)}`, 'muted')) : '';
        return `<div class="eng-row-h">${h}Y<div style="margin-top:3px">${dt}</div></div>${engineCell(m?.[h], 'var(--math)', floor)}${engineCell(a?.[h], 'var(--ai)', floor)}${engineCell(b?.[h], 'var(--blend)', floor)}`;
      }).join('');
  };
  drawEngines(tr.w ?? 0.5);
  body.querySelector('#fdW').addEventListener('input', (e) => {
    const w = Number(e.target.value) / 100;
    body.querySelector('#fdWl').textContent = `${e.target.value}/${100 - e.target.value}`;
    drawEngines(w);
  });

  // Math drivers
  const dv = m?.drivers;
  const chip = (label, v, opts = {}) => (v == null ? '' : `<span class="driver ${opts.cls || (v > 0.05 ? 'pos' : v < -0.05 ? 'neg' : '')}" title="${esc(opts.title || '')}">${esc(label)} <b>${opts.raw ? v : fmt.sn(v)}</b>${opts.unit || ''}</span>`);
  body.querySelector('#fdDrv').innerHTML = dv
    ? [
        chip('cash', dv.cash, { raw: true, unit: '%', cls: '', title: `10Y G-Sec ${dv.rf}% − term spread` }),
        dv.fx != null ? chip('INR drift', dv.fx, { unit: '%', title: '10Y USD/INR depreciation' }) : chip('β×ERP', dv.mkt, { title: `Category beta ${dv.beta} × equity premium` }),
        chip('size', dv.prem || null, { title: 'Mid/small premium' }),
        chip('valuation 5Y', dv.val?.[5], { title: dv.valInfo ? `P/E p${dv.valInfo.pe?.pct ?? '–'} · P/B p${dv.valInfo.pb?.pct ?? '–'} vs history` : '' }),
        chip('β vs peers', dv.betaAdj, { title: `Fund beta vs peers ${dv.betaF}` }),
        chip('α', dv.alpha, { title: `Measured 3Y alpha vs peers ${fmt.sn(dv.alphaRaw)}%; persistence weight from backtest` }),
        `<span class="driver off" title="Raw 3Y alpha vs leave-one-out peers">α raw <b>${fmt.sn(dv.alphaRaw)}</b></span>`,
        chip('momentum 1Y', dv.mom?.[1], { title: 'Risk-adjusted 12-1 month vs peers' }),
        dv.dcap != null ? `<span class="driver ${dv.dcap < 90 ? 'pos' : dv.dcap > 110 ? 'neg' : ''}" title="Share of peer falls captured (3Y weekly)">↓ capture <b>${dv.dcap}%</b></span>` : '',
      ]
        .filter(Boolean)
        .join('')
    : '<span class="muted">No Math forecast (under 1 year of history).</span>';

  // Claude's rationale
  const ai = r?.ai;
  body.querySelector('#fdWhy').innerHTML = ai
    ? `<div class="card-head"><div><h3>✦ Claude</h3><div class="sub tags mt-s">${stanceTag(ai.stance)} ${tag(ai.conf + ' conf', '')} ${ai.blind ? tag('blind', 'ai') : tag('anchored', 'muted')} ${tag(fmt.ago(ai.at), 'muted')}</div></div></div>
       <div style="font-size:13.5px">${esc(ai.why || '')}</div>${ai.risks?.length ? `<div class="tags mt">${ai.risks.map((x) => tag(x, 'warn')).join(' ')}</div>` : ''}`
    : `<div class="card-head"><div><h3>✦ Claude</h3><div class="sub">${tag('no AI yet', 'muted')}</div></div></div><div class="muted" style="font-size:13px">Star it → Refresh AI covers it.</div>`;

  // Reality: backtest per fund + frozen ledger tracking
  const bt = f.backtest || {};
  const led = f.ledger || [];
  const live = led.filter((x) => ['math', 'ai', 'blend'].includes(x.e));
  const tracked = live.filter((x) => x.z != null);
  const zTag = (z) => (z >= 1 ? tag('ahead', 'good') : z <= -1 ? tag('behind', 'bad') : tag('on track', 'blend'));
  body.querySelector('#fdRealSub').innerHTML = `${tag('backtest', 'muted', 'Math, walk-forward, point-in-time')} ${tag(`${live.length} frozen`, 'muted', 'Live forecasts waiting to mature')}`;
  body.querySelector('#fdReal').innerHTML = `<table><thead><tr><th>Horizon</th><th class="n">Math MAE</th><th class="n">Naive MAE</th><th class="n">In-band</th><th class="n">n</th><th></th></tr></thead><tbody>${H.map((h) => {
    const x = bt[h];
    if (!x) return `<tr><td>${h}Y</td><td class="n" colspan="4">–</td><td></td></tr>`;
    const better = x.naiveMae != null && x.mae < x.naiveMae;
    return `<tr><td>${h}Y</td><td class="n">${fmt.num(x.mae, 1)}</td><td class="n">${fmt.num(x.naiveMae, 1)}</td><td class="n">${fmt.num(x.cover, 0)}%</td><td class="n">${x.n}</td><td>${x.naiveMae != null ? (better ? tag('math closer', 'math') : tag('naive closer', 'muted')) : ''}</td></tr>`;
  }).join('')}</tbody></table>
  <div class="tags mt">${tracked.length ? tracked.slice(-6).map((x) => `${tag(`${ENGINES[x.e]?.label || x.e} ${x.h}Y · ${fmt.mon(x.on)}`, x.e)} ${zTag(x.z)}`).join(' ') : tag('no live forecast old enough to track yet', 'muted')}</div>`;

  // Conviction timeline (#fdAiHist): Math's past 1Y calls vs what happened, plus frozen live snapshots
  const tl = body.querySelector('#fdAiHist');
  const pts = bt.points || [];
  const aiPts = led.filter((x) => (x.e === 'ai' || x.e === 'ai_anchored') && x.h === 1);
  const mPts = led.filter((x) => x.e === 'math' && x.h === 1);
  const stances = (f.aiHistory || []).slice().reverse();
  const transitions = [];
  for (let i = 0; i < stances.length; i++) if (i === 0 || stances[i].stance !== stances[i - 1].stance) transitions.push(stances[i]);
  tl.innerHTML = `<div class="card-head"><div><h3>Conviction timeline · 1Y</h3><div class="sub tags mt-s">${tag('Math (backtest)', 'math')} ${tag('what happened', '')} ${tag('Math live', 'math')} ${tag('AI', 'ai')}</div></div></div>
    <div id="fdTl"></div>
    <div class="tags mt-s">${transitions.length ? transitions.map((x) => `${tag(new Date(x.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' }), 'muted')} ${stanceTag(x.stance)}`).join(' <span class="faint">→</span> ') : tag('no stance history yet', 'muted')}</div>`;
  if (pts.length || aiPts.length || mPts.length) {
    const series = [];
    if (pts.length) {
      series.push({ name: 'Math 1Y (backtest)', x: pts.map((p) => p.o), y: pts.map((p) => p.p50), color: 'var(--math)', dash: '5 4', width: 1.8 });
      series.push({ name: 'What happened', x: pts.map((p) => p.o), y: pts.map((p) => p.real), color: 'var(--neutral-series)', width: 1.8 });
    }
    if (mPts.length) series.push({ name: 'Math live', x: mPts.map((p) => p.on), y: mPts.map((p) => p.p50), color: 'var(--math)', dotsOnly: true, r: 5 });
    if (aiPts.length) series.push({ name: 'AI', x: aiPts.map((p) => p.on), y: aiPts.map((p) => p.p50), color: 'var(--ai)', dotsOnly: true, r: 5 });
    const band = pts.length && pts.every((p) => p.p10 != null) ? { x: pts.map((p) => p.o), lo: pts.map((p) => p.p10), hi: pts.map((p) => p.p90), loName: 'P10', hiName: 'P90', color: 'color-mix(in srgb, var(--math) 12%, transparent)' } : null;
    lineChart(body.querySelector('#fdTl'), { height: 210, xType: 'day', yFmt: (v) => v.toFixed(0) + '%', series, band, refLine: { y: floor, label: `floor ${floor}%` }, ariaLabel: 'Forecast history versus outcomes' });
  } else body.querySelector('#fdTl').innerHTML = '<div class="muted">History builds with each run.</div>';

  // Growth chart
  const drawGrowth = () => {
    const w = f.weekly;
    const yrs = { '1Y': 1, '3Y': 3, '5Y': 5, Max: 100 }[growthRange];
    const last = w.d[w.d.length - 1];
    let i0 = w.d.findIndex((d) => d >= last - yrs * 365);
    if (i0 < 0) i0 = 0;
    const x = w.d.slice(i0);
    const fv = w.v.slice(i0);
    const bv = w.bench.slice(i0);
    const bIdx = bv.findIndex((v) => v != null);
    const bb = bIdx >= 0 ? bv[bIdx] : null;
    lineChart(body.querySelector('#fdGrowth'), {
      height: 230,
      xType: 'day',
      yFmt: (v) => fmt.inrShort(v),
      endLabels: true,
      series: [
        { name: shortName(name, 14), x, y: fv.map((v) => (v / fv[0]) * 10000), color: 'var(--s1)' },
        { name: 'Nifty 50', x, y: bb ? bv.map((v) => (v == null ? null : (v / bb) * 10000)) : [], color: 'var(--neutral-series)' },
      ],
    });
  };
  drawGrowth();
  body.querySelectorAll('#fdRange button').forEach((b) =>
    b.addEventListener('click', () => {
      growthRange = b.dataset.r;
      body.querySelectorAll('#fdRange button').forEach((x) => x.classList.toggle('on', x === b));
      drawGrowth();
    }),
  );

  // Fan (blend, falling back to Math)
  const fanT = tr.b || m || a;
  if (fanT?.[1] && fanT?.[5]) {
    const knots = (k) => [
      [0, 0],
      [1, Math.log(1 + fanT[1][k] / 100)],
      [2, 2 * Math.log(1 + (fanT[2] || fanT[1])[k] / 100)],
      [5, 5 * Math.log(1 + fanT[5][k] / 100)],
    ];
    const at = (kn, t) => {
      for (let i = 1; i < kn.length; i++)
        if (t <= kn[i][0]) {
          const [t0, v0] = kn[i - 1];
          const [t1, v1] = kn[i];
          return 10000 * Math.exp(v0 + ((t - t0) / (t1 - t0)) * (v1 - v0));
        }
      return null;
    };
    const ts = Array.from({ length: 61 }, (_, i) => i / 12);
    const [lo, mid, hi] = [0, 1, 2].map((k) => ts.map((t) => at(knots(k), t)));
    lineChart(body.querySelector('#fdFan'), {
      height: 200,
      xType: 'num',
      xFmt: (v) => (v === 0 ? 'now' : `${v}y`),
      yFmt: (v) => fmt.inrShort(v),
      tipTitle: (t) => (t === 0 ? 'Now' : `${fmt.num(t, 1)}y`),
      endLabels: true,
      refLine: { y: 10000, label: '₹10K in' },
      band: { x: ts, lo, hi, loName: 'P10', hiName: 'P90', color: 'color-mix(in srgb, var(--blend) 18%, transparent)' },
      series: [{ name: 'P50', x: ts, y: mid, color: 'var(--blend)' }],
    });
  } else body.querySelector('#fdFan').innerHTML = '<div class="muted">Not enough history.</div>';

  // Rolling-return distributions
  for (const [h, id] of [
    [1, 'fdR1'],
    [3, 'fdR3'],
  ]) {
    const st = f.rolling?.[h];
    const el = body.querySelector('#' + id);
    if (!st?.bins?.length) {
      el.innerHTML = `<div class="muted">Needs ${h + 1}y+ history.</div>`;
      continue;
    }
    const total = st.bins.reduce((x, b) => x + b.n, 0);
    const beat = st.bins.reduce((x, b) => x + (b.from >= floor ? b.n : b.to > floor ? (b.n * (b.to - floor)) / (b.to - b.from) : 0), 0);
    const loss = st.bins.reduce((x, b) => x + (b.to <= 0 ? b.n : b.from < 0 ? (b.n * -b.from) / (b.to - b.from) : 0), 0);
    body.querySelector('#' + id + 's').innerHTML = `${tag(`${Math.round((beat / total) * 100)}% ≥ ${floor}%`, 'good')} ${tag(`${Math.round((loss / total) * 100)}% lost`, 'bad')} ${tag(`median ${fmt.pct(st.med)}`, '')}`;
    histogram(el, { bins: st.bins, height: 160, marks: [{ v: st.med, label: `Median ${fmt.pct(st.med, 0)}` }, { v: floor, label: 'Floor', dash: true }] });
  }

  body.querySelector('#fdRisk').innerHTML = r
    ? [
        ['Vol 3Y', fmt.pct(r.vol)],
        ['Max fall 5Y', r.mdd != null ? '−' + fmt.pct(r.mdd) : '–'],
        ['Sharpe', fmt.num(r.sharpe, 2)],
        ['Sortino', fmt.num(r.sortino, 2)],
        ['Beta', fmt.num(r.beta, 2)],
        ['1M', fmt.spct(r.r?.m1)],
        ['3M', fmt.spct(r.r?.m3)],
        ['6M', fmt.spct(r.r?.m6)],
        ['Since launch', fmt.pct(r.r?.si)],
        ['Tax', r.tax === 'equity' ? 'Equity' : r.tax === 'debt' ? 'Slab (debt-like)' : 'Non-equity'],
      ]
        .map(([k, v]) => `<div><div class="k">${k}</div><div class="v" style="font-size:14px">${v}</div></div>`)
        .join('')
    : '<div class="muted">–</div>';

  const years = Object.keys(f.cal || {}).sort();
  const thisYear = new Date().getFullYear();
  body.querySelector('#fdCal').innerHTML = years.length
    ? `<table><tbody>${years
        .reverse()
        .map((y) => `<tr><td>${y}${Number(y) === thisYear ? ' <span class="faint">ytd</span>' : ''}</td><td class="n ${cls(f.cal[y])}">${fmt.spct(f.cal[y])}</td></tr>`)
        .join('')}</tbody></table>`
    : '<div class="muted">–</div>';

  body.querySelector('#fdPeers').innerHTML = f.peers?.length
    ? `<table><thead><tr><th>Fund</th><th class="n">5Y</th><th class="n">1Y</th><th class="n">3Y</th><th class="n">Vol</th><th></th></tr></thead><tbody>${f.peers
        .map((p) => `<tr class="click" data-peer="${p.c}"><td>${esc(p.n)}</td><td class="n"><b>${fmt.pct(p.p5)}</b></td><td class="n ${cls(p.y1)}">${fmt.pct(p.y1)}</td><td class="n ${cls(p.y3)}">${fmt.pct(p.y3)}</td><td class="n">${fmt.pct(p.vol)}</td><td>${stanceTag(p.stance)}</td></tr>`)
        .join('')}</tbody></table>`
    : '<div class="muted">No peers.</div>';
  body.querySelectorAll('[data-peer]').forEach((x) => x.addEventListener('click', () => openFund(x.dataset.peer)));
}

function shortName(n, max = 26) {
  const s = String(n || '').replace(/\s+Fund$/i, '');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
