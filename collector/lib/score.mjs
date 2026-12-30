// Scoring model. Pure functions only, so every number on the site can be unit-tested.
import { clamp01, mean, round1 } from './util.mjs';

export const WEIGHTS = { military: 0.3, evacuation: 0.25, markets: 0.2, advisories: 0.1, news: 0.1, finance: 0.05 };

// index = BLEND.weighted * weighted mean + BLEND.peak * highest core component
export const BLEND = { weighted: 0.7, peak: 0.3 };
export const CORE = ['military', 'evacuation', 'markets', 'advisories'];

// Evacuations tend to come days to a couple of weeks before fighting, so that component also
// sets a floor: the index never sits below this share of the evacuation score.
export const EVAC_FLOOR = 0.8;

// The higher the tier, the shorter the gap between scans.
export const TIERS = [
  { id: 'calm', label: '平穩', en: 'Calm', min: 0, max: 25, intervalMinutes: 1440 },
  { id: 'watch', label: '留意', en: 'Watch', min: 25, max: 50, intervalMinutes: 360 },
  { id: 'elevated', label: '升溫', en: 'Elevated', min: 50, max: 75, intervalMinutes: 60 },
  { id: 'severe', label: '緊繃', en: 'Severe', min: 75, max: 100, intervalMinutes: 15 },
];

export function tierFor(value) {
  return TIERS.findLast((t) => value >= t.min) ?? TIERS[0];
}

// ---- military: Taiwan MND daily counts -----------------------------------

export const MILITARY_REF = { aircraft: 80, crossing: 50, ships: 30 };

export function militaryDayScore(d) {
  const air = clamp01(d.aircraft / MILITARY_REF.aircraft);
  const cross = clamp01(d.crossing / MILITARY_REF.crossing);
  const sea = clamp01((d.vessels + d.official) / MILITARY_REF.ships);
  return 100 * (0.45 * air + 0.25 * cross + 0.3 * sea);
}

/** days: ascending by date. 70% latest report, 30% trailing 7-report mean. */
export function militaryScore(days) {
  if (!days.length) return null;
  const scores = days.map(militaryDayScore);
  return 0.7 * scores.at(-1) + 0.3 * mean(scores.slice(-7));
}

// ---- prediction markets ---------------------------------------------------

export const MARKET_MIN_DAYS = 30;

/** Convert a "yes by date X" price into a 12-month-equivalent probability. */
export function annualized(p, daysLeft) {
  const years = Math.max(daysLeft / 365, 0.25);
  return 1 - Math.pow(1 - clamp01(p), 1 / years);
}

export const MARKET_FULL_SCALE = 0.5;

/** Volume-weighted 12-month probability of the scored markets; 50% or more reads as 100. */
export function marketsScore(markets) {
  const usable = markets.filter((m) => m.scored);
  if (!usable.length) return null;
  const totalVol = usable.reduce((a, m) => a + Math.max(m.volume, 1), 0);
  const p = usable.reduce((a, m) => a + m.p12 * Math.max(m.volume, 1), 0) / totalVol;
  return 100 * clamp01(p / MARKET_FULL_SCALE);
}

// ---- evacuation: governments, their offices in Taiwan, and the press --------

export const EVAC = {
  // What a government tells its citizens in Taiwan: nothing / consider leaving / leave.
  departure: [0, 70, 100],
  // Notices from offices in Taiwan count in full for a week, then fade out over the next.
  notice: { evacuation: 100, security: 50 },
  noticeFullDays: 7,
  noticeMaxDays: 14,
  // Headlines can be wrong or planted, so the press alone never reaches the top of the scale,
  // and reports of drills, plans or denials count for little.
  headlineDays: 5,
  actionBySources: [0, 30, 50, 70],
  planPerSource: 5,
  planCap: 15,
};

/** Independent signals reinforce each other without ever passing 100. */
const either = (...xs) => xs.reduce((acc, x) => acc + x - (acc * x) / 100, 0);

/** departures: levels 0-2; notices: [{ tag, publishedAt }]; headlines: [{ kind, source, publishedAt }]. */
export function evacuationScore({ departures = [], notices = [], headlines = [] }, now = Date.now()) {
  const ageDays = (iso) => (now - Date.parse(iso)) / 86400000;
  const fade = (days) => (days <= EVAC.noticeFullDays ? 1 : clamp01((EVAC.noticeMaxDays - days) / (EVAC.noticeMaxDays - EVAC.noticeFullDays)));
  const departure = Math.max(0, ...departures.map((level) => EVAC.departure[level] ?? 0));
  const notice = Math.max(0, ...notices.map((n) => (EVAC.notice[n.tag] ?? 0) * fade(ageDays(n.publishedAt))));
  const recent = headlines.filter((h) => ageDays(h.publishedAt) <= EVAC.headlineDays);
  const outlets = (kind) => new Set(recent.filter((h) => h.kind === kind).map((h) => h.source || h.title)).size;
  const action = EVAC.actionBySources[Math.min(outlets('action'), EVAC.actionBySources.length - 1)];
  const plan = Math.min(EVAC.planCap, EVAC.planPerSource * outlets('plan'));
  const press = Math.max(action, plan);
  return { score: either(departure, notice, press), parts: { departure, notice: round1(notice), press }, outlets: { action: outlets('action'), plan: outlets('plan') } };
}

// ---- travel advisories ----------------------------------------------------

export function advisoriesScore(list) {
  const sev = list.map((a) => a.severity).filter((x) => Number.isFinite(x));
  if (!sev.length) return null;
  return 0.6 * Math.max(...sev) + 0.4 * mean(sev);
}

// ---- news headlines -------------------------------------------------------

const HIGH = /封鎖|實彈|開戰|攻台|攻臺|犯台|犯臺|入侵|撤僑|圍台|圍臺|飛彈試射|戰爭狀態|blockade|invasion|invade|live[- ]fire|missile (?:launch|test)|evacuat/i;
const MID = /軍演|演習|聯合利劍|海峽雷霆|正義使命|戰備警巡|中線|環台|環臺|drill|military exercise|war ?games|warplanes|incursion|median line/i;
const LOW = /共機|共艦|擾台|擾臺|解放軍|共軍|海警|航艦|航母|PLA\b|coast guard|carrier|warship/i;
const CALM = /降溫|緩和|復談|和平|對話|善意|de-?escalat|ease tensions|peace talks/i;

export function headlineLevel(title) {
  if (HIGH.test(title)) return 'high';
  if (MID.test(title)) return 'mid';
  if (LOW.test(title)) return 'low';
  return 'none';
}

export const isCalming = (title) => CALM.test(title);

/** Share of escalation wording among the last day's headlines. */
export function newsScore(headlines) {
  const n = headlines.length;
  if (!n) return null;
  const share = (pred) => headlines.filter(pred).length / n;
  const high = share((x) => x.level === 'high');
  const mid = share((x) => x.level === 'mid');
  const calm = share((x) => x.calming);
  return 100 * clamp01(1.5 * high + 0.6 * mid - 0.5 * calm);
}

// ---- financial stress -----------------------------------------------------

export function pctChange(series, back) {
  if (series.length <= back) return null;
  const a = series.at(-1 - back);
  const b = series.at(-1);
  return a ? b / a - 1 : null;
}

export function drawdown(series, window = 60) {
  const w = series.slice(-window);
  if (!w.length) return null;
  return 1 - w.at(-1) / Math.max(...w);
}

/** taiex / usdtwd: arrays of daily closes, oldest first. Either may be empty. */
export function financeScore(taiex, usdtwd) {
  const parts = [];
  if (taiex.length > 5) {
    parts.push([0.4, clamp01(drawdown(taiex) / 0.15)]);
    parts.push([0.35, clamp01(-pctChange(taiex, 5) / 0.08)]);
  }
  if (usdtwd.length > 5) parts.push([0.25, clamp01(pctChange(usdtwd, 5) / 0.03)]);
  if (!parts.length) return null;
  const w = parts.reduce((a, [k]) => a + k, 0);
  return (100 * parts.reduce((a, [k, v]) => a + k * v, 0)) / w;
}

// ---- composite ------------------------------------------------------------

/** scores: { military: number|null, ... }. Missing components drop out and weights renormalise. */
export function composite(scores) {
  const have = Object.keys(WEIGHTS).filter((k) => Number.isFinite(scores[k]));
  if (!have.length) return null;
  const wsum = have.reduce((a, k) => a + WEIGHTS[k], 0);
  const weighted = have.reduce((a, k) => a + WEIGHTS[k] * scores[k], 0) / wsum;
  const core = CORE.filter((k) => have.includes(k));
  const peakComponent = core.length ? core.reduce((a, k) => (scores[k] > scores[a] ? k : a)) : null;
  const peak = peakComponent ? scores[peakComponent] : weighted;
  const blended = BLEND.weighted * weighted + BLEND.peak * peak;
  const floor = Number.isFinite(scores.evacuation) ? EVAC_FLOOR * scores.evacuation : 0;
  const value = clamp01(Math.max(blended, floor) / 100) * 100;
  return { value: round1(value), weighted: round1(weighted), peak: round1(peak), peakComponent, floored: floor > blended, tier: tierFor(value).id };
}
