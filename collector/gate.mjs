#!/usr/bin/env node
// Decides whether a run should scan now. The workflow wakes every 15 minutes; this lets it
// go back to sleep unless the interval chosen by the last scan has elapsed. With --request
// (a visitor asked for a scan by opening an issue) only a short cooldown applies.
// Usage: <latest.json on stdin> | node collector/gate.mjs [--request]
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isDue(latest, now = Date.now()) {
  const next = Date.parse(latest?.nextScanAt ?? '');
  if (!Number.isFinite(next)) return { due: true, reason: 'no previous scan found' };
  const interval = Number(latest.intervalMinutes) || 1440;
  // Cron fires on a fixed grid and often late; a little slack stops the schedule drifting.
  const slackMin = Math.min(10, interval / 3);
  const waitMin = (next - now) / 60000 - slackMin;
  return waitMin <= 0
    ? { due: true, reason: `interval ${interval} min elapsed` }
    : { due: false, reason: `next scan in ~${Math.ceil(waitMin)} min (interval ${interval} min)` };
}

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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let latest = null;
  try {
    latest = JSON.parse(input);
  } catch {
    // Missing or unreadable state means we have never scanned: scan now.
  }
  const { due, reason, waitMinutes } = process.argv.includes('--request') ? requestAllowed(latest) : isDue(latest);
  console.log(`${due ? 'scan' : 'skip'}: ${reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${due}\nwait=${waitMinutes ?? 0}\n`);
}
