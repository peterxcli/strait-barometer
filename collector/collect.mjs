#!/usr/bin/env node
// Collects every source, scores it, and writes latest.json / history.json / pla.json / exercises.json / uptime.json.
// Usage: node collector/collect.mjs --out <dir>
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { round1 } from './lib/util.mjs';
import {
  WEIGHTS, BLEND, CORE, TIERS, MILITARY_REF, MARKET_MIN_DAYS, MARKET_FULL_SCALE, tierFor, composite, militaryScore, militaryDayScore,
  marketsScore, advisoriesScore, evacuationScore, EVAC, EVAC_FLOOR, newsScore, financeScore, pctChange, drawdown,
} from './lib/score.mjs';
import { URLS, ADVISORY_SOURCES, MARKET_RULE, fetchPla, fetchMarkets, fetchSeries, fetchNews, parseNewsRss } from './lib/sources.mjs';
import { EVAC_URLS, EVAC_NEWS_DAYS, MISSIONS, NOTICE_KEEP_DAYS, NOTICE_TAGS, fetchAitNotices, pickNotices, evacuationHeadlineKind } from './lib/evacuation.mjs';
import { fetchText } from './lib/util.mjs';
import { WIKI, SURGE_MIN_SCORE, fetchWikiExercises, buildTimeline, backfillStats } from './lib/exercises.mjs';
import { recordUptime } from './lib/uptime.mjs';
import { REQUEST_COOLDOWN_MIN } from './lib/request.mjs';

const HISTORY_MAX = 2000;
const PLA_KEEP_DAYS = 120;
const PLA_SHOW_DAYS = 30;

const outDir = (() => {
  const i = process.argv.indexOf('--out');
  return path.resolve(i > -1 && process.argv[i + 1] ? process.argv[i + 1] : 'site/data');
})();

async function readJson(name, fallback) {
  try {
    return JSON.parse(await readFile(path.join(outDir, name), 'utf8'));
  } catch {
    return fallback;
  }
}

const now = new Date();
const prev = await readJson('latest.json', null);
const history = await readJson('history.json', []);
const plaCache = (await readJson('pla.json', { days: {} })).days ?? {};
const prevTimeline = (await readJson('exercises.json', { items: [] })).items ?? [];
const prevUptime = await readJson('uptime.json', null);

const sources = [];
async function run(id, name, url, fn) {
  const started = Date.now();
  try {
    const data = await fn();
    sources.push({ id, name, url, ok: true, ms: Date.now() - started });
    return data;
  } catch (e) {
    // "fetch failed" alone says nothing; the cause (ECONNRESET, ENOTFOUND, a TLS error) is what tells a block from an outage.
    const why = [String(e?.message ?? e), e?.cause?.code ?? e?.cause?.message].filter(Boolean).join(': ');
    sources.push({ id, name, url, ok: false, ms: Date.now() - started, error: why.slice(0, 160) });
    return null;
  }
}

// Headlines about evacuating people from Taiwan; either language's feed is enough to count as fetched.
async function fetchEvacNews() {
  const feeds = await Promise.allSettled([[EVAC_URLS.newsZh, 'zh'], [EVAC_URLS.newsEn, 'en']].map(async ([url, lang]) =>
    parseNewsRss(await fetchText(url), lang, now, EVAC_NEWS_DAYS * 24)));
  if (feeds.every((f) => f.status === 'rejected')) throw feeds[0].reason;
  return feeds.flatMap((f) => f.value ?? [])
    .map(({ title, source, url, publishedAt, lang }) => ({ title, source, url, publishedAt, lang, kind: evacuationHeadlineKind(title) }))
    .filter((h) => h.kind)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

const [pla, markets, taiex, usdtwd, newsZh, newsEn, wiki, aitNotices, evacNews, ...advisoryRuns] = await Promise.all([
  run('mnd', '中華民國國防部 即時軍事動態', URLS.mndList, () => fetchPla(plaCache)),
  run('polymarket', 'Polymarket 預測市場', 'https://polymarket.com/search?_q=taiwan', () => fetchMarkets(now)),
  run('taiex', '台股加權指數（Yahoo Finance）', 'https://finance.yahoo.com/quote/%5ETWII', () => fetchSeries('^TWII')),
  run('usdtwd', '美元兌新台幣（Yahoo Finance）', 'https://finance.yahoo.com/quote/TWD%3DX', () => fetchSeries('TWD=X')),
  run('news-zh', 'Google 新聞（中文）', 'https://news.google.com/', () => fetchNews('zh', now)),
  run('news-en', 'Google News (English)', 'https://news.google.com/', () => fetchNews('en', now)),
  run('wikipedia', '中文維基百科 環台軍演條目', WIKI.page, fetchWikiExercises),
  run('mission-us', '美國在台協會（AIT）公告', MISSIONS[0].url, () => fetchAitNotices(now)),
  run('news-evac', 'Google 新聞（撤僑相關標題）', 'https://news.google.com/', fetchEvacNews),
  ...ADVISORY_SOURCES.map((s) => run(`advisory-${s.id}`, s.name, s.url, () => s.run(now))),
]);
// Japan's advisory file also carries its offices' consular mails; split them off the advisory row.
const missionNotices = { us: aitNotices, jp: null };
const advisoryResults = advisoryRuns.map((r) => {
  if (!r) return r;
  const { notices, ...row } = r;
  if (notices) missionNotices[row.id] = notices;
  return row;
});

const ORDER = ['mnd', 'polymarket', 'advisory-us', 'advisory-uk', 'advisory-ca', 'advisory-jp', 'advisory-de', 'mission-us', 'news-zh', 'news-en', 'news-evac', 'taiex', 'usdtwd', 'wikipedia'];
sources.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

// Each component keeps its previous value (flagged stale) when its source is down.
const components = {};
function setComponent(key, score, extra, fallbackOk = true) {
  if (Number.isFinite(score)) components[key] = { score: round1(score), weight: WEIGHTS[key], stale: false, ...extra };
  else if (fallbackOk && Number.isFinite(prev?.components?.[key]?.score)) components[key] = { ...prev.components[key], stale: true };
  else components[key] = { score: null, weight: WEIGHTS[key], stale: true, summary: '暫無資料' };
}

// -- military
const plaDaysAll = Object.values(pla?.days ?? plaCache).sort((a, b) => a.date.localeCompare(b.date)).slice(-PLA_KEEP_DAYS);
const plaDays = plaDaysAll.slice(-PLA_SHOW_DAYS).map((d) => ({ ...d, score: round1(militaryDayScore(d)) }));
const plaLatest = plaDays.at(-1) ?? null;
const avg = (key) => (plaDays.length ? round1(plaDays.slice(-7).reduce((a, d) => a + d[key], 0) / Math.min(7, plaDays.length)) : null);
const plaAgeDays = plaLatest ? (now.getTime() - Date.parse(`${plaLatest.date}T06:00:00+08:00`)) / 86400000 : Infinity;
setComponent('military', pla && plaLatest ? militaryScore(plaDaysAll) : null, {
  asOf: plaLatest?.date,
  summary: plaLatest ? `共機 ${plaLatest.aircraft} 架次（逾越中線 ${plaLatest.crossing}）、共艦 ${plaLatest.vessels} 艘、公務船 ${plaLatest.official} 艘` : '暫無資料',
});
if (plaLatest && plaAgeDays > 3) components.military.stale = true;

// -- markets
const marketList = markets ?? prev?.markets ?? [];
const topMarket = marketList.filter((m) => m.scored).sort((a, b) => b.p12 - a.p12)[0];
const conflictMarkets = marketList.filter((m) => m.role !== 'watch').length;
setComponent('markets', markets ? marketsScore(markets) : null, {
  summary: topMarket
    ? `${conflictMarkets} 個衝突市場${marketList.length > conflictMarkets ? `、${marketList.length - conflictMarkets} 個僅列出的相關市場` : ''}，最高年化機率 ${(topMarket.p12 * 100).toFixed(1)}%（${topMarket.kind}）`
    : marketList.length ? `${marketList.length} 個相關市場，皆不計分` : '目前沒有開放中的相關市場',
});

// -- advisories
const advisories = ADVISORY_SOURCES.map((s, i) => {
  if (advisoryResults[i]) return { ...advisoryResults[i], stale: false };
  const old = prev?.advisories?.find((a) => a.id === s.id);
  return old ? { ...old, stale: true } : null;
}).filter(Boolean);
const raised = advisories.filter((a) => a.severity > 0);
const leaving = advisories.filter((a) => a.departure?.level > 0);
const told = leaving.filter((a) => a.departure.level === 2);
const urged = leaving.filter((a) => a.departure.level === 1);
const names = (list) => list.map((a) => a.country).join('、');
setComponent('advisories', advisoryResults.some(Boolean) ? advisoriesScore(advisories) : null, {
  summary: !advisories.length ? '暫無資料'
    : leaving.length ? [told.length && `${names(told)}已要求公民離境`, urged.length && `${names(urged)}建議公民考慮離境`].filter(Boolean).join('；')
      : raised.length ? `${names(raised)}已提高警示` : `${advisories.length} 國皆維持最低警示等級，沒有離境指示`,
});

// -- evacuation: departure wording, notices from offices in Taiwan, and headlines
const missions = MISSIONS.map((m) => {
  const fresh = missionNotices[m.id];
  const old = prev?.evacuation?.missions?.find((x) => x.id === m.id);
  const all = fresh ?? old?.notices ?? [];
  return { ...m, stale: !fresh, count: fresh ? fresh.length : old?.count ?? 0, flagged: all.filter((n) => n.tag === 'evacuation' || n.tag === 'security').length, notices: fresh ? pickNotices(fresh) : all };
});
// Headlines reporting an evacuation under way are listed first so they are never cut off.
const evacHeadlines = (evacNews ?? prev?.evacuation?.headlines ?? []).map((h) => ({ ...h, kind: h.kind ?? evacuationHeadlineKind(h.title) ?? 'plan' }))
  .sort((a, b) => (b.kind === 'action') - (a.kind === 'action') || b.publishedAt.localeCompare(a.publishedAt));
const evac = evacuationScore({
  departures: advisories.map((a) => a.departure?.level ?? 0),
  notices: missions.flatMap((m) => m.notices),
  headlines: evacHeadlines,
}, now.getTime());
const evacFetched = advisoryResults.some(Boolean) || Object.values(missionNotices).some(Boolean) || Boolean(evacNews);
setComponent('evacuation', evacFetched ? evac.score : null, {
  parts: evac.parts,
  summary: [
    told.length && `${names(told)}已要求公民離境`,
    urged.length && `${names(urged)}建議公民考慮離境`,
    evac.parts.notice > 0 && '駐台館處發布撤離或安全公告',
    evac.outlets.action > 0 && `${evac.outlets.action} 家媒體報導撤僑行動`,
    !evac.outlets.action && evac.outlets.plan > 0 && `${evac.outlets.plan} 家媒體報導撤離演練或計畫`,
  ].filter(Boolean).join('；') || '沒有撤僑訊號',
});
const evacuation = {
  missions,
  noticeDays: NOTICE_KEEP_DAYS,
  noticeTags: NOTICE_TAGS,
  headlines: evacHeadlines.slice(0, 10),
  headlinesStale: !evacNews,
  headlineDays: EVAC_NEWS_DAYS,
};

// -- news
const headlines = [...(newsZh ?? []), ...(newsEn ?? [])].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
const newsCounts = {
  total: headlines.length,
  high: headlines.filter((h) => h.level === 'high').length,
  mid: headlines.filter((h) => h.level === 'mid').length,
  calming: headlines.filter((h) => h.calming).length,
};
setComponent('news', newsZh || newsEn ? newsScore(headlines) : null, {
  summary: headlines.length ? `近 24 小時 ${newsCounts.total} 則標題，${newsCounts.high} 則含高強度用語、${newsCounts.mid} 則提及軍演` : '近 24 小時沒有相關標題',
});
if ((newsZh || newsEn) && !headlines.length) components.news = { score: 0, weight: WEIGHTS.news, stale: false, summary: '近 24 小時沒有相關標題' };

// -- finance
const closes = (s) => (s ?? []).map((p) => p.c);
const pct = (x) => (x == null ? null : Math.round(x * 10000) / 100);
const fin = (series, old) => series
  ? { last: series.at(-1).c, asOf: series.at(-1).d, change1d: pct(pctChange(closes(series), 1)), change5d: pct(pctChange(closes(series), 5)), drawdown60: pct(drawdown(closes(series))), series: series.slice(-60), stale: false }
  : old ? { ...old, stale: true } : null;
const finance = { taiex: fin(taiex, prev?.finance?.taiex), usdtwd: fin(usdtwd, prev?.finance?.usdtwd) };
setComponent('finance', taiex || usdtwd ? financeScore(closes(taiex), closes(usdtwd)) : null, {
  summary: [
    finance.taiex && `加權指數 5 日 ${finance.taiex.change5d > 0 ? '+' : ''}${finance.taiex.change5d}%、距 60 日高點 −${finance.taiex.drawdown60}%`,
    finance.usdtwd && `美元兌新台幣 5 日 ${finance.usdtwd.change5d > 0 ? '+' : ''}${finance.usdtwd.change5d}%`,
  ].filter(Boolean).join('；') || '暫無資料',
});

// -- exercise timeline (does not feed the index)
const timeline = buildTimeline({ prevItems: prevTimeline, wikiItems: wiki, days: plaDaysAll });
const backfilled = pla ? await backfillStats(timeline, { newest: plaDaysAll.at(-1)?.date, oldestCached: plaDaysAll[0]?.date }) : 0;

// -- composite index and scan cadence
const scores = Object.fromEntries(Object.entries(components).map(([k, c]) => [k, c.score]));
const index = composite(scores) ?? { value: prev?.index?.value ?? 0, weighted: null, peak: null, peakComponent: null, tier: tierFor(prev?.index?.value ?? 0).id };
const tier = TIERS.find((t) => t.id === index.tier);

const dayAgo = now.getTime() - 86400000;
const ref = history.filter((p) => Math.abs(Date.parse(p.t) - dayAgo) < 6 * 3600000).sort((a, b) => Math.abs(Date.parse(a.t) - dayAgo) - Math.abs(Date.parse(b.t) - dayAgo))[0];
index.delta24h = ref ? round1(index.value - ref.index) : null;

// When most sources are unreachable, come back within the hour instead of waiting a full interval.
const failed = sources.filter((s) => !s.ok).length;
const degraded = failed * 2 >= sources.length;
const intervalMinutes = degraded ? Math.min(tier.intervalMinutes, 60) : tier.intervalMinutes;

// Where the site can look up the workflow that produced this file, and ask it for another scan.
// Only known when running inside GitHub Actions.
const repo = /^[\w.-]+\/[\w.-]+$/.test(process.env.GITHUB_REPOSITORY ?? '') ? process.env.GITHUB_REPOSITORY : null;
const actions = repo && {
  repo,
  workflow: /\/([\w.-]+\.ya?ml)@/.exec(process.env.GITHUB_WORKFLOW_REF ?? '')?.[1] ?? 'scan.yml',
  requestTemplate: 'scan-request.yml',
  // The relay (worker/) that takes scan requests from visitors; without it the site falls back to the issue form.
  requestEndpoint: /^https:\/\/[\w.-]+(?:\/[\w./-]*)?$/.test(process.env.SCAN_REQUEST_URL ?? '') ? process.env.SCAN_REQUEST_URL : null,
  requestCooldownMinutes: REQUEST_COOLDOWN_MIN,
};

const latest = {
  schema: 1,
  generatedAt: now.toISOString(),
  nextScanAt: new Date(now.getTime() + intervalMinutes * 60000).toISOString(),
  intervalMinutes,
  degraded,
  actions,
  index,
  config: { weights: WEIGHTS, blend: BLEND, core: CORE, evac: EVAC, evacFloor: EVAC_FLOOR, tiers: TIERS, militaryRef: MILITARY_REF, marketMinDays: MARKET_MIN_DAYS, marketFullScale: MARKET_FULL_SCALE, marketRule: MARKET_RULE },
  components,
  pla: { latest: plaLatest, avg7: { aircraft: avg('aircraft'), crossing: avg('crossing'), vessels: avg('vessels'), official: avg('official') }, days: plaDays },
  markets: marketList,
  advisories,
  evacuation,
  finance,
  news: { counts: newsCounts, headlines: headlines.slice(0, 80) },
  sources,
};

history.push({ t: latest.generatedAt, index: index.value, c: scores });

await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'latest.json'), JSON.stringify(latest, null, 1));
await writeFile(path.join(outDir, 'history.json'), JSON.stringify(history.slice(-HISTORY_MAX)));
await writeFile(path.join(outDir, 'exercises.json'), JSON.stringify({
  schema: 1,
  updatedAt: latest.generatedAt,
  wiki: { ok: Boolean(wiki), url: WIKI.page, query: WIKI.search },
  surgeMinScore: SURGE_MIN_SCORE,
  items: timeline,
}, null, 1));
await writeFile(path.join(outDir, 'uptime.json'), JSON.stringify(recordUptime(prevUptime, sources, now)));
await writeFile(path.join(outDir, 'pla.json'), JSON.stringify({ updatedAt: latest.generatedAt, days: Object.fromEntries(plaDaysAll.map((d) => [d.date, d])) }));

console.log(`index ${index.value} (${tier.label}) | next scan in ${intervalMinutes} min | sources ok ${sources.length - failed}/${sources.length}`);
for (const [k, c] of Object.entries(components)) console.log(`  ${k.padEnd(10)} ${String(c.score).padStart(5)}${c.stale ? ' (stale)' : ''}  ${c.summary}`);
console.log(`  timeline   ${timeline.filter((x) => x.kind === 'named').length} named, ${timeline.filter((x) => x.kind === 'surge').length} surges${backfilled ? `, looked up MND figures for ${backfilled}` : ''}`);
console.log(`  evacuation ${leaving.length} departure signals, ${missions.map((m) => `${m.id} ${m.count} notices (${m.flagged} flagged)`).join(', ')}, ${evacuation.headlines.length} headlines`);
for (const s of sources.filter((x) => !x.ok)) console.log(`  FAILED ${s.id}: ${s.error}`);
