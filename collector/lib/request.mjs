// The rule for scans that visitors ask for. No imports, so the relay Worker can share it.

/** Visitors may ask for a scan at any time, but never more often than the fastest tier scans. */
export const REQUEST_COOLDOWN_MIN = 15;

export function requestAllowed(latest, now = Date.now(), cooldownMin = REQUEST_COOLDOWN_MIN) {
  const last = Date.parse(latest?.generatedAt ?? '');
  if (!Number.isFinite(last)) return { due: true, reason: 'no previous scan found' };
  const waitMin = Math.ceil(cooldownMin - (now - last) / 60000);
  return waitMin <= 0
    ? { due: true, reason: `requested, last scan over ${cooldownMin} min ago` }
    : { due: false, waitMinutes: waitMin, reason: `requested, but the last scan was under ${cooldownMin} min ago (try again in ~${waitMin} min)` };
}
