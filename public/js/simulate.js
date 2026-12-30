// Simulate: Monthly SIP (below, unchanged) plus One-time, Yearly and Withdraw tabs (simplan.js).
// What-if SIP & goal simulator: monthly SIP, step-up, horizon, target, basket, engine,
// nominal vs real rupees, against a fixed deposit taxed at your slab.
import { lineChart } from './charts.js';
import { api, bindEngineSeg, debounce, engineSeg, ENGINES, esc, fmt, getEngine, openFund, state, tag } from './core.js';
import { renderPlan } from './simplan.js';

const MODES = [
  ['sip', 'Monthly SIP'],
  ['lump', 'One-time'],
  ['yearly', 'Yearly'],
  ['swp', 'Withdraw'],
];
function simMode() {
  try {
    const m = localStorage.getItem('mf-sim-mode');
    if (MODES.some(([k]) => k === m)) return m;
  } catch {
    /* private mode */
  }
  return 'sip';
}

export async function renderSimulate(view) {
  const mode = simMode();
  const head = {
    html: `<div class="seg" id="simModes" role="tablist" aria-label="Simulate mode">${MODES.map(([k, l]) => `<button data-simmode="${k}" role="tab" aria-selected="${k === mode}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>`,
    bind: (root) =>
      root.querySelectorAll('[data-simmode]').forEach((b) =>
        b.addEventListener('click', () => {
          if (b.dataset.simmode === simMode()) return;
          try {
            localStorage.setItem('mf-sim-mode', b.dataset.simmode);
          } catch {
            /* ignore */
          }
          renderSimulate(view);
        }),
      ),
  };
  return mode === 'sip' ? renderSip(view, head) : renderPlan(view, mode, head);
}

const ui = { monthly: null, stepUpPct: null, years: null, target: null, basket: 'target', real: true };
const BASKETS = [
  ['target', 'Target mix'],
  ['conservative', 'Conservative'],
  ['balanced', 'Balanced'],
  ['aggressive', 'Aggressive'],
  ['watchlist', 'Watchlist'],
  ['portfolio', 'My portfolio'],
  ['sample', 'Sandbox sample'],
  ['draft', 'Sandbox draft'],
];

async function renderSip(view, head = {}) {
  const s = (state.settings = state.settings || (await api('/settings')));
  ui.monthly ??= s.monthly.default;
  ui.stepUpPct ??= s.sim.stepUpPct;
  ui.years ??= s.goal.horizonYears;
  ui.target ??= s.sim.targetCorpus;
  const maxM = Math.max(100000, s.monthly.max * 2);
  view.innerHTML = `
    <div class="page-head"><div><h1>Simulate</h1><div class="tags mt-s">${tag('Monte Carlo · 2,000 paths', 'muted')} ${tag('post-tax', 'muted')} ${tag(`FD at ${s.tax.slabPct}% slab`, 'muted')}</div></div>${head.html || ''}</div>
    <div class="sim-layout">
      <div class="card">
        <div class="ctrl"><label>Monthly SIP <b id="lM">${fmt.inr(ui.monthly)}</b></label><input type="range" id="iM" min="1000" max="${maxM}" step="${s.monthly.roundTo || 500}" value="${ui.monthly}"/>
          <div class="row">${[s.monthly.min, s.monthly.default, s.monthly.max].map((v) => `<button class="btn ghost sm" data-m="${v}">${fmt.inrShort(v)}</button>`).join('')}</div></div>
        <div class="ctrl"><label>Annual step-up <b id="lS">${ui.stepUpPct}%</b></label><input type="range" id="iS" min="0" max="20" step="1" value="${ui.stepUpPct}"/></div>
        <div class="ctrl"><label>Years <b id="lY">${ui.years}</b></label><input type="range" id="iY" min="1" max="40" step="1" value="${ui.years}"/></div>
        <div class="ctrl"><label>Target corpus <b id="lT">${fmt.inrShort(ui.target)}</b></label><input type="number" id="iT" value="${ui.target}" step="100000" min="0"/></div>
        <div class="ctrl"><label>Basket</label><select id="iB">${BASKETS.map(([k, l]) => `<option value="${k}" ${ui.basket === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="ctrl"><label>Engine</label>${engineSeg()}</div>
        <div class="ctrl"><label>Rupees</label><div class="seg" id="iR"><button data-r="1" class="${ui.real ? 'on' : ''}" title="Today's money (after ${s.sim.inflationPct}% inflation)">Real</button><button data-r="0" class="${ui.real ? '' : 'on'}">Nominal</button></div></div>
      </div>
      <div>
        <div class="grid g4" id="simK"></div>
        <div class="card mt"><div class="card-head"><div><h3>Corpus path</h3><div class="sub tags mt-s" id="simSub"></div></div></div>
          <div class="legend"><span><i style="background:var(--blend)"></i>P50</span><span><i class="sw" style="background:color-mix(in srgb, var(--blend) 20%, transparent)"></i>P10–P90</span><span><i style="background:var(--neutral-series)"></i>Invested</span><span><i style="background:var(--s4)"></i>FD after tax</span></div>
          <div id="simChart"></div></div>
        <div class="card mt"><div class="card-head"><div><h3>Monthly split</h3><div class="sub" id="simSplitSub"></div></div></div><div id="simSplit"></div></div>
      </div>
    </div>`;
  head.bind?.(view);
  bindEngineSeg(view);
  const run = debounce(() => runSim(view), 250);
  const bindRange = (id, key, label, f) =>
    view.querySelector(id).addEventListener('input', (e) => {
      ui[key] = Number(e.target.value);
      view.querySelector(label).textContent = f(ui[key]);
      run();
    });
  bindRange('#iM', 'monthly', '#lM', (v) => fmt.inr(v));
  bindRange('#iS', 'stepUpPct', '#lS', (v) => v + '%');
  bindRange('#iY', 'years', '#lY', (v) => String(v));
  view.querySelector('#iT').addEventListener('input', (e) => {
    ui.target = Number(e.target.value) || 0;
    view.querySelector('#lT').textContent = fmt.inrShort(ui.target);
    run();
  });
  view.querySelectorAll('[data-m]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.monthly = Number(b.dataset.m);
      view.querySelector('#iM').value = ui.monthly;
      view.querySelector('#lM').textContent = fmt.inr(ui.monthly);
      run();
    }),
  );
  view.querySelector('#iB').addEventListener('change', (e) => {
    ui.basket = e.target.value;
    run();
  });
  view.querySelectorAll('#iR [data-r]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.real = b.dataset.r === '1';
      view.querySelectorAll('#iR [data-r]').forEach((x) => x.classList.toggle('on', x === b));
      run();
    }),
  );
  const onEngine = () => {
    if (document.body.contains(view.querySelector('#simChart'))) run();
    else window.removeEventListener('engine-changed', onEngine);
  };
  window.addEventListener('engine-changed', onEngine);
  await runSim(view);
}

async function runSim(view) {
  const eng = getEngine();
  let r;
  try {
    r = await api('/simulate', { method: 'POST', body: { ...ui, engine: eng } });
  } catch (e) {
    view.querySelector('#simK').innerHTML = `<div class="card empty" style="grid-column:1/-1">${esc(e.message)}</div>`;
    return;
  }
  if (r.error) {
    view.querySelector('#simK').innerHTML = `<div class="card empty" style="grid-column:1/-1">${esc(r.error)}</div>`;
    view.querySelector('#simChart').innerHTML = '';
    view.querySelector('#simSplit').innerHTML = '';
    return;
  }
  const inv = r.invested[r.years];
  const fd = r.fd[r.years];
  const gain = r.final.postTaxP50 - fd;
  view.querySelector('#simK').innerHTML = `
    <div class="card stat"><div class="label">Invested</div><div class="value sm">${fmt.inrShort(inv)}</div><div class="note">${r.real ? "today's ₹" : 'nominal'}</div></div>
    <div class="card stat"><div class="label">P50 corpus · after tax</div><div class="value sm" style="color:var(--blend)">${fmt.inrShort(r.final.postTaxP50)}</div><div class="note">P10 ${fmt.inrShort(r.final.p10)} · P90 ${fmt.inrShort(r.final.p90)}</div></div>
    <div class="card stat"><div class="label">Goal ${fmt.inrShort(r.target)}</div><div class="value sm ${r.hit >= 70 ? 'up' : r.hit < 40 ? 'down' : ''}">${r.hit == null ? '–' : r.hit + '%'}</div><div class="note">chance to reach</div></div>
    <div class="card stat"><div class="label">vs FD after tax</div><div class="value sm ${gain >= 0 ? 'up' : 'down'}">${gain >= 0 ? '+' : ''}${fmt.inrShort(gain)}</div><div class="note">${r.beatFd}% of paths beat FD ${fmt.inrShort(fd)}</div></div>`;
  view.querySelector('#simSub').innerHTML = `${tag(`${ENGINES[r.engine].label} ${r.horizonUsed}Y · E ${fmt.pct(r.E)}`, ENGINES[r.engine].cls)} ${tag(`σ ${fmt.pct(r.sigma)}`, '')} ${tag(`FD ${fmt.pct(r.fdNetPct)} net`, 'muted')} ${r.startValue ? tag(`start ${fmt.inrShort(r.startValue)}`, 'muted') : ''} ${r.basket === 'sample' || r.basket === 'draft' ? tag('sandbox', 'sandbox') : ''}`;
  const xs = Array.from({ length: r.years + 1 }, (_, i) => i);
  lineChart(view.querySelector('#simChart'), {
    height: 300,
    xType: 'num',
    xFmt: (v) => (v === 0 ? 'now' : `${v}y`),
    tipTitle: (x) => (x === 0 ? 'Now' : `Year ${x}`),
    yFmt: (v) => fmt.inrShort(v),
    endLabels: true,
    refLine: r.target ? { y: r.target, label: `goal ${fmt.inrShort(r.target)}` } : null,
    band: { x: xs, lo: r.band.p10, hi: r.band.p90, loName: 'P10', hiName: 'P90', color: 'color-mix(in srgb, var(--blend) 18%, transparent)' },
    series: [
      { name: 'P50', x: xs, y: r.band.p50, color: 'var(--blend)' },
      { name: 'Invested', x: xs, y: r.invested, color: 'var(--neutral-series)', dash: '4 4' },
      { name: 'FD', x: xs, y: r.fd, color: 'var(--s4)' },
    ],
    ariaLabel: 'Simulated corpus over time',
  });
  view.querySelector('#simSplitSub').innerHTML = tag(`rounded to ₹${state.settings.monthly.roundTo}`, 'muted');
  view.querySelector('#simSplit').innerHTML = `<table><thead><tr><th>Fund</th><th>Bucket</th><th class="n">Weight</th><th class="n">${ENGINES[r.engine].label} E</th><th class="n">Monthly</th></tr></thead><tbody>${r.split
    .map((l) => {
      const f = r.funds.find((x) => x.code === l.code);
      return `<tr class="click" data-open="${l.code}"><td>${esc(l.name)}</td><td class="muted">${esc(l.label)}</td><td class="n">${fmt.pct(f?.w, 0)}</td><td class="n">${fmt.pct(f?.E)}</td><td class="n"><b>${fmt.inr(l.amount)}</b></td></tr>`;
    })
    .join('')}</tbody></table>`;
  view.querySelectorAll('[data-open]').forEach((x) => x.addEventListener('click', () => openFund(x.dataset.open)));
}
