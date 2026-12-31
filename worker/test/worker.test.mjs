import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { createHandler } from '../scan-request.mjs';

const MIN = 60000;
const NOW = Date.parse('2027-01-01T00:00:00Z');
const ORIGIN = 'https://site.example';
const env = { REPO: 'owner/repo', WORKFLOW: 'scan.yml', REF: 'main', DATA_BRANCH: 'data', ALLOWED_ORIGIN: ORIGIN, GITHUB_TOKEN: 'test-token' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** A stand-in for GitHub: `runs` and `latest` are what it would report; calls are recorded. */
function github({ runs = [], latest = { generatedAt: new Date(NOW - 60 * MIN).toISOString() }, latestStatus = 200, startStatus = 204, runsStatus = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers, body: init.body });
    if (url.includes('/runs?')) return json({ workflow_runs: runs }, runsStatus);
    if (url.includes('/contents/')) return latestStatus === 200 ? json(latest) : json({ message: 'Not Found' }, latestStatus);
    if (url.endsWith('/dispatches')) return new Response(null, { status: startStatus });
    throw new Error(`unexpected request: ${url}`);
  };
  return { fetch, calls, starts: () => calls.filter((c) => c.url.endsWith('/dispatches')) };
}

const post = (headers = { Origin: ORIGIN }) => new Request('https://relay.example/', { method: 'POST', headers });
const read = async (res) => ({ http: res.status, ...(await res.json()) });

test('relay: starts the workflow as a visitor request when the last scan is old enough', async () => {
  const gh = github();
  const res = await createHandler({ fetch: gh.fetch, clock: () => NOW })(post(), env);
  assert.deepEqual(await read(res), { http: 202, status: 'queued' });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const [start] = gh.starts();
  assert.equal(start.url, 'https://api.github.com/repos/owner/repo/actions/workflows/scan.yml/dispatches');
  assert.deepEqual(JSON.parse(start.body), { ref: 'main', inputs: { request: 'true' } });
  assert.equal(start.headers.Authorization, 'Bearer test-token');
  assert.ok(gh.calls.every((c) => c.headers['User-Agent']));
});

test('relay: refuses during the cooldown and says how long to wait', async () => {
  const gh = github({ latest: { generatedAt: new Date(NOW - 4.5 * MIN).toISOString() } });
  const res = await createHandler({ fetch: gh.fetch, clock: () => NOW })(post(), env);
  assert.deepEqual(await read(res), { http: 429, status: 'cooldown', waitMinutes: 11 });
  assert.equal(res.headers.get('Retry-After'), '660');
  assert.equal(gh.starts().length, 0);
});

test('relay: does not start a second run while one is active', async () => {
  const gh = github({ runs: [{ status: 'completed' }, { status: 'in_progress' }] });
  const res = await createHandler({ fetch: gh.fetch, clock: () => NOW })(post(), env);
  assert.deepEqual(await read(res), { http: 200, status: 'running' });
  assert.equal(gh.calls.length, 1);
});

test('relay: scans when nothing has been scanned yet', async () => {
  const gh = github({ latestStatus: 404 });
  const res = await createHandler({ fetch: gh.fetch, clock: () => NOW })(post(), env);
  assert.equal((await read(res)).status, 'queued');
});

test('relay: repeated clicks reuse one answer instead of asking GitHub again', async () => {
  const gh = github();
  let now = NOW;
  const handle = createHandler({ fetch: gh.fetch, clock: () => now });
  assert.equal((await read(await handle(post(), env))).status, 'queued');
  for (const later of [1000, 20000, 44000]) {
    now = NOW + later;
    assert.equal((await read(await handle(post(), env))).status, 'running');
  }
  assert.equal(gh.starts().length, 1);
  assert.equal(gh.calls.length, 3);
  now = NOW + 46000;
  await handle(post(), env);
  assert.equal(gh.calls.length > 3, true);
});

test('relay: a cooldown answer is remembered for a few seconds only', async () => {
  const gh = github({ latest: { generatedAt: new Date(NOW - 14 * MIN).toISOString() } });
  let now = NOW;
  const handle = createHandler({ fetch: gh.fetch, clock: () => now });
  assert.equal((await read(await handle(post(), env))).status, 'cooldown');
  now = NOW + 5000;
  assert.equal((await read(await handle(post(), env))).status, 'cooldown');
  assert.equal(gh.calls.length, 2);
  now = NOW + 61000;
  assert.equal((await read(await handle(post(), env))).status, 'queued');
});

test('relay: other origins, other methods and a missing token are turned away', async () => {
  const gh = github();
  const handle = createHandler({ fetch: gh.fetch, clock: () => NOW });
  const foreign = await handle(post({ Origin: 'https://elsewhere.example' }), env);
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal((await handle(new Request('https://relay.example/', { method: 'DELETE' }), env)).status, 405);
  assert.equal((await handle(post(), { ...env, GITHUB_TOKEN: '' })).status, 503);
  assert.equal((await handle(post(), { ...env, REPO: 'not a repo' })).status, 503);
  assert.equal(gh.calls.length, 0);

  const preflight = await handle(new Request('https://relay.example/', { method: 'OPTIONS', headers: { Origin: ORIGIN } }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.deepEqual(await read(await handle(new Request('https://relay.example/'), env)), { http: 200, status: 'ok', cooldownMinutes: 15 });
});

test('relay: a script without an Origin header is still held to the cooldown', async () => {
  const gh = github({ latest: { generatedAt: new Date(NOW - MIN).toISOString() } });
  const res = await createHandler({ fetch: gh.fetch, clock: () => NOW })(post({}), env);
  assert.equal((await read(res)).status, 'cooldown');
});

test('relay: GitHub errors come back as a status code, never as GitHub\'s own text or the token', async () => {
  for (const broken of [{ runsStatus: 401 }, { latestStatus: 500 }, { startStatus: 403 }]) {
    const gh = github(broken);
    const res = await createHandler({ fetch: gh.fetch, clock: () => NOW })(post(), env);
    const text = await res.text();
    assert.equal(res.status, 502);
    assert.match(text, /"reason":"github \d{3}"/);
    assert.doesNotMatch(text, /test-token|Not Found/);
  }
  const down = await createHandler({ fetch: async () => { throw new Error('connect ECONNREFUSED test-token'); }, clock: () => NOW })(post(), env);
  assert.deepEqual(await read(down), { http: 502, status: 'error', reason: 'github unreachable' });
});

test('relay: a failure is not remembered, so the next click tries again', async () => {
  let fail = true;
  const gh = github();
  const fetch = (url, init) => (fail ? Promise.resolve(json({}, 500)) : gh.fetch(url, init));
  const handle = createHandler({ fetch, clock: () => NOW });
  assert.equal((await handle(post(), env)).status, 502);
  fail = false;
  assert.equal((await handle(post(), env)).status, 202);
});

test('relay: the Worker entry point answers', async () => {
  const res = await worker.fetch(new Request('https://relay.example/'), env);
  assert.equal(res.status, 200);
});
