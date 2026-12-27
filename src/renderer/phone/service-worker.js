const scope = new URL(self.registration.scope);
const prefix = 'avi-phone-';
const name = prefix + __BUILD_ID__;
const files = __PUBLIC_FILES__;
const assets = new Map(Object.entries(files).map(([file, integrity]) => [new URL(file, scope).href, integrity]));
const offline = new URL('offline.html', scope).href;

async function install() {
  // 2026-12-26: Only accept the exact public build files, never a tunnel login page or a partial deployment.
  const requests = Array.from(assets, ([url, integrity]) => new Request(url, {
    credentials: 'omit', redirect: 'error', cache: 'reload', integrity,
  }));
  const cache = await caches.open(name);
  try {
    await cache.addAll(requests);
  } catch (error) {
    await caches.delete(name);
    throw error;
  }
}

self.addEventListener('install', (event) => event.waitUntil(install()));
self.addEventListener('activate', (event) => {
  // 2026-12-26: Wait for old tabs to close before retiring their assets. Do not force a reload mid-message.
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key.startsWith(prefix) && key !== name)
    .map((key) => caches.delete(key)))));
});

async function fromCache(url) {
  try {
    const cache = await caches.open(name);
    return await cache.match(url);
  } catch {
    return null;
  }
}

async function navigate(request) {
  try {
    return await fetch(request);
  } catch {
    return await fromCache(offline) ?? new Response('Avi is offline. Reconnect and reload this page.', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate' && request.url === scope.href) {
    event.respondWith(navigate(request));
  } else if (assets.has(request.url)) {
    event.respondWith(fromCache(request.url).then((response) => response ?? fetch(request)));
  }
});
