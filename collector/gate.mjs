#!/usr/bin/env node
// Decides whether a run should scan now. The workflow wakes every 15 minutes; this lets it
// go back to sleep unless the interval chosen by the last scan has elapsed. With --request
// (a visitor asked for a scan) only a short cooldown applies.
// Usage: <latest.json on stdin> | node collector/gate.mjs [--request]
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { requestAllowed } from './lib/request.mjs';

export { requestAllowed, REQUEST_COOLDOWN_MIN } from './lib/request.mjs';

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
