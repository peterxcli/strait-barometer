// Shared helpers: DOM building, formatting, data loading, masthead.
// Everything from the data files is inserted as text, never as HTML.

const SVG_NS = 'http://www.w3.org/2000/svg';

function build(el, attrs, children) {
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}
export const h = (tag, attrs, ...children) => build(document.createElement(tag), attrs, children);
export const s = (tag, attrs, ...children) => build(document.createElementNS(SVG_NS, tag), attrs, children);
export const $ = (sel, root = document) => root.querySelector(sel);

/** Only http(s) links from data files are ever made clickable. */
export function safeUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
  } catch {
    return null;
  }
}
export const link = (url, text, attrs = {}) => {
  const href = safeUrl(url);
  return href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', ...attrs }, text) : h('span', attrs, text);
};

const TZ = 'Asia/Taipei';
const dtf = (opts) => new Intl.DateTimeFormat('zh-TW', { timeZone: TZ, hourCycle: 'h23', ...opts });
const F = {
  dateTime: dtf({ month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
  date: dtf({ year: 'numeric', month: 'numeric', day: 'numeric' }),
  md: dtf({ month: 'numeric', day: 'numeric' }),
};
export const fmt = {
  dateTime: (iso) => (iso ? F.dateTime.format(new Date(iso)) : '—'),
  date: (iso) => (iso ? F.date.format(new Date(iso)) : '—'),
  md: (iso) => F.md.format(new Date(iso)),
  /** 'YYYY-MM-DD' -> 'M/D' without any timezone shift. */
  ymd: (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`,
  num: (x, digits = 0) => (Number.isFinite(x) ? x.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—'),
  signed: (x, digits = 1, unit = '') => (Number.isFinite(x) ? `${x > 0 ? '+' : x < 0 ? '−' : '±'}${Math.abs(x).toFixed(digits)}${unit}` : '—'),
  usd: (x) => (x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(0)}K` : `$${Math.round(x)}`),
  interval: (min) => (min >= 1440 ? `每 ${min / 1440 === 1 ? '24 小時' : `${min / 1440} 天`}` : min >= 60 ? `每 ${min / 60} 小時` : `每 ${min} 分鐘`),
  ago(iso) {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (!Number.isFinite(m)) return '—';
    if (m < 1) return '剛剛';
    if (m < 60) return `${m} 分鐘前`;
    if (m < 1440) return `${Math.round(m / 60)} 小時前`;
    return `${Math.round(m / 1440)} 天前`;
  },
};

// Each tier has its own shape so the level never depends on colour alone.
const TIER_SHAPES = {
  calm: () => s('circle', { cx: 7, cy: 7, r: 6 }),
  watch: () => s('path', { d: 'M7 1 13.5 13H.5Z' }),
  elevated: () => s('path', { d: 'M7 .5 13.5 7 7 13.5.5 7Z' }),
  severe: () => s('path', { d: 'M4 .5h6L13.5 4v6L10 13.5H4L.5 10V4Z' }),
};
export const tierIcon = (id) => s('svg', { class: `tier-icon tier-${id}`, viewBox: '0 0 14 14', 'aria-hidden': 'true', fill: 'currentColor' }, (TIER_SHAPES[id] ?? TIER_SHAPES.calm)());

export async function loadJson(path) {
  const res = await fetch(`${path}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

export const COMPONENT_NAMES = {
  military: ['軍事動態', '國防部每日通報'],
  markets: ['預測市場', 'Polymarket 定價'],
  evacuation: ['撤僑訊號', '離境指示、館處公告、新聞'],
  advisories: ['旅遊警示', '五國政府'],
  news: ['新聞熱度', '近 24 小時標題'],
  finance: ['金融市場', '台股與匯率'],
};

const LOGO = () => s('svg', { viewBox: '0 0 32 32', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' },
  s('circle', { cx: 16, cy: 14, r: 11 }),
  s('path', { d: 'M16 14 22 8' }),
  s('circle', { cx: 16, cy: 14, r: 1.6, fill: 'currentColor', stroke: 'none' }),
  s('path', { d: 'M3 29c2.2-2 4.3-2 6.5 0s4.3 2 6.5 0 4.3-2 6.5 0 4.3 2 6.5 0' }));

const PAGES = [['index.html', '總覽'], ['news.html', '新聞'], ['exercises.html', '軍演'], ['about.html', '方法']];

export function mountMasthead(current) {
  const root = document.documentElement;
  const saved = localStorage.getItem('theme');
  if (saved) root.dataset.theme = saved;
  const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);
  const btn = h('button', { class: 'theme-btn', type: 'button' });
  const label = () => { btn.textContent = isDark() ? '淺色' : '深色'; btn.setAttribute('aria-label', `切換為${btn.textContent}模式`); };
  btn.addEventListener('click', () => {
    root.dataset.theme = isDark() ? 'light' : 'dark';
    localStorage.setItem('theme', root.dataset.theme);
    label();
    window.dispatchEvent(new Event('themechange'));
  });
  label();
  $('#mast').replaceChildren(h('div', { class: 'wrap mast-bar' },
    h('a', { class: 'brand', href: 'index.html' }, LOGO(), h('span', {}, h('span', { class: 'brand-name' }, '海峽晴雨表'), h('span', { class: 'brand-sub' }, 'Strait Barometer'))),
    h('nav', { class: 'nav', 'aria-label': '主選單' }, PAGES.map(([href, name]) => h('a', { href, 'aria-current': href === current ? 'page' : null }, name))),
    btn));
}

export function mountFooter(latest) {
  $('#foot').replaceChildren(h('div', { class: 'wrap' },
    h('p', {}, '海峽晴雨表是非官方的公開資料彙整，指數為自訂的示意性綜合指標，不構成預測，也不是投資、旅遊或安全建議。'),
    h('p', {}, latest ? `資料更新：${fmt.dateTime(latest.generatedAt)}（台北時間）` : '', ' · ', h('a', { href: 'about.html' }, '計算方法與資料來源')),
  ));
}

export function showError(target, err) {
  console.error(err);
  target.replaceChildren(h('div', { class: 'wrap' }, h('p', { class: 'empty' }, '資料尚未產生或暫時無法讀取，請稍後再試。')));
}

/** One headline row: title link, keyword tag, source and time. */
export function headlineItem(x) {
  const tags = { high: ['高強度用語', 'tag tag-high'], mid: ['軍演相關', 'tag tag-mid'] }[x.level];
  return h('li', {},
    link(x.url, x.title),
    tags ? h('span', { class: tags[1] }, tags[0]) : h('span', {}),
    h('span', { class: 'meta' }, [x.source, fmt.dateTime(x.publishedAt), x.lang === 'en' ? 'English' : null].filter(Boolean).join(' · ')));
}
