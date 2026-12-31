import { h, s, $, fmt, link, tierIcon, loadJson, mountMasthead, mountFooter, showError, headlineItem, COMPONENT_NAMES } from './common.js';
import { lineChart, stackedColumns, sparkline, tableView, legend, statusStrip } from './charts.js';

mountMasthead('index.html');

const staleTag = (on) => (on ? h('span', { class: 'stale', title: '來源暫時無法連線，顯示的是上一次成功取得的資料' }, '沿用舊資料') : null);
const card = (cls, ...kids) => h('div', { class: `card ${cls ?? ''}` }, kids);
const section = (title, sub, ...kids) => h('section', { class: 'section' },
  h('div', { class: 'section-head' }, h('h2', {}, title), sub ? h('p', {}, sub) : null), kids);

// ---- hero -----------------------------------------------------------------

function hero(d) {
  const tiers = d.config.tiers;
  const tier = tiers.find((t) => t.id === d.index.tier);
  const delta = d.index.delta24h;
  const peakName = COMPONENT_NAMES[d.index.peakComponent]?.[0];

  const reading = h('div', {},
    h('p', { class: 'eyebrow' }, '海峽壓力指數 · 0 至 100'),
    h('div', { class: 'reading' },
      h('span', { class: 'reading-value' }, d.index.value.toFixed(1)),
      h('span', { class: 'tier-chip' }, tierIcon(tier.id), tier.label)),
    h('p', { class: 'reading-note' },
      delta == null ? '尚無 24 小時前的讀數可比較。' : ['較 24 小時前 ', h('strong', {}, fmt.signed(delta, 1, ' 點')), '。'],
      peakName ? [' 目前讀數最高的核心分項是', h('strong', {}, peakName), `（${d.components[d.index.peakComponent].score.toFixed(1)}）。`] : null,
      d.index.floored ? [' ', h('strong', {}, '撤僑訊號已啟動下限'), `：指數不低於撤僑分數的 ${Math.round(d.config.evacFloor * 100)}%。`] : null),
    h('div', { class: 'scale', role: 'img', 'aria-label': `指數 ${d.index.value.toFixed(1)}，位於「${tier.label}」區間（${tier.min} 至 ${tier.max}）` },
      h('div', { class: 'scale-track' },
        tiers.map((t) => h('span', { class: `seg-${t.id}${t.id === tier.id ? ' on' : ''}` })),
        h('div', { class: 'scale-pointer', style: `left:${Math.max(0.5, Math.min(99.5, d.index.value))}%` })),
      h('div', { class: 'scale-labels', 'aria-hidden': 'true' }, tiers.map((t) => h('span', { class: t.id === tier.id ? 'on' : null }, h('b', {}, t.label), `${t.min}–${t.max}`)))));

  const cadence = h('aside', { class: 'cadence', 'aria-label': '掃描節奏' },
    h('h2', {}, '掃描節奏 · 指數越高掃得越勤'),
    h('p', { class: 'cadence-now' }, `目前${fmt.interval(d.intervalMinutes)}掃描一次`),
    h('ol', { class: 'ladder' }, tiers.map((t) => h('li', { class: t.id === tier.id ? 'on' : null, 'aria-current': t.id === tier.id ? 'true' : null },
      tierIcon(t.id), h('span', {}, t.label), h('span', { class: 'range' }, `${t.min}–${t.max}`), h('span', { class: 'every' }, fmt.interval(t.intervalMinutes))))),
    h('dl', { class: 'cadence-times' },
      h('dt', {}, '上次掃描'), h('dd', {}, `${fmt.dateTime(d.generatedAt)}（${fmt.ago(d.generatedAt)}）`),
      h('dt', {}, '下次預定'), h('dd', {}, fmt.dateTime(d.nextScanAt))),
    h('div', { class: 'cadence-actions', id: 'actions' }));

  const rings = s('svg', { class: 'isobars', viewBox: '0 0 720 560', 'aria-hidden': 'true' },
    Array.from({ length: 9 }, (_, i) => s('ellipse', { cx: 430, cy: 250, rx: 60 + i * 46, ry: 36 + i * 31, transform: 'rotate(-18 430 250)' })));

  $('#hero').replaceChildren(rings, h('div', { class: 'wrap hero-grid' }, reading, cadence));
}

// ---- scan workflow: is it enabled, and ask it for a scan ----------------------

const RUN_EVENT = { schedule: '排程', push: '程式更新', workflow_dispatch: '訪客要求或手動', issues: '訪客要求' };
const WORKFLOW_STATE = { active: '已啟用', disabled_manually: '已被手動停用', disabled_inactivity: '儲存庫 60 天沒有活動，已被 GitHub 自動停用' };
const ACTIONS_TTL = 60000;

/** The relay that takes scan requests: https only, apart from a local one while developing. */
const endpointOf = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) ? u.href : null;
  } catch {
    return null;
  }
};

const actionsConfig = (d) => {
  const a = d.actions;
  if (!(a && /^[\w.-]+\/[\w.-]+$/.test(a.repo) && /^[\w.-]+$/.test(a.workflow) && /^[\w.-]+$/.test(a.requestTemplate))) return null;
  return { ...a, requestEndpoint: endpointOf(a.requestEndpoint) };
};
const actionsKey = (a) => `actions:${a.repo}/${a.workflow}`;

/** Workflow state and recent runs from GitHub's public API: no token, so 60 requests an hour per visitor. */
async function loadActions(a) {
  const key = actionsKey(a);
  try {
    const hit = JSON.parse(sessionStorage.getItem(key));
    if (hit && Date.now() - hit.t < ACTIONS_TTL) return hit.v;
  } catch { /* storage unavailable: just ask again */ }
  const base = `https://api.github.com/repos/${a.repo}/actions/workflows/${a.workflow}`;
  const get = async (url) => {
    const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub API: HTTP ${res.status}`);
    return res.json();
  };
  const [workflow, runs] = await Promise.all([get(base), get(`${base}/runs?per_page=20`)]);
  const v = {
    state: workflow.state,
    // Runs for ordinary issues are skipped entirely and say nothing about scanning.
    runs: (runs.workflow_runs ?? []).filter((r) => r.conclusion !== 'skipped')
      .map((r) => ({ event: r.event, status: r.status, conclusion: r.conclusion, at: r.created_at, url: r.html_url })),
  };
  try {
    sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), v }));
  } catch { /* fine without the cache */ }
  return v;
}

function renderActions(box, d, a, info, failed) {
  const repoUrl = `https://github.com/${a.repo}`;
  const workflowUrl = `${repoUrl}/actions/workflows/${a.workflow}`;
  const rows = [h('dt', {}, '自動排程')];
  if (info) {
    const on = info.state === 'active';
    rows.push(h('dd', {}, statusIcon(on), link(workflowUrl, WORKFLOW_STATE[info.state] ?? `已停用（${info.state}）`)));
    const wake = info.runs.find((r) => r.event === 'schedule' && r.status === 'completed');
    if (wake) rows.push(h('dt', {}, '上次喚醒'), h('dd', {}, link(wake.url, `${fmt.dateTime(wake.at)}（${fmt.ago(wake.at)}）${wake.conclusion === 'success' ? '' : '，執行失敗'}`)));
    const running = info.runs.find((r) => r.status !== 'completed');
    if (running) rows.push(h('dt', {}, '執行中'), h('dd', {}, link(running.url, `由${RUN_EVENT[running.event] ?? running.event}觸發的一輪`)));
  } else {
    rows.push(h('dd', {}, failed ? link(workflowUrl, '暫時查不到，到 GitHub 查看') : '查詢中…'));
  }

  const { nodes, waitMin } = requestControls(d, a, info);
  box.replaceChildren(h('dl', { class: 'cadence-times' }, rows), ...nodes);
  panel = { d, a, info, failed };
  clearTimeout(cooldownTimer);
  if (waitMin > 0) cooldownTimer = setTimeout(() => updateActions(d), waitMin * 60000 + 1000);
}

// What the relay answered to this visitor's last click: { kind, at, waitMinutes }.
// kind is 'sending', 'queued', 'running', 'cooldown' or 'error'.
let asked = null;
const ASKED_MINUTES = { sending: 1, queued: 8, running: 3, cooldown: 15, error: 2 };

function requestControls(d, a, info) {
  const issueUrl = `https://github.com/${a.repo}/issues/new?template=${a.requestTemplate}`;
  const note = (...kids) => h('p', { class: 'request-note', role: 'status' }, kids);
  if (info && info.state !== 'active') return { nodes: [note('工作流程停用期間不會掃描，也無法要求掃描，需由維護者到 GitHub 重新啟用。')], waitMin: 0 };

  // An answer stands until newer data arrives or it gets old.
  const said = asked && Date.parse(d.generatedAt) < asked.at && Date.now() - asked.at < ASKED_MINUTES[asked.kind] * 60000 ? asked : null;
  if (said?.kind === 'queued') return { nodes: [note('已送出要求，約 2 分鐘後完成，本頁會自動換上新資料。')], waitMin: 0 };
  if (said?.kind === 'running') return { nodes: [note('已經有一輪掃描在進行，完成後本頁會自動換上新資料。')], waitMin: 0 };

  const waitMin = Math.max(
    Math.ceil(a.requestCooldownMinutes - (Date.now() - Date.parse(d.generatedAt)) / 60000),
    said?.kind === 'cooldown' ? Math.ceil(said.waitMinutes - (Date.now() - said.at) / 60000) : 0);
  if (waitMin > 0) return { nodes: [note(`剛掃描過，約 ${waitMin} 分鐘後可以再要求一次。`)], waitMin };

  if (!a.requestEndpoint) {
    return { waitMin: 0, nodes: [
      link(issueUrl, '要求立即掃描 ↗', { class: 'request-btn', onclick: pollAfterRequest }),
      note('會開啟 GitHub 的 issue 表單（需登入 GitHub），送出後約 2 分鐘完成，本頁會自動換上新資料。')] };
  }
  const sending = said?.kind === 'sending';
  return { waitMin: 0, nodes: [
    h('button', { class: 'request-btn', type: 'button', disabled: sending, onclick: () => requestScan(a) }, sending ? '送出中…' : '要求立即掃描'),
    said?.kind === 'error'
      ? note('這次沒有送出去，請稍後再試，或改用 ', link(issueUrl, 'GitHub 的 issue 表單'), '（需登入）。')
      : note('不需要登入。送出後約 2 分鐘完成，本頁會自動換上新資料。')] };
}

/** Ask the relay for a scan. It answers queued, running (one is already under way) or cooldown. */
async function requestScan(a) {
  if (asked?.kind === 'sending' && Date.now() - asked.at < 20000) return;
  asked = { kind: 'sending', at: Date.now() };
  redrawActions();
  let kind = 'error';
  let waitMinutes = 0;
  try {
    const res = await fetch(a.requestEndpoint, { method: 'POST', signal: AbortSignal.timeout(20000) });
    const body = await res.json();
    if (['queued', 'running', 'cooldown'].includes(body?.status)) {
      kind = body.status;
      waitMinutes = Number(body.waitMinutes) || 0;
    }
  } catch (e) {
    console.warn(e);
  }
  asked = { kind, at: Date.now(), waitMinutes };
  redrawActions();
  if (kind === 'error') return;
  try {
    sessionStorage.removeItem(actionsKey(a));
  } catch { /* nothing cached then */ }
  // A cooldown means a newer scan exists than the one on screen: fetch it now. Otherwise give the new run a moment to appear.
  setTimeout(() => refresh().catch(() => {}), kind === 'cooldown' ? 0 : 6000);
  if (kind !== 'cooldown') pollAfterRequest();
}

let panel = null;
let cooldownTimer = null;
function redrawActions() {
  const box = $('#actions');
  if (box && panel) renderActions(box, panel.d, panel.a, panel.info, panel.failed);
}

async function updateActions(d) {
  const box = $('#actions');
  const a = actionsConfig(d);
  if (!box || !a) return;
  if (!box.hasChildNodes()) renderActions(box, d, a, null, false);
  try {
    const info = await loadActions(a);
    renderActions($('#actions') ?? box, d, a, info, false);
  } catch (e) {
    console.warn(e);
    renderActions($('#actions') ?? box, d, a, null, true);
  }
}

// After someone asks for a scan, look for the new data every 30 seconds instead of every 5 minutes.
let fastPoll = null;
function pollAfterRequest() {
  clearInterval(fastPoll);
  const until = Date.now() + 8 * 60000;
  fastPoll = setInterval(() => {
    if (Date.now() > until) clearInterval(fastPoll);
    else refresh({ runs: false }).then(redrawActions, () => {});
  }, 30000);
}

// ---- sections ---------------------------------------------------------------

function breakdown(d) {
  const { weights, blend } = d.config;
  const rows = Object.keys(weights).map((key) => {
    const c = d.components[key];
    const has = Number.isFinite(c?.score);
    return h('div', { class: 'meter-row' },
      h('div', { class: 'meter-name' }, (COMPONENT_NAMES[key]?.[0] ?? key), h('small', {}, `權重 ${Math.round(weights[key] * 100)}% · ${(COMPONENT_NAMES[key]?.[1] ?? '')}`)),
      h('div', { class: 'meter-bar', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': has ? c.score : 0, 'aria-label': `${(COMPONENT_NAMES[key]?.[0] ?? key)}分數` },
        h('i', { style: `width:${has ? c.score : 0}%` })),
      h('div', { class: 'meter-score' }, has ? c.score.toFixed(1) : '—'),
      h('div', { class: 'meter-note' }, c?.summary ?? '暫無資料', staleTag(c?.stale)));
  });
  return section('分項讀數', '每個分項各自換算成 0–100，再合成指數',
    card('', h('div', { class: 'meters' }, rows),
      h('p', { class: 'formula' }, '指數 = ', h('b', {}, `${blend.weighted} × 加權平均（${d.index.weighted ?? '—'}）`), ' + ',
        h('b', {}, `${blend.peak} × 最高核心分項（${d.index.peak ?? '—'}）`), ' = ', h('b', {}, d.index.value.toFixed(1)), '。', h('a', { href: 'about.html' }, '完整算法'))));
}

function trend(d, history) {
  const points = history.filter((p) => Number.isFinite(p.index)).map((p) => ({
    t: Date.parse(p.t), v: p.index,
    rows: [{ label: '指數', value: p.index.toFixed(1), color: 'var(--series-1)' },
      ...Object.keys(d.config.weights).filter((k) => Number.isFinite(p.c?.[k])).map((k) => ({ label: (COMPONENT_NAMES[k]?.[0] ?? k), value: p.c[k].toFixed(1) }))],
  }));
  const chart = h('div', { class: 'chart' });
  const body = points.length
    ? [chart, tableView([{ label: '時間' }, { label: '指數', num: true }, ...Object.keys(d.config.weights).map((k) => ({ label: (COMPONENT_NAMES[k]?.[0] ?? k), num: true }))],
        history.slice().reverse().slice(0, 200).map((p) => [fmt.dateTime(p.t), fmt.num(p.index, 1), ...Object.keys(d.config.weights).map((k) => fmt.num(p.c?.[k], 1))]))]
    : [h('p', { class: 'empty' }, '尚無歷史資料')];
  const el = section('指數走勢', points.length > 1 ? `共 ${points.length} 次掃描` : '每次掃描會在這裡留下一個點',
    card('chart-card', h('h3', {}, '海峽壓力指數'), h('p', { class: 'sub' }, '縱軸固定從 0 起算；右側標示各級距範圍'), body));
  if (points.length) queueMicrotask(() => lineChart(chart, {
    points, label: '海峽壓力指數走勢',
    bands: d.config.tiers.map((t) => ({ from: t.min, label: t.label })),
    timeFmt: (t, full) => (full ? fmt.dateTime(new Date(t).toISOString()) : fmt.md(new Date(t).toISOString())),
  }));
  return el;
}

function pla(d) {
  const days = d.pla.days;
  if (!days.length) return section('共軍動態', null, card('', h('p', { class: 'empty' }, '暫無資料')));
  const latest = d.pla.latest, avg = d.pla.avg7;
  const tile = (label, key, unit) => card('tile',
    h('p', { class: 'label' }, label),
    h('p', { class: 'value' }, fmt.num(latest[key]), h('small', {}, unit)),
    h('p', { class: 'delta' }, `近 7 日平均 ${fmt.num(avg[key], 1)}`));
  const air = [{ key: 'crossing', label: '逾越海峽中線', color: 'var(--series-2)' }, { key: 'other', label: '其餘架次', color: 'var(--series-1)' }];
  const sea = [{ key: 'vessels', label: '共艦', color: 'var(--series-3)' }, { key: 'official', label: '公務船', color: 'var(--series-4)' }];
  const airChart = h('div', { class: 'chart' }), seaChart = h('div', { class: 'chart' });
  const title = (x) => `${x.date} 通報`;
  queueMicrotask(() => {
    stackedColumns(airChart, { label: '每日共機架次', unit: ' 架次', series: air, rows: days.map((x) => ({ label: fmt.ymd(x.date), title: title(x), values: { crossing: x.crossing, other: x.aircraft - x.crossing } })) });
    stackedColumns(seaChart, { label: '每日共艦與公務船數', unit: ' 艘', series: sea, rows: days.map((x) => ({ label: fmt.ymd(x.date), title: title(x), values: { vessels: x.vessels, official: x.official } })) });
  });
  const reportLink = link(latest.url, '國防部原始通報');
  return section('共軍動態', ['資料日期 ', fmt.ymd(latest.date), '（前一日 06:00 至當日 06:00）· ', reportLink, staleTag(d.components.military.stale)],
    h('div', { class: 'grid-4' }, tile('共機', 'aircraft', '架次'), tile('逾越海峽中線', 'crossing', '架次'), tile('共艦', 'vessels', '艘'), tile('公務船', 'official', '艘')),
    h('div', { class: 'grid-2', style: 'margin-top:16px' },
      card('chart-card', h('h3', {}, '共機架次'), h('p', { class: 'sub' }, `近 ${days.length} 份通報`), legend(air), airChart,
        tableView([{ label: '通報日期' }, { label: '共機', num: true }, { label: '逾越中線', num: true }], days.slice().reverse().map((x) => [x.date, x.aircraft, x.crossing]))),
      card('chart-card', h('h3', {}, '共艦與公務船'), h('p', { class: 'sub' }, `近 ${days.length} 份通報`), legend(sea), seaChart,
        tableView([{ label: '通報日期' }, { label: '共艦', num: true }, { label: '公務船', num: true }], days.slice().reverse().map((x) => [x.date, x.vessels, x.official])))));
}

function markets(d) {
  const list = d.markets ?? [];
  const body = list.length ? h('div', { class: 'markets' }, list.map((m) => h('div', { class: 'market' },
    h('div', {}, h('div', { class: 'market-title' }, `${m.kind}（${fmt.date(m.endDate)} 前）`), h('div', { class: 'market-q' }, link(m.url, m.question))),
    h('div', { class: 'meter-bar', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': (m.yes * 100).toFixed(1), 'aria-label': '「是」的市場價格' }, h('i', { style: `width:${Math.max(1, m.yes * 100)}%` })),
    h('div', { class: 'market-prob' }, `${(m.yes * 100).toFixed(1)}%`),
    h('div', { class: 'market-meta' },
      h('span', {}, `近 7 日 ${fmt.signed(m.change1w == null ? NaN : m.change1w * 100, 1, ' 點')}`),
      h('span', {}, `成交量 ${fmt.usd(m.volume)}`),
      h('span', {}, `剩 ${m.daysLeft} 天`),
      h('span', {}, m.scored ? `換算 12 個月機率 ${(m.p12 * 100).toFixed(1)}%` : m.role === 'watch' ? '僅列出，不計分' : `距到期不足 ${d.config.marketMinDays} 天，不計分`),
      m.word ? h('span', {}, `符合字詞 ${m.word}`) : null))))
    : h('p', { class: 'empty' }, '目前沒有開放中的相關市場');
  return section('預測市場', ['標題同時提到台灣、中國與指定字詞的 Polymarket 市場會自動納入，數字是「是」的成交價', staleTag(d.components.markets.stale)], card('', body));
}

function advisories(d) {
  const list = d.advisories ?? [];
  const pips = (a) => h('span', { class: 'pips', 'aria-hidden': 'true' }, Array.from({ length: a.maxLevel }, (_, i) => h('i', { class: i < a.level ? 'on' : null })));
  const body = list.length ? h('div', { class: 'table-scroll', style: 'max-height:none' }, h('table', {},
    h('thead', {}, h('tr', {}, ['國家', '發布機關', '對台灣的警示', '離境指示', '機關更新日'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, list.map((a) => h('tr', {},
      h('td', {}, a.country), h('td', {}, link(a.url, a.agency)),
      h('td', {}, pips(a), a.label, h('span', { class: 'sr-only' }, `（${a.level} / ${a.maxLevel}）`), staleTag(a.stale)),
      h('td', {}, departure(a)),
      h('td', {}, fmt.date(a.updated)))))))
    : h('p', { class: 'empty' }, '暫無資料');
  return section('旅遊警示與離境指示', '各國政府對前往台灣的官方建議；圓點越多代表警示越高，離境指示判讀自警示全文', card('', body));
}

// What a government tells its citizens already in Taiwan: nothing, consider leaving, or leave.
function departure(a) {
  const dep = a.departure;
  if (dep === undefined) return '—';
  if (dep === null) return h('span', { class: 'muted', title: '這次沒有取得警示全文，無法判讀' }, '未能判讀');
  const closed = dep.missionClosed ? h('span', { class: 'tag tag-high' }, '館處暫停運作') : null;
  if (!dep.level) return ['無', closed];
  return [h('span', { class: 'depart' }, statusIcon(false), h('strong', {}, dep.label)), closed,
    dep.evidence ? h('span', { class: 'depart-quote', lang: a.id === 'jp' ? 'ja' : a.id === 'de' ? 'de' : 'en' }, `「…${dep.evidence}…」`) : null];
}

function evacuation(d) {
  const e = d.evacuation;
  if (!e) return null;
  const leaving = (d.advisories ?? []).filter((a) => a.departure?.level > 0);
  const flagged = e.missions.reduce((n, m) => n + m.flagged, 0);
  const names = (level) => leaving.filter((a) => a.departure.level === level).map((a) => a.country).join('、');
  const sub = leaving.length
    ? [names(2) && `${names(2)}已要求公民離開台灣`, names(1) && `${names(1)}建議公民考慮離開`].filter(Boolean).join('；')
    : `目前沒有政府要求公民離開台灣${flagged ? `；駐台館處有 ${flagged} 則撤離或安全公告` : ''}`;
  const tagClass = { evacuation: 'tag tag-high', security: 'tag tag-mid' };
  const comp = d.components.evacuation;
  const kind = { action: ['撤僑行動', 'tag tag-high'], plan: ['演練或計畫', 'tag'] };
  const mission = (m) => card('',
    h('h3', {}, link(m.url, m.name), staleTag(m.stale)),
    h('p', { class: 'sub' }, `近 ${e.noticeDays} 天 ${m.count} 則公告，${m.flagged ? `${m.flagged} 則與撤離或安全有關` : '沒有撤離或安全類公告'}`),
    m.notices.length
      ? h('ul', { class: 'headlines notices' }, m.notices.map((n) => h('li', {},
        link(n.url, n.title, { lang: m.id === 'jp' ? 'ja' : 'en' }),
        h('span', { class: tagClass[n.tag] ?? 'tag' }, e.noticeTags[n.tag] ?? n.tag),
        h('span', { class: 'meta' }, fmt.date(n.publishedAt)))))
      : h('p', { class: 'empty' }, '這段期間沒有公告'));
  const headlines = card('',
    h('h3', {}, '撤僑相關新聞標題', staleTag(e.headlinesStale)),
    h('p', { class: 'sub' }, `近 ${e.headlineDays} 天標題同時提到台灣與撤離的報導，自動比對。報導撤僑行動的媒體越多分數越高；演練、計畫或否認的報導只算少量`),
    e.headlines.length
      ? h('ul', { class: 'headlines notices' }, e.headlines.map((x) => h('li', {}, link(x.url, x.title),
        kind[x.kind] ? h('span', { class: kind[x.kind][1] }, kind[x.kind][0]) : h('span', {}),
        h('span', { class: 'meta' }, [x.source, fmt.date(x.publishedAt)].filter(Boolean).join(' · ')))))
      : h('p', { class: 'empty' }, `近 ${e.headlineDays} 天沒有相關標題`));
  const title = Number.isFinite(comp?.score) ? `${sub} · 撤僑訊號 ${comp.score.toFixed(1)} 分` : sub;
  return section('撤僑與駐台館處', title, h('div', { class: 'grid-2' }, e.missions.map(mission)), h('div', { style: 'margin-top:16px' }, headlines));
}

function finance(d) {
  const tile = (label, f, digits, note) => {
    if (!f) return card('tile', h('p', { class: 'label' }, label), h('p', { class: 'value' }, '—'));
    const spark = h('div', { class: 'spark' });
    queueMicrotask(() => sparkline(spark, f.series.map((p) => p.c)));
    return card('tile',
      h('p', { class: 'label' }, label, staleTag(f.stale)),
      h('p', { class: 'value' }, fmt.num(f.last, digits)),
      h('p', { class: 'delta' }, `單日 ${fmt.signed(f.change1d, 2, '%')} · 5 日 ${fmt.signed(f.change5d, 2, '%')} · ${note(f)}`),
      spark,
      h('p', { class: 'delta' }, `近 ${f.series.length} 個交易日，截至 ${f.asOf}`));
  };
  return section('金融市場', '股匯市受很多因素影響，這個分項只占一成權重',
    h('div', { class: 'grid-2' },
      tile('台股加權指數', d.finance?.taiex, 0, (f) => `距 60 日高點 −${f.drawdown60}%`),
      tile('美元兌新台幣', d.finance?.usdtwd, 3, () => '數字上升代表新台幣走貶')));
}

function news(d) {
  const top = (d.news?.headlines ?? []).slice().sort((a, b) => ({ high: 2, mid: 1 }[b.level] ?? 0) - ({ high: 2, mid: 1 }[a.level] ?? 0) || b.publishedAt.localeCompare(a.publishedAt)).slice(0, 8);
  const el = section('新聞標題', d.components.news.summary, card('', top.length ? h('ul', { class: 'headlines' }, top.map(headlineItem)) : h('p', { class: 'empty' }, '近 24 小時沒有相關標題')));
  $('.section-head', el).append(h('a', { class: 'more', href: 'news.html' }, '全部標題 →'));
  return el;
}

const UPTIME_DAYS = 60;
const STATE_LABEL = { ok: '全部成功', partial: '部分失敗', fail: '全部失敗', none: '沒有掃描' };

// A check in a circle for "working", an exclamation in a triangle for "failing": shape as well as colour.
const statusIcon = (ok) => s('svg', { class: `status-icon ${ok ? 'is-ok' : 'is-bad'}`, viewBox: '0 0 20 20', 'aria-hidden': 'true' },
  ok
    ? [s('circle', { cx: 10, cy: 10, r: 9, fill: 'currentColor' }), s('path', { d: 'M5.8 10.4 8.7 13.2 14.3 7.3', fill: 'none', stroke: 'var(--surface)', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })]
    : [s('path', { d: 'M10 2 18.6 17.2H1.4Z', fill: 'currentColor', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linejoin': 'round' }), s('path', { d: 'M10 7.6v4.4M10 14.7v.1', fill: 'none', stroke: 'var(--surface)', 'stroke-width': 2, 'stroke-linecap': 'round' })]);

/** The last n Taipei calendar days as 'YYYY-MM-DD', oldest first. */
function recentDays(n, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const base = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(base - (n - 1 - i) * 86400000).toISOString().slice(0, 10));
}

function sourceCard(x, keys, uptime) {
  let okSum = 0, totalSum = 0;
  const days = keys.map((key) => {
    const [ok, total] = uptime?.days?.[key]?.[x.id] ?? [0, 0];
    okSum += ok;
    totalSum += total;
    const state = !total ? 'none' : ok === total ? 'ok' : ok === 0 ? 'fail' : 'partial';
    const title = `${Number(key.slice(0, 4))}/${fmt.ymd(key)}`;
    return { title, state, rows: total ? [{ label: STATE_LABEL[state], value: `${ok} / ${total} 次掃描` }] : [{ label: '這天沒有掃描紀錄' }] };
  });
  const rate = totalSum ? `成功率 ${fmt.num((okSum / totalSum) * 100, okSum === totalSum ? 0 : 1)}%` : '尚無紀錄';
  const strip = h('div', { class: 'status-strip' });
  statusStrip(strip, { days, label: `${x.name}：近 ${keys.length} 天每日掃描結果，${rate}` });
  return h('div', { class: 'status-item' },
    h('div', { class: 'status-head' }, link(x.url, x.name, { class: 'status-name' }), h('span', { class: 'status-now' }, statusIcon(x.ok), x.ok ? '正常' : '失敗')),
    strip,
    h('div', { class: 'status-scale' }, h('span', {}, `${keys.length} 天前`), h('i'), h('span', {}, rate), h('i'), h('span', {}, '今天')),
    h('div', { class: 'status-note' }, x.ok
      ? `本次耗時 ${fmt.num(x.ms / 1000, 1)} 秒${totalSum ? ` · 累計 ${fmt.num(totalSum)} 次掃描` : ''}`
      : `本次失敗：${x.error ?? '未知錯誤'}`));
}

function sourcesList(d, uptime) {
  const keys = recentDays(UPTIME_DAYS);
  const bad = d.sources.filter((x) => !x.ok).length;
  const swatch = (state) => h('span', {}, h('i', { class: `tick-${state}` }), STATE_LABEL[state]);
  return section('資料來源狀態', `本次掃描 ${d.sources.length - bad} / ${d.sources.length} 個來源成功`,
    h('div', { class: 'card status-card' },
      h('div', { class: 'status-banner' }, statusIcon(!bad), bad ? `${bad} 個來源這次沒有成功，相關數字沿用上一次的資料` : '所有來源運作正常'),
      h('div', { class: 'status-grid' }, d.sources.map((x) => sourceCard(x, keys, uptime)), d.sources.length % 2 ? h('div', { class: 'status-item' }) : null)),
    h('div', { class: 'legend status-legend' }, ['ok', 'partial', 'fail', 'none'].map(swatch),
      h('span', {}, `每一格是一天（台北時間）內所有掃描的結果${uptime?.days ? `，自 ${Object.keys(uptime.days).sort()[0]} 起記錄` : ''}`)));
}

// ---- boot -------------------------------------------------------------------

let shown = null;
async function refresh({ runs = true } = {}) {
  const [d, history, uptime] = await Promise.all([loadJson('data/latest.json'), loadJson('data/history.json').catch(() => []), loadJson('data/uptime.json').catch(() => null)]);
  const changed = d.generatedAt !== shown;
  if (changed) {
    shown = d.generatedAt;
    clearInterval(fastPoll);
    hero(d);
    const notice = d.degraded ? [h('p', { class: 'notice' }, '這次掃描有半數以上的來源連不上，部分數字沿用舊資料；系統會在一小時內重試。')] : [];
    $('#main').replaceChildren(...[...notice, breakdown(d), trend(d, history), pla(d), markets(d), advisories(d), evacuation(d), finance(d), news(d), sourcesList(d, uptime)].filter(Boolean));
    mountFooter(d);
  }
  if (changed || runs) updateActions(d);
}

refresh().catch((e) => showError($('#main'), e));
setInterval(() => refresh().catch(() => {}), 5 * 60000);
