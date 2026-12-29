// Per-source scan results by Taipei calendar day, for the status strips on the dashboard.
// Daily totals stay small and do not depend on how often the scan runs.

export const UPTIME_KEEP_DAYS = 90;

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });
export const taipeiDay = (date) => dayFmt.format(date);

/**
 * prev: { days: { 'YYYY-MM-DD': { sourceId: [okScans, totalScans] } } } or null.
 * sources: [{ id, ok }] from this scan. Returns a new object; prev is not modified.
 */
export function recordUptime(prev, sources, now = new Date(), keep = UPTIME_KEEP_DAYS) {
  const days = structuredClone(prev?.days ?? {});
  const today = (days[taipeiDay(now)] ??= {});
  for (const s of sources) {
    const [ok, total] = today[s.id] ?? [0, 0];
    today[s.id] = [ok + (s.ok ? 1 : 0), total + 1];
  }
  const kept = Object.keys(days).sort().slice(-keep);
  return { updatedAt: now.toISOString(), days: Object.fromEntries(kept.map((k) => [k, days[k]])) };
}
