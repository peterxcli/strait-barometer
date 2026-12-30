// One fetcher + one pure parser per public source. Parsers are exported for tests.
import { fetchText, fetchJson, stripHtml, decodeEntities, pool, sleep } from './util.mjs';
import { annualized, headlineLevel, isCalming, MARKET_MIN_DAYS } from './score.mjs';
import MARKET_RULE from '../markets.config.mjs';
import { EVAC_URLS, DEPARTURE_LABELS, departureSignal, withDeparture, parseJpMails } from './evacuation.mjs';

export { MARKET_RULE };

export const URLS = {
  mndList: 'https://www.mnd.gov.tw/news/plaactlist',
  mndReport: (id) => `https://www.mnd.gov.tw/news/plaact/${id}`,
  polymarket: (q, page = 1) => `https://gamma-api.polymarket.com/public-search?${new URLSearchParams({ q, limit_per_type: '50', events_status: 'active', page: String(page) })}`,
  us: 'https://travel.state.gov/_res/rss/TAsTWs.xml',
  uk: 'https://www.gov.uk/api/content/foreign-travel-advice/taiwan',
  ca: 'https://data.international.gc.ca/travel-voyage/index-alpha-eng.json',
  jp: 'https://www.ezairyu.mofa.go.jp/opendata/country/0886L.xml',
  de: 'https://www.auswaertiges-amt.de/opendata/travelwarning',
  yahoo: (symbol) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=3mo&interval=1d`,
  newsZh: `https://news.google.com/rss/search?q=${encodeURIComponent('(台海 OR 共軍 OR 解放軍) 台灣 when:1d')}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`,
  newsEn: `https://news.google.com/rss/search?q=${encodeURIComponent('"Taiwan Strait" OR (PLA Taiwan) when:1d')}&hl=en-US&gl=US&ceid=US:en`,
};

// ---- Taiwan MND: daily PLA activity ---------------------------------------

/** List page -> [{ id, date: 'YYYY-MM-DD' }] (dates are ROC years on the page). */
export function parseMndList(html) {
  const out = [];
  const re = /href="\/?news\/plaact\/(\d+)"[^>]*>\s*<div class="date[^"]*">\s*(\d{2,3})\.(\d{1,2})\.(\d{1,2})\s*<\/div>/gi;
  for (const m of html.matchAll(re)) {
    const date = `${Number(m[2]) + 1911}-${m[3].padStart(2, '0')}-${m[4].padStart(2, '0')}`;
    out.push({ id: Number(m[1]), date });
  }
  return out;
}

/** Report text -> counts, or null when the page is not an activity report. */
export function parseMndReport(text) {
  const num = (re) => {
    const m = text.match(re);
    return m ? Number(m[1]) : null;
  };
  let aircraft = num(/共機\s*(\d+)\s*架次/);
  if (aircraft == null && /未偵獲共機/.test(text)) aircraft = 0;
  const vessels = num(/共艦\s*(\d+)\s*艘/);
  if (aircraft == null && vessels == null) return null;
  // Wording varies: "逾越中線…空域計14架次", "…空域90架次", "…空域2架", "其中35架次逾越…".
  const crossing = num(/逾越[^。）)\d]*(\d+)\s*架/) ?? num(/其中\s*(\d+)\s*架次?[^。）)]*?逾越/) ?? 0;
  return {
    aircraft: aircraft ?? 0,
    crossing: Math.min(crossing, aircraft ?? 0),
    vessels: vessels ?? 0,
    official: num(/公務船\s*(\d+)\s*艘/) ?? 0,
    balloons: num(/氣球\s*(\d+)\s*[枚顆個]/) ?? 0,
  };
}

/**
 * cache: { 'YYYY-MM-DD': { id, date, aircraft, ... } } from earlier runs.
 * Only reports not yet cached are downloaded, so a normal run costs one or two requests.
 */
export async function fetchPla(cache = {}, { pages = 3, maxNew = 35 } = {}) {
  const listed = [];
  for (let p = 1; p <= pages; p++) {
    const html = await fetchText(p === 1 ? URLS.mndList : `${URLS.mndList}/${p}`);
    const list = parseMndList(html);
    if (p === 1 && !list.length) throw new Error('no reports found on list page');
    listed.push(...list);
    if (list.every((e) => cache[e.date]?.id === e.id)) break;
    await sleep(300);
  }
  const todo = listed.filter((e) => cache[e.date]?.id !== e.id).slice(0, maxNew);
  const days = { ...cache };
  let failed = 0;
  await pool(todo, 3, async (e) => {
    try {
      const parsed = parseMndReport(stripHtml(await fetchText(URLS.mndReport(e.id))));
      if (!parsed) throw new Error('unrecognised report');
      if (!days[e.date] || days[e.date].id < e.id) days[e.date] = { id: e.id, date: e.date, ...parsed, url: URLS.mndReport(e.id) };
    } catch {
      failed++;
    }
  });
  if (todo.length && failed === todo.length) throw new Error('could not read any new report');
  return { days, fetched: todo.length - failed, failed };
}

// ---- Polymarket -----------------------------------------------------------

const escapeRe = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Case-insensitive, anchored at a word start; short words must match whole (see markets.config.mjs). */
const wordRe = (w) => new RegExp(`\\b${escapeRe(w.trim()).replace(/\s+/g, '\\s+')}${w.trim().length < 5 ? '\\b' : ''}`, 'i');
const firstMatch = (text, words) => words.find((w) => wordRe(w).test(text)) ?? null;

/**
 * Decides whether a market title belongs on the barometer.
 * -> { role: 'score' | 'watch', word } or null when the title does not qualify.
 */
export function matchMarket(title, rule = MARKET_RULE) {
  if (!rule.mustInclude.every((group) => firstMatch(title, group))) return null;
  const score = firstMatch(title, rule.scoreWords);
  if (score) return { role: 'score', word: score };
  const watch = firstMatch(title, rule.watchWords);
  return watch ? { role: 'watch', word: watch } : null;
}

function marketKind(text, role) {
  if (role === 'watch') return '相關市場';
  if (/blockade|quarantine/i.test(text)) return '封鎖台灣';
  if (/invade|invasion/i.test(text)) return '入侵台灣';
  if (/clash/i.test(text)) return '兩岸軍事衝突';
  return '台海衝突';
}

export function parsePolymarket(json, now = new Date(), rule = MARKET_RULE) {
  const out = [];
  const seen = new Set();
  for (const ev of json?.events ?? []) {
    if (ev.closed || ev.active === false) continue;
    for (const m of ev.markets ?? []) {
      if (m.closed || m.active === false || m.archived) continue;
      const key = m.conditionId ?? m.id ?? m.slug ?? `${ev.slug}|${m.question}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const question = String(m.question || ev.title || '').replace(/\?+$/, '?');
      const title = `${question} ${ev.title ?? ''}`;
      const match = matchMarket(title, rule);
      if (!match) continue;
      let outcomes, prices;
      try {
        outcomes = JSON.parse(m.outcomes ?? '[]');
        prices = JSON.parse(m.outcomePrices ?? '[]').map(Number);
      } catch {
        continue;
      }
      const yi = outcomes.findIndex((o) => /^yes$/i.test(o));
      const yes = prices[yi];
      const end = Date.parse(m.endDate ?? ev.endDate ?? '');
      if (yi < 0 || !Number.isFinite(yes) || !Number.isFinite(end)) continue;
      const daysLeft = (end - now.getTime()) / 86400000;
      if (daysLeft <= 0) continue;
      out.push({
        question: question.slice(0, 160),
        kind: marketKind(title, match.role),
        role: match.role,
        word: match.word,
        url: `https://polymarket.com/event/${encodeURIComponent(ev.slug ?? '')}`,
        yes,
        change1d: Number.isFinite(m.oneDayPriceChange) ? m.oneDayPriceChange : null,
        change1w: Number.isFinite(m.oneWeekPriceChange) ? m.oneWeekPriceChange : null,
        volume: Number(m.volume) || 0,
        endDate: new Date(end).toISOString(),
        daysLeft: Math.round(daysLeft),
        p12: annualized(yes, daysLeft),
        scored: match.role === 'score' && daysLeft >= MARKET_MIN_DAYS,
      });
    }
  }
  // No conflict market far enough out to annualise: fall back to scoring their raw prices.
  const conflict = out.filter((m) => m.role === 'score');
  if (conflict.length && !conflict.some((m) => m.scored)) for (const m of conflict) Object.assign(m, { scored: true, p12: m.yes });
  return out
    .sort((a, b) => (a.role === b.role ? b.volume - a.volume : a.role === 'score' ? -1 : 1))
    .slice(0, rule.maxListed ?? 12);
}

/** Runs every configured search (all result pages) and merges the events before matching. */
export async function fetchMarkets(now, rule = MARKET_RULE) {
  const events = [];
  let ok = 0;
  let lastErr;
  for (const q of rule.searches) {
    try {
      for (let page = 1; page <= 4; page++) {
        const json = await fetchJson(URLS.polymarket(q, page));
        events.push(...(json?.events ?? []));
        if (!json?.pagination?.hasMore) break;
      }
      ok++;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!ok) throw lastErr ?? new Error('no Polymarket search configured');
  return parsePolymarket({ events }, now, rule);
}

// ---- travel advisories ----------------------------------------------------

const tag = (xml, name) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? null;
const isoDate = (v) => {
  const t = typeof v === 'number' ? v * 1000 : Date.parse(v ?? '');
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

const US_LABELS = ['', '一般注意', '提高警覺', '重新考慮前往', '切勿前往'];
export function parseUs(xml) {
  const item = xml.split('<item>').slice(1).find((it) => /<category domain="Country-Tag">\s*TW\s*<\/category>/.test(it));
  const level = Number(item?.match(/Level\s*([1-4])/)?.[1]);
  if (!level) throw new Error('Taiwan entry not found');
  return withDeparture({
    id: 'us', country: '美國', agency: '國務院', level, maxLevel: 4, severity: ((level - 1) / 3) * 100,
    label: `第 ${level} 級：${US_LABELS[level]}`, updated: isoDate(tag(item, 'pubDate')),
    url: 'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories.html',
  }, departureSignal(tag(item, 'description'), 'en'));
}

const UK_STATUS = {
  avoid_all_but_essential_travel_to_parts: [1, 50, '部分地區避免非必要旅行'],
  avoid_all_travel_to_parts: [2, 60, '部分地區避免所有旅行'],
  avoid_all_but_essential_travel_to_whole_country: [3, 80, '全境避免非必要旅行'],
  avoid_all_travel_to_whole_country: [4, 100, '全境避免所有旅行'],
};
export function parseUk(json) {
  const statuses = json?.details?.alert_status;
  if (!Array.isArray(statuses)) throw new Error('alert_status missing');
  const worst = statuses.map((s) => UK_STATUS[s]).filter(Boolean).sort((a, b) => b[1] - a[1])[0] ?? [0, 0, '無旅遊警告'];
  // The first part is the page's own summary of warnings; later parts mention leaving in other senses (visas, tax).
  const text = `${json.details.change_description ?? ''} ${json.details.parts?.[0]?.body ?? ''}`;
  return withDeparture({
    id: 'uk', country: '英國', agency: '外交部 FCDO', level: worst[0], maxLevel: 4, severity: worst[1], label: worst[2],
    updated: isoDate(json.public_updated_at), url: 'https://www.gov.uk/foreign-travel-advice/taiwan',
  }, departureSignal(text, 'en'));
}

const CA_LABELS = ['採取一般安全防範', '高度謹慎', '避免非必要旅行', '避免所有旅行'];
/** `detail` is Canada's page for Taiwan alone; without it the level is known but the wording is not. */
export function parseCa(json, detail = null) {
  const tw = json?.data?.TW;
  const state = Number(tw?.['advisory-state']);
  if (!tw || !Number.isInteger(state) || state < 0 || state > 3) throw new Error('Taiwan entry not found');
  const eng = detail?.data?.eng;
  return withDeparture({
    id: 'ca', country: '加拿大', agency: '全球事務部', level: state + 1, maxLevel: 4, severity: (state / 3) * 100,
    label: CA_LABELS[state], updated: isoDate(tw['date-published']?.timestamp),
    url: 'https://travel.gc.ca/destinations/taiwan',
  }, eng ? departureSignal(`${eng['advisory-text'] ?? ''} ${eng.advisories ?? ''}`, 'en') : null);
}

const JP_LABELS = ['未發布危險情報', '請充分注意', '避免非必要前往', '建議停止前往', '請撤離、停止前往'];
export function parseJp(xml) {
  const flags = [1, 2, 3, 4].map((n) => tag(xml, `riskLevel${n}`));
  if (flags.some((f) => f == null)) throw new Error('risk levels missing');
  const level = flags.reduce((max, f, i) => (f === '1' ? i + 1 : max), 0);
  const modified = xml.match(/lastModified="([^"]+)"/)?.[1]?.replace(/\//g, '-').replace(' ', 'T');
  // Level 4 is itself an evacuation advisory (退避勧告); below that the wording decides.
  const said = departureSignal(`${tag(xml, 'riskTitle') ?? ''} ${tag(xml, 'riskLead') ?? ''}`, 'ja');
  const signal = level === 4 ? { ...said, level: 2, label: DEPARTURE_LABELS[2], evidence: said.evidence ?? 'レベル4：退避勧告' } : level < 3 && said.level === 2 ? { ...said, level: 1, label: DEPARTURE_LABELS[1] } : said;
  return withDeparture({
    id: 'jp', country: '日本', agency: '外務省', level, maxLevel: 4, severity: (level / 4) * 100, label: JP_LABELS[level],
    updated: isoDate(modified ? `${modified}+09:00` : null), url: 'https://www.anzen.mofa.go.jp/info/pcinfectionspothazardinfo_008.html',
  }, signal);
}

/** `detail` is the full advice for Taiwan, fetched by the id that keys Taiwan's entry in the list. */
export const deTaiwanId = (json) => Object.entries(json?.response ?? {}).find(([, v]) => v && typeof v === 'object' && v.countryCode === 'TW')?.[0] ?? null;
export function parseDe(json, detail = null) {
  const tw = Object.values(json?.response ?? {}).find((v) => v && typeof v === 'object' && v.countryCode === 'TW');
  if (!tw) throw new Error('Taiwan entry not found');
  const content = Object.values(detail?.response ?? {}).find((v) => v && typeof v === 'object' && v.countryCode === 'TW')?.content;
  const [level, severity, label] = tw.warning ? [3, 100, '旅遊警告'] : tw.situationWarning ? [3, 80, '情勢警告']
    : tw.partialWarning ? [2, 60, '部分地區旅遊警告'] : tw.situationPartWarning ? [1, 50, '部分地區情勢警告'] : [0, 0, '無旅遊警告'];
  return withDeparture({
    id: 'de', country: '德國', agency: '外交部', level, maxLevel: 3, severity, label, updated: isoDate(tw.lastModified),
    url: 'https://www.auswaertiges-amt.de/de/service/laender/taiwan-node/taiwansicherheit-200896',
  }, content ? departureSignal(content, 'de') : null);
}

export const ADVISORY_SOURCES = [
  { id: 'us', name: '美國國務院旅遊警示', url: URLS.us, run: async () => parseUs(await fetchText(URLS.us)) },
  { id: 'uk', name: '英國 FCDO 旅遊建議', url: URLS.uk, run: async () => parseUk(await fetchJson(URLS.uk)) },
  { id: 'ca', name: '加拿大旅遊建議', url: URLS.ca, run: async () => parseCa(await fetchJson(URLS.ca), await fetchJson(EVAC_URLS.caDetail).catch(() => null)) },
  {
    // The same file carries the consular mails of Japan's offices in Taiwan; they ride along as `notices`.
    id: 'jp', name: '日本外務省海外安全情報', url: URLS.jp,
    run: async (now) => {
      const xml = await fetchText(URLS.jp, { timeout: 40000 });
      return { ...parseJp(xml), notices: parseJpMails(xml, now) };
    },
  },
  {
    id: 'de', name: '德國外交部旅遊警告', url: URLS.de,
    run: async () => {
      const list = await fetchJson(URLS.de);
      const id = deTaiwanId(list);
      return parseDe(list, id ? await fetchJson(EVAC_URLS.deDetail(id)).catch(() => null) : null);
    },
  },
];

// ---- finance --------------------------------------------------------------

/** Yahoo chart JSON -> [{ d: 'YYYY-MM-DD', c: close }] oldest first. */
export function parseYahooChart(json) {
  const r = json?.chart?.result?.[0];
  const ts = r?.timestamp;
  const closes = r?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(ts) || !Array.isArray(closes)) throw new Error('unexpected chart payload');
  const out = [];
  ts.forEach((t, i) => {
    if (Number.isFinite(closes[i])) out.push({ d: new Date(t * 1000).toISOString().slice(0, 10), c: Math.round(closes[i] * 1000) / 1000 });
  });
  if (out.length < 6) throw new Error('not enough price history');
  return out;
}

export const fetchSeries = async (symbol) => parseYahooChart(await fetchJson(URLS.yahoo(symbol)));

// ---- news -----------------------------------------------------------------

export function parseNewsRss(xml, lang, now = new Date(), maxAgeHours = 36) {
  const out = [];
  for (const it of xml.split('<item>').slice(1)) {
    const source = decodeEntities(tag(it, 'source') ?? '').trim();
    let title = decodeEntities(tag(it, 'title') ?? '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -source.length - 3).trim();
    const link = decodeEntities(tag(it, 'link') ?? '').trim();
    const t = Date.parse(tag(it, 'pubDate') ?? '');
    if (!title || !/^https?:\/\//.test(link) || !Number.isFinite(t)) continue;
    const ageH = (now.getTime() - t) / 3600000;
    if (ageH < -1 || ageH > maxAgeHours) continue;
    out.push({ title: title.slice(0, 140), source: source.slice(0, 40), url: link, publishedAt: new Date(t).toISOString(), lang, level: headlineLevel(title), calming: isCalming(title) });
  }
  // Wire copy is syndicated widely: keep one headline per identical title.
  const seen = new Set();
  return out.filter((h) => {
    const key = h.title.replace(/[\s\p{P}]/gu, '').toLowerCase();
    return seen.has(key) ? false : seen.add(key);
  });
}

export const fetchNews = async (lang, now) => parseNewsRss(await fetchText(lang === 'zh' ? URLS.newsZh : URLS.newsEn), lang, now);
