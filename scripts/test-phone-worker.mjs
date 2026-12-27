// Offline contract test for the compiled phone service worker (dist/sw.js).
//
// Run after the renderer/phone build produces dist/sw.js:
//   node scripts/test-phone-worker.mjs
//
// Contract under test (behavior only, no implementation shape beyond this):
// - Classic service worker served at /desktop/sw.js; scope is /desktop/.
// - Cache names use the `avi-phone-` prefix.
// - Install precaches only static shell resources under /desktop/, including
//   a dedicated offline fallback page (path containing "offline" or "fallback").
// - Fetch is never intercepted for: pair, bridge or RPC routes, URLs with a
//   query string, other origins, or non-GET methods.
// - GET navigation to /desktop/ is network-first: a network 404 passes
//   through untouched; only a network failure yields the offline fallback.
// - Activate deletes only obsolete caches with the `avi-phone-` prefix and
//   never forces control of active clients (no skipWaiting, no clients.claim).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const workerPath = join(repoRoot, 'dist', 'sw.js');
assert.ok(
  existsSync(workerPath),
  'dist/sw.js not found — run the phone build first (bun run build)',
);
const workerSource = readFileSync(workerPath, 'utf8');

const SCOPE = 'https://example.test/desktop/';
const ORIGIN = new URL(SCOPE).origin;

// Minimal Cache Storage + fetch fakes. The network double is scripted per
// worker instance; install-time fetches succeed by default.
function makeWorker({ fetchImpl, seedCaches = [] } = {}) {
  const handlers = {};
  const lifecycle = [];
  const deleted = [];
  const opened = [];
  const fetchCalls = [];
  const stores = new Map(seedCaches.map((name) => [name, new Map()]));

  const networkFetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, SCOPE).href;
    fetchCalls.push(url);
    if (fetchImpl) return fetchImpl(url, input, init);
    return new Response(`cached:${new URL(url).pathname}`, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  };

  const normalizeKey = (key) => new URL(
    typeof key === 'string' || key instanceof URL ? String(key) : key.url,
    SCOPE,
  ).href;

  const cacheFacade = (name) => ({
    async addAll(requests) {
      const store = stores.get(name);
      for (const request of requests) {
        const url = normalizeKey(request);
        store.set(url, await networkFetch(request));
      }
    },
    async put(key, response) {
      stores.get(name).set(normalizeKey(key), response);
    },
    async match(key) {
      const hit = stores.get(name).get(normalizeKey(key));
      return hit?.clone() ?? hit;
    },
    async delete(key) {
      return stores.get(name).delete(normalizeKey(key));
    },
    async keys() {
      return [...stores.get(name).keys()].map((url) => new Request(url));
    },
  });

  const caches = {
    async open(name) {
      opened.push(name);
      if (!stores.has(name)) stores.set(name, new Map());
      return cacheFacade(name);
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name) {
      deleted.push(name);
      return stores.delete(name);
    },
    async match(key) {
      const url = normalizeKey(key);
      for (const store of stores.values()) {
        const hit = store.get(url);
        if (hit) return hit.clone();
      }
      return undefined;
    },
    async has(name) {
      return stores.has(name);
    },
  };

  const clients = {
    claim: async () => lifecycle.push('claim'),
    matchAll: async () => [],
  };
  const skipWaiting = async () => lifecycle.push('skipWaiting');
  const self = {
    registration: { scope: SCOPE },
    location: new URL(SCOPE),
    clients,
    skipWaiting,
    addEventListener: (type, handler) => { handlers[type] = handler; },
  };

  runInNewContext(workerSource, {
    self,
    addEventListener: self.addEventListener,
    clients,
    skipWaiting,
    location: self.location,
    caches,
    fetch: networkFetch,
    Request,
    Response,
    Headers,
    URL,
    console,
  });

  async function dispatch(type, request) {
    assert.equal(typeof handlers[type], 'function', `worker registers a ${type} handler`);
    let result;
    let responded = false;
    const pending = [];
    const event = {
      request,
      waitUntil: (promise) => pending.push(Promise.resolve(promise)),
      respondWith: (promise) => { responded = true; result = Promise.resolve(promise); },
    };
    const returned = handlers[type](event);
    if (returned?.then) await returned;
    const response = responded ? await result : undefined;
    await Promise.all(pending);
    return response;
  }

  const fakeRequest = (path, { method = 'GET', mode = 'cors' } = {}) => ({
    url: new URL(path, SCOPE).href,
    method,
    mode,
    destination: mode === 'navigate' ? 'document' : '',
    headers: new Headers(),
    credentials: 'same-origin',
    redirect: 'follow',
    clone() { return this; },
  });

  const cachedEntries = () => [...stores.entries()]
    .flatMap(([cache, store]) => [...store.entries()].map(([url, response]) => ({ cache, url, response })));

  return { dispatch, fakeRequest, lifecycle, deleted, opened, fetchCalls, cachedEntries };
}

async function installedWorker(options) {
  const worker = makeWorker(options);
  await worker.dispatch('install', worker.fakeRequest(SCOPE));
  return worker;
}

// Install: avi-phone- caches only, static /desktop/ shell + offline fallback,
// and no forced takeover of active clients.
{
  const worker = await installedWorker();
  assert.ok(worker.opened.length > 0, 'install opens a cache');
  assert.ok(
    worker.opened.every((name) => name.startsWith('avi-phone-')),
    `install caches use the avi-phone- prefix, got: ${worker.opened.join(', ')}`,
  );

  const entries = worker.cachedEntries();
  assert.ok(entries.length > 0, 'install precaches the shell');
  for (const { url } of entries) {
    const parsed = new URL(url);
    assert.equal(parsed.origin, ORIGIN, `precached URL is same-origin: ${url}`);
    assert.ok(parsed.pathname.startsWith('/desktop/'), `precached URL is under /desktop/: ${url}`);
    assert.equal(parsed.search, '', `precached URL has no query string: ${url}`);
    assert.ok(!/(?:^|\/)(pair|pairing|bridge|rpc)(?:\/|$)/.test(parsed.pathname), `precached URL is not pair/bridge/RPC: ${url}`);
  }
  assert.ok(
    entries.some(({ url }) => /offline|fallback/i.test(new URL(url).pathname)),
    'install precaches a dedicated offline fallback page',
  );
  assert.deepEqual(worker.lifecycle, [], 'install does not skipWaiting or claim clients');
  console.log('ok - install precaches only the /desktop/ shell with an offline fallback');
}

// Activate: delete only obsolete avi-phone- caches; keep current and foreign.
{
  const worker = await installedWorker({
    seedCaches: ['avi-phone-old-1', 'avi-phone-2025', 'avi-shell:/desktop/:old', 'other-app', 'avi-phoneX-foreign'],
  });
  await worker.dispatch('activate', worker.fakeRequest(SCOPE));
  assert.deepEqual(
    [...worker.deleted].sort(),
    ['avi-phone-2025', 'avi-phone-old-1'],
    'activate deletes only obsolete avi-phone- caches',
  );
  assert.deepEqual(worker.lifecycle, [], 'activate does not skipWaiting or claim clients');
  console.log('ok - activate cleans only obsolete avi-phone- caches without forcing control');
}

// Fetch: never intercept pair, bridge, RPC, query URLs, other origins, writes.
{
  const worker = await installedWorker();
  worker.fetchCalls.length = 0;
  const forbidden = [
    ['/desktop/pair', { mode: 'navigate' }],
    ['/desktop/pair/', { mode: 'navigate' }],
    ['/desktop/pair/code', {}],
    ['/desktop/pairing', { mode: 'navigate' }],
    ['/desktop/bridge', { mode: 'navigate' }],
    ['/desktop/bridge/session', {}],
    ['/rpc', {}],
    ['/rpc/conversations/streams/1', {}],
    ['/desktop/rpc', {}],
    ['/desktop/?pair=abc', { mode: 'navigate' }],
    ['/desktop/index.html?v=1', {}],
    ['https://remote.example/desktop/', { mode: 'navigate' }],
    ['https://remote.example/desktop/index.html', {}],
    ['/desktop/', { method: 'POST' }],
    ['/desktop/index.html', { method: 'PUT' }],
    ['/desktop/index.html', { method: 'PATCH' }],
    ['/desktop/index.html', { method: 'DELETE' }],
  ];
  for (const [path, init] of forbidden) {
    const response = await worker.dispatch('fetch', worker.fakeRequest(path, init));
    assert.equal(response, undefined, `fetch is not intercepted: ${init.method ?? 'GET'} ${path}`);
  }
  assert.deepEqual(worker.fetchCalls, [], 'non-intercepted requests do not reach the network double');
  console.log('ok - fetch ignores pair, bridge, RPC, query, foreign-origin and mutating requests');
}

// Navigation: network-first, 404 passthrough, useful offline response on failure.
// Each scenario scripts the network per phase: install fetches succeed with
// `cached:` bodies, then navigation fetches switch behavior.
{
  let phase = 'install';
  const online = await installedWorker({
    fetchImpl: async (url) => new Response(`${phase}:${new URL(url).pathname}`, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }),
  });
  phase = 'navigate';
  const served = await online.dispatch('fetch', online.fakeRequest('/desktop/', { mode: 'navigate' }));
  assert.ok(served, 'navigation to /desktop/ is intercepted');
  assert.equal(await served.text(), 'navigate:/desktop/', 'navigation prefers the network over the cached shell');
  console.log('ok - navigation is network-first over the cached shell');
}

{
  let phase = 'install';
  const missing = await installedWorker({
    fetchImpl: async (url) => phase === 'install'
      ? new Response(`cached:${new URL(url).pathname}`, { headers: { 'Content-Type': 'text/html' } })
      : new Response('not found', { status: 404 }),
  });
  phase = 'navigate';
  const served = await missing.dispatch('fetch', missing.fakeRequest('/desktop/', { mode: 'navigate' }));
  assert.equal(served.status, 404, 'a network 404 is not masked by the offline fallback');
  assert.equal(await served.text(), 'not found');
  console.log('ok - navigation passes a network 404 through untouched');
}

{
  let phase = 'install';
  const offline = await installedWorker({
    fetchImpl: async (url) => {
      if (phase === 'install') {
        return new Response(`cached:${new URL(url).pathname}`, { headers: { 'Content-Type': 'text/html' } });
      }
      throw new TypeError('network unreachable');
    },
  });
  phase = 'navigate';
  const served = await offline.dispatch('fetch', offline.fakeRequest('/desktop/', { mode: 'navigate' }));
  assert.ok(served, 'offline navigation still produces a response');
  assert.equal(served.status, 200, 'offline navigation responds 200 from the fallback');
  const body = await served.text();
  assert.ok(body.trim().length > 0, 'offline navigation body is not empty');
  const cachedBodies = [];
  for (const { response } of offline.cachedEntries()) {
    try { cachedBodies.push(await response.clone().text()); } catch { /* body already consumed */ }
  }
  assert.ok(
    cachedBodies.includes(body) || /offline|conex|fallback|sem rede|tente novamente|try again/i.test(body),
    'offline navigation serves the precached fallback (or an explicit offline message)',
  );
  console.log('ok - navigation falls back to a useful offline response on network error');
}

console.log('ok - phone service worker contract');
