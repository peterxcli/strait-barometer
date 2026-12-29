// Automated exercise timeline.
//   named exercises : zh.wikipedia articles in both "PRC military exercises" and "Taiwan Strait crises"
//   dates           : Wikidata start/end, else the dates written in the article lead, else the title's month
//   activity figures: Taiwan MND daily reports (cached days, plus a one-off lookup for older exercises)
//   unnamed surges  : runs of MND report days that score at or above SURGE_MIN_SCORE
import { fetchJson, fetchText, stripHtml, pool, sleep } from './util.mjs';
import { militaryDayScore } from './score.mjs';
import { URLS, parseMndList, parseMndReport } from './sources.mjs';

const SEARCH = 'incategory:中华人民共和国军事演习 incategory:臺灣海峽危機';

export const WIKI = {
  api: 'https://zh.wikipedia.org/w/api.php',
  wikidata: 'https://www.wikidata.org/w/api.php',
  search: SEARCH,
  page: `https://zh.wikipedia.org/w/index.php?search=${encodeURIComponent(SEARCH)}&ns0=1`,
};

export const SURGE_MIN_SCORE = 50;
const MND_LIST_FROM = '2020-09-17'; // oldest report on the MND list
const DAY = 86400000;

export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / DAY);
const iso = (y, m, d) => {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

// ---- Wikipedia / Wikidata -------------------------------------------------

export function parseWikiPages(pages) {
  return (pages ?? [])
    .filter((p) => p && !p.missing && p.title && p.fullurl)
    .map((p) => ({ qid: p.pageprops?.wikibase_item ?? null, pageid: p.pageid, title: p.title, url: p.fullurl, extract: String(p.extract ?? '') }));
}

/** wbgetentities response -> { Q123: { start, end } } using day-precision claims only. */
export function parseWikidata(json) {
  const out = {};
  for (const [id, entity] of Object.entries(json?.entities ?? {})) {
    const day = (prop) => {
      for (const claim of entity.claims?.[prop] ?? []) {
        const v = claim.mainsnak?.datavalue?.value;
        if (v?.precision >= 11 && /^\+\d{4}-\d{2}-\d{2}T/.test(v.time ?? '')) return v.time.slice(1, 11);
      }
      return null;
    };
    const start = day('P580');
    const point = day('P585');
    const end = day('P582');
    out[id] = { start: start ?? point, end: end ?? (start ? null : point) };
  }
  return out;
}

const RANGE_SEP = '(?:至|到|—|–|－|-|~|～)';
const DATE_RE = new RegExp(`(?:(\\d{4})年)?(\\d{1,2})月(\\d{1,2})(日)?(?:\\s*${RANGE_SEP}\\s*(?:(\\d{1,2})月)?(\\d{1,2})日)?`, 'g');

/**
 * Dates from a title like "2024年10月環台軍事演練" plus the article lead.
 * Only dates in the title's year (and month, when it has one) count; a written range beats a single day.
 */
export function datesFromText(title, text) {
  const t = String(title).match(/^(\d{4})年(?:(\d{1,2})月)?/);
  const titleYear = t ? Number(t[1]) : null;
  const titleMonth = t?.[2] ? Number(t[2]) : null;
  let range = null;
  let single = null;
  for (const m of String(text).matchAll(DATE_RE)) {
    const hasRange = m[6] != null;
    if (!m[4] && !hasRange) continue;
    const year = m[1] ? Number(m[1]) : titleYear;
    const month = Number(m[2]);
    if (!year || (titleYear && year !== titleYear) || (titleMonth && month !== titleMonth)) continue;
    const start = iso(year, month, Number(m[3]));
    if (!start) continue;
    if (hasRange) {
      const endMonth = m[5] ? Number(m[5]) : month;
      const end = iso(endMonth < month ? year + 1 : year, endMonth, Number(m[6]));
      if (end && end >= start && !range) range = { start, end, precision: 'day' };
    } else if (!single) single = { start, end: start, precision: 'day' };
  }
  if (range || single) return range ?? single;
  if (titleYear && titleMonth) return { start: `${titleYear}-${String(titleMonth).padStart(2, '0')}`, end: null, precision: 'month' };
  if (titleYear) return { start: String(titleYear), end: null, precision: 'year' };
  return { start: null, end: null, precision: null };
}

export function codename(text) {
  const m = String(text).match(/代[號号](?:為|为|是)?\s*[「『“"]\s*([^」』”"]{2,30}?)\s*[」』”"]/);
  return m ? m[1] : null;
}

/** First sentence or two of the lead, capped. */
export function summarize(text, max = 150) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  let out = '';
  for (const sentence of flat.match(/[^。]+。?/g) ?? []) {
    if (out && out.length + sentence.length > max) break;
    out += sentence;
    if (out.length >= 50) break;
  }
  out = out.trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

export function toExercise(page, wd) {
  const fromText = datesFromText(page.title, page.extract);
  let { start, end, precision } = fromText;
  if (wd?.start) {
    start = wd.start;
    end = wd.end && wd.end >= wd.start ? wd.end : fromText.precision === 'day' && fromText.start === wd.start ? fromText.end : null;
    precision = 'day';
  }
  if (!start) return null;
  return {
    id: page.qid ?? `wiki-${page.pageid}`,
    kind: 'named',
    title: page.title,
    codename: codename(page.extract),
    start,
    end,
    precision,
    summary: summarize(page.extract),
    url: page.url,
  };
}

async function wikiQuery(params) {
  const pages = new Map();
  let cont = {};
  for (let i = 0; i < 6; i++) {
    const json = await fetchJson(`${WIKI.api}?${new URLSearchParams({ ...params, ...cont })}`);
    for (const p of json?.query?.pages ?? []) pages.set(p.pageid, { ...pages.get(p.pageid), ...p });
    if (!json?.continue) break;
    cont = json.continue;
  }
  return [...pages.values()];
}

export async function fetchWikiExercises() {
  const pages = parseWikiPages(await wikiQuery({
    action: 'query', format: 'json', formatversion: '2', variant: 'zh-tw',
    generator: 'search', gsrsearch: WIKI.search, gsrnamespace: '0', gsrlimit: '50',
    prop: 'extracts|pageprops|info', exintro: '1', explaintext: '1', exlimit: 'max', ppprop: 'wikibase_item', inprop: 'url',
  }));
  if (!pages.length) throw new Error('no exercise articles found');
  const ids = pages.map((p) => p.qid).filter(Boolean);
  let wd = {};
  if (ids.length) {
    // Wikidata only sharpens dates; the timeline still works from the article text without it.
    try {
      wd = parseWikidata(await fetchJson(`${WIKI.wikidata}?${new URLSearchParams({ action: 'wbgetentities', ids: ids.join('|'), props: 'claims', format: 'json' })}`));
    } catch {
      wd = {};
    }
  }
  const items = pages.map((p) => toExercise(p, wd[p.qid])).filter(Boolean);
  if (!items.length) throw new Error('no datable exercise articles');
  return items;
}

// ---- MND activity figures -------------------------------------------------

/** Peak figures over report dates from..to (inclusive), or null when no report falls in the window. */
export function windowStats(days, from, to) {
  const rows = days.filter((d) => d.date >= from && d.date <= to).sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) return null;
  const peak = rows.reduce((a, b) => (b.aircraft > a.aircraft ? b : a));
  return {
    from: rows[0].date,
    to: rows.at(-1).date,
    reports: rows.length,
    peakAircraft: peak.aircraft,
    peakCrossing: Math.max(...rows.map((d) => d.crossing)),
    peakShips: Math.max(...rows.map((d) => d.vessels + d.official)),
    peakDate: peak.date,
    url: peak.url ?? null,
  };
}

/** A report dated D covers D-1 06:00 to D 06:00, so an exercise on start..end shows up in reports start+1..end+1. */
export const reportWindow = (x) => [addDays(x.start, 1), addDays(x.end ?? x.start, 1)];

/** Runs of high-scoring report days (one quiet day allowed inside a run). days: ascending by date. */
export function detectSurges(days, min = SURGE_MIN_SCORE) {
  const groups = [];
  for (const d of days.filter((x) => militaryDayScore(x) >= min)) {
    const g = groups.at(-1);
    if (g && dayDiff(d.date, g.at(-1).date) <= 2) g.push(d);
    else groups.push([d]);
  }
  return groups.map((g) => ({
    id: `surge-${g[0].date}`,
    kind: 'surge',
    start: addDays(g[0].date, -1),
    end: addDays(g.at(-1).date, -1),
    precision: 'day',
    mnd: windowStats(g, g[0].date, g.at(-1).date),
  }));
}

const overlaps = (a, b, slack = 0) => a.start <= addDays(b.end ?? b.start, slack) && (a.end ?? a.start) >= addDays(b.start, -slack);

function mergeStats(a, b) {
  if (!a || !b) return a ?? b ?? null;
  const top = b.peakAircraft > a.peakAircraft ? b : a;
  return {
    from: a.from < b.from ? a.from : b.from,
    to: a.to > b.to ? a.to : b.to,
    reports: Math.max(a.reports, b.reports),
    peakAircraft: top.peakAircraft,
    peakCrossing: Math.max(a.peakCrossing, b.peakCrossing),
    peakShips: Math.max(a.peakShips, b.peakShips),
    peakDate: top.peakDate,
    url: top.url,
  };
}

/**
 * prevItems: last published timeline. wikiItems: fresh named exercises, or null when Wikipedia was unreachable
 * (the previous named entries are kept). days: cached MND days, ascending.
 */
export function buildTimeline({ prevItems = [], wikiItems = null, days = [] }) {
  const prevById = new Map(prevItems.map((x) => [x.id, x]));
  const named = (wikiItems ?? prevItems.filter((x) => x.kind === 'named')).map((x) => {
    const old = prevById.get(x.id);
    const fresh = x.precision === 'day' ? windowStats(days, ...reportWindow(x)) : null;
    const sameDates = old && old.start === x.start && old.end === x.end;
    const kept = sameDates ? old.mnd ?? null : null;
    return { ...x, mnd: fresh && (!kept || fresh.reports >= kept.reports) ? fresh : kept, mndChecked: sameDates ? Boolean(old.mndChecked) : false };
  });

  // Surges found earlier stay on the timeline after their days leave the cache.
  const surges = prevItems.filter((x) => x.kind === 'surge').map((x) => ({ ...x }));
  for (const s of detectSurges(days)) {
    const old = surges.find((p) => overlaps(p, s));
    if (!old) surges.push(s);
    else {
      if (s.start < old.start) old.start = s.start;
      if (s.end > old.end) old.end = s.end;
      old.mnd = mergeStats(old.mnd, s.mnd);
    }
  }
  const namedDays = named.filter((x) => x.precision === 'day');
  const unnamed = surges.filter((s) => !namedDays.some((x) => overlaps(s, x, 2)));
  return [...named, ...unnamed].sort((a, b) => b.start.localeCompare(a.start) || a.id.localeCompare(b.id));
}

// ---- one-off MND lookup for exercises older than the cache ------------------

/** Finds the MND reports dated from..to by jumping through the paginated list (9 reports a page, newest first). */
export async function fetchPlaWindow(from, to, newest, counter = { n: 0 }) {
  const listPage = async (p) => {
    counter.n++;
    return parseMndList(await fetchText(p === 1 ? URLS.mndList : `${URLS.mndList}/${p}`));
  };
  let p = Math.max(1, Math.floor(dayDiff(newest, to) / 9) + 1);
  const seen = new Set();
  let items = [];
  let cur = p;
  for (let hop = 0; hop < 8 && !seen.has(p); hop++) {
    seen.add(p);
    cur = p;
    items = await listPage(p);
    if (!items.length) return [];
    if (to > items[0].date && p > 1) p = Math.max(1, p - Math.max(1, Math.round(dayDiff(to, items[0].date) / 9)));
    else if (to < items.at(-1).date) p += Math.max(1, Math.round(dayDiff(items.at(-1).date, to) / 9));
    else break;
    await sleep(200);
  }
  const found = new Map();
  const take = (list) => {
    for (const it of list) if (it.date >= from && it.date <= to && !(found.get(it.date)?.id > it.id)) found.set(it.date, it);
  };
  take(items);
  for (let extra = 0; extra < 3 && items.length && items.at(-1).date >= from; extra++) {
    await sleep(200);
    items = await listPage(++cur);
    take(items);
  }
  const rows = await pool([...found.values()], 2, async (it) => {
    counter.n++;
    try {
      const parsed = parseMndReport(stripHtml(await fetchText(URLS.mndReport(it.id))));
      return parsed ? { id: it.id, date: it.date, ...parsed, url: URLS.mndReport(it.id) } : null;
    } catch {
      return null;
    }
  });
  return rows.filter(Boolean);
}

/**
 * Fills in MND figures for named exercises that happened before the cached days.
 * Each exercise is looked up once (mndChecked); older reports without a text body simply yield no figures.
 */
export async function backfillStats(items, { newest, oldestCached, budget = 70, lookup = fetchPlaWindow } = {}) {
  if (!newest || !oldestCached) return 0;
  const counter = { n: 0 };
  let done = 0;
  for (const x of items) {
    if (counter.n >= budget) break;
    if (x.kind !== 'named' || x.precision !== 'day' || x.mndChecked) continue;
    const [from, to] = reportWindow(x);
    if (to >= oldestCached) continue; // the regular cache covers it
    if (from >= MND_LIST_FROM) {
      try {
        const rows = await lookup(from, to, newest, counter);
        x.mnd = windowStats(rows, from, to) ?? x.mnd ?? null;
      } catch {
        continue; // try again on the next scan
      }
    }
    x.mndChecked = true;
    done++;
  }
  return done;
}
