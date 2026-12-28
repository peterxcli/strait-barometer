import { h, $, loadJson, mountMasthead, mountFooter, showError, headlineItem } from './common.js';

mountMasthead('news.html');

const FILTERS = {
  lang: [['all', '全部語言'], ['zh', '中文'], ['en', 'English']],
  level: [['all', '全部標題'], ['flagged', '只看含關鍵用語']],
};
const state = { lang: 'all', level: 'all' };

function render(d) {
  const all = d.news?.headlines ?? [];
  const list = all.filter((x) => (state.lang === 'all' || x.lang === state.lang) && (state.level === 'all' || x.level === 'high' || x.level === 'mid'));
  const group = (key) => FILTERS[key].map(([value, label]) => h('button', {
    type: 'button', 'aria-pressed': String(state[key] === value), onclick: () => { state[key] = value; render(d); },
  }, label));
  $('#main').replaceChildren(
    h('div', { class: 'section-head' }, h('h2', {}, '新聞標題'), h('p', {}, `近 24 小時 · 顯示 ${list.length} / ${all.length} 則`)),
    h('div', { class: 'filters', role: 'group', 'aria-label': '篩選' }, group('lang'), h('span', { class: 'sep' }), group('level')),
    h('div', { class: 'card' }, list.length ? h('ul', { class: 'headlines' }, list.map(headlineItem)) : h('p', { class: 'empty' }, '沒有符合條件的標題')),
    h('p', { class: 'sub', style: 'margin-top:12px;color:var(--ink-2);font-size:13px' },
      '標題由 Google 新聞搜尋結果彙整，連結會前往原始媒體。標籤只代表標題含有特定用語，不代表事件已經發生。'));
  mountFooter(d);
}

loadJson('data/latest.json').then(render).catch((e) => showError($('#main'), e));
