import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { browserSessionDays } from '../shared/browser-session.js';
import { browserAccessBlocked, browserSessions, retryBrowserRevocations, revokeBrowserSessions } from './database.js';
import { ORPC_PROTOCOL } from '../shared/orpc.js';
import { attachDesktopBridge, projectEvent } from './web-desktop-bridge.js';
import { startup } from './cli/options.js';

const contentTypes = new Map(Object.entries({
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}));
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; '),
};
const digest = (value) => createHash('sha256').update(value).digest('hex');
const notFound = () => new Response('Not found', { status: 404, headers });

export function closeAtExpiry(client, expiresAt, close) {
  let timer;
  const checkExpiry = () => {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return close();
    // 2026-12-26: Node treats delays above the signed 32-bit limit as one millisecond.
    timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
  };
  checkExpiry();
  client.once('close', () => clearTimeout(timer));
}

export class WebDesktop {
  constructor({ getPort, invoke, validateUploads }) {
    this.getPort = getPort;
    this.invoke = invoke;
    this.validateUploads = validateUploads;
    this.pairing = null;
    this.connections = new Map();
    try {
      retryBrowserRevocations();
    } catch (error) {
      console.warn(error.message);
    }
  }

  state() {
    return {
      sessions: browserSessions.count.get(Date.now()).count,
      pendingUntil: this.pairing?.expiresAt > Date.now() ? this.pairing.expiresAt : null,
    };
  }

  createPairing(origin) {
    if (!startup.browser) throw new Error('Browser access is disabled by --no-remote-browser.');
    const port = this.getPort();
    if (!port) throw new Error('Turn on Local Remote Control first.');
    const url = URL.parse(origin);
    const local = origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
    if (!url || url.origin !== origin || (!local && url.protocol !== 'https:')) {
      throw new Error('Use the local browser address or a dedicated HTTPS origin without a path.');
    }
    retryBrowserRevocations();
    browserSessions.prune.run(Date.now());
    if (this.state().sessions >= 16) throw new Error('Disconnect existing browsers before pairing another.');
    const code = randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + 5 * 60_000;
    this.pairing = { origin, digest: digest(code), expiresAt };
    return { code, expiresAt };
  }

  async handleRequest(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/desktop/pair' && request.method === 'POST') {
      const body = await request.json().catch(() => null);
      const origin = request.headers.get('origin');
      const pending = this.pairing;
      if (!pending || pending.expiresAt <= Date.now() || pending.origin !== origin
        || request.headers.get('content-type')?.split(';')[0] !== 'application/json'
        || typeof body?.code !== 'string' || digest(body.code) !== pending.digest) {
        return new Response('Invalid or expired pairing code.', { status: 401, headers });
      }
      this.pairing = null;
      const token = randomBytes(32).toString('base64url');
      const id = digest(token);
      const expiresAt = Date.now() + browserSessionDays * 86_400_000;
      browserSessions.save.run(id, origin, expiresAt, Number(startup.fullAccess));
      return Response.json({ token, expiresAt }, { headers });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return notFound();
    if (pathname === '/desktop') return new Response(null, { status: 308, headers: { Location: '/desktop/' } });
    const entry = pathname === '/desktop/';
    const offline = pathname === '/desktop/offline.html';
    const phoneAsset = pathname === '/desktop/sw.js' || pathname === '/desktop/manifest.webmanifest';
    if (!entry && !offline && !phoneAsset && !/^\/desktop\/assets\/[\w.-]+$/.test(pathname)) return notFound();
    const type = entry || offline ? 'text/html; charset=utf-8' : contentTypes.get(extname(pathname));
    if (!type) return notFound();
    const file = entry ? 'index.html' : pathname.slice('/desktop/'.length);
    try {
      const bytes = await readFile(new URL(`../../dist/${file}`, import.meta.url));
      return new Response(request.method === 'HEAD' ? null : bytes, {
        headers: { ...headers, 'Content-Type': type },
      });
    } catch (error) {
      if (error.code === 'ENOENT') return notFound();
      return new Response('Renderer unavailable.', { status: 500, headers });
    }
  }

  upgrade(server, request, socket, head, protocols) {
    const credential = protocols.find((value) => /^avi-desktop\.[\w-]{43}$/.test(value));
    const id = credential && digest(credential.slice('avi-desktop.'.length));
    const origin = request.headers.origin;
    let session;
    if (id && origin && !browserAccessBlocked(id)) {
      try {
        session = browserSessions.find.get(id, origin, Date.now());
      } catch {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        return;
      }
    }
    // 2026-12-28: Browsers hide upgrade HTTP status. Signal a revoked session without attaching a bridge.
    if (!session && id && origin && protocols.includes('avi-resume') && protocols.includes(ORPC_PROTOCOL)) {
      server.handleUpgrade(request, socket, head, (client) => {
        client.close(browserAccessBlocked(id) ? 4002 : 4001, 'Browser session ended');
      });
      return;
    }
    const clients = this.connections.get(id) ?? new Map();
    if (!session || clients.size >= 4 || !protocols.includes(ORPC_PROTOCOL)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    server.handleUpgrade(request, socket, head, (client) => {
      const publish = attachDesktopBridge(client, {
        invoke: this.invoke,
        draftScope: digest(`draft:${id}`),
        // 2026-12-26: Restarting with full access must not promote a previously restricted browser.
        fullAccess: session.fullAccess === 1 && startup.fullAccess === true,
        headless: startup.headless,
        validateUploads: this.validateUploads,
        active: () => this.connections.get(id) === clients && session.expiresAt > Date.now(),
        disconnect: () => this.revoke(id),
      });
      this.connections.set(id, clients);
      clients.set(client, { publish, expiresAt: session.expiresAt });
      client.once('close', () => {
        clients.delete(client);
        if (!clients.size && this.connections.get(id) === clients) this.connections.delete(id);
      });
      closeAtExpiry(client, session.expiresAt, () => client.close(4001, 'Browser session ended'));
    });
  }

  publish(channel, payload) {
    if (!this.connections.size) return;
    const event = projectEvent(channel, payload);
    if (!event) return;
    const now = Date.now();
    for (const clients of this.connections.values()) {
      for (const { publish, expiresAt } of clients.values()) {
        if (expiresAt > now) publish(event);
      }
    }
  }

  revoke(id) {
    let confirmed = false;
    try {
      revokeBrowserSessions(id);
      confirmed = true;
    } finally {
      const ids = id ? [id] : this.connections.keys();
      for (const key of ids) {
        const clients = this.connections.get(key);
        this.connections.delete(key);
        for (const client of clients?.keys() ?? []) {
          if (confirmed) client.close(4001, 'Browser session ended');
          else client.close(4002, 'Revocation not confirmed');
        }
      }
    }
  }

  revokeAll() {
    this.pairing = null;
    this.revoke();
  }

  close() {
    // 2026-12-26: The server terminates sockets on shutdown. Only revocation sends a logout.
    this.pairing = null;
    this.connections.clear();
  }
}
