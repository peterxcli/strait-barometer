// Cloudflare Worker: lets a visitor ask for a scan without a GitHub account.
//
// The page POSTs here. The Worker holds a GitHub token and starts the scan workflow with
// `request: true`, which makes the workflow's own gate apply the visitor cooldown as well.
// The token never reaches the browser, the request carries no input, and the only thing a
// caller can make this do is ask for a scan — at most as often as the fastest tier scans.
//
// Settings ([vars] in wrangler.toml): REPO, WORKFLOW, REF, DATA_BRANCH, ALLOWED_ORIGIN.
// Secret (`wrangler secret put GITHUB_TOKEN`): a fine-grained token limited to this one
// repository with "Actions: Read and write" and nothing else.
import { requestAllowed, REQUEST_COOLDOWN_MIN } from '../collector/lib/request.mjs';

const API = 'https://api.github.com';
/** One answer is reused this long, so a flood of clicks costs GitHub two reads at most. */
const REMEMBER_MS = 20000;
/** A run that was just started takes a moment to show up in the run list. */
const AFTER_START_MS = 45000;

const NAME = /^[\w.-]+$/;

function settings(env) {
  const repo = String(env.REPO ?? '');
  const workflow = String(env.WORKFLOW ?? 'scan.yml');
  const ref = String(env.REF ?? 'main');
  const dataBranch = String(env.DATA_BRANCH ?? 'data');
  if (!env.GITHUB_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(repo) || ![workflow, ref, dataBranch].every((x) => NAME.test(x))) return null;
  return { repo, workflow, ref, dataBranch, token: env.GITHUB_TOKEN };
}

async function decide(github, cfg, now) {
  const runs = await github(`actions/workflows/${cfg.workflow}/runs?per_page=10`);
  if (!runs.ok) throw new Error(`github ${runs.status}`);
  const active = ((await runs.json()).workflow_runs ?? []).some((r) => r.status !== 'completed');
  if (active) return { http: 200, body: { status: 'running' } };

  // The same file the workflow's gate reads. No data branch yet means nothing was ever scanned.
  const file = await github(`contents/latest.json?ref=${cfg.dataBranch}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
  if (!file.ok && file.status !== 404) throw new Error(`github ${file.status}`);
  const latest = file.ok ? await file.json().catch(() => null) : null;
  const gate = requestAllowed(latest, now);
  if (!gate.due) return { http: 429, body: { status: 'cooldown', waitMinutes: gate.waitMinutes } };

  const start = await github(`actions/workflows/${cfg.workflow}/dispatches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: cfg.ref, inputs: { request: 'true' } }),
  });
  if (!start.ok) throw new Error(`github ${start.status}`);
  // Whoever asks next is told a scan is already on its way.
  return { http: 202, body: { status: 'queued' }, next: { http: 200, body: { status: 'running' }, ms: AFTER_START_MS } };
}

/** `fetch` and `clock` are injectable for tests; each handler keeps its own short memory. */
export function createHandler({ fetch: send = (...args) => fetch(...args), clock = Date.now } = {}) {
  let remembered = null;

  return async function handle(request, env) {
    const allowed = String(env.ALLOWED_ORIGIN ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const origin = request.headers.get('Origin');
    const known = !allowed.length || (origin && allowed.includes(origin));
    const cors = { 'Access-Control-Allow-Origin': allowed.length ? (known ? origin : allowed[0]) : '*', Vary: 'Origin' };
    const reply = (status, body, extra = {}) => new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors, ...extra },
    });

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Max-Age': '86400' } });
    }
    // Other websites may not spend their visitors' browsers on this. (A script can still call it; the cooldown covers that.)
    if (origin && !known) return reply(403, { status: 'error', reason: 'origin not allowed' });
    if (request.method === 'GET') return reply(200, { status: 'ok', cooldownMinutes: REQUEST_COOLDOWN_MIN });
    if (request.method !== 'POST') return reply(405, { status: 'error', reason: 'POST only' }, { Allow: 'GET, POST, OPTIONS' });

    const cfg = settings(env);
    if (!cfg) return reply(503, { status: 'error', reason: 'not configured' });

    const now = clock();
    const answer = (a) => reply(a.http, a.body, a.body.waitMinutes ? { 'Retry-After': String(a.body.waitMinutes * 60) } : {});
    if (remembered && now < remembered.until) return answer(remembered);

    const github = (path, init = {}) => send(`${API}/repos/${cfg.repo}/${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'scan-request-relay',
        ...init.headers,
        Authorization: `Bearer ${cfg.token}`,
      },
    });

    let result;
    try {
      result = await decide(github, cfg, now);
    } catch (e) {
      // Only the status code is passed on; GitHub's own error text stays here.
      const reason = /^github \d{3}$/.test(e?.message) ? e.message : 'github unreachable';
      console.error(`scan request failed: ${reason}`);
      remembered = null;
      return reply(502, { status: 'error', reason });
    }
    const keep = result.next ?? { ...result, ms: REMEMBER_MS };
    remembered = { http: keep.http, body: keep.body, until: now + keep.ms };
    return answer(result);
  };
}

const handle = createHandler();

export default {
  fetch: (request, env) => handle(request, env),
};
