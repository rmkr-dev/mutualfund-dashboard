// Portfolio: real book (Zerodha Console uploads) or isolated sandbox (sample / manual draft).
// Holdings + drift, no-sell monthly plan, tax-smart sell planner (Feature 6) + Rs 1.2L goal,
// health checks, history & uploads.
import { lineChart } from './charts.js';
import { api, BUCKETS, cls, coinUrl, esc, fmt, modal, openFund, searchBox, stanceTag, state, tag, toast } from './core.js';

let tab = 'overview';
let planAmount = null;
let raiseAmt = 100000;

const BOOK_LABEL = { real: 'Real', sample: 'Sample', draft: 'Draft' };

export async function renderPortfolio(view) {
  view.innerHTML = '<div class="card"><div class="skel" style="width:40%"></div><div class="skel mt"></div></div>';
  if (!state.settings) state.settings = await api('/settings');
  const data = await api('/portfolio');
  const { pf } = data;
  const book = data.book;
  const sbx = book !== 'real';
  const head = `
    <div class="page-head">
      <div><h1>Portfolio</h1><div class="tags mt-s">${sbx ? tag('sandbox', 'sandbox') + ' ' + tag('isolated from uploads', 'muted') : pf.asOf ? tag(`as of ${fmt.iso(pf.asOf)}`, 'muted') : ''} ${pf.navDay ? tag(`NAV ${fmt.day(pf.navDay)}`, 'muted') : ''}</div></div>
      <div class="row">
        <div class="seg mode-seg" id="pfBook">${['real', 'sample', 'draft'].map((b) => `<button data-b="${b}" class="${book === b ? 'on' : ''} ${b !== 'real' ? 'sbx' : ''}">${BOOK_LABEL[b]}</button>`).join('')}</div>
        ${!sbx ? `<button class="btn ghost" id="pfUpload">Upload</button><button class="btn ai" id="pfReview" ${state.status?.ai?.job ? 'disabled' : ''}>✦ Review</button>` : ''}
        ${book === 'draft' ? '<button class="btn ghost" id="pfDraftEdit">Edit draft</button>' : ''}
        ${book === 'sample' ? '<button class="btn ghost" id="pfSampleReset" title="Re-pick the sample funds">Re-pick</button>' : ''}
      </div>
    </div>`;
  const bindHead = () => {
    view.querySelectorAll('#pfBook [data-b]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (b.dataset.b === book) return;
        await api('/portfolio/book', { method: 'POST', body: { book: b.dataset.b } });
        window.dispatchEvent(new Event('data-changed'));
      }),
    );
    view.querySelector('#pfUpload')?.addEventListener('click', () => uploadModal());
    view.querySelector('#pfReview')?.addEventListener('click', async (e) => {
      try {
        await api('/ai/portfolio', { method: 'POST', body: {} });
        e.target.disabled = true;
        toast('Claude is reviewing (2–5 min)');
        window.dispatchEvent(new Event('kick-poll'));
      } catch (err) {
        toast(err.message, 'err', 9000);
      }
    });
    view.querySelector('#pfDraftEdit')?.addEventListener('click', () => draftModal());
    view.querySelector('#pfSampleReset')?.addEventListener('click', async () => {
      await api('/sandbox/sample/reset', { method: 'POST' });
      window.dispatchEvent(new Event('data-changed'));
    });
  };

  if (!pf.holdings.length) {
    if (book === 'draft') {
      view.innerHTML = head + `<div class="sbx-banner">${tag('sandbox', 'sandbox')} <span class="muted">Draft is empty</span></div><div id="pfDraftInline"></div>`;
      bindHead();
      draftEditor(view.querySelector('#pfDraftInline'));
      return;
    }
    if (book === 'real') {
      view.innerHTML = head + emptyChoices();
      bindHead();
      bindDrop(view);
      view.querySelector('#pfTrySample').onclick = async () => {
        await api('/portfolio/book', { method: 'POST', body: { book: 'sample' } });
        window.dispatchEvent(new Event('data-changed'));
      };
      view.querySelector('#pfTryDraft').onclick = async () => {
        await api('/portfolio/book', { method: 'POST', body: { book: 'draft' } });
        window.dispatchEvent(new Event('data-changed'));
      };
      return;
    }
  }

  const t = pf.totals;
  view.innerHTML =
    head +
    (sbx ? `<div class="sbx-banner">${tag('sandbox', 'sandbox')} <span class="muted" style="font-size:12.5px">${book === 'sample' ? '₹6L demo · 36 SIPs at real NAVs' : 'your what-if draft'} · uploading a real file exits sandbox</span></div>` : '') +
    `<div class="grid g4" id="pfK"></div>
    <div class="card hero-ai mt" id="pfAi" ${sbx ? 'hidden' : ''}></div>
    <div class="subtabs" role="tablist">${[
      ['overview', 'Holdings'],
      ['plan', 'Plan'],
      ['sell', 'Sell & tax'],
      ['health', `Health${data.health.score != null ? ` · ${data.health.score}` : ''}`],
      ...(sbx ? [] : [['history', 'History']]),
    ]
      .map(([k, l]) => `<button data-t="${k}" class="${tab === k ? 'on' : ''}" role="tab">${l}</button>`)
      .join('')}</div>
    <div id="pfBody"></div>`;
  bindHead();
  if (sbx && tab === 'history') tab = 'overview';
  view.querySelector('#pfK').innerHTML = `
    <div class="card stat"><div class="label">Value</div><div class="value">${fmt.inr(t.value)}</div><div class="delta ${cls(t.dayChange)}">${fmt.inr(t.dayChange)} day</div><div class="note">${t.funds} funds</div></div>
    <div class="card stat"><div class="label">Gain</div><div class="value ${cls(t.gain)}">${fmt.inr(t.gain)}</div><div class="delta ${cls(t.gainPct)}">${fmt.spct(t.gainPct)} on ${fmt.inrShort(t.invested)}</div><div class="note">${t.ltGain > 0 ? `${fmt.inrShort(t.ltGain)} long-term equity` : '–'}</div></div>
    <div class="card stat"><div class="label">${t.xirr != null ? 'XIRR' : 'Expected 5Y'}</div><div class="value">${t.xirr != null ? fmt.pct(t.xirr) : fmt.pct(t.expected?.[5])}</div><div class="tags mt-s">${t.xirr != null ? tag(`5Y ahead ${fmt.pct(t.expected?.[5])}`, 'blend') : tag('upload tradebook for XIRR', 'muted')}${t.xirr != null && !t.xirrComplete ? ' ' + tag('partial', 'muted') : ''}</div></div>
    <div class="card stat" id="pfTaxK"><div class="label">Tax-free ${fmt.inrShort(state.settings.goal.annualTaxFreeTarget)}</div><div class="value sm"><span class="spinner"></span></div></div>`;
  api('/plan/sell')
    .then((sp) => {
      const ready = sp.holdings.reduce((a, h) => a + (h.tax === 'equity' ? Math.max(0, Math.min(h.ltGain, sp.exemption.left)) : 0), 0);
      const el = view.querySelector('#pfTaxK');
      if (el) el.innerHTML = `<div class="label">Tax-free · ${esc(sp.fy.label)}</div><div class="value sm">${fmt.inrShort(Math.min(ready, sp.exemption.left))} <span class="muted" style="font-size:12px">ready</span></div><div class="tags mt-s">${tag(`${fmt.inrShort(sp.exemption.used)} booked`, 'muted')} ${tag(`${fmt.inrShort(sp.exemption.left)} left`, 'good')} ${tag(`${sp.fy.daysLeft}d`, sp.fy.daysLeft < 60 ? 'warn' : 'muted')}</div>`;
    })
    .catch(() => {});
  if (!sbx) drawReview(view.querySelector('#pfAi'), data.review);
  const body = view.querySelector('#pfBody');
  const show = () => {
    view.querySelectorAll('.subtabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    const fn = { overview: drawOverview, plan: drawPlan, sell: drawSell, health: drawHealth, history: drawHistory }[tab];
    Promise.resolve(fn(body, data)).catch((e) => (body.innerHTML = `<div class="card empty">${esc(e.message)}</div>`));
  };
  view.querySelectorAll('.subtabs button').forEach((b) =>
    b.addEventListener('click', () => {
      tab = b.dataset.t;
      show();
    }),
  );
  show();
}

function emptyChoices() {
  return `<div class="grid g3">
    <div class="card"><div class="choice"><div class="big">⇪</div><h3>Upload Console export</h3><div class="tags">${tag('holdings XLSX', '')} ${tag('tradebook CSV', 'muted')} ${tag('stays on this PC', 'good')}</div>${HOWTO}<div class="mt" style="width:100%">${dropzone()}</div></div></div>
    <div class="card"><div class="choice"><div class="big">◎</div><h3>Try a sample</h3><div class="tags">${tag('sandbox', 'sandbox')} ${tag('₹6L · 6 funds', '')} ${tag('real NAVs', 'muted')}</div><button class="btn primary mt" id="pfTrySample">Open sample</button></div></div>
    <div class="card"><div class="choice"><div class="big">✎</div><h3>Manual draft</h3><div class="tags">${tag('sandbox', 'sandbox')} ${tag('fund + ₹ + date', '')}</div><button class="btn ghost mt" id="pfTryDraft">Start draft</button></div></div>
  </div>`;
}

function drawReview(el, rv) {
  if (!rv) {
    el.innerHTML = `<div class="card-head"><div><h2>✦ Claude's review</h2><div class="sub">${tag('not run yet', 'muted')}</div></div></div>`;
    return;
  }
  const typeTone = { add: 'good', trim: 'warn', switch: 'warn', hold: '', harvest: 'blend', review: 'muted' };
  el.innerHTML = `
    <div class="card-head"><div><h2>✦ ${esc(rv.headline)}</h2><div class="sub tags mt-s">${tag(fmt.ago(rv.at), 'muted')} ${rv.asOf ? tag(`holdings ${fmt.iso(rv.asOf)}`, 'muted') : ''}</div></div>
      <div style="text-align:right"><div class="score-ring">${esc(rv.healthScore)}</div><div class="faint" style="font-size:11px">score</div></div></div>
    <p style="margin:0">${esc(rv.summary)}</p>
    ${rv.actions?.length ? `<ul class="list-clean mt">${rv.actions.map((a) => `<li>${tag(a.type, typeTone[a.type] || '')}<div><b>${esc(a.fund)}</b><div class="muted" style="font-size:12.5px">${esc(a.detail)}</div></div></li>`).join('')}</ul>` : ''}
    <div class="grid g3 mt">
      <div class="callout"><b style="color:var(--text)">Capital</b><div>${esc(rv.capitalSafety)}</div></div>
      <div class="callout"><b style="color:var(--text)">Tax</b><div>${esc(rv.taxComment)}</div></div>
      <div class="callout"><b style="color:var(--text)">This month</b><div>${esc(rv.monthPlanComment)}</div></div>
    </div>
    ${rv.warnings?.length ? `<div class="tags mt">${rv.warnings.map((w) => tag(w, 'warn')).join(' ')}</div>` : ''}`;
}

/* ---------------- Holdings ---------------- */
function drawOverview(el, data) {
  const { pf, health } = data;
  const t = pf.totals;
  const mkt = new Map((state.market?.rows || []).map((r) => [r.c, r]));
  const rows = pf.holdings
    .map((h) => {
      const p5 = h.proj?.[5];
      const mr = mkt.get(h.code);
      const tr = mr?.t;
      const trio = tr ? `<span class="trio"><span class="m">M ${fmt.num(tr.m?.[5]?.[1], 1)}</span> · <span class="a">AI ${fmt.num(tr.a?.[5]?.[1], 1)}</span></span>` : '';
      return `<tr class="${h.code ? 'click' : ''}" data-code="${h.code || ''}">
        <td class="fund-cell"><div class="nm" title="${esc(h.name)}">${esc(h.name)}</div><div class="meta">${esc(h.cat)}</div><div class="cell-tags">${stanceTag(h.stance)} ${h.fl?.elss ? tag('ELSS', 'muted') : ''} ${!h.matched ? tag('unmatched', 'bad') : ''} ${tr?.div?.[5]?.tag === 'diverges' ? tag('diverges', 'warn') : ''}</div></td>
        <td class="n">${fmt.num(h.units, 3)}</td>
        <td class="n">${fmt.num(h.avg, 2)}</td>
        <td class="n">${fmt.num(h.nav, 2)}</td>
        <td class="n">${fmt.inr(h.invested)}</td>
        <td class="n"><b>${fmt.inr(h.value)}</b></td>
        <td class="n ${cls(h.gain)}">${fmt.inr(h.gain)}<div class="mini-proj ${cls(h.gainPct)}">${fmt.spct(h.gainPct)}</div></td>
        <td class="n">${h.xirr != null ? fmt.pct(h.xirr) : '–'}</td>
        <td class="n">${fmt.pct(h.weight, 0)}</td>
        <td class="n">${p5 ? `<b style="color:var(--blend)">${fmt.pct(p5[1])}</b><div class="mt-s">${trio}</div>` : '–'}</td>
        <td class="n">${h.projValue?.[5] ? fmt.inrShort(h.projValue[5][1]) : '–'}</td>
        <td class="last">${h.isin && !String(h.isin).startsWith('CODE:') ? `<a class="coin-link" href="${coinUrl(h.isin)}" target="_blank" rel="noopener noreferrer">Coin ↗</a>` : ''}</td>
      </tr>`;
    })
    .join('');
  const P = t.proj || {};
  el.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr><th>Fund</th><th class="n">Units</th><th class="n">Avg</th><th class="n">NAV</th><th class="n">Invested</th><th class="n">Value</th><th class="n">Gain</th><th class="n">XIRR</th><th class="n">Wt</th><th class="n">5Y Blend</th><th class="n">In 5Y</th><th class="last">Buy</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td><b>Total</b></td><td></td><td></td><td></td><td class="n"><b>${fmt.inr(t.invested)}</b></td><td class="n"><b>${fmt.inr(t.value)}</b></td><td class="n ${cls(t.gain)}"><b>${fmt.inr(t.gain)}</b></td><td class="n">${t.xirr != null ? fmt.pct(t.xirr) : '–'}</td><td class="n">100%</td><td class="n"><b>${fmt.pct(t.expected?.[5])}</b></td><td class="n">${P[5] ? fmt.inrShort(P[5][1]) : '–'}</td><td></td></tr></tfoot>
    </table></div>
    <div class="grid g-main mt">
      <div class="card"><div class="card-head"><div><h3>Today's money, grown</h3><div class="sub">${tag('no new money', 'muted')} ${tag('P10–P90', 'muted')}</div></div></div><div id="pfFan"></div>
        <div class="kv mt-s">${[1, 2, 5].map((y) => (P[y] ? `<div><div class="k">${y}Y</div><div class="v">${fmt.inrShort(P[y][1])}</div><div class="faint" style="font-size:11.5px">${fmt.inrShort(P[y][0])} – ${fmt.inrShort(P[y][2])}</div></div>` : '')).join('')}</div></div>
      <div class="card"><div class="card-head"><div><h3>Drift vs target</h3><div class="sub">${tag('tick = target', 'muted')}</div></div></div>${allocRows(health.alloc)}</div>
    </div>
    ${pf.exited?.length ? `<div class="card mt"><h3>Exited</h3><table class="mt-s"><tbody>${pf.exited.map((x) => `<tr><td>${esc(x.name)}</td><td class="muted">last ${fmt.iso(x.lastSeen)}</td><td>${x.exitConfirmed ? tag(`sold · ${fmt.iso(x.exitConfirmed)}`, 'muted') : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  el.querySelector('tbody').addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const tr = e.target.closest('tr[data-code]');
    if (tr?.dataset.code) openFund(tr.dataset.code);
  });
  if (P[1] && P[5]) {
    const xs = [0, 1, 2, 5];
    const pick = (k) => [t.value, P[1][k], (P[2] || P[1])[k], P[5][k]];
    lineChart(el.querySelector('#pfFan'), {
      height: 210,
      xType: 'num',
      xFmt: (v) => (v === 0 ? 'now' : `${v}y`),
      tipTitle: (x) => (x === 0 ? 'Now' : `${x}y`),
      yFmt: (v) => fmt.inrShort(v),
      endLabels: true,
      refLine: { y: t.invested, label: `in ${fmt.inrShort(t.invested)}` },
      band: { x: xs, lo: pick(0), hi: pick(2), color: 'color-mix(in srgb, var(--blend) 18%, transparent)' },
      series: [{ name: 'P50', x: xs, y: pick(1), color: 'var(--blend)' }],
    });
  } else el.querySelector('#pfFan').innerHTML = '<div class="muted">–</div>';
}

function allocRows(alloc, withAfter = false) {
  return alloc
    .filter((a) => a.pct > 0.05 || a.target > 0 || (withAfter && a.pctAfter > 0.05))
    .map((a) => {
      const max = 60;
      const w = (v) => Math.min(100, (v / max) * 100);
      const drift = a.pct - a.target;
      const dt = Math.abs(drift) >= 8 ? tag(`${drift > 0 ? '+' : ''}${drift.toFixed(0)} pts`, drift > 0 ? 'warn' : 'math') : '';
      return `<div class="alloc-row"><div>${esc(a.label)} ${dt}</div>
        <div class="alloc-track" title="Now ${a.pct.toFixed(1)}%${withAfter ? ` → ${a.pctAfter.toFixed(1)}%` : ''} · target ${a.target}%">
          ${withAfter ? `<div class="alloc-fill after" style="width:${w(a.pctAfter)}%"></div>` : ''}
          <div class="alloc-fill" style="width:${w(a.pct)}%"></div>
          <div class="alloc-target" style="left:${w(a.target)}%"></div></div>
        <div class="num">${a.pct.toFixed(0)}%${withAfter ? ` → <b>${a.pctAfter.toFixed(0)}%</b>` : ''} <span class="faint">/ ${a.target}</span></div></div>`;
    })
    .join('');
}

/* ---------------- Plan (no-sell rebalance) ---------------- */
async function drawPlan(el, data) {
  const s = state.settings;
  if (planAmount == null) planAmount = s.monthly.default;
  el.innerHTML = `
    <div class="card"><div class="card-head"><div><h3>Invest now</h3><div class="sub tags mt-s">${tag('no-sell', 'good', 'Rebalances with new money only: zero tax')} ${tag('fills underweight buckets', 'muted')}</div></div></div>
      <div class="row">
        <input type="range" id="plR" min="${Math.min(5000, s.monthly.min)}" max="${Math.max(100000, s.monthly.max)}" step="${s.monthly.roundTo}" value="${planAmount}" style="flex:1;max-width:420px" aria-label="Amount"/>
        <span>₹</span><input type="number" id="plN" value="${planAmount}" step="${s.monthly.roundTo}" style="width:120px" aria-label="Amount in rupees"/>
        ${[s.monthly.min, s.monthly.default, s.monthly.max].map((v) => `<button class="btn ghost sm" data-amt="${v}">${fmt.inrShort(v)}</button>`).join('')}
      </div></div>
    <div id="plOut" class="mt"></div>
    <div class="card mt"><div class="card-head"><div><h3>Guardrails</h3></div></div><div class="tags" id="plGuard"></div></div>`;
  const g = data.health;
  el.querySelector('#plGuard').innerHTML = g.items.length ? g.items.filter((i) => i.level !== 'info').map((i) => tag(i.title, i.level === 'alert' ? 'bad' : 'warn')).join(' ') || tag('all within limits', 'good') : tag('all within limits', 'good');
  const out = el.querySelector('#plOut');
  const run = async () => {
    out.innerHTML = '<div class="card"><span class="spinner"></span></div>';
    const p = await api('/plan/monthly?amount=' + planAmount);
    out.innerHTML = `
      <div class="grid g-main">
        <div class="card"><div class="card-head"><div><h3>${fmt.inr(p.amount)} split</h3><div class="sub">${tag(`₹${s.monthly.roundTo} rounding`, 'muted')}</div></div></div>
          <ul class="list-clean">${p.lines
            .map(
              (l) => `<li style="align-items:flex-start">
                <div style="min-width:92px"><div class="proj-main">${fmt.inr(l.amount)}</div><div class="mini-proj">${esc(l.label)}</div></div>
                <div style="flex:1;min-width:0">${l.code ? `<a href="#" data-open="${l.code}"><b>${esc(l.name)}</b></a><div class="tags mt-s">${l.held ? tag('held', 'blend') : ''} ${tag(`5Y ${fmt.pct(l.p5)}`, l.src === 'ai' ? 'ai' : l.src === 'blend' ? 'blend' : 'math')} ${l.flags?.rs ? tag('★', 'warn') : ''}</div>` : `<span class="muted">${esc(l.reason)}</span>`}
                  ${l.alternatives?.length ? `<div class="faint mt-s" style="font-size:12px">alt: ${l.alternatives.map((a) => `<a href="#" data-open="${a.code}">${esc(a.name)}</a> ${fmt.pct(a.p5)}`).join(' · ')}</div>` : ''}</div>
                ${l.isin ? `<a class="btn primary sm" href="${coinUrl(l.isin)}" target="_blank" rel="noopener noreferrer">Coin ↗</a>` : ''}
              </li>`,
            )
            .join('')}</ul></div>
        <div class="card"><div class="card-head"><div><h3>Mix before → after</h3><div class="sub">${tag('solid now', 'muted')} ${tag('dashed after', 'muted')}</div></div></div>${allocRows(p.allocAfter, true)}</div>
      </div>`;
    out.querySelectorAll('[data-open]').forEach((a) =>
      a.addEventListener('click', (e) => {
        e.preventDefault();
        openFund(a.dataset.open);
      }),
    );
  };
  const set = (v) => {
    planAmount = Math.max(0, Math.round(Number(v) || 0));
    el.querySelector('#plR').value = planAmount;
    el.querySelector('#plN').value = planAmount;
  };
  let timer;
  el.querySelector('#plR').addEventListener('input', (e) => {
    set(e.target.value);
    clearTimeout(timer);
    timer = setTimeout(run, 350);
  });
  el.querySelector('#plN').addEventListener('change', (e) => {
    set(e.target.value);
    run();
  });
  el.querySelectorAll('[data-amt]').forEach((b) =>
    b.addEventListener('click', () => {
      set(b.dataset.amt);
      run();
    }),
  );
  await run();
}

/* ---------------- Sell & tax (Feature 6) ---------------- */
async function drawSell(el, data) {
  el.innerHTML = '<div class="card"><span class="spinner"></span></div>';
  const [sp, goal] = await Promise.all([api('/plan/sell'), api('/plan/goal').catch(() => null)]);
  const s = state.settings;
  const toneOf = (t) => ({ good: 'good', warn: 'warn', info: '', muted: 'muted' })[t] ?? '';
  el.innerHTML = `
    <div class="grid g4">
      <div class="card stat"><div class="label">${esc(sp.fy.label)}</div><div class="value sm">${sp.fy.daysLeft}d left</div><div class="note">ends ${fmt.iso(sp.fy.end)}</div></div>
      <div class="card stat"><div class="label">Exemption left</div><div class="value sm up">${fmt.inr(sp.exemption.left)}</div><div class="note">${fmt.inr(sp.exemption.used)} of ${fmt.inr(sp.exemption.limit)} used</div></div>
      <div class="card stat"><div class="label">Rates (+${sp.rates.cess}% cess)</div><div class="tags mt-s">${tag(`LT ${sp.rates.ltcg}%`, '')} ${tag(`ST ${sp.rates.stcg}%`, '')} ${tag(`non-eq ST ${sp.rates.slab}%`, 'muted')}</div></div>
      <div class="card stat"><div class="label">Goal ${fmt.inrShort(s.goal.annualTaxFreeTarget)}/yr</div><div class="value sm">${goal?.scenarios?.base?.firstFy ? esc(goal.scenarios.base.firstFy) : '–'}</div><div class="note">${goal ? `progress ${fmt.pct(goal.progressPct, 0)} · <a href="#/simulate">simulate</a>` : ''}</div></div>
    </div>
    <div class="card mt"><div class="card-head"><div><h3>Per fund</h3><div class="sub">${tag('FIFO: oldest units sell first', 'muted')} ${tag('rule-based · estimates', 'muted')}</div></div></div>
      <div class="table-wrap" style="border:0"><table><thead><tr><th>Fund</th><th class="n">LT units</th><th class="n">ST units</th><th class="n">LT gain</th><th class="n">ST gain</th><th class="n">Tax-free now</th><th>Flags</th></tr></thead><tbody>${sp.holdings
        .map(
          (h) => `<tr><td><a href="#" data-open="${h.code}">${esc(h.name)}</a><div class="faint" style="font-size:11.5px">${h.tax === 'equity' ? 'equity' : h.tax === 'debt' ? 'debt-like' : 'non-equity'} · ${fmt.inrShort(h.value)}</div></td>
          <td class="n">${fmt.num(h.ltUnits, 3)}</td><td class="n">${fmt.num(h.stUnits, 3)}</td>
          <td class="n ${cls(h.ltGain)}">${fmt.inr(h.ltGain)}</td><td class="n ${cls(h.stGain)}">${fmt.inr(h.stGain)}</td>
          <td class="n">${h.taxFreeUnits > 0 ? `<b>${fmt.num(h.taxFreeUnits, 3)}</b><div class="mini-proj">${fmt.inr(h.taxFreeValue)}</div>` : '–'}</td>
          <td><div class="tags">${h.flags.map((f) => tag(f.tag, toneOf(f.tone), f.why)).join(' ') || tag('hold', 'muted')}</div></td></tr>`,
        )
        .join('')}</tbody></table></div></div>
    <div class="card mt"><div class="card-head"><div><h3>Zero-tax harvest</h3><div class="sub">${tag(`within ${fmt.inrShort(Math.min(sp.exemption.left, s.goal.annualTaxFreeTarget))}`, 'good')} ${tag('sell → rebuy', 'muted', 'No wash-sale rule in India today; confirm with a CA')}</div></div></div>
      <div class="grid g3" id="spCombos"></div></div>
    <div class="card mt"><div class="card-head"><div><h3>Raise cash with least tax</h3><div class="sub">${tag('optimizer', 'blend')} ${tag('vs pro-rata', 'muted')}</div></div>
      <div class="row"><span>₹</span><input type="number" id="spAmt" value="${raiseAmt}" step="5000" min="0" style="width:140px" aria-label="Amount to raise"/><button class="btn primary" id="spGo">Optimise</button></div></div>
      <div id="spRaise"></div></div>`;
  el.querySelectorAll('[data-open]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      openFund(a.dataset.open);
    }),
  );
  el.querySelector('#spCombos').innerHTML = sp.combos.length
    ? sp.combos
        .map(
          (c) => `<div class="card flat"><div class="tags">${tag(c.label, c.key === 'loss' ? 'warn' : 'blend')} ${tag(`${c.funds} fund${c.funds > 1 ? 's' : ''}`, 'muted')} ${tag('tax ₹0', 'good')}</div>
          <div class="kv mt-s" style="grid-template-columns:1fr 1fr"><div><div class="k">LT gain booked</div><div class="v up">${fmt.inr(c.gain)}</div></div><div><div class="k">Proceeds</div><div class="v">${fmt.inr(c.proceeds)}</div></div></div>
          <table class="mt-s"><tbody>${c.lines.map((l) => `<tr><td style="font-size:12.5px">${esc(l.name)}${l.loss ? ' ' + tag('loss', 'warn') : ''}</td><td class="n" style="font-size:12.5px">${fmt.num(l.units, 3)} u</td><td class="n ${cls(l.gain)}" style="font-size:12.5px">${fmt.inr(l.gain)}</td><td>${l.isin && !String(l.isin).startsWith('CODE:') ? `<a class="coin-link" href="${coinUrl(l.isin)}" target="_blank" rel="noopener noreferrer">↗</a>` : ''}</td></tr>`).join('')}</tbody></table></div>`,
        )
        .join('')
    : `<div class="muted">${sp.exemption.left < 500 ? 'Exemption used up this FY.' : 'No long-term equity gains yet.'}</div>`;
  const runRaise = async () => {
    raiseAmt = Math.max(0, Number(el.querySelector('#spAmt').value) || 0);
    const out = el.querySelector('#spRaise');
    if (!raiseAmt) {
      out.innerHTML = '';
      return;
    }
    out.innerHTML = '<span class="spinner"></span>';
    const r = (await api('/plan/sell?raise=' + raiseAmt)).raise;
    if (!r) {
      out.innerHTML = '';
      return;
    }
    out.innerHTML = `<div class="tags">${tag(`tax ${fmt.inr(r.tax.tax)}`, r.tax.tax ? 'warn' : 'good')} ${tag(`pro-rata ${fmt.inr(r.naive.tax)}`, 'muted')} ${r.saves ? tag(`saves ${fmt.inr(r.saves)}`, 'good') : ''} ${r.tax.exemptUsed ? tag(`exemption ${fmt.inr(r.tax.exemptUsed)}`, 'blend') : ''} ${r.shortfall ? tag(`short ${fmt.inr(r.shortfall)}`, 'bad') : ''}</div>
      ${r.fySplit ? `<div class="callout mt-s">${tag('FY split', 'blend')} ${fmt.inr(r.fySplit.now)} now + ${fmt.inr(r.fySplit.afterApril)} after ${fmt.iso(r.fySplit.date)} → tax ${fmt.inr(r.fySplit.tax)} ${tag(`saves ${fmt.inr(r.fySplit.saves)}`, 'good')}</div>` : ''}
      <table class="mt-s"><thead><tr><th>Sell from</th><th class="n">Units</th><th class="n">Proceeds</th><th class="n">LT gain</th><th class="n">ST gain</th><th></th></tr></thead><tbody>${r.lines
        .map((l) => `<tr><td>${esc(l.name)} ${l.young ? tag('check exit load', 'muted') : ''}</td><td class="n">${fmt.num(l.units, 3)}</td><td class="n">${fmt.inr(l.proceeds)}</td><td class="n ${cls(l.ltGain)}">${fmt.inr(l.ltGain)}</td><td class="n ${cls(l.stGain)}">${fmt.inr(l.stGain)}</td><td>${l.isin && !String(l.isin).startsWith('CODE:') ? `<a class="coin-link" href="${coinUrl(l.isin)}" target="_blank" rel="noopener noreferrer">Coin ↗</a>` : ''}</td></tr>`)
        .join('')}</tbody></table>`;
  };
  el.querySelector('#spGo').onclick = runRaise;
  el.querySelector('#spAmt').addEventListener('keydown', (e) => e.key === 'Enter' && runRaise());
  runRaise();
}

/* ---------------- Health ---------------- */
function drawHealth(el, data) {
  const hl = data.health;
  if (hl.score == null) {
    el.innerHTML = '<div class="card empty">No holdings.</div>';
    return;
  }
  const sf = hl.safety || {};
  const icon = (l) => `<span class="status-icon ${l === 'alert' ? 'alert' : l === 'warn' ? 'warn' : 'info'}">${l === 'info' ? 'i' : '!'}</span>`;
  el.innerHTML = `
    <div class="grid g-main">
      <div class="card"><div class="card-head"><div><h3>Checks</h3></div><div style="text-align:right"><div class="score-ring">${hl.score}</div><div class="faint" style="font-size:11px">/ 100</div></div></div>
        ${hl.items.length ? `<ul class="list-clean">${hl.items.map((i) => `<li ${i.code ? `data-open="${i.code}" style="cursor:pointer"` : ''}>${icon(i.level)}<div><b>${esc(i.title)}</b><div class="muted" style="font-size:12.5px">${esc(i.detail || '')}</div></div></li>`).join('')}</ul>` : `<div class="tags">${tag('all within guardrails', 'good')}</div>`}</div>
      <div class="card"><h3>Capital safety</h3><div class="kv mt-s" style="grid-template-columns:1fr 1fr">
        <div><div class="k">Put in</div><div class="v">${fmt.inr(sf.invested)}</div></div>
        <div><div class="k">Bad year (1Y P10)</div><div class="v ${sf.belowCapital < 0 ? 'down' : ''}">${fmt.inr(sf.bear1)}</div></div>
        <div><div class="k">Gain cushion</div><div class="v ${cls(sf.cushion)}">${fmt.inr(sf.cushion)}</div></div>
        <div><div class="k">Diversified core</div><div class="v">${fmt.pct(sf.coreShare, 0)}</div></div>
        <div><div class="k">Weighted vol</div><div class="v">${fmt.pct(sf.weightedVol)}</div></div>
        <div><div class="k">Weighted worst fall</div><div class="v">${sf.weightedMaxDD != null ? '−' + fmt.pct(sf.weightedMaxDD, 0) : '–'}</div></div>
      </div></div>
    </div>
    ${
      hl.underperformers?.length
        ? `<div class="card mt"><h3>Lagging category</h3><table class="mt-s"><thead><tr><th>Fund</th><th>Quarters</th>${hl.underperformers[0].marks.map((m) => `<th class="n">${fmt.iso(m.q)}</th>`).join('')}</tr></thead><tbody>${hl.underperformers
            .map((u) => `<tr class="click" data-open="${u.code}"><td>${esc(u.name)}</td><td>${u.quarters}</td>${u.marks.map((m) => `<td class="n ${m.lag ? 'down' : ''}">${fmt.pct(m.mine)} <span class="faint">vs ${fmt.pct(m.med)}</span></td>`).join('')}</tr>`)
            .join('')}</tbody></table></div>`
        : ''
    }`;
  el.querySelectorAll('[data-open]').forEach((x) => x.addEventListener('click', () => openFund(x.dataset.open)));
}

/* ---------------- History & uploads (real book only) ---------------- */
async function drawHistory(el, data) {
  const hist = await api('/portfolio/history');
  el.innerHTML = `
    <div class="card"><div class="card-head"><div><h3>Over time</h3><div class="sub">${tag('value at each upload', 'muted')}</div></div></div>
      ${hist.length ? '<div class="legend"><span><i style="background:var(--s1)"></i>Value</span><span><i style="background:var(--neutral-series)"></i>Invested</span></div><div id="hiChart"></div>' : '<div class="muted">First upload starts this.</div>'}</div>
    <div class="card mt"><div class="card-head"><div><h3>Uploads</h3><div class="sub">${tag('kept forever', 'muted')} ${tag('edit as-of if wrong', 'muted')}</div></div><button class="btn ghost sm" id="hiUp">Upload</button></div>
      <table><thead><tr><th>File</th><th>Type</th><th>As of</th><th>Uploaded</th><th class="n">Rows</th><th></th></tr></thead><tbody>${data.uploads
        .map(
          (u) => `<tr><td>${esc(u.filename)}</td><td>${u.kind === 'holdings' ? 'Holdings' : 'Tradebook'}</td>
            <td><input type="date" data-asof="${u.id}" value="${u.as_of != null ? new Date(u.as_of * 86400000).toISOString().slice(0, 10) : ''}" style="width:150px"/></td>
            <td>${new Date(u.uploaded_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
            <td class="n">${u.rows}</td><td><button class="btn ghost sm danger" data-del="${u.id}">Delete</button></td></tr>`,
        )
        .join('')}</tbody></table></div>`;
  el.querySelector('#hiUp').onclick = () => uploadModal();
  el.querySelectorAll('[data-asof]').forEach((i) =>
    i.addEventListener('change', async () => {
      await api('/uploads/' + i.dataset.asof, { method: 'PATCH', body: { asOf: i.value } });
      toast('Date updated');
      window.dispatchEvent(new Event('data-changed'));
    }),
  );
  el.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', () => {
      const u = data.uploads.find((x) => x.id === Number(b.dataset.del));
      modal(`<h2>Delete this upload?</h2><div class="tags mt-s">${tag(u.filename, '')} ${tag(`${u.rows} rows`, 'muted')} ${tag('cannot be undone', 'bad')}</div><div class="row mt" style="justify-content:flex-end"><button class="btn ghost" data-close>Keep</button><button class="btn danger" id="delGo">Delete</button></div>`, (box, close) => {
        box.querySelector('#delGo').onclick = async () => {
          await api('/uploads/' + u.id, { method: 'DELETE' });
          close();
          toast('Deleted');
          window.dispatchEvent(new Event('data-changed'));
        };
      });
    }),
  );
  if (hist.length) {
    const xs = hist.map((h) => Math.round(Date.parse(h.asOf + 'T00:00:00Z') / 86400000));
    const pf = data.pf;
    if (pf.holdings.length && pf.navDay && pf.navDay > xs[xs.length - 1]) {
      xs.push(pf.navDay);
      hist.push({ value: pf.totals.value, invested: pf.totals.invested });
    }
    lineChart(el.querySelector('#hiChart'), {
      height: 220,
      xType: 'day',
      yFmt: (v) => fmt.inrShort(v),
      endLabels: true,
      yMinZero: true,
      series: [
        { name: 'Value', x: xs, y: hist.map((h) => h.value), color: 'var(--s1)', dots: true },
        { name: 'Invested', x: xs, y: hist.map((h) => h.invested), color: 'var(--neutral-series)', dots: true },
      ],
    });
  }
}

/* ---------------- Sandbox draft ---------------- */
function draftEditor(el) {
  const today = new Date().toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const draw = async () => {
    const rows = await api('/sandbox/draft');
    const names = new Map((state.market?.rows || []).map((r) => [r.c, r.n]));
    el.innerHTML = `<div class="card"><div class="card-head"><div><h3>Draft holdings</h3><div class="sub">${tag('sandbox', 'sandbox')} ${tag('bought at real NAV on the date', 'muted')}</div></div></div>
      ${rows.length ? `<table><thead><tr><th>Fund</th><th class="n">Amount</th><th>Since</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(names.get(r.code) || r.code)}</td><td class="n">${r.amount ? fmt.inr(r.amount) : fmt.num(r.units, 3) + ' u'}</td><td>${fmt.day(r.since)}</td><td><button class="btn ghost sm" data-rm="${r.code}">✕</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">No funds yet.</div>'}
      <div class="row mt" style="align-items:flex-end">
        <div class="field" style="flex:2;min-width:240px"><label>Fund</label><input type="search" id="dfFund" placeholder="Search fund"/><input type="hidden" id="dfCode"/></div>
        <div class="field"><label>Amount ₹</label><input type="number" id="dfAmt" value="50000" step="1000" min="0" style="width:130px"/></div>
        <div class="field"><label>Since</label><input type="date" id="dfSince" value="${yearAgo}" max="${today}"/></div>
        <button class="btn primary" id="dfAdd" disabled>Add</button>
      </div></div>`;
    let pick = null;
    searchBox(el.querySelector('#dfFund'), (p) => {
      pick = p;
      el.querySelector('#dfFund').value = p.n;
      el.querySelector('#dfAdd').disabled = false;
    });
    el.querySelector('#dfAdd').onclick = async () => {
      if (!pick) return;
      try {
        await api('/sandbox/draft', { method: 'POST', body: { code: pick.c, amount: Number(el.querySelector('#dfAmt').value), since: el.querySelector('#dfSince').value } });
        toast('Added to draft');
        window.dispatchEvent(new Event('data-changed'));
      } catch (e) {
        toast(e.message, 'err');
      }
    };
    el.querySelectorAll('[data-rm]').forEach((b) =>
      b.addEventListener('click', async () => {
        await api('/sandbox/draft/' + b.dataset.rm, { method: 'DELETE' });
        window.dispatchEvent(new Event('data-changed'));
      }),
    );
  };
  draw();
}

function draftModal() {
  modal(`<h2>Edit draft</h2><div id="dfBox"></div><div class="row mt" style="justify-content:flex-end"><button class="btn ghost" data-close>Close</button></div>`, (box) => draftEditor(box.querySelector('#dfBox')));
}

/* ---------------- Uploading ---------------- */
const HOWTO = `
  <ol style="margin:8px 0 0;padding-left:18px;color:var(--text-2);font-size:12.5px">
    <li><a href="https://console.zerodha.com/portfolio/holdings" target="_blank" rel="noopener noreferrer">Console → Holdings</a> → Mutual funds → Download XLSX</li>
    <li><a href="https://console.zerodha.com/reports/tradebook" target="_blank" rel="noopener noreferrer">Console → Tradebook</a> → MF → download (for XIRR & exact tax dates)</li>
  </ol>`;

function dropzone() {
  return `<label class="dropzone" id="dz"><input type="file" id="dzIn" accept=".xlsx,.csv,.tsv,.txt" multiple hidden/>
    <div style="font-size:24px">⇪</div><div><b>Drop Console export</b> or click</div><div class="faint" style="font-size:12px;margin-top:4px">.xlsx / .csv · stays on this PC</div></label>`;
}

function bindDrop(root, onDone) {
  const dz = root.querySelector('#dz');
  const input = root.querySelector('#dzIn');
  if (!dz || !input) return;
  const go = async (files) => {
    const results = [];
    for (const f of files) {
      dz.innerHTML = `<span class="spinner"></span> ${esc(f.name)}…`;
      try {
        const r = await api('/portfolio/upload', { method: 'POST', headers: { 'x-filename': encodeURIComponent(f.name) }, body: f });
        results.push({ f, r });
      } catch (e) {
        results.push({ f, err: e.message });
      }
    }
    onDone?.();
    showResults(results);
  };
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('over');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('over');
    if (e.dataTransfer.files.length) go([...e.dataTransfer.files]);
  });
  input.addEventListener('change', () => input.files.length && go([...input.files]));
}

function showResults(results) {
  const body = results
    .map(({ f, r, err }) => {
      if (err) return `<div class="callout warn mt-s"><b>${esc(f.name)}</b>: ${esc(err)}</div>`;
      if (r.duplicate) return `<div class="callout mt-s"><b>${esc(f.name)}</b> ${tag('already imported', 'muted')}</div>`;
      const t = [];
      if (r.kind === 'holdings') {
        t.push(tag(`${r.rows} holdings`, ''), tag(`as of ${fmt.iso(r.asOf)}`, 'muted'));
        if (r.first) t.push(tag('first snapshot', 'blend'));
        if (r.added?.length && !r.first) t.push(tag(`${r.added.length} new`, 'good'));
        if (r.changed?.length) t.push(tag(`${r.changed.length} changed`, ''));
        if (r.exited?.length) t.push(tag(`${r.exited.length} sold`, 'warn', r.exited.join(', ')));
      } else t.push(tag(`${r.tradesAdded} trades`, ''), r.tradesDuplicate ? tag(`${r.tradesDuplicate} known`, 'muted') : '');
      if (r.unmatched?.length) t.push(tag(`${r.unmatched.length} unmatched`, 'bad', r.unmatched.join(', ')));
      return `<div class="callout mt-s" style="border-left-color:var(--good)"><b style="color:var(--text)">✓ ${esc(f.name)}</b><div class="tags mt-s">${t.join(' ')}</div></div>`;
    })
    .join('');
  modal(`<h2>Uploaded</h2>${body}<div class="tags mt">${tag('real book', 'blend')} ${tag('sandbox untouched', 'muted')}</div><div class="row mt" style="justify-content:flex-end"><button class="btn primary" data-close>Done</button></div>`);
  window.dispatchEvent(new Event('data-changed'));
  setTimeout(() => window.dispatchEvent(new Event('data-changed')), 8000);
}

function uploadModal() {
  modal(`<h2>Upload</h2>${HOWTO}<div class="mt">${dropzone()}</div><div class="row mt" style="justify-content:flex-end"><button class="btn ghost" data-close>Close</button></div>`, (box, close) => bindDrop(box, close));
}

export { BUCKETS };
