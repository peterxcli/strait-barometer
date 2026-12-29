// Minimal SVG charts: a time line, stacked columns, a sparkline.
// Each chart re-renders to its container's pixel width, has pointer + keyboard readouts,
// and is paired with a data table by the caller.
import { h, s } from './common.js';

let tip;
function tooltip() {
  if (!tip) tip = document.body.appendChild(h('div', { class: 'tooltip', role: 'status', hidden: true }));
  return tip;
}
function showTip(title, rows, x, y) {
  const t = tooltip();
  // replaceChildren does not flatten arrays (it would print them as text), so the rows are spread.
  t.replaceChildren(
    h('div', { class: 'tt-title' }, title),
    ...rows.map((r) => h('div', { class: 'tt-row' }, r.color ? h('i', { class: 'tt-key', style: `background:${r.color}` }) : null, h('span', {}, r.label), h('b', {}, r.value ?? ''))),
  );
  t.hidden = false;
  const w = t.offsetWidth, ht = t.offsetHeight;
  const left = x + 14 + w > innerWidth - 8 ? x - 14 - w : x + 14;
  t.style.left = `${Math.max(8, left)}px`;
  t.style.top = `${Math.max(8, Math.min(innerHeight - ht - 8, y - ht / 2))}px`;
}
const hideTip = () => { if (tip) tip.hidden = true; };

/** Re-render on resize and theme change; `draw(width)` returns nothing. */
function responsive(container, draw) {
  let last = 0;
  const render = () => {
    const w = Math.floor(container.clientWidth);
    if (w > 0) { last = w; draw(w); }
  };
  new ResizeObserver(() => { if (Math.floor(container.clientWidth) !== last) render(); }).observe(container);
  render();
}

function niceMax(v) {
  if (v <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].map((m) => m * pow).find((m) => m >= v);
}

/** Pointer + arrow-key selection over n discrete positions. */
function selectable(svg, n, indexAt, onSelect, onClear) {
  let active = -1;
  const select = (i, ev) => { active = Math.max(0, Math.min(n - 1, i)); onSelect(active, ev); };
  const clear = () => { active = -1; onClear(); hideTip(); };
  svg.addEventListener('pointermove', (ev) => select(indexAt(ev), ev));
  svg.addEventListener('pointerleave', clear);
  svg.addEventListener('blur', clear);
  svg.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); select((active < 0 ? n - 1 : active) + (ev.key === 'ArrowLeft' ? -1 : 1)); }
    else if (ev.key === 'Home') { ev.preventDefault(); select(0); }
    else if (ev.key === 'End') { ev.preventDefault(); select(n - 1); }
    else if (ev.key === 'Escape') clear();
  });
}

/**
 * Single-series line over time on a fixed 0..yMax scale.
 * points: [{ t: ms, v: number, rows: [{label, value}] }]; bands: [{ from, label }] label the y ranges.
 */
export function lineChart(container, { points, bands = [], label, timeFmt, valueFmt = (v) => v.toFixed(1) }) {
  responsive(container, (W) => {
    const H = 240, m = { l: 34, r: 58, t: 14, b: 26 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const top = Math.max(...points.map((p) => p.v));
    const yMax = Math.min(100, Math.max(50, Math.ceil((top + 5) / 25) * 25));
    const t0 = points[0].t, t1 = points.at(-1).t;
    const x = (t) => (t1 === t0 ? m.l + pw / 2 : m.l + ((t - t0) / (t1 - t0)) * pw);
    const y = (v) => m.t + ph - (v / yMax) * ph;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', tabindex: 0, 'aria-label': `${label}。使用左右方向鍵逐點查看。` });

    for (let v = 0; v <= yMax; v += 25) {
      svg.append(s('line', { class: v === 0 ? 'baseline' : 'gridline', x1: m.l, x2: m.l + pw, y1: y(v), y2: y(v) }), s('text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, v));
    }
    for (const b of bands) {
      if (b.from >= yMax) continue;
      svg.append(s('text', { class: 'band-label', x: m.l + pw + 8, y: y(Math.min(b.from + 12.5, yMax - 6)) + 4 }, b.label));
    }
    const ticks = Math.max(2, Math.min(6, Math.floor(pw / 90)));
    if (t1 > t0) for (let i = 0; i <= ticks; i++) {
      const t = t0 + ((t1 - t0) * i) / ticks;
      svg.append(s('text', { x: x(t), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === ticks ? 'end' : 'middle' }, timeFmt(t)));
    }

    const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join('');
    if (points.length > 1) {
      svg.append(s('path', { d: `${d}L${x(t1).toFixed(1)} ${y(0)}L${x(t0).toFixed(1)} ${y(0)}Z`, fill: 'var(--series-1)', opacity: 0.1 }));
      svg.append(s('path', { d, fill: 'none', stroke: 'var(--series-1)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    const end = points.at(-1);
    svg.append(s('circle', { cx: x(end.t), cy: y(end.v), r: 5, fill: 'var(--series-1)', stroke: 'var(--surface)', 'stroke-width': 2 }));
    svg.append(s('text', { class: 'value-label', x: Math.min(x(end.t), m.l + pw - 4), y: y(end.v) - 12, 'text-anchor': 'end' }, valueFmt(end.v)));

    const cross = s('line', { class: 'crosshair', y1: m.t, y2: m.t + ph, visibility: 'hidden' });
    const dot = s('circle', { r: 5, fill: 'var(--series-1)', stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
    svg.append(cross, dot);

    selectable(svg, points.length,
      (ev) => {
        const r = svg.getBoundingClientRect();
        const px = ((ev.clientX - r.left) / r.width) * W;
        return points.reduce((best, p, i) => (Math.abs(x(p.t) - px) < Math.abs(x(points[best].t) - px) ? i : best), 0);
      },
      (i, ev) => {
        const p = points[i], r = svg.getBoundingClientRect();
        const cx = x(p.t), cy = y(p.v);
        for (const el of [cross, dot]) el.setAttribute('visibility', 'visible');
        cross.setAttribute('x1', cx); cross.setAttribute('x2', cx);
        dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);
        showTip(timeFmt(p.t, true), p.rows, ev ? ev.clientX : r.left + (cx / W) * r.width, ev ? ev.clientY : r.top + (cy / H) * r.height);
      },
      () => { for (const el of [cross, dot]) el.setAttribute('visibility', 'hidden'); });

    container.replaceChildren(svg);
  });
}

/**
 * Stacked columns. rows: [{ label, title, values: { key: n } }]; series: [{ key, label, color }].
 */
export function stackedColumns(container, { rows, series, label, unit = '' }) {
  responsive(container, (W) => {
    const H = 220, m = { l: 34, r: 8, t: 18, b: 26 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const totals = rows.map((r) => series.reduce((a, k) => a + (r.values[k.key] || 0), 0));
    const yMax = niceMax(Math.max(...totals, 1));
    const band = pw / rows.length;
    const bw = Math.max(3, Math.min(24, band - 2));
    const y = (v) => m.t + ph - (v / yMax) * ph;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', tabindex: 0, 'aria-label': `${label}。使用左右方向鍵逐日查看。` });

    for (let i = 0; i <= 4; i++) {
      const v = (yMax / 4) * i;
      svg.append(s('line', { class: i === 0 ? 'baseline' : 'gridline', x1: m.l, x2: m.l + pw, y1: y(v), y2: y(v) }), s('text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, Number.isInteger(v) ? v : v.toFixed(1)));
    }
    const every = Math.ceil(rows.length / Math.max(2, Math.floor(pw / 56)));
    const cols = rows.map((r, i) => {
      const cx = m.l + band * i + band / 2;
      const g = s('g', {});
      let acc = 0;
      const parts = series.filter((k) => (r.values[k.key] || 0) > 0);
      parts.forEach((k, j) => {
        const v = r.values[k.key];
        const y1 = y(acc + v), y0 = y(acc);
        acc += v;
        const gap = j < parts.length - 1 ? 2 : 0; // 2px surface gap between stacked segments
        const hgt = Math.max(1, y0 - y1 - gap);
        const topY = y1 + gap, rr = j === parts.length - 1 ? Math.min(4, bw / 2, hgt) : 0;
        const x0 = cx - bw / 2;
        g.append(s('path', { fill: k.color, d: `M${x0} ${topY + hgt}V${topY + rr}q0-${rr} ${rr}-${rr}h${bw - 2 * rr}q${rr} 0 ${rr} ${rr}V${topY + hgt}Z` }));
      });
      svg.append(g);
      if ((rows.length - 1 - i) % every === 0) svg.append(s('text', { x: cx, y: H - 6, 'text-anchor': 'middle' }, r.label));
      return g;
    });
    const peak = totals.indexOf(Math.max(...totals));
    if (totals[peak] > 0) svg.append(s('text', { class: 'value-label', x: m.l + band * peak + band / 2, y: y(totals[peak]) - 6, 'text-anchor': 'middle' }, totals[peak]));

    selectable(svg, rows.length,
      (ev) => {
        const r = svg.getBoundingClientRect();
        return Math.floor((((ev.clientX - r.left) / r.width) * W - m.l) / band);
      },
      (i, ev) => {
        cols.forEach((g, j) => g.setAttribute('opacity', j === i ? 1 : 0.4));
        const r = svg.getBoundingClientRect();
        const cx = m.l + band * i + band / 2;
        showTip(rows[i].title, [
          ...series.map((k) => ({ label: k.label, value: `${rows[i].values[k.key] ?? 0}${unit}`, color: k.color })),
          ...(series.length > 1 ? [{ label: '合計', value: `${totals[i]}${unit}` }] : []),
        ], ev ? ev.clientX : r.left + (cx / W) * r.width, ev ? ev.clientY : r.top + r.height / 2);
      },
      () => cols.forEach((g) => g.setAttribute('opacity', 1)));

    container.replaceChildren(svg);
  });
}

/** Quiet trend line with the latest point picked out. */
export function sparkline(container, values) {
  if (values.length < 2) return;
  responsive(container, (W) => {
    const H = 36, pad = 5;
    const lo = Math.min(...values), hi = Math.max(...values);
    const x = (i) => pad + (i / (values.length - 1)) * (W - 2 * pad);
    const y = (v) => (hi === lo ? H / 2 : H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad));
    container.replaceChildren(s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true' },
      s('path', { d: values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(''), fill: 'none', stroke: 'var(--muted-mark)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
      s('circle', { cx: x(values.length - 1), cy: y(values.at(-1)), r: 4, fill: 'var(--series-1)', stroke: 'var(--surface)', 'stroke-width': 2 })));
  });
}

/** Collapsible table twin for a chart. columns: [{ label, num }]; rows: arrays of cell text. */
export function tableView(columns, rows, caption = '資料表') {
  return h('details', { class: 'table-view' }, h('summary', {}, caption),
    h('div', { class: 'table-scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'num' : null, scope: 'col' }, c.label)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((cell, i) => h('td', { class: columns[i].num ? 'num' : null }, cell))))))));
}

/**
 * Status-page strip: one tick per day, oldest on the left.
 * days: [{ title, state: 'ok' | 'partial' | 'fail' | 'none', rows: [{label, value}] }]
 */
export function statusStrip(container, { days, label }) {
  responsive(container, (W) => {
    const H = 30, gap = 2, n = days.length;
    const bw = Math.max(1, (W - gap * (n - 1)) / n);
    const svg = s('svg', { class: 'strip', viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', tabindex: 0, 'aria-label': `${label}。使用左右方向鍵逐日查看。` });
    const ticks = days.map((d, i) => svg.appendChild(s('rect', { class: `tick tick-${d.state}`, x: (i * (bw + gap)).toFixed(2), y: 0, width: bw.toFixed(2), height: H, rx: Math.min(2, bw / 2) })));
    selectable(svg, n,
      (ev) => {
        const r = svg.getBoundingClientRect();
        return Math.floor(((ev.clientX - r.left) / r.width) * n);
      },
      (i, ev) => {
        ticks.forEach((t, j) => t.setAttribute('opacity', j === i ? 1 : 0.4));
        const r = svg.getBoundingClientRect();
        showTip(days[i].title, days[i].rows, ev ? ev.clientX : r.left + ((i + 0.5) / n) * r.width, ev ? ev.clientY : r.top + r.height / 2);
      },
      () => ticks.forEach((t) => t.setAttribute('opacity', 1)));
    container.replaceChildren(svg);
  });
}

export const legend = (series) => h('div', { class: 'legend' }, series.map((k) => h('span', {}, h('i', { style: `background:${k.color}` }), k.label)));
