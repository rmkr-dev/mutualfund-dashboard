// Small dependency-free SVG chart kit: line/area (with band + crosshair tooltip), histogram,
// scatter, horizontal sparkline and range bar. Colours come from CSS custom properties.
import { esc, hideTip, showTip } from './core.js';

const NS = 'http://www.w3.org/2000/svg';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function svgEl(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

export function niceTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}

function dayTicks(min, max, width) {
  const span = max - min;
  const maxTicks = Math.max(2, Math.floor(width / 80));
  const out = [];
  const start = new Date(min * 86400000);
  let stepMonths = span > 3650 ? 24 : span > 1460 ? 12 : span > 700 ? 6 : span > 300 ? 3 : 1;
  while (span / 30.4 / stepMonths > maxTicks) stepMonths *= 2;
  let y = start.getUTCFullYear();
  let m = stepMonths >= 12 ? 0 : Math.ceil((start.getUTCMonth() + 1) / stepMonths) * stepMonths;
  for (;;) {
    while (m >= 12) {
      m -= 12;
      y++;
    }
    const d = Date.UTC(y, m, 1) / 86400000;
    if (d > max) break;
    if (d >= min) out.push({ v: d, label: stepMonths >= 12 ? String(y) : `${MON[m]} ${String(y).slice(2)}` });
    m += stepMonths;
  }
  return out;
}

function observe(el, render) {
  render();
  if (el._ro) el._ro.disconnect();
  let last = el.clientWidth;
  el._ro = new ResizeObserver(() => {
    if (Math.abs(el.clientWidth - last) > 4) {
      last = el.clientWidth;
      render();
    }
  });
  el._ro.observe(el);
}

function pathFor(xs, ys, sx, sy) {
  let d = '';
  let pen = false;
  for (let i = 0; i < xs.length; i++) {
    const y = ys[i];
    if (y == null || !Number.isFinite(y)) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${sy(y).toFixed(1)}`;
    pen = true;
  }
  return d;
}

/**
 * opts: { series:[{name,x,y,color,width,dash}], band?:{x,lo,hi,color}, height, yFmt, xFmt, xType:'day'|'num',
 *         tipTitle(x), endLabels:boolean, refLine?:{y,label}, yMinZero?:boolean }
 */
export function lineChart(el, opts) {
  el.classList.add('chart');
  const render = () => {
    el.innerHTML = '';
    const W = Math.max(280, el.clientWidth);
    const H = opts.height || 260;
    const series = opts.series.filter((s) => s.x.length);
    if (!series.length && !opts.band) return;
    const m = { l: 52, r: opts.endLabels ? 112 : 14, t: 12, b: 26 };
    const allX = [...series.flatMap((s) => s.x), ...(opts.band?.x || [])];
    const allY = [...series.flatMap((s) => s.y), ...(opts.band ? [...opts.band.lo, ...opts.band.hi] : [])].filter((v) => v != null && Number.isFinite(v));
    if (opts.refLine) allY.push(opts.refLine.y);
    const x0 = Math.min(...allX);
    const x1 = Math.max(...allX);
    let y0 = Math.min(...allY);
    let y1 = Math.max(...allY);
    if (opts.yMinZero) y0 = Math.min(0, y0);
    const pad = (y1 - y0) * 0.06 || 1;
    y0 -= pad;
    y1 += pad;
    const yt = niceTicks(y0, y1, 5);
    y0 = Math.min(y0, yt[0]);
    y1 = Math.max(y1, yt[yt.length - 1]);
    const sx = (v) => m.l + ((v - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
    const sy = (v) => m.t + (1 - (v - y0) / (y1 - y0 || 1)) * (H - m.t - m.b);
    const svg = svgEl('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.ariaLabel || 'chart' }, el);
    const yFmt = opts.yFmt || ((v) => v.toFixed(0));
    for (const t of yt) {
      svgEl('line', { x1: m.l, x2: W - m.r, y1: sy(t), y2: sy(t), class: 'gridline' }, svg);
      svgEl('text', { x: m.l - 8, y: sy(t) + 4, 'text-anchor': 'end' }, svg).textContent = yFmt(t);
    }
    const xt = opts.xType === 'day' ? dayTicks(x0, x1, W - m.l - m.r) : niceTicks(x0, x1, Math.max(2, Math.floor((W - m.l - m.r) / 90))).map((v) => ({ v, label: (opts.xFmt || String)(v) }));
    for (const t of xt) svgEl('text', { x: sx(t.v), y: H - 6, 'text-anchor': 'middle' }, svg).textContent = t.label;
    svgEl('line', { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: 'axisline' }, svg);
    if (opts.refLine) {
      svgEl('line', { x1: m.l, x2: W - m.r, y1: sy(opts.refLine.y), y2: sy(opts.refLine.y), stroke: 'var(--text-3)', 'stroke-dasharray': '4 4' }, svg);
      if (opts.refLine.label) svgEl('text', { x: m.l + 6, y: sy(opts.refLine.y) - 5 }, svg).textContent = opts.refLine.label;
    }
    if (opts.band) {
      const b = opts.band;
      let d = '';
      for (let i = 0; i < b.x.length; i++) d += `${i ? 'L' : 'M'}${sx(b.x[i]).toFixed(1)},${sy(b.hi[i]).toFixed(1)}`;
      for (let i = b.x.length - 1; i >= 0; i--) d += `L${sx(b.x[i]).toFixed(1)},${sy(b.lo[i]).toFixed(1)}`;
      svgEl('path', { d: d + 'Z', fill: b.color || 'var(--band)', stroke: 'none' }, svg);
    }
    for (const s of series) {
      if (!s.dotsOnly) svgEl('path', { d: pathFor(s.x, s.y, sx, sy), fill: 'none', stroke: s.color || 'var(--s1)', 'stroke-width': s.width || 2, 'stroke-dasharray': s.dash || null, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'stroke-opacity': s.opacity ?? null }, svg);
      if (s.dots || s.dotsOnly)
        for (let i = 0; i < s.x.length; i++) {
          const v = s.y[i];
          if (v == null || !Number.isFinite(v)) continue;
          svgEl('circle', { cx: sx(s.x[i]), cy: sy(v), r: s.r || 4, fill: s.color || 'var(--s1)', stroke: 'var(--chart-surface)', 'stroke-width': 1.5 }, svg);
        }
    }

    if (opts.endLabels) {
      const labels = [];
      for (const s of series) {
        let i = s.y.length - 1;
        while (i >= 0 && (s.y[i] == null || !Number.isFinite(s.y[i]))) i--;
        if (i < 0) continue;
        labels.push({ y: sy(s.y[i]), text: `${s.name} ${yFmt(s.y[i])}`, color: s.color, x: sx(s.x[i]) });
      }
      if (opts.band) {
        const n = opts.band.x.length - 1;
        labels.push({ y: sy(opts.band.hi[n]), text: `${opts.band.hiName || 'Bull'} ${yFmt(opts.band.hi[n])}`, x: sx(opts.band.x[n]), muted: true });
        labels.push({ y: sy(opts.band.lo[n]), text: `${opts.band.loName || 'Bear'} ${yFmt(opts.band.lo[n])}`, x: sx(opts.band.x[n]), muted: true });
      }
      labels.sort((a, b) => a.y - b.y);
      for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 14) labels[i].y = labels[i - 1].y + 14;
      for (const l of labels) {
        const t = svgEl('text', { x: W - m.r + 8, y: l.y + 4, class: l.muted ? '' : 'end-label' }, svg);
        t.textContent = l.text;
      }
    }

    // Hover layer: crosshair + tooltip
    const ref = series[0] || { x: opts.band.x };
    const hover = svgEl('g', {}, svg);
    const hit = svgEl('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: 'transparent' }, svg);
    hit.addEventListener('mousemove', (ev) => {
      const box = svg.getBoundingClientRect();
      const px = ev.clientX - box.left;
      const xv = x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0);
      let lo = 0;
      let hi = ref.x.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ref.x[mid] < xv) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0 && Math.abs(ref.x[lo - 1] - xv) < Math.abs(ref.x[lo] - xv)) lo--;
      const xval = ref.x[lo];
      hover.innerHTML = '';
      svgEl('line', { x1: sx(xval), x2: sx(xval), y1: m.t, y2: H - m.b, class: 'crosshair' }, hover);
      const rows = [];
      for (const s of series) {
        const k = s.x.indexOf(xval);
        const v = k >= 0 ? s.y[k] : null;
        if (v == null) continue;
        svgEl('circle', { cx: sx(xval), cy: sy(v), r: 4, fill: s.color || 'var(--s1)', stroke: 'var(--chart-surface)', 'stroke-width': 2 }, hover);
        rows.push(`<div class="tt-row"><span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${s.color};margin-right:5px"></i>${esc(s.name)}</span><b>${yFmt(v)}</b></div>`);
      }
      if (opts.band) {
        const k = opts.band.x.indexOf(xval);
        if (k >= 0) rows.push(`<div class="tt-row"><span>${opts.band.loName || 'Bear'} – ${opts.band.hiName || 'Bull'}</span><b>${yFmt(opts.band.lo[k])} – ${yFmt(opts.band.hi[k])}</b></div>`);
      }
      const title = opts.tipTitle ? opts.tipTitle(xval) : opts.xType === 'day' ? new Date(xval * 86400000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : String(xval);
      showTip(`<div class="tt-title">${esc(title)}</div>${rows.join('')}`, ev.clientX, ev.clientY);
    });
    hit.addEventListener('mouseleave', () => {
      hover.innerHTML = '';
      hideTip();
    });
  };
  observe(el, render);
}

/** Histogram of rolling returns. bins:[{from,to,n}], marks:[{v,label}] */
export function histogram(el, { bins, marks = [], height = 170, color = 'var(--s1)', unit = '%' }) {
  el.classList.add('chart');
  const render = () => {
    el.innerHTML = '';
    if (!bins?.length) return;
    const W = Math.max(240, el.clientWidth);
    const H = height;
    const m = { l: 34, r: 10, t: 18, b: 24 };
    const x0 = bins[0].from;
    const x1 = bins[bins.length - 1].to;
    const maxN = Math.max(...bins.map((b) => b.n));
    const total = bins.reduce((a, b) => a + b.n, 0);
    const sx = (v) => m.l + ((v - x0) / (x1 - x0)) * (W - m.l - m.r);
    const sy = (n) => m.t + (1 - n / maxN) * (H - m.t - m.b);
    const svg = svgEl('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` }, el);
    for (const t of niceTicks(0, (maxN / total) * 100, 3)) {
      const n = (t / 100) * total;
      if (n > maxN) continue;
      svgEl('line', { x1: m.l, x2: W - m.r, y1: sy(n), y2: sy(n), class: 'gridline' }, svg);
      svgEl('text', { x: m.l - 6, y: sy(n) + 4, 'text-anchor': 'end' }, svg).textContent = `${t}%`;
    }
    const base = H - m.b;
    for (const b of bins) {
      const x = sx(b.from) + 1;
      const w = Math.max(1, sx(b.to) - sx(b.from) - 2);
      const y = sy(b.n);
      const h = base - y;
      if (h > 0.5) {
        const r = Math.min(4, w / 2, h);
        svgEl('path', { d: `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`, fill: b.to <= 0 ? 'var(--neutral-series)' : color }, svg);
      }
      const hitR = svgEl('rect', { x: sx(b.from), y: m.t, width: sx(b.to) - sx(b.from), height: base - m.t, fill: 'transparent' }, svg);
      hitR.addEventListener('mousemove', (ev) => showTip(`<div class="tt-title">${b.from}${unit} to ${b.to}${unit}</div><div class="tt-row"><span>Share of periods</span><b>${((b.n / total) * 100).toFixed(1)}%</b></div>`, ev.clientX, ev.clientY));
      hitR.addEventListener('mouseleave', hideTip);
    }
    svgEl('line', { x1: m.l, x2: W - m.r, y1: base, y2: base, class: 'axisline' }, svg);
    for (const t of niceTicks(x0, x1, Math.floor((W - m.l) / 60))) svgEl('text', { x: sx(t), y: H - 6, 'text-anchor': 'middle' }, svg).textContent = `${t}${unit}`;
    // Labels: with two marks, the left one hangs left and the right one hangs right so they never collide
    const shown = marks.filter((mk) => mk.v != null && mk.v >= x0 && mk.v <= x1).sort((a, b) => a.v - b.v);
    shown.forEach((mk, i) => {
      svgEl('line', { x1: sx(mk.v), x2: sx(mk.v), y1: m.t - 4, y2: base, stroke: 'var(--text)', 'stroke-width': 1.5, 'stroke-dasharray': mk.dash ? '3 3' : null }, svg);
      const anchor = shown.length < 2 ? 'middle' : i === 0 ? 'end' : 'start';
      const dx = anchor === 'end' ? -4 : anchor === 'start' ? 4 : 0;
      svgEl('text', { x: sx(mk.v) + dx, y: m.t - 7, 'text-anchor': anchor, class: mk.dash ? '' : 'end-label' }, svg).textContent = mk.label;
    });
  };
  observe(el, render);
}

/**
 * Scatter with zoom & pan. points:[{x,y,color,ring,tip,onClick,dim}]
 * Wheel = zoom at cursor, drag = pan, double-click = reset. `view` (an object you keep) persists the zoom.
 */
export function scatter(el, { points, height = 440, xFmt = (v) => v, yFmt = (v) => v, xLabel = '', yLabel = '', refY, refLabel, view = null, onView }) {
  el.classList.add('chart', 'zoomable');
  const pts = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!pts.length) {
    el.innerHTML = '';
    return;
  }
  const xs = pts.map((p) => p.x).sort((a, b) => a - b);
  const ys = pts.map((p) => p.y).sort((a, b) => a - b);
  const q = (a, f) => a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * f)))];
  const home = { x0: Math.min(q(xs, 0.005), 0), x1: q(xs, 0.995) * 1.05, y0: Math.min(q(ys, 0.005), refY ?? Infinity) - 1, y1: q(ys, 0.995) + 1 };
  const v = view && view.x1 > view.x0 ? view : { ...home };
  const render = () => {
    el.innerHTML = '';
    const W = Math.max(320, el.clientWidth);
    const H = height;
    const m = { l: 52, r: 16, t: 14, b: 40 };
    const xt = niceTicks(v.x0, v.x1, 6);
    const yt = niceTicks(v.y0, v.y1, 6);
    const sx = (x) => m.l + ((x - v.x0) / (v.x1 - v.x0)) * (W - m.l - m.r);
    const sy = (y) => m.t + (1 - (y - v.y0) / (v.y1 - v.y0)) * (H - m.t - m.b);
    const inView = (p) => p.x >= v.x0 && p.x <= v.x1 && p.y >= v.y0 && p.y <= v.y1;
    const svg = svgEl('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` }, el);
    const clipId = 'clip' + Math.random().toString(36).slice(2, 8);
    const defs = svgEl('defs', {}, svg);
    const cp = svgEl('clipPath', { id: clipId }, defs);
    svgEl('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b }, cp);
    for (const t of yt) {
      if (t < v.y0 || t > v.y1) continue;
      svgEl('line', { x1: m.l, x2: W - m.r, y1: sy(t), y2: sy(t), class: 'gridline' }, svg);
      svgEl('text', { x: m.l - 8, y: sy(t) + 4, 'text-anchor': 'end' }, svg).textContent = yFmt(t);
    }
    for (const t of xt) {
      if (t < v.x0 || t > v.x1) continue;
      svgEl('line', { x1: sx(t), x2: sx(t), y1: m.t, y2: H - m.b, class: 'gridline' }, svg);
      svgEl('text', { x: sx(t), y: H - m.b + 16, 'text-anchor': 'middle' }, svg).textContent = xFmt(t);
    }
    svgEl('text', { x: (W + m.l) / 2, y: H - 4, 'text-anchor': 'middle' }, svg).textContent = xLabel;
    svgEl('text', { x: 12, y: (H - m.b) / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${(H - m.b) / 2})` }, svg).textContent = yLabel;
    const g = svgEl('g', { 'clip-path': `url(#${clipId})` }, svg);
    if (refY != null && refY >= v.y0 && refY <= v.y1) {
      svgEl('line', { x1: m.l, x2: W - m.r, y1: sy(refY), y2: sy(refY), stroke: 'var(--text-3)', 'stroke-dasharray': '4 4' }, g);
      svgEl('text', { x: W - m.r - 4, y: sy(refY) - 5, 'text-anchor': 'end' }, svg).textContent = refLabel || `Floor ${refY}%`;
    }
    const order = [...pts].sort((a, b) => (a.dim ? 0 : 1) - (b.dim ? 0 : 1) || (a.ring ? 1 : 0) - (b.ring ? 1 : 0));
    for (const p of order) {
      if (!inView(p)) continue;
      svgEl('circle', { cx: sx(p.x), cy: sy(p.y), r: p.ring ? 5.5 : 4, fill: p.dim ? 'var(--neutral-series)' : p.color, 'fill-opacity': p.dim ? 0.25 : p.ring ? 1 : 0.8, stroke: p.ring ? 'var(--text)' : 'var(--chart-surface)', 'stroke-width': p.ring ? 2 : 1 }, g);
    }
    const hl = svgEl('g', {}, svg);
    let cur = null;
    let drag = null;
    const toData = (px, py) => ({ x: v.x0 + ((px - m.l) / (W - m.l - m.r)) * (v.x1 - v.x0), y: v.y0 + (1 - (py - m.t) / (H - m.t - m.b)) * (v.y1 - v.y0) });
    svg.addEventListener('mousemove', (ev) => {
      const box = svg.getBoundingClientRect();
      const px = ev.clientX - box.left;
      const py = ev.clientY - box.top;
      if (drag) {
        const dx = ((px - drag.px) / (W - m.l - m.r)) * (drag.v.x1 - drag.v.x0);
        const dy = ((py - drag.py) / (H - m.t - m.b)) * (drag.v.y1 - drag.v.y0);
        Object.assign(v, { x0: drag.v.x0 - dx, x1: drag.v.x1 - dx, y0: drag.v.y0 + dy, y1: drag.v.y1 + dy });
        drag.moved = true;
        render();
        return;
      }
      let best = null;
      let bd = 196;
      for (const p of pts) {
        if (!inView(p) || p.dim) continue;
        const d = (sx(p.x) - px) ** 2 + (sy(p.y) - py) ** 2;
        if (d < bd) {
          bd = d;
          best = p;
        }
      }
      cur = best;
      hl.innerHTML = '';
      if (!best) return hideTip();
      svgEl('circle', { cx: sx(best.x), cy: sy(best.y), r: 7, fill: 'none', stroke: 'var(--text)', 'stroke-width': 2 }, hl);
      showTip(best.tip, ev.clientX, ev.clientY);
    });
    svg.addEventListener('mouseleave', () => {
      hl.innerHTML = '';
      hideTip();
      drag = null;
      el.classList.remove('dragging');
    });
    svg.addEventListener('mousedown', (ev) => {
      const box = svg.getBoundingClientRect();
      drag = { px: ev.clientX - box.left, py: ev.clientY - box.top, v: { ...v }, moved: false };
      el.classList.add('dragging');
      ev.preventDefault();
    });
    svg.addEventListener('mouseup', () => {
      const was = drag;
      drag = null;
      el.classList.remove('dragging');
      if (was?.moved) onView?.({ ...v });
      else cur?.onClick?.();
    });
    svg.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const box = svg.getBoundingClientRect();
        const c = toData(ev.clientX - box.left, ev.clientY - box.top);
        const k = ev.deltaY > 0 ? 1.18 : 1 / 1.18;
        Object.assign(v, { x0: c.x - (c.x - v.x0) * k, x1: c.x + (v.x1 - c.x) * k, y0: c.y - (c.y - v.y0) * k, y1: c.y + (v.y1 - c.y) * k });
        render();
        onView?.({ ...v });
      },
      { passive: false },
    );
    svg.addEventListener('dblclick', () => {
      Object.assign(v, home);
      render();
      onView?.({ ...v });
    });
  };
  el._zoom = (k) => {
    const cx = (v.x0 + v.x1) / 2;
    const cy = (v.y0 + v.y1) / 2;
    if (k === 0) Object.assign(v, home);
    else Object.assign(v, { x0: cx - (cx - v.x0) * k, x1: cx + (v.x1 - cx) * k, y0: cy - (cy - v.y0) * k, y1: cy + (v.y1 - cy) * k });
    render();
    onView?.({ ...v });
  };
  observe(el, render);
}

/** Background for a heatmap cell. mode 'seq' (0..1, one hue) or 'div' (-1..1, two hues + neutral). */
export function heatColor(val, mode = 'seq') {
  if (val == null || !Number.isFinite(val)) return 'var(--surface-2)';
  if (mode === 'div') {
    const a = Math.min(1, Math.abs(val));
    const hue = val >= 0 ? 'var(--s2)' : 'var(--s1)';
    return `color-mix(in srgb, ${hue} ${Math.round(a * 70)}%, var(--surface-2))`;
  }
  const a = Math.max(0, Math.min(1, (val - 0.4) / 0.6));
  return `color-mix(in srgb, var(--s1) ${Math.round(10 + a * 65)}%, var(--surface-2))`;
}

export function sparkline(values, { w = 92, h = 26, color } = {}) {
  if (!values?.length) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const sx = (i) => 2 + (i / (values.length - 1 || 1)) * (w - 4);
  const sy = (v) => 2 + (1 - (v - min) / (max - min || 1)) * (h - 4);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join('');
  const up = values[values.length - 1] >= values[0];
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="${d}" fill="none" stroke="${color || (up ? 'var(--s1)' : 'var(--neutral-series)')}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

/** [bear, base, bull] on a fixed domain, with your floor as a tick. */
export function rangeBar(r, { min, max, w = 130, h = 16, floor, color = 'var(--s1)' } = {}) {
  if (!r) return '';
  const sx = (v) => 5 + ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * (w - 10);
  const y = h / 2;
  let s = `<svg class="rangebar" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">`;
  s += `<line x1="5" x2="${w - 5}" y1="${y}" y2="${y}" stroke="var(--grid)" stroke-width="1"/>`;
  if (floor != null) s += `<line x1="${sx(floor)}" x2="${sx(floor)}" y1="2" y2="${h - 2}" stroke="var(--text-3)" stroke-width="1" stroke-dasharray="2 2"/>`;
  s += `<rect x="${sx(r[0])}" y="${y - 2.5}" width="${Math.max(2, sx(r[2]) - sx(r[0]))}" height="5" rx="2.5" fill="${color}" fill-opacity=".18" stroke="${color}" stroke-opacity=".5"/>`;
  s += `<circle cx="${sx(r[1])}" cy="${y}" r="4" fill="${color}" stroke="var(--chart-surface)" stroke-width="2"/>`;
  return s + '</svg>';
}
