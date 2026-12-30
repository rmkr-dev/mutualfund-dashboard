// One-time, Yearly and Withdraw tabs of Simulate. The Monte Carlo runs on the server (plan.js) and
// taxes come from taxcalc.js; this module only renders. Monthly SIP lives in simulate.js, untouched.
import { lineChart } from './charts.js';
import { api, bindEngineSeg, coinUrl, debounce, engineSeg, ENGINES, esc, fmt, getEngine, openFund, state, tag } from './core.js';

const KEY = 'mf-plan-v1';
const TAXKEY = 'mf-tax-profile';
const DEF = {
  lump: { amount: 1000000, years: 5, target: null, basket: '', entry: 'now', harvest: true, real: true },
  yearly: { amount: 200000, years: 10, target: null, basket: '', stepUpPct: 0, harvest: true, real: true },
  swp: { amount: 10000000, years: 30, basket: '', wdMonthly: null, wdInflPct: 6, flex: false, real: true, preset: 'ret' },
};
const RANGES = {
  lump: { min: 100000, max: 10000000, step: 50000, presets: [100000, 500000, 1000000, 2500000, 5000000], ymin: 1, ymax: 40, label: 'Amount, once' },
  yearly: { min: 25000, max: 2500000, step: 25000, presets: [100000, 200000, 500000, 1000000], ymin: 1, ymax: 40, label: 'Amount, every year' },
  swp: { min: 1000000, max: 100000000, step: 500000, presets: [5000000, 10000000, 20000000, 50000000], ymin: 5, ymax: 50, label: 'Corpus today' },
};
const BASKET_OPTS = [
  ['', 'Best fit (auto)'],
  ['park', 'Parking · arbitrage'],
  ['safe', 'Capital-safe'],
  ['hyb', 'Hybrid'],
  ['balanced', 'Balanced'],
  ['target', 'Target mix'],
  ['aggressive', 'Aggressive'],
  ['watchlist', 'Watchlist'],
  ['portfolio', 'My portfolio'],
  ['sample', 'Sandbox sample'],
  ['draft', 'Sandbox draft'],
];
const PRESETS = { ret: { pct: 3.5, years: 30 }, fire: { pct: 3, years: 40 } };

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { lump: { ...DEF.lump, ...v.lump }, yearly: { ...DEF.yearly, ...v.yearly }, swp: { ...DEF.swp, ...v.swp } };
  } catch {
    return JSON.parse(JSON.stringify(DEF));
  }
}
function save(all) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode */
  }
}
function loadTax(s) {
  try {
    const v = JSON.parse(localStorage.getItem(TAXKEY) || 'null');
    if (v && (v.mode === 'slab' || v.mode === 'income')) return v;
  } catch {
    /* ignore */
  }
  return { mode: 'slab', slabPct: s.tax.slabPct, income: 600000, ageBand: 0 };
}
function saveTax(t) {
  try {
    localStorage.setItem(TAXKEY, JSON.stringify(t));
  } catch {
    /* ignore */
  }
}
const yearOf = (day) => new Date(day * 86400000).getUTCFullYear();
const roundW = (x) => Math.max(500, Math.round(x / 500) * 500);

export async function renderPlan(view, mode, head = {}) {
  const s = (state.settings = state.settings || (await api('/settings')));
  const all = load();
  const ui = all[mode];
  const tax = loadTax(s);
  if (ui.target == null) ui.target = s.floorPct;
  if (mode === 'swp' && !(ui.wdMonthly > 0)) ui.wdMonthly = roundW((ui.amount * PRESETS.ret.pct) / 100 / 12);
  const R = RANGES[mode];
  const chip = (k, label, on, attr) => `<button ${attr}="${k}" class="${on ? 'on' : ''}">${label}</button>`;
  view.innerHTML = `
    <div class="page-head"><div><h1>Simulate</h1><div class="tags mt-s" id="plTags">${tag('Monte Carlo · 1,200 paths', 'muted')} ${tag('post-tax', 'muted')} ${tag('estimates, not advice', 'muted')}</div></div>${head.html || ''}</div>
    <div class="sim-layout">
      <div>
        <div class="card">
          <div class="ctrl"><label for="pA">${R.label} <b id="pAl">${fmt.inr(ui.amount)}</b></label>
            <input type="range" id="pA" min="${R.min}" max="${R.max}" step="${R.step}" value="${Math.min(R.max, ui.amount)}"/>
            <div class="row">${R.presets.map((v) => `<button class="btn ghost sm" data-amt="${v}">${fmt.inrShort(v)}</button>`).join('')}</div>
            <input type="number" id="pAn" value="${ui.amount}" min="1000" step="1000" aria-label="Amount in rupees" style="margin-top:6px"/></div>
          <div class="ctrl"><label for="pY">Years <b id="pYl">${ui.years}</b></label><input type="range" id="pY" min="${R.ymin}" max="${R.ymax}" step="1" value="${ui.years}"/></div>
          ${
            mode !== 'swp'
              ? `<div class="ctrl"><label>At least, a year ${tag(`floor ${s.floorPct}%`, 'muted', 'Your Settings floor')}</label>
                  <div class="row"><div class="seg" id="pT">${[5, 7, 9, 11].map((t) => chip(t, t + '%', ui.target === t, 'data-t')).join('')}</div>
                  <input type="number" id="pTc" min="0" max="40" step="0.5" placeholder="other" value="${[5, 7, 9, 11].includes(ui.target) ? '' : ui.target}" aria-label="Custom target, percent a year" style="width:84px"/></div></div>`
              : ''
          }
          ${mode === 'yearly' ? `<div class="ctrl"><label for="pS">Step-up a year <b id="pSl">${ui.stepUpPct}%</b></label><input type="range" id="pS" min="0" max="20" step="1" value="${ui.stepUpPct}"/></div>` : ''}
          ${
            mode === 'lump'
              ? `<div class="ctrl"><label>Entry</label><div class="seg" id="pE">${[
                  ['now', 'Lump now'],
                  ['stp6', 'STP 6m'],
                  ['stp12', 'STP 12m'],
                ]
                  .map(([k, l]) => chip(k, l, ui.entry === k, 'data-e'))
                  .join('')}</div></div>`
              : ''
          }
          ${
            mode === 'swp'
              ? `<div class="ctrl"><label>Plan</label><div class="seg" id="pP">${chip('ret', 'Retiree 3.5% · 30y', ui.preset === 'ret', 'data-p')}${chip('fire', 'FIRE 3% · 40y', ui.preset === 'fire', 'data-p')}</div></div>
                 <div class="ctrl"><label for="pW">Withdraw a month <b id="pWl">${fmt.inr(ui.wdMonthly)}</b></label><input type="range" id="pW" min="1000" max="${Math.max(50000, Math.round((ui.amount * 0.012) / 1000) * 1000)}" step="500" value="${ui.wdMonthly}"/><div class="faint" style="font-size:11.5px" id="pWp"></div></div>
                 <div class="ctrl"><label for="pI">Rises each year <b id="pIl">${ui.wdInflPct}%</b></label><input type="range" id="pI" min="0" max="10" step="0.5" value="${ui.wdInflPct}"/><div>${tag('India CPI 1995–2025 avg 6.4%', 'muted')}</div></div>
                 <label class="chk" style="margin:-4px 0 12px;height:auto;align-items:flex-start"><input type="checkbox" id="pF" ${ui.flex ? 'checked' : ''}/> <span>Flexible: −10% after bad years, +10% after good ${tag('never below 75%', 'muted')}</span></label>`
              : `<label class="chk" style="margin:-4px 0 12px;height:auto" title="Sell and buy back gains within your tax-free limit each financial year"><input type="checkbox" id="pH" ${ui.harvest ? 'checked' : ''}/> Book gains tax-free every year</label>`
          }
          <div class="ctrl"><label for="pB">Basket</label><select id="pB">${BASKET_OPTS.map(([k, l]) => `<option value="${k}" ${(ui.basket || '') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="ctrl"><label>Engine</label>${engineSeg()}</div>
          <div class="ctrl" style="margin-bottom:0"><label>Rupees</label><div class="seg" id="pR">${chip('1', "Today's", ui.real, 'data-r')}${chip('0', 'Future', !ui.real, 'data-r')}</div></div>
        </div>
        <div class="card mt">
          <div class="card-head" style="margin-bottom:8px"><div><h3>Your tax</h3><div class="sub tags mt-s" id="txRules"></div></div></div>
          <label class="radio-row"><input type="radio" name="txm" value="slab" ${tax.mode === 'slab' ? 'checked' : ''}/> I pay tax at
            <select id="txS" aria-label="Your slab" style="width:auto">${[0, 5, 10, 15, 20, 25, 30].map((v) => `<option value="${v}" ${Number(tax.slabPct) === v ? 'selected' : ''}>${v}%</option>`).join('')}</select></label>
          <label class="radio-row"><input type="radio" name="txm" value="income" ${tax.mode === 'income' ? 'checked' : ''}/> Work it out from my yearly income</label>
          <div class="row" style="margin:4px 0 0 24px"><input type="number" id="txI" value="${tax.income}" step="50000" min="0" aria-label="Yearly income in rupees" style="width:130px"/>
            <div class="seg" id="txA">${['below 60', '60–79', '80+'].map((l, i) => chip(i, l, Number(tax.ageBand) === i, 'data-a')).join('')}</div></div>
          <div class="faint" style="font-size:11.5px;margin:4px 0 0 24px">pension, interest, rent · after deductions</div>
          <div id="txOut" class="mt-s" style="font-size:12.5px;line-height:1.7"></div>
        </div>
      </div>
      <div id="plOut">
        <div class="grid g4" id="plK"></div>
        <div class="card mt"><div class="card-head"><div><h3 id="plChartH">Corpus path</h3><div class="sub tags mt-s" id="plSub"></div></div></div><div class="legend" id="plLeg"></div><div id="plChart"></div></div>
        <div class="card mt" id="plFinder"></div>
        ${mode === 'lump' ? '<div class="card mt" id="plStp"></div>' : ''}
        ${mode !== 'swp' ? '<div class="card mt" id="plSplit"></div>' : ''}
        <div class="card mt" id="plTax"></div>
      </div>
    </div>`;
  head.bind?.(view);
  bindEngineSeg(view);
  const $ = (id) => view.querySelector('#' + id);
  const out = $('plOut');
  const store = () => {
    all[mode] = ui;
    save(all);
  };

  let seq = 0;
  const run = async () => {
    const my = ++seq;
    out.style.opacity = '0.55';
    const body = {
      mode,
      amount: ui.amount,
      years: ui.years,
      target: ui.target,
      basket: ui.basket || null,
      engine: getEngine(),
      real: ui.real,
      stepUpPct: ui.stepUpPct,
      entry: ui.entry,
      harvest: ui.harvest,
      wdMonthly: ui.wdMonthly,
      wdInflPct: ui.wdInflPct,
      flex: ui.flex,
      tax,
    };
    let r;
    try {
      r = await api('/simulate/plan', { method: 'POST', body });
    } catch (e) {
      if (my !== seq) return;
      out.style.opacity = '1';
      $('plK').innerHTML = `<div class="card empty" style="grid-column:1/-1">${esc(e.message)}</div>`;
      return;
    }
    if (my !== seq || !document.body.contains(out)) return;
    out.style.opacity = '1';
    if (r.error) {
      $('plK').innerHTML = `<div class="card empty" style="grid-column:1/-1">${esc(r.error)}</div>`;
      return;
    }
    draw(view, r, ui);
  };
  const later = debounce(run, 300);
  const changed = () => {
    store();
    later();
  };

  // Amount
  const setAmount = (v) => {
    ui.amount = Math.max(1000, Math.round(Number(v) || 0));
    $('pAl').textContent = fmt.inr(ui.amount);
    $('pA').value = Math.min(R.max, ui.amount);
    $('pAn').value = ui.amount;
    if (mode === 'swp') {
      $('pW').max = Math.max(50000, Math.round((ui.amount * 0.012) / 1000) * 1000);
      if (ui.preset && PRESETS[ui.preset]) setW(roundW((ui.amount * PRESETS[ui.preset].pct) / 100 / 12), true);
      else wHint();
    }
    changed();
  };
  $('pA').addEventListener('input', (e) => setAmount(e.target.value));
  $('pAn').addEventListener('change', (e) => Number(e.target.value) >= 1000 && setAmount(e.target.value));
  view.querySelectorAll('[data-amt]').forEach((b) => b.addEventListener('click', () => setAmount(b.dataset.amt)));
  // Years
  $('pY').addEventListener('input', (e) => {
    ui.years = Number(e.target.value);
    $('pYl').textContent = ui.years;
    if (mode === 'swp') {
      ui.preset = null;
      view.querySelectorAll('#pP [data-p]').forEach((x) => x.classList.remove('on'));
    }
    changed();
  });
  // Target
  view.querySelectorAll('#pT [data-t]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.target = Number(b.dataset.t);
      $('pTc').value = '';
      view.querySelectorAll('#pT [data-t]').forEach((x) => x.classList.toggle('on', x === b));
      changed();
    }),
  );
  $('pTc')?.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    if (e.target.value === '' || !(v >= 0 && v <= 40)) return;
    ui.target = v;
    view.querySelectorAll('#pT [data-t]').forEach((x) => x.classList.toggle('on', Number(x.dataset.t) === v));
    changed();
  });
  // Step-up, entry, harvest
  $('pS')?.addEventListener('input', (e) => {
    ui.stepUpPct = Number(e.target.value);
    $('pSl').textContent = ui.stepUpPct + '%';
    changed();
  });
  view.querySelectorAll('#pE [data-e]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.entry = b.dataset.e;
      view.querySelectorAll('#pE [data-e]').forEach((x) => x.classList.toggle('on', x === b));
      changed();
    }),
  );
  $('pH')?.addEventListener('change', (e) => {
    ui.harvest = e.target.checked;
    changed();
  });
  // Withdraw controls
  function wHint() {
    const el = $('pWp');
    if (el) el.textContent = `${((ui.wdMonthly * 12) / ui.amount * 100).toFixed(1)}% of the corpus a year`;
  }
  function setW(v, fromPreset) {
    ui.wdMonthly = roundW(v);
    $('pW').value = ui.wdMonthly;
    $('pWl').textContent = fmt.inr(ui.wdMonthly);
    if (!fromPreset) {
      ui.preset = null;
      view.querySelectorAll('#pP [data-p]').forEach((x) => x.classList.remove('on'));
    }
    wHint();
  }
  if (mode === 'swp') {
    wHint();
    $('pW').addEventListener('input', (e) => {
      setW(e.target.value, false);
      changed();
    });
    view.querySelectorAll('#pP [data-p]').forEach((b) =>
      b.addEventListener('click', () => {
        const p = PRESETS[b.dataset.p];
        ui.preset = b.dataset.p;
        ui.years = p.years;
        $('pY').value = p.years;
        $('pYl').textContent = p.years;
        setW((ui.amount * p.pct) / 100 / 12, true);
        view.querySelectorAll('#pP [data-p]').forEach((x) => x.classList.toggle('on', x === b));
        changed();
      }),
    );
    $('pI').addEventListener('input', (e) => {
      ui.wdInflPct = Number(e.target.value);
      $('pIl').textContent = ui.wdInflPct + '%';
      changed();
    });
    $('pF').addEventListener('change', (e) => {
      ui.flex = e.target.checked;
      changed();
    });
  }
  // Basket, rupees
  $('pB').addEventListener('change', (e) => {
    ui.basket = e.target.value;
    changed();
  });
  view.querySelectorAll('#pR [data-r]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.real = b.dataset.r === '1';
      view.querySelectorAll('#pR [data-r]').forEach((x) => x.classList.toggle('on', x === b));
      changed();
    }),
  );
  // Finder rows pick a basket
  $('plFinder').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-k]');
    if (!tr) return;
    ui.basket = tr.dataset.k;
    $('pB').value = ui.basket;
    changed();
  });
  $('plFinder').addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr[data-k]');
    if (!tr || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    ui.basket = tr.dataset.k;
    $('pB').value = ui.basket;
    changed();
  });
  // Tax profile (shared by the three tabs, remembered on this PC)
  const taxChanged = () => {
    saveTax(tax);
    later();
  };
  view.querySelectorAll('input[name=txm]').forEach((x) =>
    x.addEventListener('change', () => {
      tax.mode = x.value;
      taxChanged();
    }),
  );
  $('txS').addEventListener('change', (e) => {
    tax.slabPct = Number(e.target.value);
    tax.mode = 'slab';
    view.querySelector('input[name=txm][value=slab]').checked = true;
    taxChanged();
  });
  $('txI').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    if (!(v >= 0)) return;
    tax.income = v;
    tax.mode = 'income';
    view.querySelector('input[name=txm][value=income]').checked = true;
    taxChanged();
  });
  view.querySelectorAll('#txA [data-a]').forEach((b) =>
    b.addEventListener('click', () => {
      tax.ageBand = Number(b.dataset.a);
      tax.mode = 'income';
      view.querySelector('input[name=txm][value=income]').checked = true;
      view.querySelectorAll('#txA [data-a]').forEach((x) => x.classList.toggle('on', x === b));
      taxChanged();
    }),
  );
  const onEngine = () => {
    if (document.body.contains(out)) run();
    else window.removeEventListener('engine-changed', onEngine);
  };
  window.addEventListener('engine-changed', onEngine);
  await run();
}

/* ---------------------------------------------------------------- drawing */

function draw(view, r, ui) {
  const $ = (id) => view.querySelector('#' + id);
  const mode = r.mode;
  const T = r.years;
  const x = r.baskets.find((b) => b.key === r.selected);
  const res = r.result;
  const best = r.baskets.find((b) => b.key === r.best);
  const bestTag = x.key === r.best ? ' ' + tag('best fit', 'good') : '';
  const money = (v) => fmt.inrShort(v);
  const p = r.profile;

  // Tax panel
  const ex = p.room - (p.shield || 0);
  $('txOut').innerHTML =
    p.mode === 'slab'
      ? `${tag(p.slabPct + '% slab', '')} FD interest taxed ${fmt.pct(p.slabPct * 1.04, 1)} · equity gains ${money(ex)} a year tax-free, then 12.5%`
      : `New ${fmt.inr(p.compare.newTax)} · Old ${fmt.inr(p.compare.oldTax)} ${tag(p.regime + ' regime is cheaper', 'good')}<br/>${tag(p.slabPct + '% slab', '')} tax-free gains a year <b>${money(p.room)}</b>${p.shield ? ' ' + tag(`${money(ex)} + ${money(p.shield)} unused exemption`, 'blend') : ''}`;
  const rl = r.rules || {};
  $('txRules').innerHTML = `${tag('rules FY ' + rl.taxYear, 'muted', `Verified ${rl.verifiedOn || '–'}`)} ${rl.checkedAt ? tag('checked ' + fmt.ago(rl.checkedAt), 'muted') : tag('weekly check', 'muted', 'Claude checks official sources weekly')} ${rl.pending ? `<a href="#/settings">${tag('update ready', 'warn')}</a>` : ''}`;

  // KPIs
  if (mode === 'swp') {
    $('plK').innerHTML = `
      <div class="card stat"><div class="label">Chance it lasts ${T}y</div><div class="value ${x.chance >= 80 ? 'up' : x.chance < 50 ? 'down' : ''}">${x.chance}%</div><div class="tags mt-s">${tag(x.name, '')}${bestTag}</div></div>
      <div class="card stat"><div class="label">Safe a month (80%)</div><div class="value sm">${fmt.inr(res.safeMonthly)}</div><div class="note">${fmt.pct(res.safePct, 1)} a year · research 2.8–3.5%</div></div>
      <div class="card stat"><div class="label">${r.flex ? 'Leanest year · 1 in 10' : `Left after ${T}y · middle`}</div><div class="value sm">${r.flex ? money(x.low) + '/mo' : money(x.left)}</div><div class="note">${r.real ? "today's ₹" : 'future ₹'}${res.netYear1 != null ? ` · year-1 net ${money(res.netYear1)}/mo` : ''}</div></div>
      <div class="card stat"><div class="label">Bad case · 1 in 10</div><div class="value sm ${x.runs ? 'down' : 'up'}">${x.runs ? `runs out y${x.runs}` : 'lasts'}</div><div class="note">FD: ${res.fdDeadYear ? `runs out y${res.fdDeadYear}` : 'lasts'}</div></div>`;
  } else {
    const post = r.harvest ? x.postTaxHarvest : x.postTax;
    const gap = post - res.fd[T];
    $('plK').innerHTML = `
      <div class="card stat"><div class="label">Chance ≥ ${fmt.num(r.target, r.target % 1 ? 1 : 0)}% a year</div><div class="value ${x.chance >= 80 ? 'up' : x.chance < 50 ? 'down' : ''}">${x.chance}%</div><div class="tags mt-s">${tag(x.name, '')}${bestTag}</div></div>
      <div class="card stat"><div class="label">Middle · after tax</div><div class="value sm" style="color:var(--blend)">${money(post)}</div><div class="note">${fmt.pct(x.rate.p50)} a year${r.harvest ? ` · exit-only ${money(x.postTax)}` : ''}</div></div>
      <div class="card stat"><div class="label">Bad case · 1 in 10</div><div class="value sm">${money(x.p10)}</div><div class="note">${fmt.pct(x.rate.p10)} a year · loss ${x.loss}% · dip −${x.dip}%</div></div>
      <div class="card stat"><div class="label">vs FD after tax</div><div class="value sm ${gap >= 0 ? 'up' : 'down'}">${gap >= 0 ? '+' : ''}${money(gap)}</div><div class="note">FD ${money(res.fd[T])} at ${fmt.pct(r.fdRatePct, 1)}</div></div>`;
  }

  // Chart
  const xs = Array.from({ length: T + 1 }, (_, i) => i);
  const eng = ENGINES[r.engine];
  $('plSub').innerHTML = `${tag(`${eng.label} ${r.horizonUsed}Y · E ${fmt.pct(x.E)}`, eng.cls)} ${tag(`σ ${fmt.pct(x.sigma)}`, '')} ${tag(r.real ? `today's ₹ · ${fmt.pct(r.inflationPct, 1)} inflation` : 'future ₹', 'muted')} ${x.belowFloor ? tag(`below ${r.floorPct}% floor`, 'warn') : ''}`;
  const legend = (items) => items.map(([c, l]) => `<span><i style="background:${c}"></i>${l}</span>`).join('');
  const series = [{ name: 'Middle', x: xs, y: res.band.p50, color: 'var(--blend)' }];
  if (mode === 'swp') {
    $('plChartH').textContent = 'Corpus left';
    $('plLeg').innerHTML = legend([
      ['var(--blend)', 'Middle'],
      ['color-mix(in srgb, var(--blend) 22%, transparent)', '1 in 10 to 9 in 10'],
      ['var(--s4)', 'FD, same withdrawals'],
    ]);
    series.push({ name: 'FD', x: xs, y: res.fd, color: 'var(--s4)' });
  } else {
    $('plChartH').textContent = 'Corpus path';
    $('plLeg').innerHTML = legend([
      ['var(--blend)', 'Middle'],
      ['color-mix(in srgb, var(--blend) 22%, transparent)', '1 in 10 to 9 in 10'],
      ['var(--text-3)', `Your ${fmt.num(r.target, r.target % 1 ? 1 : 0)}% path`],
      ['var(--s4)', 'FD after tax'],
      ['var(--neutral-series)', 'Invested'],
    ]);
    series.push({ name: `${fmt.num(r.target, 1)}% path`, x: xs, y: res.targetPath, color: 'var(--text-3)', dash: '6 4' }, { name: 'FD', x: xs, y: res.fd, color: 'var(--s4)' }, { name: 'Invested', x: xs, y: res.invested, color: 'var(--neutral-series)', dash: '2 3' });
  }
  lineChart($('plChart'), {
    height: 280,
    xType: 'num',
    xFmt: (v) => (v === 0 ? 'now' : `${v}y`),
    tipTitle: (v) => (v === 0 ? 'Now' : `Year ${v}`),
    yFmt: (v) => fmt.inrShort(v),
    endLabels: true,
    band: { x: xs, lo: res.band.p10, hi: res.band.p90, loName: '1 in 10', hiName: '9 in 10', color: 'color-mix(in srgb, var(--blend) 18%, transparent)' },
    series,
    ariaLabel: `${x.name}: middle ${money(res.band.p50[T])} after ${T} years, bad case ${money(res.band.p10[T])}, good case ${money(res.band.p90[T])}`,
  });

  // Basket finder
  const head =
    mode === 'swp'
      ? ['Lasts', 'Left · middle', 'Bad case', 'Dip', 'σ']
      : mode === 'lump'
        ? ['Chance', 'Middle a yr', 'Bad a yr', 'Dip', 'σ']
        : ['Chance', 'Middle', 'Bad case', 'Dip', 'σ'];
  const cells = (b) =>
    mode === 'swp'
      ? [`${b.chance}%`, money(b.left), b.runs ? `y${b.runs}` : 'lasts', `−${b.dip}%`, fmt.pct(b.sigma)]
      : mode === 'lump'
        ? [`${b.chance}%`, fmt.pct(b.rate.p50), fmt.pct(b.rate.p10), `−${b.dip}%`, fmt.pct(b.sigma)]
        : [`${b.chance}%`, money(b.p50), money(b.p10), `−${b.dip}%`, fmt.pct(b.sigma)];
  const goal = mode === 'swp' ? `lasts ${T} years` : `≥ ${fmt.num(r.target, r.target % 1 ? 1 : 0)}% over ${T} years`;
  $('plFinder').innerHTML = `<div class="card-head"><div><h3>Which basket ${mode === 'swp' ? `lasts ${T} years` : `for ${goal}`}?</h3><div class="sub tags mt-s">${tag('best fit = calmest with ≥ 80% chance', 'muted')} ${best && best.chance < 80 ? tag('none reach 80%: highest chance', 'warn') : ''}</div></div></div>
    <div class="table-wrap" style="border:0"><table><thead><tr><th>Basket</th>${head.map((h) => `<th class="n">${h}</th>`).join('')}</tr></thead><tbody>${r.baskets
      .map(
        (b) => `<tr data-k="${b.key}" tabindex="0" role="button" aria-pressed="${b.key === r.selected}" class="click ${b.key === r.selected ? 'sel' : ''}">
          <td><div><b style="font-weight:600">${esc(b.name)}</b> <span class="faint" style="font-size:12px">${esc(b.desc)}</span></div><div class="tags" style="margin-top:3px">${b.key === r.best ? tag('best fit', 'good') : ''} ${b.belowFloor ? tag('below floor', 'warn', `A fund here projects under your ${r.floorPct}% floor`) : ''} ${b.personal ? tag('yours', 'blend') : ''}</div></td>
          ${cells(b)
            .map((c) => `<td class="n">${c}</td>`)
            .join('')}</tr>`,
      )
      .join('')}</tbody></table></div>
    <div class="faint mt-s" style="font-size:12px" id="plHist"></div>`;
  const h = res.history;
  const hist = $('plHist');
  if (!h) hist.textContent = '';
  else if (!h.n) hist.innerHTML = `${tag('history', 'muted')} not enough data for ${mode === 'swp' ? '' : T + '-year '}periods yet (these funds since ${yearOf(h.from)})`;
  else if (mode === 'swp') hist.innerHTML = `${tag('history', 'muted')} ${yearOf(h.from)}–${yearOf(h.to)}: this plan from ${esc(x.name)} over ${h.years} years lasted in ${h.lastedPct}% of starts · money left ${h.leftMedianPct}% (middle), ${h.leftWorstPct}% (worst) of today's value`;
  else hist.innerHTML = `${tag('history', 'muted')} ${yearOf(h.from)}–${yearOf(h.to)}: ${esc(x.name)} beat ${fmt.num(r.target, r.target % 1 ? 1 : 0)}% a year in ${h.beatPct}% of ${T}-year periods · lost money in ${h.lossPct}%${h.medianRate != null ? ` · middle ${fmt.pct(h.medianRate)}, worst ${fmt.pct(h.worstRate)}` : ''}`;

  // Lump now vs STP
  if (mode === 'lump' && res.stp) {
    const bestMid = Math.max(...res.stp.map((e) => e.p50));
    const bestBad = Math.max(...res.stp.map((e) => e.p10));
    $('plStp').innerHTML = `<div class="card-head"><div><h3>Lump now or stagger (STP)?</h3><div class="sub tags mt-s">${tag('parked in arbitrage, moved monthly', 'muted')} ${tag('research: lump wins ~2 in 3', 'muted', 'Vanguard 1976–2022; app data 2013–26: STP 6m won 39%')}</div></div></div>
      <table><thead><tr><th>Entry</th><th class="n">Chance</th><th class="n">Middle</th><th class="n">Bad case</th><th class="n">Loss</th><th></th></tr></thead><tbody>${res.stp
        .map((e) => `<tr class="${(e.months === 0 && r.entry === 'now') || (e.months === 6 && r.entry === 'stp6') || (e.months === 12 && r.entry === 'stp12') ? 'sel' : ''}"><td>${e.months ? `STP ${e.months} months` : 'Lump now'}</td><td class="n">${e.chance}%</td><td class="n">${money(e.p50)}</td><td class="n">${money(e.p10)}</td><td class="n">${e.loss}%</td><td>${e.p50 === bestMid ? tag('most growth', 'good') : ''} ${e.p10 === bestBad && e.months ? tag('cushion', 'blend') : ''}</td></tr>`)
        .join('')}</tbody></table>`;
  }

  // Split
  if (mode !== 'swp' && res.split) {
    $('plSplit').innerHTML = `<div class="card-head"><div><h3>${mode === 'lump' ? `Invest ${money(r.amount)} as` : `Each year, ${money(r.amount)} as`}</h3><div class="sub tags mt-s">${tag(x.name, '')} ${tag(`rounded to ₹${mode === 'lump' ? '1,000' : '500'}`, 'muted')}</div></div></div>
      <table><thead><tr><th>Fund</th><th class="n">Weight</th><th class="n">Amount</th><th class="n">${ENGINES[r.engine].label} ${r.horizonUsed}Y</th><th></th></tr></thead><tbody>${res.split
        .map((l) => {
          const f = x.funds.find((z) => z.code === l.code);
          return `<tr class="click" data-open="${l.code}"><td>${esc(l.name)}</td><td class="n">${fmt.pct(l.w, 0)}</td><td class="n"><b>${fmt.inr(l.amount)}</b></td><td class="n">${fmt.pct(f?.E)}</td><td>${l.isin ? `<a class="coin-link" href="${coinUrl(l.isin)}" target="_blank" rel="noopener noreferrer">Coin ↗</a>` : ''}</td></tr>`;
        })
        .join('')}</tbody></table>`;
    $('plSplit')
      .querySelectorAll('[data-open]')
      .forEach((tr) =>
        tr.addEventListener('click', (e) => {
          if (e.target.closest('a')) return;
          openFund(tr.dataset.open);
        }),
      );
  }

  // Year-by-year tax
  const rows = res.taxRows || [];
  const pick = rows.filter((x) => T <= 10 || [1, 2, 3, 5].includes(x.y) || x.y % 5 === 0 || x.y === rows[rows.length - 1].y);
  const sum = (k) => rows.reduce((a, x) => a + (x[k] || 0), 0);
  if (mode === 'swp') {
    $('plTax').innerHTML = `<div class="card-head"><div><h3>Tax, year by year</h3><div class="sub tags mt-s">${tag('middle path · future ₹', 'muted')} ${tag('only the gain part of a withdrawal is taxed', 'muted')}</div></div></div>
      <div class="table-wrap" style="border:0"><table><thead><tr><th>Year</th><th class="n">Withdrawn</th><th class="n">Gain part</th><th class="n">Tax</th><th class="n">Net</th><th class="n">FD tax, same money</th></tr></thead><tbody>${pick
        .map((x) => `<tr><td>${x.y}</td><td class="n">${money(x.withdrawn)}</td><td class="n">${money(x.gain)}</td><td class="n">${money(x.tax)}</td><td class="n">${money(x.net)}</td><td class="n">${money(x.fdTax)}</td></tr>`)
        .join('')}</tbody><tfoot><tr><td><b>Total</b></td><td class="n"><b>${money(sum('withdrawn'))}</b></td><td class="n">${money(sum('gain'))}</td><td class="n"><b>${money(sum('tax'))}</b></td><td class="n">${money(sum('net'))}</td><td class="n"><b>${money(sum('fdTax'))}</b></td></tr></tfoot></table></div>`;
  } else {
    $('plTax').innerHTML = `<div class="card-head"><div><h3>Tax, year by year</h3><div class="sub tags mt-s">${tag('middle path · future ₹', 'muted')} ${r.harvest ? tag(`book up to ${money(p.room)} a year tax-free`, 'blend') : tag('pay at exit only', 'muted')}</div></div></div>
      <div class="table-wrap" style="border:0"><table><thead><tr><th>Year</th><th class="n">Value</th><th class="n">Booked tax-free</th><th class="n">Tax</th><th class="n">FD tax</th></tr></thead><tbody>${pick
        .map((x) => `<tr><td>${x.y}${x.y === T ? ' · exit' : ''}</td><td class="n">${money(x.value)}</td><td class="n">${x.booked ? money(x.booked) : '–'}</td><td class="n">${money(x.tax)}</td><td class="n">${money(x.fdTax)}</td></tr>`)
        .join('')}</tbody><tfoot><tr><td><b>Total</b></td><td></td><td class="n"><b>${money(sum('booked'))}</b></td><td class="n"><b>${money(sum('tax'))}</b></td><td class="n"><b>${money(sum('fdTax'))}</b></td></tr></tfoot></table></div>`;
  }
}
