import test from 'node:test';
import assert from 'node:assert/strict';
import { isDue, requestAllowed, REQUEST_COOLDOWN_MIN } from '../gate.mjs';
import { stripHtml, decodeEntities } from '../lib/util.mjs';
import {
  TIERS, tierFor, composite, militaryDayScore, militaryScore, annualized, marketsScore, advisoriesScore, newsScore, headlineLevel, financeScore,
  WEIGHTS, CORE, EVAC, EVAC_FLOOR, evacuationScore,
} from '../lib/score.mjs';
import {
  datesFromText, codename, summarize, parseWikiPages, parseWikidata, toExercise, windowStats, detectSurges, buildTimeline, backfillStats,
} from '../lib/exercises.mjs';
import { recordUptime, taipeiDay } from '../lib/uptime.mjs';
import { parseMndList, parseMndReport, parsePolymarket, matchMarket, MARKET_RULE, parseUs, parseUk, parseCa, parseJp, parseDe, deTaiwanId, parseYahooChart, parseNewsRss } from '../lib/sources.mjs';
import { departureSignal, withDeparture, classifyNotice, parseAitFeed, parseJpMails, pickNotices, isEvacuationHeadline, evacuationHeadlineKind } from '../lib/evacuation.mjs';

const MIN = 60000;

test('gate: scans when there is no previous state', () => {
  assert.equal(isDue(null).due, true);
  assert.equal(isDue({ nextScanAt: 'garbage' }).due, true);
});

test('gate: a visitor request scans unless the last scan is inside the cooldown', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const ago = (min) => new Date(now - min * 60000).toISOString();
  assert.equal(requestAllowed(null, now).due, true);
  assert.equal(requestAllowed({ generatedAt: ago(REQUEST_COOLDOWN_MIN + 1), nextScanAt: ago(-1000) }, now).due, true);
  assert.equal(requestAllowed({ generatedAt: ago(REQUEST_COOLDOWN_MIN) }, now).due, true);
  const recent = requestAllowed({ generatedAt: ago(4.5) }, now);
  assert.equal(recent.due, false);
  assert.equal(recent.waitMinutes, 11);
});

test('gate: waits out the interval, with slack for late cron', () => {
  const now = Date.parse('2026-12-29T00:00:00Z');
  const at = (min) => new Date(now + min * MIN).toISOString();
  assert.equal(isDue({ nextScanAt: at(120), intervalMinutes: 1440 }, now).due, false);
  assert.equal(isDue({ nextScanAt: at(9), intervalMinutes: 1440 }, now).due, true);
  assert.equal(isDue({ nextScanAt: at(-1), intervalMinutes: 60 }, now).due, true);
  // 15-minute tier: every cron tick must fire even though the last scan finished a minute late.
  assert.equal(isDue({ nextScanAt: at(4), intervalMinutes: 15 }, now).due, true);
  assert.equal(isDue({ nextScanAt: at(8), intervalMinutes: 15 }, now).due, false);
});

test('tiers: higher index means a shorter scan interval', () => {
  assert.deepEqual([0, 24.9, 25, 49.9, 50, 75, 100].map((v) => tierFor(v).id), ['calm', 'calm', 'watch', 'watch', 'elevated', 'severe', 'severe']);
  const intervals = TIERS.map((t) => t.intervalMinutes);
  assert.deepEqual(intervals, [...intervals].sort((a, b) => b - a));
  assert.equal(intervals[0], 1440);
});

test('military: quiet day is low, a large exercise day saturates', () => {
  const quiet = militaryDayScore({ aircraft: 7, crossing: 7, vessels: 8, official: 5 });
  const exercise = militaryDayScore({ aircraft: 153, crossing: 111, vessels: 14, official: 12 });
  assert.ok(quiet > 5 && quiet < 25, `quiet=${quiet}`);
  assert.ok(exercise > 90, `exercise=${exercise}`);
  assert.equal(militaryScore([]), null);
});

test('markets: annualised probability and score', () => {
  assert.ok(Math.abs(annualized(0.1, 365) - 0.1) < 1e-9);
  assert.ok(annualized(0.05, 183) > 0.05);
  // Very short horizons are floored at a quarter so a few stray cents cannot explode.
  assert.ok(annualized(0.01, 3) < 0.05);
  assert.equal(marketsScore([]), null);
  assert.ok(Math.abs(marketsScore([{ scored: true, p12: 0.25, volume: 10 }]) - 50) < 1e-9);
});

test('advisories and news scores', () => {
  assert.equal(advisoriesScore([{ severity: 0 }, { severity: 0 }]), 0);
  assert.ok(advisoriesScore([{ severity: 100 }, { severity: 0 }, { severity: 0 }]) > 70);
  assert.equal(headlineLevel('共軍宣布環台實彈演習'), 'high');
  assert.equal(headlineLevel('China launches military exercise near Taiwan'), 'mid');
  assert.equal(headlineLevel('國防部：偵獲共機 7 架次'), 'low');
  assert.equal(headlineLevel('台積電法說會'), 'none');
  assert.equal(newsScore([]), null);
  assert.equal(newsScore([{ level: 'none' }, { level: 'low' }]), 0);
  assert.equal(newsScore(Array(10).fill({ level: 'high' })), 100);
});

test('finance: flat market scores zero, a sell-off scores high', () => {
  const flat = Array(30).fill(100);
  assert.equal(financeScore(flat, flat), 0);
  const crash = [...Array(25).fill(100), 98, 95, 92, 90, 88];
  assert.ok(financeScore(crash, flat) > 50);
  assert.equal(financeScore([], []), null);
});

test('composite: renormalises missing parts and lets a core spike lift the index', () => {
  assert.equal(composite({}), null);
  const calm = composite({ military: 20, markets: 20, advisories: 0, news: 10, finance: 10 });
  assert.equal(calm.tier, 'calm');
  const spike = composite({ military: 96, markets: 20, advisories: 0, news: 20, finance: 20 });
  assert.equal(spike.peakComponent, 'military');
  assert.ok(spike.value >= 50, `spike=${spike.value}`);
  // A market sell-off alone must not drive the peak term.
  assert.ok(composite({ military: 10, markets: 10, advisories: 0, news: 0, finance: 100 }).value < 25);
  assert.equal(composite({ military: 40 }).value, 40);
});

test('MND list and report parsing', () => {
  const list = '<a href="news/plaact/88580" class="news_list"> <div class="date headline-h5">115.12.28</div></a>'
    + '<a href="news/plaact/88578" class="news_list">\n<div class="date headline-h5">115.1.5</div></a>';
  assert.deepEqual(parseMndList(list), [{ id: 88580, date: '2026-12-28' }, { id: 88578, date: '2026-01-05' }]);

  const busy = '二、活動動態： 迄0600時止，偵獲共機23架次（逾越中線進入北部、中部、西南及東部空域計19架次）、共艦6艘及公務船5艘，持續在臺海周邊活動。';
  assert.deepEqual(parseMndReport(busy), { aircraft: 23, crossing: 19, vessels: 6, official: 5, balloons: 0 });
  const noAir = '迄0600時止，偵獲共艦6艘，持續在臺海周邊活動。三、上述期間未偵獲共機，故無提供航跡圖。';
  assert.deepEqual(parseMndReport(noAir), { aircraft: 0, crossing: 0, vessels: 6, official: 0, balloons: 0 });
  assert.equal(parseMndReport('本部新聞稿'), null);
  // The median-line count is worded several ways; all of them must be read.
  const crossing = (t) => parseMndReport(t).crossing;
  assert.equal(crossing('偵獲共機130架次（逾越中線進入北部、中部、西南及東部空域90架次）、共艦14艘及公務船8艘'), 90);
  assert.equal(crossing('偵獲共機6架次（逾越中線進入西南空域2架）、共艦8艘及公務船1艘'), 2);
  assert.equal(crossing('偵獲共機70架次(其中逾越海峽中線及其延伸線進入西南及東南空域35架次)、共艦11艘次'), 35);
  assert.equal(crossing('偵獲共機8架次（進入北部、西南及東部空域8架次）、共艦7艘及公務船2艘'), 0);
});

test('text helpers', () => {
  assert.equal(decodeEntities('&#x4E2D;&#20849;&amp;&nbsp;x'), '中共& x');
  assert.equal(stripHtml('<p>a<script>evil()</script> <b>b</b></p>'), 'a b');
});

test('Polymarket: keeps open conflict markets only', () => {
  const now = new Date('2026-12-29T00:00:00Z');
  const market = (over) => ({ question: 'Will China invade Taiwan by June 30, 2027?', outcomes: '["Yes","No"]', outcomePrices: '["0.06","0.94"]', volume: '1000', endDate: '2027-06-30T12:00:00Z', closed: false, active: true, ...over });
  const json = { events: [
    { slug: 'will-china-invade-taiwan-by-june-30-2027', title: 'Will China invade Taiwan?', closed: false, active: true, markets: [market()] },
    { slug: 'taipei-mayor-election', title: 'Taipei mayor', closed: false, active: true, markets: [market({ question: 'Who wins Taipei?' })] },
    { slug: 'will-china-blockade-taiwan-2024', title: 'blockade', closed: true, active: true, markets: [market()] },
  ] };
  const out = parsePolymarket(json, now);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, '入侵台灣');
  assert.equal(out[0].scored, true);
  assert.ok(out[0].p12 > 0.06);
  // When every market is about to expire, raw prices are scored instead of nothing.
  const soon = parsePolymarket({ events: [{ slug: 'china-x-taiwan-military-clash', title: 'clash', markets: [market({ endDate: '2027-01-01T04:59:00Z' })] }] }, now);
  assert.equal(soon[0].scored, true);
  assert.equal(soon[0].p12, 0.06);
});

test('Polymarket: titles are matched by the configured words', () => {
  const role = (t) => matchMarket(t)?.role ?? null;
  assert.equal(role('Will China invade Taiwan by June 30, 2027?'), 'score');
  assert.equal(role('China blockades Taiwan by...?'), 'score');
  assert.equal(role('China x Taiwan military clash before 2027?'), 'score');
  assert.equal(role('Will the PLA attack Taiwanese islands in 2027?'), 'score');
  assert.equal(role('Will China hold military drills around Taiwan in March?'), 'watch');
  assert.equal(role('Will China sanction Taiwan chipmakers?'), 'watch');
  // Needs Taiwan AND China AND a listed word.
  assert.equal(role('Will Russia invade Taiwan?'), null);
  assert.equal(role('Will China invade Vietnam?'), null);
  assert.equal(role('Will Donald Trump visit Taiwan and China in 2027?'), null);
  // Short words match whole words only; longer ones match from the start of a word.
  assert.equal(role('China issues warning to Taiwan?'), null);
  assert.equal(role('China and Taiwan at war by 2028?'), 'score');
  assert.deepEqual(matchMarket('Will China invade Taiwan?'), { role: 'score', word: 'invade' });
  // The rule is plain data, so other word lists work the same way.
  const custom = { ...MARKET_RULE, scoreWords: ['tariff'], watchWords: [] };
  assert.equal(matchMarket('China tariffs on Taiwan goods?', custom).role, 'score');
  assert.equal(matchMarket('Will China invade Taiwan?', custom), null);
});

test('Polymarket: watch-only markets are listed but never scored, duplicates collapse', () => {
  const now = new Date('2026-12-29T00:00:00Z');
  const market = (question, over) => ({ conditionId: question, question, outcomes: '["Yes","No"]', outcomePrices: '["0.9","0.1"]', volume: '5000', endDate: '2027-06-30T12:00:00Z', closed: false, active: true, ...over });
  const invade = market('Will China invade Taiwan by June 30, 2027?', { outcomePrices: '["0.06","0.94"]', volume: '1000' });
  const drills = market('Will China hold military drills around Taiwan by June 30, 2027?');
  const events = [
    { slug: 'a', title: 'Will China invade Taiwan?', markets: [invade] },
    { slug: 'b', title: 'China drills', markets: [drills] },
    { slug: 'a', title: 'Will China invade Taiwan?', markets: [invade] }, // same market from a second search
  ];
  const out = parsePolymarket({ events }, now);
  assert.deepEqual(out.map((m) => [m.role, m.scored, m.word]), [['score', true, 'invade'], ['watch', false, 'military']]);
  // The index only sees the scored market, so a 90% drill market cannot inflate it.
  assert.equal(marketsScore(out), marketsScore([out[0]]));
  assert.ok(marketsScore(out) < 30);
  // With only watch markets there is nothing to score.
  assert.equal(marketsScore(parsePolymarket({ events: [events[1]] }, now)), null);
});

test('advisory parsers', () => {
  const us = '<rss><item><title>Taiwan - Level 2: Exercise Increased Caution</title><pubDate>Tue, 25 Nov 2025</pubDate><category domain="Country-Tag">TW</category></item></rss>';
  assert.equal(parseUs(us).level, 2);
  assert.ok(Math.abs(parseUs(us).severity - 100 / 3) < 1e-9);
  assert.throws(() => parseUs('<rss></rss>'));
  assert.equal(parseUk({ details: { alert_status: [] } }).severity, 0);
  assert.equal(parseUk({ details: { alert_status: ['avoid_all_travel_to_whole_country'] } }).severity, 100);
  assert.equal(parseCa({ data: { TW: { 'advisory-state': 1, 'date-published': { timestamp: 1793970295 } } } }).level, 2);
  assert.equal(parseJp('<opendata lastModified="2026/12/29 03:21:20"><riskLevel1>0</riskLevel1><riskLevel2>1</riskLevel2><riskLevel3>0</riskLevel3><riskLevel4>0</riskLevel4></opendata>').level, 2);
  assert.equal(parseDe({ response: { lastModified: 1, 200896: { countryCode: 'TW', warning: false, partialWarning: true } } }).severity, 60);
});

test('Yahoo chart and news RSS parsing', () => {
  const ts = Array.from({ length: 8 }, (_, i) => 1798000000 + i * 86400);
  const chart = { chart: { result: [{ timestamp: ts, indicators: { quote: [{ close: [1, 2, 3, null, 5, 6, 7, 8] }] } }] } };
  assert.equal(parseYahooChart(chart).length, 7);
  assert.throws(() => parseYahooChart({}));

  const now = new Date('2026-12-29T00:00:00Z');
  const item = (title, date) => `<item><title>${title} - 某報</title><link>https://news.example/a</link><pubDate>${date}</pubDate><source url="https://x">某報</source></item>`;
  const xml = `<rss>${item('共軍實彈演習', 'Mon, 28 Dec 2026 20:00:00 GMT')}${item('共軍實彈演習', 'Mon, 28 Dec 2026 21:00:00 GMT')}${item('舊聞', 'Mon, 21 Dec 2026 20:00:00 GMT')}<item><title>壞連結</title><link>javascript:alert(1)</link><pubDate>Mon, 28 Dec 2026 20:00:00 GMT</pubDate></item></rss>`;
  const out = parseNewsRss(xml, 'zh', now);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].title, out[0].source, out[0].level], ['共軍實彈演習', '某報', 'high']);
});

// ---- exercise timeline ------------------------------------------------------

test('timeline: dates come from the article lead, limited to the title month', () => {
  assert.deepEqual(datesFromText('2025年12月環台軍事演練', '代號為「正義使命-2025」，於2025年12月29日至31日進行'), { start: '2025-12-29', end: '2025-12-31', precision: 'day' });
  assert.deepEqual(datesFromText('2025年4月環台軍事演練', '於北京時間2025年4月1日至4月2日組織'), { start: '2025-04-01', end: '2025-04-02', precision: 'day' });
  assert.deepEqual(datesFromText('2024年10月環台軍事演練', '於北京時間2024年10月14日組織'), { start: '2024-10-14', end: '2024-10-14', precision: 'day' });
  // An earlier single date (the transit) must not win over the exercise's own range, and April is the wrong month.
  const aug = '2023年4月，為回應過境。8月17日副總統過境美國，解放軍又於8月24日至25日採取演練。';
  assert.deepEqual(datesFromText('2023年8月環台軍事演練', aug), { start: '2023-08-24', end: '2023-08-25', precision: 'day' });
  assert.deepEqual(datesFromText('2023年4月環台軍事演練', '第一階段（4月5—7日）'), { start: '2023-04-05', end: '2023-04-07', precision: 'day' });
  assert.deepEqual(datesFromText('2027年3月環台軍事演練', '是一次演習。'), { start: '2027-03', end: null, precision: 'month' });
  assert.equal(datesFromText('某次危機', '沒有日期').start, null);
});

test('timeline: codename and summary', () => {
  assert.equal(codename('演習代號為「聯合利劍-2024B」。'), '聯合利劍-2024B');
  assert.equal(codename('演訓代號是「多兵種聯合戰備警巡和實戰化演練 」。'), '多兵種聯合戰備警巡和實戰化演練');
  assert.equal(codename('是一次演習行動。'), null);
  const first = `${'甲'.repeat(60)}。`;
  assert.equal(summarize(`${first}${'乙'.repeat(10)}。`), first); // one full sentence is enough
  const short = `很短。\n${'乙'.repeat(20)}。${'丙'.repeat(60)}。`;
  assert.equal(summarize(short), `很短。 ${'乙'.repeat(20)}。${'丙'.repeat(60)}。`); // keeps going until it has at least 50 characters
  const long = summarize('長'.repeat(400));
  assert.equal(long.length, 150);
  assert.equal(long.endsWith('…'), true);
});

test('timeline: Wikipedia pages plus Wikidata dates become entries', () => {
  const pages = parseWikiPages([
    { pageid: 1, title: '2024年5月環台軍事演練', fullurl: 'https://zh.wikipedia.org/wiki/x', pageprops: { wikibase_item: 'Q1' }, extract: '於北京時間2024年5月23日至24日進行，演習代號為「聯合利劍-2024A」。' },
    { pageid: 2, title: '2022年環台軍事演練', fullurl: 'https://zh.wikipedia.org/wiki/y', pageprops: { wikibase_item: 'Q2' }, extract: '因8月2日訪台而展開。' },
    { pageid: 3, title: '不存在', missing: true },
  ]);
  assert.equal(pages.length, 2);
  const time = (t, precision = 11) => [{ mainsnak: { datavalue: { value: { time: t, precision } } } }];
  const wd = parseWikidata({ entities: {
    Q1: { claims: { P585: time('+2024-05-00T00:00:00Z', 10) } },
    Q2: { claims: { P580: time('+2022-08-04T00:00:00Z') } },
  } });
  assert.deepEqual(wd, { Q1: { start: null, end: null }, Q2: { start: '2022-08-04', end: null } });
  const a = toExercise(pages[0], wd.Q1);
  assert.deepEqual([a.id, a.start, a.end, a.codename, a.kind], ['Q1', '2024-05-23', '2024-05-24', '聯合利劍-2024A', 'named']);
  const b = toExercise(pages[1], wd.Q2);
  assert.deepEqual([b.start, b.end, b.precision], ['2022-08-04', null, 'day']);
  assert.equal(toExercise({ qid: null, pageid: 9, title: '某次危機', url: 'https://zh.wikipedia.org/wiki/z', extract: '' }, undefined), null);
});

test('timeline: surges, MND figures and persistence', () => {
  const day = (date, aircraft, crossing = 0, vessels = 6) => ({ id: 1, date, aircraft, crossing, vessels, official: 0, balloons: 0, url: `https://www.mnd.gov.tw/news/plaact/${date}` });
  const quiet = ['2027-03-01', '2027-03-02', '2027-03-03'].map((d) => day(d, 5));
  const hot = [day('2027-03-10', 90, 60, 20), day('2027-03-11', 12), day('2027-03-12', 120, 80, 25)];
  const days = [...quiet, ...hot, day('2027-03-20', 8)];

  const surges = detectSurges(days);
  assert.equal(surges.length, 1);
  assert.deepEqual([surges[0].id, surges[0].start, surges[0].end], ['surge-2027-03-10', '2027-03-09', '2027-03-11']);
  assert.deepEqual([surges[0].mnd.peakAircraft, surges[0].mnd.peakCrossing, surges[0].mnd.peakShips, surges[0].mnd.peakDate], [120, 80, 25, '2027-03-12']);
  assert.equal(windowStats(days, '2027-04-01', '2027-04-02'), null);

  // Before Wikipedia has an article, the surge stands on its own.
  const before = buildTimeline({ prevItems: [], wikiItems: [], days });
  assert.deepEqual(before.map((x) => x.kind), ['surge']);

  // Once the article exists the surge is folded into it and the entry carries the MND figures.
  const named = { id: 'Q9', kind: 'named', title: '2027年3月環台軍事演練', codename: null, start: '2027-03-09', end: '2027-03-11', precision: 'day', summary: 's', url: 'https://zh.wikipedia.org/wiki/q9' };
  const after = buildTimeline({ prevItems: before, wikiItems: [named], days });
  assert.deepEqual(after.map((x) => x.id), ['Q9']);
  assert.equal(after[0].mnd.peakAircraft, 120);

  // Wikipedia down and the days long gone from the cache: the published entry and its figures survive.
  const later = buildTimeline({ prevItems: after, wikiItems: null, days: [day('2027-09-01', 4)] });
  assert.deepEqual(later.map((x) => [x.id, x.mnd.peakAircraft]), [['Q9', 120]]);

  // An unnamed surge also survives after its days leave the cache.
  const kept = buildTimeline({ prevItems: before, wikiItems: [], days: [day('2027-09-01', 4)] });
  assert.deepEqual(kept.map((x) => x.id), ['surge-2027-03-10']);
});

test('timeline: older exercises get one MND lookup each', async () => {
  const items = [
    { id: 'Q1', kind: 'named', start: '2025-12-29', end: '2025-12-31', precision: 'day' },
    { id: 'Q2', kind: 'named', start: '1995-07-21', end: '1996-03-23', precision: 'day' },
    { id: 'Q3', kind: 'named', start: '2026-12-20', end: '2026-12-21', precision: 'day' },
    { id: 'Q4', kind: 'named', start: '2023-08', end: null, precision: 'month' },
  ];
  const calls = [];
  const lookup = async (from, to) => {
    calls.push([from, to]);
    return [{ date: '2025-12-30', aircraft: 130, crossing: 90, vessels: 14, official: 8, url: 'https://www.mnd.gov.tw/news/plaact/85592' }];
  };
  const opts = { newest: '2026-12-28', oldestCached: '2026-12-02', lookup };
  assert.equal(await backfillStats(items, opts), 2);
  assert.deepEqual(calls, [['2025-12-30', '2026-01-01']]); // 1995 predates the MND list; Q3 is covered by the cache
  assert.deepEqual([items[0].mnd.peakAircraft, items[0].mnd.peakShips, items[0].mndChecked], [130, 22, true]);
  assert.equal(items[1].mndChecked, true);
  assert.equal(items[2].mndChecked, undefined);
  assert.equal(await backfillStats(items, opts), 0);
  assert.equal(calls.length, 1);
});

// ---- source uptime ------------------------------------------------------------

test('uptime: scans are counted per source and Taipei day', () => {
  // 18:30 UTC is already the next day in Taipei.
  assert.equal(taipeiDay(new Date('2026-12-28T18:30:00Z')), '2026-12-29');
  const scan = (a, b) => [{ id: 'mnd', ok: a }, { id: 'polymarket', ok: b }];
  let u = recordUptime(null, scan(true, true), new Date('2026-12-28T18:30:00Z'));
  u = recordUptime(u, scan(true, false), new Date('2026-12-29T03:00:00Z'));
  u = recordUptime(u, scan(false, false), new Date('2026-12-29T17:00:00Z')); // 01:00 on the 30th in Taipei
  assert.deepEqual(u.days, {
    '2026-12-29': { mnd: [2, 2], polymarket: [1, 2] },
    '2026-12-30': { mnd: [0, 1], polymarket: [0, 1] },
  });
  // A source added later starts counting from its first scan; old days fall off the end.
  const before = structuredClone(u);
  const next = recordUptime(u, [...scan(true, true), { id: 'wikipedia', ok: true }], new Date('2026-12-31T03:00:00Z'), 2);
  assert.deepEqual(u, before);
  assert.deepEqual(Object.keys(next.days), ['2026-12-30', '2026-12-31']);
  assert.deepEqual(next.days['2026-12-31'], { mnd: [1, 1], polymarket: [1, 1], wikipedia: [1, 1] });
});

// ---- evacuation and missions ------------------------------------------------

test('departure wording: told to leave, urged to consider it, or nothing', () => {
  const en = (t) => departureSignal(t, 'en').level;
  assert.equal(en('On 3 May the Department ordered the departure of non-emergency employees.'), 2);
  assert.equal(en('U.S. citizens in Taiwan should leave immediately.'), 2);
  assert.equal(en('If you&rsquo;re in Taiwan, you should leave.'), 2);
  assert.equal(en('FCDO advises British nationals to leave Taiwan.'), 2);
  assert.equal(en('The Department authorized the voluntary departure of family members.'), 1);
  assert.equal(en('You should consider leaving the country by commercial means.'), 1);
  // Readiness advice and unrelated uses of the same verbs are not instructions to go.
  assert.equal(en('Make sure your insurance covers medical evacuation.'), 0);
  assert.equal(en('Travelers should be prepared to depart immediately with little warning.'), 0);
  assert.equal(en('Do not leave your passport in the hotel. Keep your departure plans under review.'), 0);
  assert.equal(en('<p>Exercise normal precautions in <b>Taiwan</b>.</p>'), 0);

  assert.equal(departureSignal('台湾全土に退避勧告を発出しました。直ちに退避してください。', 'ja').level, 2);
  assert.equal(departureSignal('商用便が運航している間に出国を検討してください。', 'ja').level, 1);
  assert.equal(departureSignal('十分注意してください。', 'ja').level, 0);
  assert.equal(departureSignal('Beachten Sie die geltende Reisewarnung und Ausreiseaufforderung!', 'de').level, 2);
  assert.equal(departureSignal('Deutschen Staatsangehörigen wird empfohlen, das Land zu verlassen.', 'de').level, 1);
  assert.equal(departureSignal('Bei Ein- und Ausreise werden biometrische Daten erfasst.', 'de').level, 0);

  const closed = departureSignal('The U.S. Embassy suspended operations in 2021. Citizens should leave immediately.', 'en');
  assert.equal(closed.missionClosed, true);
  assert.match(closed.evidence, /leave immediately/);
  assert.equal(departureSignal('Exercise normal precautions.', 'en').missionClosed, false);
});

test('departure wording outranks the numeric advisory level', () => {
  const base = { id: 'xx', severity: 100 / 3 };
  assert.equal(withDeparture(base, departureSignal('Citizens should leave now.', 'en')).severity, 100);
  assert.equal(withDeparture(base, departureSignal('Consider leaving.', 'en')).severity, 80);
  assert.equal(withDeparture({ ...base, severity: 90 }, departureSignal('Consider leaving.', 'en')).severity, 90);
  // No full text means "unknown", not "no instruction".
  assert.deepEqual(withDeparture(base, null), { ...base, departure: null });

  const us = '<rss><item><title>Taiwan - Level 3: Reconsider Travel</title><pubDate>Tue, 01 Dec 2026</pubDate><description><![CDATA[<p>The Department ordered the departure of non-emergency personnel.</p>]]></description><category domain="Country-Tag">TW</category></item></rss>';
  assert.equal(parseUs(us).departure.level, 2);
  assert.equal(parseUs(us).severity, 100);
  assert.equal(parseUk({ details: { alert_status: [], parts: [{ body: '<p>You should consider leaving Taiwan.</p>' }, { body: '<p>You must leave Taiwan immediately when your visa expires.</p>' }] } }).departure.level, 1);
  const ca = { data: { TW: { 'advisory-state': 0, 'date-published': { timestamp: 1793970295 } } } };
  assert.equal(parseCa(ca).departure, null);
  assert.equal(parseCa(ca, { data: { eng: { 'advisory-text': 'Avoid all travel', advisories: '<p>You should leave the country if you can do so safely.</p>' } } }).severity, 100);
  const jp = (flags, lead = '') => `<opendata lastModified="2026/12/29 03:21:20">${flags.map((f, i) => `<riskLevel${i + 1}>${f}</riskLevel${i + 1}>`).join('')}<riskLead>${lead}</riskLead></opendata>`;
  assert.equal(parseJp(jp([0, 0, 0, 1])).departure.level, 2);
  assert.equal(parseJp(jp([0, 0, 1, 0], '商用便で早期の出国を検討してください。')).departure.level, 1);
  assert.equal(parseJp(jp([0, 0, 0, 0])).departure.level, 0);
  const de = { response: { 200896: { countryCode: 'TW', warning: false } } };
  assert.equal(deTaiwanId(de), '200896');
  assert.equal(parseDe(de).departure, null);
  assert.equal(parseDe(de, { response: { 200896: { countryCode: 'TW', content: '<p>Es gilt eine Ausreiseaufforderung.</p>' } } }).severity, 100);
});

test('mission notices: tagged by title, routine ones stay routine', () => {
  assert.equal(classifyNotice('Weather Alert: AIT Taipei Typhoon Advisory', 'Follow evacuation orders from local authorities.'), 'weather');
  assert.equal(classifyNotice('Security Alert: Ordered Departure of Non-Emergency Personnel'), 'evacuation');
  assert.equal(classifyNotice('Security Alert: Military Activity Around Taiwan'), 'security');
  assert.equal(classifyNotice('AIT Kaohsiung office will be closed on June 26'), 'closure');
  assert.equal(classifyNotice('Voting in U.S. Elections from Overseas'), 'general');
  assert.equal(classifyNotice('台湾からの退避について'), 'evacuation');
  assert.equal(classifyNotice('年末年始の閉所日及び安全対策に関するお知らせ'), 'closure');
  // Only a title can earn a scored tag; a lead that merely mentions missiles cannot.
  assert.equal(classifyNotice('お知らせ', 'ミサイル発射に関する注意喚起'), 'general');
  assert.equal(classifyNotice('お知らせ', '台風の接近に伴う注意喚起'), 'weather');
  assert.equal(classifyNotice('ミサイル発射に関する注意喚起'), 'security');
  // The yearly air-defence drill and protests are routine, whatever the alert is called.
  assert.equal(classifyNotice('Message for U.S. Citizens: 2026 Urban Resilience (Air Defense) Exercises'), 'general');
  assert.equal(classifyNotice('Security Alert: Demonstration near AIT'), 'general');
  assert.equal(classifyNotice('Security Alert: PLA Military Exercises Near Taiwan'), 'security');

  const now = new Date('2026-12-31T00:00:00Z');
  const item = (title, date, link = 'https://www.ait.org.tw/a/') => `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><content:encoded><![CDATA[<p>Body</p>]]></content:encoded></item>`;
  const feed = `<rss><channel>${item('Security Alert: Missile Launch', 'Tue, 29 Dec 2026 02:00:00 +0000')}${item('Weather Alert &amp; Advisory', 'Thu, 22 Oct 2026 12:42:49 +0000')}${item('Old', 'Thu, 01 Jan 2026 00:00:00 +0000')}${item('Elsewhere', 'Tue, 29 Dec 2026 02:00:00 +0000', 'https://example.com/x')}</channel></rss>`;
  const ait = parseAitFeed(feed, now);
  assert.deepEqual(ait.map((n) => [n.title, n.tag]), [['Security Alert: Missile Launch', 'security'], ['Weather Alert & Advisory', 'weather']]);
  assert.throws(() => parseAitFeed('<html>blocked</html>', now));

  const mail = (title, when, lead, office = '<koukanCd>632A</koukanCd>') => `<mail><keyCd>1</keyCd><infoType>R10</infoType><leaveDate>${when}</leaveDate><title>${title}</title><lead>${lead}</lead><infoUrl>https://www.anzen.mofa.go.jp/od/ryojiMailDetail.html?keyCd=1</infoUrl>${office}</mail>`;
  const xml = `<opendata>${mail('通信障害について', '2026/12/20 10:00:00', '現在、通信障害が発生しています。')}${mail('【通信障害について】交流協会', '2026/12/20 10:20:00', '現在、通信障害が発生しています。')}${mail('世界共通の注意喚起', '2026/12/21 10:00:00', '広域情報', '')}${mail('古いお知らせ', '2026/01/05 10:00:00', '古い')}${mail('台湾からの退避について', '2026/12/30 09:00:00', '商用便で出国してください。')}</opendata>`;
  const jp = parseJpMails(xml, now);
  assert.deepEqual(jp.map((n) => [n.title, n.tag]), [['通信障害について', 'general'], ['台湾からの退避について', 'evacuation']]);
  assert.equal(jp[1].publishedAt, '2026-12-30T00:00:00.000Z');

  const many = Array.from({ length: 9 }, (_, i) => ({ title: `n${i}`, tag: 'general', publishedAt: `2026-12-${10 + i}T00:00:00.000Z`, lead: 'x' }));
  const picked = pickNotices([{ title: 'leave', tag: 'evacuation', publishedAt: '2026-11-01T00:00:00.000Z' }, ...many], 4);
  assert.deepEqual(picked.map((n) => n.title), ['n8', 'n7', 'n6', 'leave']);
  assert.equal('lead' in picked[0], false);
});

test('evacuation headlines: people leaving Taiwan, not money or weather', () => {
  for (const t of ['菲律賓啟動撤僑計畫 在台移工優先', '日本擬定在台日人撤離方案', '備戰台灣有事 沖繩實地演練居民大撤離', 'Philippines readies plan to evacuate workers from Taiwan', 'U.S. weighs evacuation of citizens in Taiwan']) {
    assert.equal(isEvacuationHeadline(t), true, t);
  }
  for (const t of ['外資加速撤離台股', '颱風來襲 台灣東部居民撤離', '駐立陶宛台灣代表處考慮撤離', '海巡協助擱淺漁船人員撤離 台灣新聞', 'Taiwan typhoon forces evacuation of residents', '台灣晶片出口創新高', 'Bahamas to evacuate nationals from Cuba']) {
    assert.equal(isEvacuationHeadline(t), false, t);
  }
});

test('evacuation headlines: an evacuation under way versus drills, plans and denials', () => {
  for (const t of ['菲律賓啟動撤僑 首批在台移工搭專機返國', '日本宣布撤離在台日人', '美國在台協會人員撤離台灣', 'Japan begins evacuating nationals from Taiwan', 'U.S. orders evacuation of embassy staff in Taiwan', 'Japan sends planes to evacuate nationals from Taiwan']) {
    assert.equal(evacuationHeadlineKind(t), 'action', t);
  }
  for (const t of ['菲律賓啟動撤僑計畫 在台移工優先', '備戰台灣有事 沖繩實地演練居民大撤離', '美國否認自台撤僑 國務院：假訊息', 'U.S. weighs evacuation of citizens in Taiwan', 'Philippines readies plan to evacuate workers from Taiwan', 'Japan denies it began evacuating nationals from Taiwan']) {
    assert.equal(evacuationHeadlineKind(t), 'plan', t);
  }
  assert.equal(evacuationHeadlineKind('外資加速撤離台股'), null);
});

test('evacuation score: official signals reach the top, the press alone cannot', () => {
  const now = Date.parse('2026-12-31T00:00:00Z');
  const ago = (days) => new Date(now - days * 86400000).toISOString();
  const score = (x) => evacuationScore(x, now).score;
  assert.equal(score({}), 0);
  assert.equal(score({ departures: [0, 0, 2] }), 100);
  assert.equal(score({ departures: [1] }), EVAC.departure[1]);
  // A notice counts in full for a week, then fades to nothing by day 14.
  assert.equal(score({ notices: [{ tag: 'evacuation', publishedAt: ago(3) }] }), 100);
  assert.ok(Math.abs(score({ notices: [{ tag: 'evacuation', publishedAt: ago(10.5) }] }) - 50) < 1e-9);
  assert.equal(score({ notices: [{ tag: 'evacuation', publishedAt: ago(15) }] }), 0);
  assert.equal(score({ notices: [{ tag: 'security', publishedAt: ago(1) }, { tag: 'weather', publishedAt: ago(1) }] }), EVAC.notice.security);
  // Headlines count by outlet, only while fresh, and never past the cap.
  const press = (kind, outlets, days = 1) => outlets.map((source) => ({ kind, source, publishedAt: ago(days) }));
  assert.equal(score({ headlines: press('action', ['A']) }), 30);
  assert.equal(score({ headlines: press('action', ['A', 'A', 'A']) }), 30);
  assert.equal(score({ headlines: press('action', ['A', 'B', 'C', 'D', 'E', 'F']) }), 70);
  assert.equal(score({ headlines: press('action', ['A', 'B', 'C'], EVAC.headlineDays + 1) }), 0);
  assert.equal(score({ headlines: press('plan', ['A', 'B', 'C', 'D', 'E', 'F']) }), EVAC.planCap);
  // Separate signals reinforce each other.
  const both = score({ notices: [{ tag: 'security', publishedAt: ago(1) }], headlines: press('action', ['A', 'B']) });
  assert.ok(Math.abs(both - 75) < 1e-9, `both=${both}`);
});

test('composite: evacuation carries a high weight and sets a floor under the index', () => {
  assert.ok(Math.abs(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(CORE.includes('evacuation'));
  assert.ok(WEIGHTS.evacuation >= 0.25 && Object.entries(WEIGHTS).filter(([k]) => k !== 'military').every(([, w]) => w <= WEIGHTS.evacuation));
  const calm = { military: 12, markets: 20, advisories: 0, news: 30, finance: 45 };
  const quiet = composite({ ...calm, evacuation: 0 });
  assert.equal(quiet.floored, false);
  assert.equal(quiet.tier, 'calm');
  // Drill headlines alone barely move it.
  assert.ok(composite({ ...calm, evacuation: 15 }).value - quiet.value < 5);
  // A full evacuation signal puts the index in the top tier on its own.
  const full = composite({ ...calm, evacuation: 100 });
  assert.equal(full.floored, true);
  assert.equal(full.value, EVAC_FLOOR * 100);
  assert.equal(full.tier, 'severe');
  assert.equal(full.peakComponent, 'evacuation');
  // The floor only ever raises the index.
  const war = composite({ military: 100, markets: 100, advisories: 100, news: 100, finance: 100, evacuation: 100 });
  assert.equal(war.value, 100);
  assert.equal(war.floored, false);
});
