import test from 'node:test';
import assert from 'node:assert/strict';
import { isDue } from '../gate.mjs';
import { stripHtml, decodeEntities } from '../lib/util.mjs';
import {
  TIERS, tierFor, composite, militaryDayScore, militaryScore, annualized, marketsScore, advisoriesScore, newsScore, headlineLevel, financeScore,
} from '../lib/score.mjs';
import { parseMndList, parseMndReport, parsePolymarket, parseUs, parseUk, parseCa, parseJp, parseDe, parseYahooChart, parseNewsRss } from '../lib/sources.mjs';

const MIN = 60000;

test('gate: scans when there is no previous state', () => {
  assert.equal(isDue(null).due, true);
  assert.equal(isDue({ nextScanAt: 'garbage' }).due, true);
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
