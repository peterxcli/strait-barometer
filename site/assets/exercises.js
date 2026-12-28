import { h, $, loadJson, mountMasthead, mountFooter, showError } from './common.js';

mountMasthead('exercises.html');

Promise.all([loadJson('exercises.json'), loadJson('data/latest.json').catch(() => null)]).then(([data, latest]) => {
  const items = data.exercises.slice().sort((a, b) => b.start.localeCompare(a.start));
  $('#main').replaceChildren(
    h('div', { class: 'section-head' }, h('h2', {}, '歷次對台軍演'), h('p', {}, `2022 年以來 ${items.length} 次大規模行動，由新到舊`)),
    h('ol', { class: 'timeline' }, items.map((x) => h('li', {},
      h('time', { datetime: x.start }, x.start === x.end ? x.start : `${x.start} 至 ${x.end}`),
      h('h3', {}, x.name, x.en ? h('small', {}, x.en) : null),
      h('p', {}, x.summary),
      x.facts?.length ? h('div', { class: 'facts' }, x.facts.map((f) => h('span', { class: 'tag' }, f))) : null))),
    h('p', { style: 'color:var(--ink-2);font-size:13px;max-width:70ch' }, data.note));
  mountFooter(latest);
}).catch((e) => showError($('#main'), e));
