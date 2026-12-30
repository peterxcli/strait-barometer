// Evacuation and mission signals: what governments tell their own citizens in Taiwan to do,
// what their offices in Taipei publish, and headlines about evacuating people from Taiwan.
// Taiwan hosts few formal embassies; most countries are represented by offices such as AIT
// or the Japan-Taiwan Exchange Association, which do an embassy's consular work.
import { fetchTextBigHeaders, decodeEntities, sleep } from './util.mjs';

export const EVAC_URLS = {
  ait: 'https://www.ait.org.tw/category/alert/feed/',
  caDetail: 'https://data.international.gc.ca/travel-voyage/cta-cap-TW.json',
  deDetail: (id) => `https://www.auswaertiges-amt.de/opendata/travelwarning/${id}`,
  newsZh: `https://news.google.com/rss/search?q=${encodeURIComponent('(intitle:撤僑 OR intitle:撤離 OR intitle:撤館) (intitle:台灣 OR intitle:台海 OR intitle:在台) when:14d')}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`,
  newsEn: `https://news.google.com/rss/search?q=${encodeURIComponent('intitle:Taiwan (intitle:evacuate OR intitle:evacuation OR intitle:evacuating OR intitle:evacuations) when:14d')}&hl=en-US&gl=US&ceid=US:en`,
};

export const NOTICE_KEEP_DAYS = 90;
export const EVAC_NEWS_DAYS = 14;

/** HTML or XML fragment -> plain text. */
export const plain = (s) => decodeEntities(String(s ?? '').replace(/<!\[CDATA\[|\]\]>/g, '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// ---- departure wording in official advice ----------------------------------

// Level 2: citizens are told to leave, or staff are ordered out.
// Level 1: leaving is suggested, or staff may leave voluntarily.
// "Evacuation" on its own is not a signal: advice pages mention medical evacuation all the time.
// Nor is readiness advice such as "keep your departure plans under review".
const DEPARTURE = {
  en: {
    2: [
      /\bordered (?:the )?departure\b/i,
      // "be prepared to depart immediately" is readiness advice, not an instruction to go.
      /(?<!prepared to |ready to |able to |ability to )\b(?:leave|depart)(?: taiwan| the country)? (?:immediately|now|as soon as possible)\b/i,
      /\bshould (?:leave|depart)(?:[.!]| (?:taiwan|the country|now|immediately|while|by commercial|as soon))/i,
      /\badvis\w+ (?:all )?[\w ]{0,30}nationals to leave\b/i,
    ],
    1: [
      /\bauthori[sz]ed (?:the )?(?:voluntary )?departure\b/i,
      /\bvoluntary departure\b/i,
      /\b(?:consider|think about) (?:leaving|departing)\b/i,
    ],
    closed: [
      /\bsuspended (?:its |all |embassy |consular )?operations\b/i,
      /\boperations (?:are|were|have been|remain) suspended\b/i,
      /\b(?:embassy|consulate|office|institute) (?:in [\w ]{1,20} )?(?:is|has been|remains) (?:temporarily )?closed\b/i,
      /\btemporarily withdrawn\b/i,
    ],
  },
  ja: {
    2: [/退避(?:を勧告|勧告|してください)/, /国外(?:へ|に)(?:の)?退避/, /直ちに(?:出国|退避)/, /出国してください/],
    1: [/(?:退避|出国)(?:を|の)(?:ご)?検討/, /早期(?:の)?(?:出国|退避)/, /商用便.{0,20}(?:出国|退避)/],
    closed: [/(?:業務|窓口).{0,10}(?:を)?(?:一時)?(?:停止|休止)/, /一時閉鎖/],
  },
  de: {
    2: [/Ausreiseaufforderung/i, /zur Ausreise aufgefordert/i, /aufgefordert,? [^.]{0,80}(?:auszureisen|zu verlassen)/i, /verlassen Sie (?:das Land|Taiwan)/i],
    1: [/wird (?:dringend )?(?:empfohlen|geraten)\s*,?[^.]{0,160}(?:zu verlassen|auszureisen)/i, /Ausreise (?:wird )?(?:dringend )?(?:empfohlen|geraten)/i, /(?:prüfen|erwägen) Sie [^.]{0,60}Ausreise/i, /Ausreise [^.]{0,40}(?:zu erwägen|zu prüfen|in Betracht)/i],
    closed: [/Botschaft [^.]{0,60}(?:geschlossen|evakuiert)/i, /(?:Dienstbetrieb|Betrieb) [^.]{0,40}eingestellt/i],
  },
};

export const DEPARTURE_LABELS = ['無離境指示', '建議考慮離境', '要求離境'];
export const DEPARTURE_SEVERITY = [0, 80, 100];

/** Reads official advice text and reports the strongest departure wording found. */
export function departureSignal(text, lang = 'en') {
  const rules = DEPARTURE[lang] ?? DEPARTURE.en;
  const body = plain(text);
  const find = (list) => {
    for (const re of list) {
      const m = re.exec(body);
      if (m) return body.slice(Math.max(0, m.index - 30), m.index + m[0].length + 50).trim();
    }
    return null;
  };
  const hit2 = find(rules[2]);
  const hit1 = hit2 ? null : find(rules[1]);
  const level = hit2 ? 2 : hit1 ? 1 : 0;
  return { level, label: DEPARTURE_LABELS[level], evidence: (hit2 ?? hit1)?.slice(0, 160) ?? null, missionClosed: Boolean(find(rules.closed)) };
}

/** Adds the departure reading to an advisory row; telling people to leave outranks the numeric level. */
export function withDeparture(advisory, signal) {
  if (!signal) return { ...advisory, departure: null };
  return { ...advisory, departure: signal, severity: Math.max(advisory.severity, DEPARTURE_SEVERITY[signal.level]) };
}

// ---- notices from offices in Taiwan ----------------------------------------

const NOTICE_RULES = [
  ['weather', /weather|typhoon|earthquake|flood|heavy rain|tsunami|natural disaster|台風|地震|大雨|豪雨|津波|噴火/i],
  ['evacuation', /ordered departure|authori[sz]ed departure|evacuat|depart(?:ure)? (?:from )?taiwan|leave taiwan|charter(?:ed)? flight|assisted departure|退避|出国(?:を|の)|チャーター|臨時便|国外へ/i],
  // Taiwan's yearly civil-defence drill and street protests are routine, whatever the alert is called.
  ['general', /urban resilience|wan[- ]?an|civil[- ]defen[cs]e|\(?air[- ]defen[cs]e\)? (?:drill|exercise)|demonstration|protest|萬安|防空(?:避難)?(?:演習|訓練)|デモ|抗議/i],
  ['security', /security alert|emergency message|military|missile|air[- ]raid|blockade|shelter[- ]in[- ]place|armed conflict|hostilit|invasion|軍事|ミサイル|有事|武力|攻撃|空襲|封鎖|緊急事態|侵攻/i],
  ['closure', /\bclosed\b|closure|suspend|閉所|休館|業務(?:を)?(?:停止|休止)/i],
];
// Evacuation and security notices feed the index, so only a title can earn those tags.
const TITLE_ONLY = new Set(['evacuation', 'security']);
export const NOTICE_TAGS = { evacuation: '撤離', security: '安全', closure: '休館', weather: '天災', general: '一般' };

/** A notice is tagged by its title; the lead can only add an unscored tag when the title says nothing. */
export function classifyNotice(title, lead = '') {
  for (const [tag, re] of NOTICE_RULES) if (re.test(title)) return tag;
  for (const [tag, re] of NOTICE_RULES) if (!TITLE_ONLY.has(tag) && re.test(lead)) return tag;
  return 'general';
}

const xmlTag = (xml, name) => xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1] ?? null;

/** AIT "Alerts" RSS -> notices. */
export function parseAitFeed(xml, now = new Date()) {
  const out = [];
  for (const it of xml.split('<item>').slice(1)) {
    const title = plain(xmlTag(it, 'title'));
    const url = plain(xmlTag(it, 'link'));
    const t = Date.parse(xmlTag(it, 'pubDate') ?? '');
    if (!title || !/^https:\/\/www\.ait\.org\.tw\//.test(url) || !Number.isFinite(t)) continue;
    if (now.getTime() - t > NOTICE_KEEP_DAYS * 86400000) continue;
    const lead = plain(xmlTag(it, 'content:encoded')).slice(0, 400);
    out.push({ mission: 'us', title: title.slice(0, 160), url, publishedAt: new Date(t).toISOString(), tag: classifyNotice(title, lead) });
  }
  if (!xml.includes('<rss')) throw new Error('not an RSS feed');
  return out;
}

/** Consular mails sent by the Japan-Taiwan Exchange Association, from MOFA's open-data file for Taiwan. */
export function parseJpMails(xml, now = new Date()) {
  const seen = new Set();
  const out = [];
  for (const chunk of xml.split(/<mail[\s>]/).slice(1)) {
    const m = chunk.split('</mail>')[0];
    // Only mails from an office in Taiwan carry an office code; the rest are worldwide circulars.
    if (!xmlTag(m, 'koukanCd')) continue;
    const title = plain(xmlTag(m, 'title'));
    const url = plain(xmlTag(m, 'infoUrl'));
    const when = xmlTag(m, 'leaveDate')?.trim().replace(/\//g, '-').replace(' ', 'T');
    const t = Date.parse(when ? `${when}+09:00` : '');
    if (!title || !/^https:\/\/www\.anzen\.mofa\.go\.jp\//.test(url) || !Number.isFinite(t)) continue;
    if (now.getTime() - t > NOTICE_KEEP_DAYS * 86400000) continue;
    // The Taipei and Kaohsiung offices often send the same text minutes apart, sometimes under different titles.
    const lead = plain(xmlTag(m, 'lead')).slice(0, 400);
    const day = new Date(t).toISOString().slice(0, 10);
    const keys = [`${day}|${title}`, lead && `${day}|${lead.slice(0, 40)}`].filter(Boolean);
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    const urgent = /緊急/.test(plain(xmlTag(m, 'infoName')) + plain(xmlTag(m, 'infoNameLong')));
    const tag = classifyNotice(title, lead);
    out.push({ mission: 'jp', title: title.slice(0, 160), url, publishedAt: new Date(t).toISOString(), tag: urgent && tag === 'general' ? 'security' : tag, lead });
  }
  return out;
}

export const MISSIONS = [
  { id: 'us', country: '美國', name: '美國在台協會（AIT）', url: 'https://www.ait.org.tw/category/alert/' },
  { id: 'jp', country: '日本', name: '日本台灣交流協會', url: 'https://www.anzen.mofa.go.jp/od/ryojiMail.html?countryCd=0886' },
];

// AIT's server sends about 17 KB of response headers, more than fetch accepts.
export async function fetchAitNotices(now) {
  const get = () => fetchTextBigHeaders(EVAC_URLS.ait);
  return parseAitFeed(await get().catch(async () => (await sleep(1500), get())), now);
}

/** Newest first, with the notices that matter (evacuation, then security) never pushed off the end. */
export function pickNotices(notices, max = 6) {
  const rank = { evacuation: 2, security: 1 };
  const byDate = [...notices].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const flagged = byDate.filter((n) => rank[n.tag]).sort((a, b) => rank[b.tag] - rank[a.tag]).slice(0, max);
  const rest = byDate.filter((n) => !flagged.includes(n)).slice(0, max - flagged.length);
  return [...flagged, ...rest].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).map(({ lead, ...n }) => n);
}

// ---- headlines about evacuating people from Taiwan --------------------------

const EVAC_PLACE = /台灣|臺灣|台海|臺海|[在自駐離]台|[在自駐離]臺|taiwan/i;
const EVAC_ACTION = /撤僑|撤離|撤館|evacuat/i;
const EVAC_WHO = /僑|國民|公民|居民|日人|日僑|美國人|外國人|外籍|移工|使館|館處|代表處|辦事處|人員|眷屬|有事|citizens?|nationals?|workers?|residents?|embass|staff|diplomat|famil|expat|foreigners?/i;
// Capital flight, ordinary rescues and Taiwan's own offices abroad use the same verbs.
const EVAC_NOT = /外資|資金|投信|股|基金|漁船|擱淺|颱風|地震|火警|火災|洪水|搬遷|typhoon|earthquake|flood|wildfire|駐(?!台|臺)[\u4e00-\u9fff]{1,6}(?:代表|大使|辦事處)/i;

export function isEvacuationHeadline(title) {
  return EVAC_PLACE.test(title) && EVAC_ACTION.test(title) && EVAC_WHO.test(title) && !EVAC_NOT.test(title);
}

// A headline scores as an evacuation under way only when it reports one happening.
// Drills, plans, conditionals and denials are far more common, and rumours of evacuation
// are a staple of disinformation, so anything hedged is kept as 'plan'.
const EVAC_DENIED = /否認|闢謠|假訊息|假消息|謠言|不實|並無|沒有|未(?:有|曾|啟動)|不會|無需|\bden(?:y|ies|ied|ying)\b|\bno plans?\b|\bnot\b|\brumou?rs?\b|\bfake\b|\bfalse\b|\bhoax\b|disinformation/i;
const EVAC_HEDGED = /演練|演習|計畫|計劃|規劃|擬定|研擬|模擬|假設|假想|預案|備戰|準備|有事|如果|一旦|恐|\bdrills?\b|\bexercises?\b|\bplans?\b|\bplann|contingency|simulat|scenario|\bprepar|\bread(?:y|ies|ied)\b|\bwould\b|\bcould\b|\bmight\b|\bif\b|\bweighs?\b|\bconsider/i;
const EVAC_UNDERWAY = /(?:啟動|開始|展開|執行|進行)撤(?:僑|離|館)|撤僑(?:專機|包機|行動)|(?:包機|專機|軍機)[^，。 ]{0,6}撤|下令[^，。 ]{0,6}撤|宣布[^，。 ]{0,6}撤(?:僑|離|館)|緊急撤(?:僑|離)|已撤離|撤出台灣|撤離台灣|撤館|關閉[^，。 ]{0,8}(?:大使館|辦事處|代表處)|\b(?:begins?|began|starts?|started|orders?|ordered|launch(?:es|ed)?|announc(?:es|ed)) (?:the |an )?(?:evacuation|evacuating)|\bevacuat(?:es|ed|ing) (?:its |their |all |some |more )?(?:\w+ )?(?:citizens|nationals|staff|workers|diplomats|personnel|residents)|\b(?:sends?|sent|dispatch(?:es|ed)?) (?:\w+ ){0,3}(?:planes?|aircraft|ships?|flights?) to evacuate|\bcharter(?:ed)? flights?\b|\bairlifts?\b|\bclos(?:es|ed|ing) (?:its |the )?(?:embassy|office|mission)|\bordered departure\b/i;

/** 'action' (an evacuation is reported as happening), 'plan' (anything hedged), or null (not about it). */
export function evacuationHeadlineKind(title) {
  if (!isEvacuationHeadline(title)) return null;
  if (EVAC_DENIED.test(title) || EVAC_HEDGED.test(title)) return 'plan';
  return EVAC_UNDERWAY.test(title) ? 'action' : 'plan';
}
