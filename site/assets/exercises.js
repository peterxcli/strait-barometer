import { h, $, fmt, link, loadJson, mountMasthead, mountFooter, showError } from './common.js';

mountMasthead('exercises.html');

const ymd = (d) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;

function when(x) {
  if (x.precision === 'year') return `${x.start} 年`;
  if (x.precision === 'month') return `${Number(x.start.slice(0, 4))} 年 ${Number(x.start.slice(5, 7))} 月`;
  if (!x.end) return `${ymd(x.start)} 起`;
  return x.start === x.end ? ymd(x.start) : `${ymd(x.start)} 至 ${ymd(x.end)}`;
}

function figures(m) {
  if (!m) return null;
  return h('div', { class: 'facts' },
    h('span', { class: 'tag' }, `單日最多共機 ${fmt.num(m.peakAircraft)} 架次`),
    m.peakCrossing ? h('span', { class: 'tag' }, `逾越中線 ${fmt.num(m.peakCrossing)} 架次`) : null,
    h('span', { class: 'tag' }, `共艦與公務船 ${fmt.num(m.peakShips)} 艘`));
}

function entry(x) {
  const surge = x.kind === 'surge';
  const refs = [
    surge ? null : link(x.url, '維基百科條目'),
    x.mnd?.url ? link(x.mnd.url, `國防部 ${fmt.ymd(x.mnd.peakDate)} 通報`) : null,
  ].filter(Boolean);
  return h('li', { class: surge ? 'is-surge' : null },
    h('time', { datetime: x.start }, when(x)),
    h('h3', {}, surge ? '共軍活動高峰' : x.title, surge ? h('small', {}, '尚無對應條目') : x.codename ? h('small', {}, `代號「${x.codename}」`) : null),
    h('p', {}, surge ? '國防部每日通報的活動量達到本站「升溫」門檻，但維基百科尚未收錄對應的演習條目。' : x.summary),
    figures(x.mnd),
    refs.length ? h('p', { class: 'refs' }, refs.flatMap((r, i) => (i ? [' · ', r] : [r]))) : null);
}

Promise.all([loadJson('data/exercises.json'), loadJson('data/latest.json').catch(() => null)]).then(([data, latest]) => {
  const items = (data.items ?? []).slice().sort((a, b) => b.start.localeCompare(a.start));
  const named = items.filter((x) => x.kind !== 'surge').length;
  $('#main').replaceChildren(...[
    h('div', { class: 'section-head' },
      h('h2', {}, '歷次對台軍演'),
      h('p', {}, `自動彙整 ${named} 次演習${items.length > named ? `、${items.length - named} 次未命名的活動高峰` : ''}，由新到舊 · 更新於 ${fmt.dateTime(data.updatedAt)}`)),
    data.wiki?.ok === false ? h('div', { class: 'notice' }, '這次掃描無法連上維基百科，以下演習條目沿用上一次的結果。') : null,
    items.length
      ? h('ol', { class: 'timeline' }, items.map(entry))
      : h('p', { class: 'empty' }, '目前沒有資料。'),
    h('div', { class: 'timeline-note' },
      h('p', {}, '這份時間軸每次掃描自動產生，沒有人工編輯。演習清單取自',
        link(data.wiki?.url, '中文維基百科同時屬於「中華人民共和國軍事演習」與「臺灣海峽危機」兩個分類的條目'),
        '，新條目建立後會在下一次掃描出現；日期優先採用 Wikidata，其次是條目首段寫明的日期。條目摘要為維基百科內容，以 ',
        link('https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hant', 'CC BY-SA 4.0'), ' 授權使用。'),
      h('p', {}, '活動數字是演習期間國防部每日通報中的單日最大值。2022 年以前的通報只列進入防空識別區的機型，2024 年有部分通報只有圖檔，這些時段不顯示數字。「共軍活動高峰」則是通報活動量達到門檻、但還沒有對應條目的日子，之後若有條目收錄就會併入該條目。')),
  ].filter(Boolean));
  mountFooter(latest);
}).catch((e) => showError($('#main'), e));
