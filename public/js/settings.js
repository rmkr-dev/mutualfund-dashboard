// Settings: section nav + sticky save bar, every option, data health (feeds, backfill,
// backtest, ledger), Claude connection and run log.
import { api, BUCKETS, esc, fmt, modal, state, tag, toast } from './core.js';

const num = (p, label, hint, o = {}) => ({ p, label, hint, type: 'number', ...o });
const GROUPS = [
  {
    id: 'ranking',
    title: 'Ranking',
    fields: [
      num('floorPct', 'Return floor (% a year)', 'Hidden below this', { step: 0.5 }),
      { p: 'defaultHorizon', label: 'Default horizon', type: 'select', options: [[1, '1 year'], [2, '2 years'], [5, '5 years']] },
      num('minHistoryYears', 'Track record (years)', '', { step: 0.5 }),
      { p: 'risingStar.enabled', label: 'Rising stars', type: 'bool' },
      num('risingStar.minHistoryYears', 'Rising star min age (y)', '', { step: 0.5 }),
      num('risingStar.topPercentile', 'Rising star top % (1Y)'),
      { p: 'riskProfile', label: 'Risk profile', type: 'select', options: [['growth_guardrails', 'Growth with guardrails'], ['balanced', 'Balanced'], ['aggressive', 'Aggressive']] },
    ],
  },
  {
    id: 'engines',
    title: 'Engines',
    fields: [
      { p: 'engines.defaultEngine', label: 'Rank by', type: 'select', options: [['blend', 'Blend'], ['math', 'Math'], ['ai', 'AI']] },
      num('engines.blendMathPct', 'Blend: Math share (%)', 'AI gets the rest', { step: 5 }),
      { p: 'engines.autoReweight', label: 'Auto-reweight by accuracy', type: 'bool', hint: 'Once enough forecasts mature' },
      num('engines.autoMinMatured', 'Matured pairs needed'),
      num('engines.divergePts.1', '"diverges" gap 1Y (pts)', '', { step: 0.5 }),
      num('engines.divergePts.2', '"diverges" gap 2Y (pts)', '', { step: 0.5 }),
      num('engines.divergePts.5', '"diverges" gap 5Y (pts)', '', { step: 0.5 }),
      num('engines.alignedPts', '"aligned" under (pts)', '', { step: 0.5 }),
    ],
  },
  {
    id: 'guardrails',
    title: 'Guardrails & alerts',
    fields: [
      num('guardrails.highVolPct', 'High volatility above (%)'),
      num('guardrails.deepDrawdownPct', 'Deep drawdown beyond (%)'),
      num('guardrails.maxSectoralPct', 'Max sectoral (%)'),
      num('guardrails.maxSmallCapPct', 'Max small cap (%)'),
      num('guardrails.maxSingleFundPct', 'Max one fund (%)'),
      num('guardrails.maxSingleAmcPct', 'Max one AMC (%)'),
      num('guardrails.maxIntlPct', 'Max international (%)'),
      num('alerts.dipFromHighPct', 'Dip alert below 52W high (%)'),
      num('alerts.projJumpPts', 'AI jump alert (pts)', '', { step: 0.5 }),
      num('alerts.guardrailNearPts', '"cap warning" within (pts)', '', { step: 0.5 }),
    ],
  },
  {
    id: 'monthly',
    title: 'Monthly investing',
    fields: [
      num('monthly.min', 'Usual minimum (₹)', '', { step: 500 }),
      num('monthly.default', 'Default amount (₹)', '', { step: 500 }),
      num('monthly.max', 'Usual maximum (₹)', '', { step: 500 }),
      num('monthly.maxFundsPerMonth', 'Max funds / month'),
      num('monthly.minPerFund', 'Min per fund (₹)', '', { step: 100 }),
      num('monthly.roundTo', 'Round to (₹)', '', { step: 100 }),
    ],
  },
  { id: 'mix', title: 'Target mix', fields: Object.entries(BUCKETS).map(([k, l]) => num('targetMix.' + k, l + ' (%)')), total: true },
  {
    id: 'tax',
    title: 'Tax & goal',
    fields: [
      num('goal.annualTaxFreeTarget', 'Tax-free gain / year (₹)', '', { step: 1000 }),
      num('goal.horizonYears', 'Goal horizon (years)'),
      num('tax.ltcgExemption', 'Equity LTCG exemption (₹)', 'Sec 112A', { step: 1000 }),
      num('tax.ltcgRatePct', 'Equity LTCG (%)', '', { step: 0.5 }),
      num('tax.stcgRatePct', 'Equity STCG (%)', '', { step: 0.5 }),
      num('tax.otherLtcgRatePct', 'Non-equity LTCG (%)', '', { step: 0.5 }),
      num('tax.slabPct', 'Your slab (%)', 'FD + non-equity ST', { step: 1 }),
      num('tax.cessPct', 'Cess (%)', '', { step: 1 }),
      num('tax.ltMonthsEquity', 'Equity LT after (months)'),
      num('tax.ltMonthsOther', 'Non-equity LT after (months)'),
      num('tax.elssLockYears', 'ELSS lock (years)'),
      num('fdRatePct', 'FD rate (%)', '', { step: 0.1 }),
      num('riskFreePct', 'Risk-free for Sharpe (%)', '', { step: 0.1 }),
    ],
  },
  {
    id: 'sim',
    title: 'Simulator',
    fields: [num('sim.inflationPct', 'Inflation (%)', 'Real ₹', { step: 0.5 }), num('sim.stepUpPct', 'Default step-up (%)', '', { step: 1 }), num('sim.targetCorpus', 'Default target (₹)', '', { step: 100000 })],
  },
  {
    id: 'claude',
    title: 'Claude',
    fields: [
      { p: 'ai.model', label: 'Model', type: 'text' },
      { p: 'ai.sweepModel', label: 'Sweep model', type: 'text' },
      { p: 'ai.effort', label: 'Effort', type: 'select', options: ['low', 'medium', 'high', 'xhigh', 'max'].map((x) => [x, x]) },
      { p: 'ai.webSearch', label: 'Web search', type: 'bool' },
      num('ai.quickTopN', 'Refresh AI: top funds'),
      num('ai.sweepBatchSize', 'Sweep batch size'),
      num('ai.sweepSkipFreshDays', 'Sweep skips fresh (days)'),
      num('ai.maxAgeDaysForDisplay', 'AI valid for (days)'),
      num('ai.timeoutSec', 'Call timeout (s)'),
      num('ai.maxTurns', 'Max turns'),
      { p: 'ai.claudePath', label: 'Claude Code path', type: 'text', hint: 'Blank = auto' },
    ],
  },
  {
    id: 'data',
    title: 'Data',
    fields: [{ p: 'sync.autoOnStart', label: 'Auto NAV refresh', type: 'bool' }, num('sync.eveningHourIST', 'Evening refresh after (h IST)'), num('macro.minRefreshHours', 'Macro feeds min gap (h)', 'Never under 2')],
  },
];

const get = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
function set(o, p, v) {
  const ks = p.split('.');
  let cur = o;
  for (const k of ks.slice(0, -1)) cur = cur[k] ||= {};
  cur[ks[ks.length - 1]] = v;
}

export async function renderSettings(view) {
  const [s, runs, status, macro, bt, ledger, tr] = await Promise.all([api('/settings'), api('/ai/runs').catch(() => []), api('/status'), api('/macro').catch(() => null), api('/backtest').catch(() => null), api('/ledger').catch(() => null), api('/taxrules').catch(() => null)]);
  state.settings = s;
  const c = status.claude || {};
  const field = (f) => {
    const v = get(s, f.p);
    const id = 'st_' + f.p.replace(/\./g, '_');
    let input;
    if (f.type === 'bool') input = `<label class="chk"><input type="checkbox" id="${id}" data-p="${f.p}" data-t="bool" ${v ? 'checked' : ''}/> <span>${v ? 'On' : 'Off'}</span></label>`;
    else if (f.type === 'select') input = `<select id="${id}" data-p="${f.p}" data-t="${typeof v === 'number' ? 'number' : 'text'}">${f.options.map(([val, l]) => `<option value="${val}" ${String(val) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    else input = `<input id="${id}" data-p="${f.p}" data-t="${f.type}" type="${f.type === 'number' ? 'number' : 'text'}" ${f.step ? `step="${f.step}"` : ''} value="${esc(v)}"/>`;
    return `<div class="field"><label for="${id}">${esc(f.label)}</label>${input}${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ''}</div>`;
  };
  const feedRows = (macro?.feeds || [])
    .map((f) => `<tr><td>${esc(f.label)}</td><td>${f.status === 'ok' && !f.stale ? tag('ok', 'good') : f.stale ? tag('stale', 'warn') : tag(f.status, 'bad')}</td><td class="n">${f.lastDay ? fmt.day(f.lastDay) : '–'}</td><td class="muted">${f.checkedAt ? fmt.ago(f.checkedAt) : 'never'}</td><td class="faint" style="font-size:12px">${esc(f.error || '')}</td></tr>`)
    .join('');
  const bf = status.backfill || {};
  const o = (h) => bt?.h?.[h];
  const btRow = (h) => {
    const x = o(h);
    if (!x) return '';
    const r = (k) => x[k];
    return `<tr><td>${h}Y</td><td class="n">${fmt.num(r('is')?.ic, 2)}</td><td class="n"><b>${fmt.num(r('oos')?.ic, 2)}</b></td><td class="n">${fmt.num(r('oos')?.naive?.ic, 2)}</td><td class="n">${fmt.num(r('oos')?.mae, 1)}</td><td class="n">${fmt.num(r('oos')?.naive?.mae, 1)}</td><td class="n">${fmt.num(r('oos')?.cover, 0)}%</td><td class="n">${r('all')?.n ?? '–'}</td></tr>`;
  };
  view.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1><div class="tags mt-s">${tag('changes save from the bar below', 'muted')}</div></div><div class="row"><button class="btn ghost" id="stReset">Reset all</button></div></div>
    <div class="set-layout">
      <nav class="set-nav" id="stNav">${[['status', 'Status'], ...GROUPS.map((g) => [g.id, g.title]), ['runs', 'Claude runs']].map(([id, t]) => `<a href="#s-${id}" data-s="${id}">${t}</a>`).join('')}</nav>
      <div>
        <div class="card hero-ai" id="s-status">
          <div class="card-head"><div><h2>Status</h2></div><div class="row"><button class="btn ghost sm" id="stCheck">Check Claude</button><button class="btn ghost sm" id="stFeeds">Refresh feeds</button><button class="btn ghost sm" id="stBt">Re-run backtest</button><button class="btn ghost sm" id="stTax" title="Claude reads official sources (about 1-3 min of Pro usage)">Check tax rules</button></div></div>
          <div class="tags">${c.loggedIn ? tag(`Claude · ${c.subscription || c.method || 'signed in'}`, 'ai') : c.installed ? tag('Claude: sign in', 'warn') : tag('Claude Code missing', 'bad')} ${tag(`NAV ${fmt.day(status.navDay)}`, 'muted')} ${tag(`${status.funds} funds`, 'muted')} ${bf.status === 'done' ? tag('history backfill done', 'good') : bf.status ? tag(`history backfill ${Math.round(((bf.done || 0) / Math.max(1, bf.total || 1)) * 100)}%`, 'warn', `${bf.done}/${bf.total} requests · 1 per 14 s`) : ''} ${tag(status.fy?.label || '', 'muted')} ${tag(`v${status.version}`, 'muted')}</div>
          <div class="grid g2 mt">
            <div><h3 style="font-size:13px" class="muted">Macro feeds</h3><table class="mt-s"><thead><tr><th>Feed</th><th></th><th class="n">Data</th><th>Checked</th><th></th></tr></thead><tbody>${feedRows || '<tr><td>–</td></tr>'}</tbody></table></div>
            <div><h3 style="font-size:13px" class="muted">Tax rules</h3>
              <div class="tags mt-s">${tr ? `${tag('FY ' + tr.taxYear, '')} ${tag('verified ' + (tr.verifiedOn || '–'), 'muted')} ${tr.checkedAt ? tag('checked ' + fmt.ago(tr.checkedAt), 'muted') : tag('weekly Claude check', 'muted')} ${tr.builtin ? tag('built-in', 'muted') : tag('updated', 'blend')} ${tr.lastResult?.confidence ? tag(tr.lastResult.confidence + ' confidence', 'muted') : ''}` : tag('unavailable', 'muted')}</div>
              ${
                tr?.pending
                  ? `<div class="callout warn mt-s"><b style="color:var(--text)">FY ${esc(tr.pending.taxYear)}: ${tr.pending.diff.length} change(s) found</b>
                      <table class="mt-s"><tbody>${tr.pending.diff.slice(0, 12).map((d) => `<tr><td style="font-size:12px">${esc(d.field)}</td><td class="n" style="font-size:12px">${esc(JSON.stringify(d.from))}</td><td class="n" style="font-size:12px">→ ${esc(JSON.stringify(d.to))}</td></tr>`).join('')}</tbody></table>
                      <div class="tags mt-s">${(tr.pending.sources || []).slice(0, 4).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${tag(esc(String(u).replace(/^https?:\/\//, '').slice(0, 40)), 'muted')}</a>`).join(' ')}</div>
                      <div class="row mt-s"><button class="btn primary sm" id="stTaxApply">Apply</button><button class="btn ghost sm" id="stTaxDismiss">Dismiss</button></div></div>`
                  : ''
              }
            </div>
            <div><h3 style="font-size:13px" class="muted">Math backtest ${bt ? tag(fmt.ago(bt.ranAt), 'muted') : ''} ${bt?.tuned ? tag(`ρ ${bt.tuned.values.rho} · κ ${bt.tuned.values.kappa1}`, 'math', bt.tuned.tunedOn) : ''}</h3>
              <table class="mt-s"><thead><tr><th></th><th class="n" title="Rank IC, tuning window">IC in</th><th class="n" title="Rank IC, 2021+ (never tuned on)">IC out</th><th class="n">naive</th><th class="n">MAE</th><th class="n">naive</th><th class="n">in-band</th><th class="n">n</th></tr></thead><tbody>${[1, 2, 5].map(btRow).join('')}</tbody></table>
              <div class="tags mt-s">${bt ? `${tag(`${bt.origins} origins`, 'muted')} ${tag(`${bt.funds} funds · ${bt.deadFunds} closed`, 'muted')}` : ''} ${(ledger?.counts || []).map((x) => tag(`${x.engine} ${x.n.toLocaleString('en-IN')}`, ['math', 'ai', 'blend'].includes(x.engine) ? x.engine : 'muted', `${x.ver} · ${fmt.day(x.first)} → ${fmt.day(x.last)}`)).join(' ')}</div>
            </div>
          </div>
        </div>
        ${GROUPS.map((g) => `<div class="card mt" id="s-${g.id}"><div class="card-head"><div><h3>${esc(g.title)}</h3></div>${g.total ? `<span class="pill" id="stMixTotal"></span>` : ''}</div><div class="form-grid">${g.fields.map(field).join('')}</div></div>`).join('')}
        <div class="card mt" id="s-runs"><div class="card-head"><div><h3>Claude runs</h3><div class="sub">${tag('≈ API value, covered by Pro', 'muted')}</div></div></div>
          ${
            runs.length
              ? `<div class="table-wrap" style="border:0"><table><thead><tr><th>#</th><th>Type</th><th></th><th>Started</th><th class="n">Took</th><th>Model</th><th class="n">Funds</th><th class="n">Tokens</th><th class="n">≈ $</th><th>Note</th></tr></thead><tbody>${runs
                  .map(
                    (r) => `<tr><td>${r.id}</td><td>${esc({ quick: 'Refresh AI', full: 'Sweep', portfolio: 'Review', taxrules: 'Tax rules' }[r.kind] || r.kind)}</td>
                <td>${r.status === 'done' ? tag('done', 'good') : r.status === 'failed' ? tag('failed', 'bad') : tag(r.status, 'muted')}</td>
                <td>${new Date(r.started_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                <td class="n">${fmt.dur(r.duration_ms)}</td><td class="faint" style="font-size:12px">${esc(r.model || '–')}</td><td class="n">${r.funds ?? '–'}</td>
                <td class="n">${r.input_tokens ? `${fmt.num(r.input_tokens / 1000, 0)}K / ${fmt.num(r.output_tokens / 1000, 1)}K` : '–'}</td>
                <td class="n">${r.cost_usd ? r.cost_usd.toFixed(2) : '–'}</td><td class="faint" style="max-width:280px;white-space:normal;font-size:12px">${esc(r.error || '')}</td></tr>`,
                  )
                  .join('')}</tbody></table></div>`
              : '<div class="muted">No runs yet.</div>'
          }</div>
        <div class="muted mt" style="font-size:12px">Local only · data stays in <code>data/</code> · estimates, not advice · not SEBI-registered.</div>
        <div class="savebar" id="stBar" hidden><span><b id="stN">0</b> change(s)</span><div class="row"><button class="btn ghost" id="stDiscard">Discard</button><button class="btn primary" id="stSave">Save</button></div></div>
      </div>
    </div>`;

  // Dirty tracking -> sticky save bar
  const changed = () => {
    const patch = {};
    let n = 0;
    view.querySelectorAll('[data-p]').forEach((i) => {
      const t = i.dataset.t;
      const v = t === 'bool' ? i.checked : t === 'number' ? Number(i.value) : i.value.trim();
      const diff = String(v) !== String(get(s, i.dataset.p));
      i.closest('.field')?.classList.toggle('changed', diff);
      if (diff) {
        set(patch, i.dataset.p, v);
        n++;
      }
    });
    return { patch, n };
  };
  const refreshBar = () => {
    const { n } = changed();
    view.querySelector('#stBar').hidden = !n;
    view.querySelector('#stN').textContent = n;
    const el = view.querySelector('#stMixTotal');
    if (el) {
      const tot = Object.keys(BUCKETS).reduce((a, k) => a + (Number(view.querySelector(`[data-p="targetMix.${k}"]`)?.value) || 0), 0);
      el.innerHTML = `<span class="dot ${Math.abs(tot - 100) < 0.01 ? 'ok' : 'warn'}"></span>${tot}%`;
    }
  };
  refreshBar();
  view.querySelectorAll('[data-p]').forEach((i) =>
    i.addEventListener(i.tagName === 'SELECT' || i.type === 'checkbox' ? 'change' : 'input', () => {
      if (i.type === 'checkbox') i.parentElement.querySelector('span').textContent = i.checked ? 'On' : 'Off';
      refreshBar();
    }),
  );
  view.querySelector('#stDiscard').onclick = () => renderSettings(view);
  view.querySelector('#stSave').onclick = async () => {
    const { patch, n } = changed();
    if (!n) return;
    if (patch.targetMix) {
      const tot = Object.keys(BUCKETS).reduce((a, k) => a + Number(view.querySelector(`[data-p="targetMix.${k}"]`).value || 0), 0);
      if (Math.abs(tot - 100) > 0.01) return toast(`Target mix is ${tot}%, make it 100%`, 'err');
    }
    try {
      state.settings = await api('/settings', { method: 'PUT', body: patch });
      toast(`Saved ${n} change${n > 1 ? 's' : ''}`);
      state.market = null;
      setTimeout(() => window.dispatchEvent(new Event('data-changed')), 3000);
      renderSettings(view);
    } catch (e) {
      toast(e.message, 'err');
    }
  };
  // Section nav highlight
  const links = [...view.querySelectorAll('#stNav a')];
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          const id = e.target.id.replace('s-', '');
          links.forEach((a) => a.classList.toggle('on', a.dataset.s === id));
        }
    },
    { rootMargin: '-40% 0px -55% 0px' },
  );
  view.querySelectorAll('[id^="s-"]').forEach((sec) => io.observe(sec));
  links.forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      view.querySelector('#s-' + a.dataset.s)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }),
  );

  view.querySelector('#stReset').onclick = () =>
    modal(`<h2>Reset all settings?</h2><div class="tags mt-s">${tag('portfolio untouched', 'good')} ${tag('Claude history untouched', 'good')}</div><div class="row mt" style="justify-content:flex-end"><button class="btn ghost" data-close>Cancel</button><button class="btn danger" id="rsGo">Reset</button></div>`, (box, close) => {
      box.querySelector('#rsGo').onclick = async () => {
        await api('/settings/reset', { method: 'POST' });
        close();
        toast('Reset');
        renderSettings(view);
      };
    });
  view.querySelector('#stCheck').onclick = async (e) => {
    e.target.disabled = true;
    await api('/ai/check', { method: 'POST' }).catch(() => null);
    window.dispatchEvent(new Event('kick-poll'));
    renderSettings(view);
  };
  view.querySelector('#stFeeds').onclick = async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Refreshing…';
    await api('/macro/refresh', { method: 'POST' }).catch((err) => toast(err.message, 'err'));
    renderSettings(view);
  };
  view.querySelector('#stTax').onclick = async (e) => {
    e.target.disabled = true;
    try {
      await api('/taxrules/check', { method: 'POST' });
      toast('Claude is checking tax rules (1–3 min)');
      window.dispatchEvent(new Event('kick-poll'));
    } catch (err) {
      toast(err.message, 'err', 8000);
      e.target.disabled = false;
    }
  };
  view.querySelector('#stTaxApply')?.addEventListener('click', async () => {
    await api('/taxrules/apply', { method: 'POST' });
    toast('Tax rules updated');
    state.settings = await api('/settings');
    renderSettings(view);
  });
  view.querySelector('#stTaxDismiss')?.addEventListener('click', async () => {
    await api('/taxrules/dismiss', { method: 'POST' });
    renderSettings(view);
  });
  view.querySelector('#stBt').onclick = async (e) => {
    e.target.disabled = true;
    await api('/backtest/run', { method: 'POST', body: {} });
    toast('Backtest running (~10 s)');
    setTimeout(() => renderSettings(view), 12000);
  };
}
