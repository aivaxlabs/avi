import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { OpenCodePush } from './remote-opencode-push.js';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import {
  filePathToAttachment,
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspacePath,
  searchWorkspaceFiles,
} from './files.js';
import { reviewGitWorkspace } from './git-review.js';
import { attachmentContentSizeLimit } from '../shared/attachments.js';
import { directivesToMarkdown } from '../shared/directive-markdown.js';

const OPENCODE_COMPAT_VERSION = '2.4.3';
const MY_MODELS_PROVIDER = {
  id: 'avi-my-models',
  name: 'My Models',
  activation: 'enabled',
  package: 'avi',
};
const OPENCODE_PAIRING_PATH = /^\/auth\/connect\/([A-Za-z0-9_-]+)$/;
const OPENCODE_UPLOAD_ROOT = resolve(join(tmpdir(), 'avi-opencode-uploads'));
const MAX_FS_WRITE_BYTES = 10 * 1024 * 1024;
const MAX_TRACKED_MESSAGE_IDS = 1024;
const INLINE_TEXT_ATTACHMENT_LIMIT = 64 * 1024;
const TEXT_ATTACHMENT_EXTS = new Set([
  '.css', '.csv', '.html', '.js', '.json', '.jsx', '.log', '.md', '.mjs',
  '.sql', '.ts', '.tsx', '.txt', '.xml', '.yaml', '.yml',
]);

export function isOpenCodePath(path) {
  return path === '/opencode' || path.startsWith('/opencode/')
    || path === '/openapi.json'
    || path.startsWith('/api/') || path.startsWith('/global/') || OPENCODE_PAIRING_PATH.test(path);
}
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const PAIRING_CODE_TTL_SECONDS = 300;
const MAX_PAIRING_CODES = 64;
const MAX_DECOMPRESSED_BODY_BYTES = 16 * 1024 * 1024;
const SSE_HEARTBEAT_MS = 15_000;
const WWW_AUTHENTICATE = 'Basic realm="Secure Area"';

const MIME_BY_EXT = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
  '.jsx': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

const AVI_AGENTS = [
  {
    id: 'build',
    name: 'Build',
    description: 'Default Avi coding agent with full tool execution.',
    mode: 'primary',
    hidden: false,
    request: { settings: {}, headers: {}, body: {} },
    permissions: [],
  },
  {
    id: 'plan',
    name: 'Plan',
    description: 'Avi Plan mode: read-only investigation and planning.',
    mode: 'primary',
    hidden: false,
    request: { settings: {}, headers: {}, body: {} },
    permissions: [],
  },
  {
    id: 'ultra',
    name: 'Ultra',
    description: 'Avi Ultra orchestration mode for multi-agent execution.',
    mode: 'primary',
    hidden: false,
    request: { settings: {}, headers: {}, body: {} },
    permissions: [],
  },
];

const OPENCODE_OPENAPI_SPEC = {
  openapi: '3.1.0',
  info: {
    title: 'Avi OpenCode V2 Compatibility API',
    version: OPENCODE_COMPAT_VERSION,
  },
  paths: {
    '/api/experimental/fs/write': {
      post: {
        parameters: [
          { name: 'path', in: 'query', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/octet-stream': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        },
        responses: {
          '200': {
            description: 'File written',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    location: { type: 'object', properties: { directory: { type: 'string' } } },
                    data: {
                      type: 'object',
                      properties: {
                        path: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/session/{sessionID}': {
      patch: {
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  archived: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: { '204': { description: 'Updated' } },
      },
    },
    '/api/session/{sessionID}/diff': {
      get: {
        responses: { '200': { description: 'Session diff' } },
      },
    },
  },
};

function trackBoundedSet(set, value, limit = MAX_TRACKED_MESSAGE_IDS) {
  set.add(value);
  while (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function isPathInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function decodeDataUrl(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma < 5 || !dataUrl.startsWith('data:')) return null;
  const meta = dataUrl.slice(5, comma);
  const payload = dataUrl.slice(comma + 1);
  const parts = meta.split(';').filter(Boolean);
  const isBase64 = parts.at(-1)?.toLowerCase() === 'base64';
  const mime = parts[0] && parts[0].includes('/') ? parts[0].toLowerCase() : 'application/octet-stream';
  const buffer = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(safeDecodeURIComponent(payload), 'utf8');
  return { mime, buffer };
}

function buildAviAttachmentFromDataUrl(file, index) {
  const decoded = decodeDataUrl(file.uri);
  if (!decoded) return null;
  const mime = (typeof file.mime === 'string' && file.mime.includes('/') ? file.mime.toLowerCase() : decoded.mime);
  const name = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : `attachment-${index + 1}`;
  const size = decoded.buffer.length;
  const base64 = decoded.buffer.toString('base64');
  const dataUrl = `data:${mime};base64,${base64}`;
  const ext = extname(name).toLowerCase();

  if (mime.startsWith('image/')) {
    return { id: randomUUID(), name, mime, size, kind: 'image_url', dataUrl };
  }
  if (mime.startsWith('video/')) {
    return { id: randomUUID(), name, mime, size, kind: 'video_url', dataUrl };
  }
  if (mime === 'audio/mpeg' || mime === 'audio/mp3' || ext === '.mp3') {
    return { id: randomUUID(), name, mime: 'audio/mpeg', size, kind: 'input_audio', base64, format: 'mp3' };
  }
  if (mime === 'audio/wav' || mime === 'audio/x-wav' || ext === '.wav') {
    return { id: randomUUID(), name, mime: 'audio/wav', size, kind: 'input_audio', base64, format: 'wav' };
  }
  if ((mime.startsWith('text/') || TEXT_ATTACHMENT_EXTS.has(ext)) && size <= INLINE_TEXT_ATTACHMENT_LIMIT) {
    return { id: randomUUID(), name, mime, size, kind: 'text_inline', text: decoded.buffer.toString('utf8') };
  }
  return { id: randomUUID(), name, mime, size, kind: 'file', dataUrl };
}

function resolveFileUriPath(uri) {
  try {
    return resolve(fileURLToPath(uri));
  } catch {
    const stripped = uri.replace(/^file:\/\//i, '');
    const decoded = safeDecodeURIComponent(stripped);
    if (/^\/[A-Za-z]:\//.test(decoded)) return resolve(decoded.slice(1));
    return resolve(decoded);
  }
}

function mapAviUserPayload(message) {
  const files = [];
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  for (const attachment of attachments) {
    if (!attachment || attachment.kind === 'context_marker') continue;

    let bytes;
    if (typeof attachment.dataUrl === 'string') {
      bytes = decodeDataUrl(attachment.dataUrl)?.buffer;
    } else if (typeof attachment.base64 === 'string') {
      bytes = Buffer.from(attachment.base64, 'base64');
    } else if (typeof attachment.text === 'string') {
      bytes = Buffer.from(attachment.text, 'utf8');
    } else if (typeof attachment.path === 'string' && isAbsolute(attachment.path)) {
      // Bound the read on the open file so changes to its size cannot inflate the SSE frame.
      try {
        const fd = openSync(attachment.path, constants.O_RDONLY | constants.O_NONBLOCK);
        try {
          const file = fstatSync(fd);
          if (!file.isFile() || file.size > attachmentContentSizeLimit) continue;
          bytes = Buffer.alloc(file.size);
          let offset = 0;
          while (offset < bytes.length) {
            const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
            if (count === 0) break;
            offset += count;
          }
          bytes = bytes.subarray(0, offset);
        } finally {
          closeSync(fd);
        }
      } catch {
        continue;
      }
    }
    if (!bytes || bytes.length > attachmentContentSizeLimit) continue;

    files.push({
      ...(typeof attachment.name === 'string' && attachment.name ? { name: attachment.name } : {}),
      mime: typeof attachment.mime === 'string' && attachment.mime ? attachment.mime : 'application/octet-stream',
      source: { type: 'inline' },
      data: bytes.toString('base64'),
    });
  }
  return {
    text: String(message.content ?? ''),
    ...(files.length > 0 ? { files } : {}),
  };
}

function inboxDelivery(message) {
  if (message.status === 'steered') return 'steer';
  if (message.status === 'queued') return 'queue';
  return null;
}

function toUnixMs(value, fallback = Date.now()) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizePosixPath(value) {
  return String(value ?? '').replaceAll('\\', '/');
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) cookies[name] = val;
  }
  return cookies;
}

function sessionCookieName(host) {
  try {
    const port = host ? new URL(`http://${host}`).port : '';
    return port ? `opencode_session_${port}` : 'opencode_session';
  } catch {
    return 'opencode_session';
  }
}

function isAllowedCorsOrigin(origin, host) {
  if (!origin) return false;
  if (origin === 'oc://renderer' || origin === 'tauri://localhost') return true;
  try {
    const parsed = new URL(origin);
    if (host && parsed.host === host) return true;
    if (['localhost', '127.0.0.1', '[::1]', 'tauri.localhost'].includes(parsed.hostname)) return true;
    if (parsed.protocol === 'https:' && (parsed.hostname === 'opencode.ai' || parsed.hostname.endsWith('.opencode.ai'))) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function corsHeaders(request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  const headers = {
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers':
      'Authorization, Content-Type, Accept, X-OpenCode-Directory, X-OpenCode-Capabilities, X-OpenCode-Ticket',
    'access-control-expose-headers': 'Content-Type, Content-Length, Content-Range, Accept-Ranges',
    'access-control-max-age': '86400',
  };
  if (origin && isAllowedCorsOrigin(origin, host)) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
    headers.vary = 'Origin';
  } else if (!origin) {
    headers['access-control-allow-origin'] = '*';
  }
  return headers;
}

function jsonResponse(request, data, status = 200, extraHeaders = {}) {
  return Response.json(data, {
    status,
    headers: {
      ...corsHeaders(request),
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function emptyResponse(request, status = 204, extraHeaders = {}) {
  return new Response(null, {
    status,
    headers: {
      ...corsHeaders(request),
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function taggedError(request, tag, message, status, extra = {}, extraHeaders = {}) {
  return jsonResponse(request, { _tag: tag, message, ...extra }, status, extraHeaders);
}

function signSessionExpiry(secret, expires) {
  const key = createHmac('sha256', secret).update('opencode-session-v1').digest();
  return createHmac('sha256', key).update(expires).digest('base64url');
}

function decodeBasicToken(encoded) {
  try {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator === -1) return null;
    return {
      username: decoded.slice(0, separator),
      password: decoded.slice(separator + 1),
    };
  } catch {
    return null;
  }
}

function parseJsonObjectSafe(text) {
  if (typeof text !== 'string' || !text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { raw: text };
  } catch {
    return { raw: text };
  }
}

function projectIdForPath(directory) {
  const normalized = resolve(directory || homedir());
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return `prj_${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

function mapToolState(segment) {
  const input = parseJsonObjectSafe(segment.argumentsText);
  const metadata = {
    ...(segment.invocationGoal ? { title: segment.invocationGoal } : {}),
    ...(segment.isMcp ? { isMcp: true, mcpServerName: segment.mcpServerName ?? null } : {}),
  };

  if (segment.status === 'error') {
    const message = String(segment.resultText ?? 'Tool execution failed.');
    return {
      status: 'error',
      input,
      error: {
        type: segment.errorKind || 'tool_error',
        message,
      },
      ...(segment.resultText !== undefined
        ? { content: [{ type: 'text', text: String(segment.resultText ?? '') }] }
        : {}),
      metadata,
    };
  }

  if (segment.status === 'completed' || Object.hasOwn(segment, 'resultText')) {
    const content = [{ type: 'text', text: String(segment.resultText ?? '') }];
    return {
      status: 'completed',
      input,
      content,
      metadata,
    };
  }

  return {
    status: 'running',
    input,
    metadata,
  };
}

function mapUsage(usage) {
  if (!usage || typeof usage !== 'object') {
    return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  }
  return {
    input: Number(usage.inputTokens) || 0,
    output: Number(usage.outputTokens) || 0,
    reasoning: Number(usage.reasoningTokens) || 0,
    cache: {
      read: Number(usage.cachedInputTokens) || 0,
      write: 0,
    },
  };
}

function mapAviModeToAgent(workMode, ultraMode) {
  if (workMode === 'plan') return 'plan';
  if (ultraMode) return 'ultra';
  return 'build';
}

function mapAgentToAviModes(agentId) {
  if (agentId === 'plan') return { workMode: 'plan', ultraMode: false };
  if (agentId === 'ultra') return { workMode: null, ultraMode: true };
  return { workMode: null, ultraMode: false };
}

function mapMcpStatus(server) {
  const raw = String(server?.status ?? '').toLowerCase();
  if (server?.enabled === false || raw === 'disabled') return { status: 'disabled' };
  if (raw === 'connected' || raw === 'ready' || raw === 'running') return { status: 'connected' };
  if (raw === 'needs_auth' || raw === 'auth_required' || raw === 'unauthorized') {
    return { status: 'needs_auth', error: String(server?.error ?? 'Authentication required') };
  }
  if (raw === 'error' || raw === 'failed') {
    return { status: 'failed', error: String(server?.error ?? 'Connection failed') };
  }
  return { status: 'pending' };
}

export class OpenCodeTransport {
  constructor({
    chatRunner,
    providerRegistry,
    getPreferences,
    getApiKeys,
    isAuthorized,
    invokeApplicationRequest,
    subscribeChatEvents = () => () => {},
    onSeen = () => {},
    resolveConversationProjectPath = () => null,
    getPort = () => null,
    appVersion = '0.0.0',
    fsOps = null,
    pushStore,
    pushEnabled = () => true,
  }) {
    this.chatRunner = chatRunner;
    this.providerRegistry = providerRegistry;
    this.getPreferences = getPreferences;
    this.getApiKeys = getApiKeys;
    this.isAuthorized = isAuthorized;
    this.invokeApplicationRequest = invokeApplicationRequest;
    this.subscribeChatEvents = subscribeChatEvents;
    this.onSeen = onSeen;
    this.resolveConversationProjectPath = resolveConversationProjectPath;
    this.getPort = getPort;
    this.appVersion = appVersion;
    this.fsOps = {
      listWorkspaceDirectory,
      searchWorkspaceFiles,
      readWorkspaceFile,
      resolveWorkspacePath,
      reviewGitWorkspace,
      filePathToAttachment,
      mkdir,
      writeFile,
      stat,
      readFile,
      ...(fsOps ?? {}),
    };
    this.uploadRoot = OPENCODE_UPLOAD_ROOT;

    this.pairingCodes = new Map();
    this.projectIdToPath = new Map();
    this.projectMetaOverrides = new Map();
    this.sessionOverrides = new Map();
    this.createdSessions = new Map();
    this.subscribers = new Set();
    this.durableSequences = new Map();
    this.streamProjection = new Map();
    this.completedAssistantMessageIds = new Set();
    this.inboxDeliveries = new Map();
    this.emittedInboxDeliveredIds = new Set();
    this.activeRunSessionIds = new Set();
    this.pendingCompactions = new Map();
    this.compactionCheckpoints = new Map();
    this.knownTitles = new Map();
    this.failedRuns = new Set();
    this.pushEnabled = pushEnabled;
    this.push = new OpenCodePush(pushStore, () => this.activeApiKeys());

    this.unsubscribeChat = this.subscribeChatEvents((event) => {
      this.handleAviChatEvent(event);
    });
  }

  closeStreams() {
    this.push.stop();
    for (const subscriber of [...this.subscribers]) subscriber.close();
    this.subscribers.clear();
  }

  close() {
    this.unsubscribeChat?.();
    this.unsubscribeChat = null;
    this.closeStreams();
  }

  activeApiKeys() {
    const now = Date.now();
    return (this.getApiKeys?.() ?? []).filter(
      (key) => !key.expiresAt || new Date(key.expiresAt).getTime() > now,
    );
  }

  sessionSigningKey(token) {
    if (typeof token !== 'string' || !token) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const expires = Number(parts[0]);
    if (!Number.isSafeInteger(expires) || expires * 1000 <= Date.now()) return false;
    const actual = Buffer.from(parts[1]);
    return this.activeApiKeys().find((key) => {
      const expected = Buffer.from(signSessionExpiry(key.value, parts[0]));
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    });
  }

  verifyCredentialSecret(secret) {
    if (typeof secret !== 'string' || !secret) return false;
    return this.isAuthorized(`Bearer ${secret}`) || Boolean(this.sessionSigningKey(secret));
  }

  extractAuthSecret(request, url) {
    const authToken = url.searchParams.get('auth_token');
    if (authToken) {
      const decoded = decodeBasicToken(authToken);
      if (decoded && (!decoded.username || decoded.username === 'opencode')) return decoded.password;
      return authToken;
    }

    const header = request.headers.get('authorization') ?? '';
    const basicMatch = /^Basic\s+(.+)$/i.exec(header);
    if (basicMatch) {
      const decoded = decodeBasicToken(basicMatch[1].trim());
      if (decoded && (!decoded.username || decoded.username === 'opencode')) return decoded.password;
      return null;
    }

    const bearerMatch = /^Bearer\s+(.+)$/i.exec(header);
    if (bearerMatch) return bearerMatch[1].trim();

    const cookies = parseCookies(request.headers.get('cookie'));
    const host = request.headers.get('host');
    const cookieToken = cookies[sessionCookieName(host)] ?? cookies.opencode_session;
    if (cookieToken) {
      const origin = request.headers.get('origin');
      if (origin && host) {
        try {
          if (new URL(origin).host !== host) return null;
        } catch {
          return null;
        }
      }
      return cookieToken;
    }

    return null;
  }

  isRequestAuthorized(request, url) {
    const secret = this.extractAuthSecret(request, url);
    if (!secret) return false;
    return this.verifyCredentialSecret(secret);
  }

  unauthorizedResponse(request) {
    const mode = request.headers.get('sec-fetch-mode');
    const challenge = !mode || mode === 'navigate';
    return taggedError(
      request,
      'UnauthorizedError',
      'Authentication required',
      401,
      {},
      challenge ? { 'www-authenticate': WWW_AUTHENTICATE } : {},
    );
  }

  async readJsonBody(request) {
    const raw = Buffer.from(await request.arrayBuffer());
    if (raw.length === 0) return {};
    let decoded = raw;
    const encoding = (request.headers.get('content-encoding') ?? '').toLowerCase();
    if (encoding.includes('gzip')) {
      decoded = gunzipSync(raw, { maxOutputLength: MAX_DECOMPRESSED_BODY_BYTES });
    }
    const text = decoded.toString('utf8').trim();
    if (!text) return {};
    return JSON.parse(text);
  }

  registerProjectPath(directory) {
    const resolved = resolve(directory || homedir());
    const id = projectIdForPath(resolved);
    this.projectIdToPath.set(id, resolved);
    return { id, directory: resolved };
  }

  resolveLocationDirectory(request, url) {
    const fromQuery = url.searchParams.get('location[directory]') ?? url.searchParams.get('directory');
    const fromHeader = request.headers.get('x-opencode-directory');
    const raw = fromQuery || (fromHeader ? safeDecodeURIComponent(fromHeader) : '') || homedir();
    const directory = resolve(raw);
    this.registerProjectPath(directory);
    return directory;
  }

  locationRef(directory) {
    return { directory: resolve(directory || homedir()) };
  }

  locationInfo(directory) {
    const { id, directory: resolved } = this.registerProjectPath(directory);
    return {
      directory: resolved,
      project: {
        id,
        directory: resolved,
        canonical: resolved,
      },
    };
  }

  splitModelId(aviModelId) {
    if (typeof aviModelId !== 'string' || !aviModelId) return null;
    const models = this.providerRegistry?.listModels?.() ?? [];
    const exact = models.find((item) => item.id === aviModelId);
    if (exact) {
      const providerID = exact.providerId || (exact.id.startsWith('@') ? 'avi-router' : 'avi');
      const prefix = `${providerID}:`;
      const id = exact.id.startsWith(prefix) ? exact.id.slice(prefix.length) : exact.id;
      return { providerID, id };
    }
    if (aviModelId.startsWith('@')) return { providerID: 'avi-router', id: aviModelId };
    const sep = aviModelId.indexOf(':');
    if (sep > 0) return { providerID: aviModelId.slice(0, sep), id: aviModelId.slice(sep + 1) };
    return { providerID: 'avi', id: aviModelId };
  }

  resolveAviModelId(modelRef) {
    if (!modelRef) return this.defaultAviModelId();
    const models = this.providerRegistry?.listModels?.() ?? [];
    if (typeof modelRef === 'string') {
      const match = models.find((item) => item.id === modelRef || item.modelId === modelRef);
      return match?.id ?? modelRef;
    }
    const providerID = typeof modelRef.providerID === 'string' ? modelRef.providerID : '';
    const modelId = typeof modelRef.id === 'string' ? modelRef.id : '';
    if (!modelId) return this.defaultAviModelId();
    if (providerID === 'avi-router' && modelId.startsWith('@')) {
      const routerMatch = models.find((item) => item.id === modelId);
      if (routerMatch) return routerMatch.id;
    }
    const qualified = providerID ? `${providerID}:${modelId}` : modelId;
    const exact = models.find((item) => item.id === qualified)
      ?? models.find((item) => item.id === modelId)
      ?? models.find((item) => item.providerId === providerID && item.modelId === modelId)
      ?? models.find((item) => item.providerName === providerID && item.id === `${item.providerId}:${modelId}`);
    return exact?.id ?? qualified;
  }

  defaultAviModelId() {
    const prefs = this.getPreferences?.() ?? {};
    const models = this.providerRegistry?.listModels?.() ?? [];
    if (prefs.lastModel && models.some((item) => item.id === prefs.lastModel)) return prefs.lastModel;
    return prefs.lastModel || models[0]?.id || '';
  }

  mapModelInfo(aviModel) {
    const providerID = aviModel.providerId || (aviModel.id.startsWith('@') ? 'avi-router' : 'avi');
    const prefix = `${providerID}:`;
    const id = aviModel.id.startsWith(prefix) ? aviModel.id.slice(prefix.length) : aviModel.id;
    const inputCaps = ['text'];
    if (
      aviModel.capabilities?.images
      || aviModel.capabilities?.image
      || aviModel.capabilities?.vision
      || aviModel.vision
    ) {
      inputCaps.push('image');
    }
    if (aviModel.capabilities?.audio) inputCaps.push('audio');
    if (
      aviModel.capabilities?.pdfFiles
      || aviModel.capabilities?.pdf
      || aviModel.capabilities?.files
    ) {
      inputCaps.push('pdf');
    }

    const efforts = Array.isArray(aviModel.reasoning)
      ? aviModel.reasoning
      : Array.isArray(aviModel.reasoningEfforts)
        ? aviModel.reasoningEfforts
        : Array.isArray(aviModel.capabilities?.reasoningEfforts)
          ? aviModel.capabilities.reasoningEfforts
          : [];

    const contextLimit = Math.trunc(Number(aviModel.context?.input)) || 128_000;
    const outputLimit = Math.trunc(Number(aviModel.context?.output)) || 16_384;

    return {
      id,
      modelID: aviModel.modelId || id,
      providerID: aviModel.providerName || providerID,
      type: 'chat',
      name: aviModel.name || aviModel.modelId || id,
      capabilities: {
        tools: true,
        input: inputCaps,
        output: ['text'],
        temperature: true,
      },
      variants: efforts.map((effort) => ({ id: String(effort) })),
      time: { released: 0 },
      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: 'active',
      enabled: aviModel.enabled !== false,
      limit: {
        context: contextLimit,
        input: contextLimit,
        output: outputLimit,
      },
    };
  }

  listProviders() {
    const models = this.providerRegistry?.listModels?.() ?? [];
    const byId = new Map();
    if (models.length) byId.set(MY_MODELS_PROVIDER.id, MY_MODELS_PROVIDER);
    for (const model of models) {
      const id = model.providerId || (model.id.startsWith('@') ? 'avi-router' : 'avi');
      if (byId.has(id)) continue;
      byId.set(id, {
        id,
        name: model.providerName || (id === 'avi-router' ? 'Avi Router' : id),
        activation: 'enabled',
        package: model.interface || 'avi',
      });
    }
    return [...byId.values()];
  }

  mapConversationToSession(conversation, activeRuns = null) {
    const projectPath = resolve(conversation.projectPath || homedir());
    const { id: projectID } = this.registerProjectPath(projectPath);
    const override = this.sessionOverrides.get(conversation.id);
    const modelId = override?.modelId ?? conversation.model ?? this.defaultAviModelId();
    const splitModel = this.splitModelId(modelId);
    const variant = override?.reasoningEffort ?? conversation.lastReasoningEffort ?? undefined;
    const agent = override?.agent ?? mapAviModeToAgent(
      conversation.orchestrationMode === 'plan' ? 'plan' : null,
      conversation.orchestrationMode === 'ultra',
    );
    const created = toUnixMs(conversation.createdAt);
    const updated = toUnixMs(conversation.updatedAt, created);
    const running = activeRuns ? activeRuns.has(conversation.id) : false;
    const idle = toUnixMs(conversation.lastMessageUpdatedAt, null);
    const viewed = toUnixMs(conversation.lastSeenAt, null);

    return {
      id: conversation.id,
      ...(conversation.conversationType === 'subagent' && conversation.parentConversationId
        ? { parentID: conversation.parentConversationId }
        : {}),
      projectID,
      agent,
      ...(splitModel
        ? {
            model: {
              id: splitModel.id,
              providerID: splitModel.providerID,
              ...(variant ? { variant } : {}),
            },
          }
        : {}),
      cost: 0,
      tokens: {
        input: Number(conversation.contextTokens) || 0,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
      time: {
        created,
        updated,
        ...(running ? { busy: updated } : idle !== null ? { idle } : {}),
        ...(viewed !== null ? { viewed } : {}),
        ...(conversation.archivedAt ? { archived: toUnixMs(conversation.archivedAt) } : {}),
      },
      title: conversation.title || 'New chat',
      location: { directory: projectPath },
    };
  }

  mapAviMessageToOpenCode(message, fallbackModel = null, conversation = null) {
    const created = toUnixMs(message.createdAt);
    if (message.role === 'user') {
      return {
        id: message.id,
        type: 'user',
        time: { created },
        ...mapAviUserPayload(message),
      };
    }

    const segments = Array.isArray(message.segments) ? message.segments : [];
    if (message.role === 'system') {
      const compression = segments.find((segment) => segment?.type === 'context-compression');
      if (!compression) return null;
      const completedAt = message.status !== 'streaming' ? toUnixMs(message.updatedAt, created) : undefined;
      const isError = message.status === 'error' || message.status === 'aborted' || Boolean(compression.error);
      const summaryText = message.status === 'completed'
        ? (this.compactionCheckpoints.get(message.conversationId || conversation?.id)
          || conversation?.contextCheckpoint
          || 'Context compacted.')
        : undefined;
      return {
        id: message.id,
        type: 'compaction',
        status: message.status === 'streaming' ? 'running' : isError ? 'failed' : 'completed',
        reason: 'manual',
        ...(summaryText ? { summary: summaryText } : {}),
        time: {
          created,
          ...(completedAt !== undefined ? { completed: completedAt } : {}),
        },
        ...(isError
          ? {
              error: {
                type: 'runtime_error',
                message: String(compression.error || 'Context compression failed.'),
              },
            }
          : {}),
      };
    }

    if (message.role !== 'assistant') return null;

    const splitModel = this.splitModelId(message.model || fallbackModel || this.defaultAviModelId())
      ?? { providerID: 'avi', id: 'default' };
    const agent = mapAviModeToAgent(message.workMode, message.ultraMode);
    const content = [];

    if (segments.length > 0) {
      for (const segment of segments) {
        if (segment.type === 'content') {
          content.push({ type: 'text', text: directivesToMarkdown(segment.text) });
        } else if (segment.type === 'reasoning') {
          content.push({
            type: 'reasoning',
            text: String(segment.text ?? ''),
            time: { created, ...(segment.status === 'completed' ? { completed: toUnixMs(message.updatedAt, created) } : {}) },
          });
        } else if (segment.type === 'tool-call') {
          content.push({
            type: 'tool',
            id: String(segment.callId || segment.id),
            name: String(segment.name || 'tool'),
            executed: segment.status === 'completed' || segment.status === 'error',
            state: mapToolState(segment),
            time: {
              created,
              ran: created,
              ...(segment.status === 'completed' || segment.status === 'error'
                ? { completed: toUnixMs(message.updatedAt, created) }
                : {}),
            },
          });
        }
      }
    } else if (message.content) {
      content.push({ type: 'text', text: directivesToMarkdown(message.content) });
    }

    const finished = message.status !== 'streaming' && message.status !== 'waiting_mcp';
    const errorSegment = segments.findLast((segment) => segment.type === 'error');
    const completedAt = finished ? toUnixMs(message.updatedAt, created) : undefined;

    return {
      id: message.id,
      type: 'assistant',
      time: {
        created,
        ...(completedAt !== undefined ? { streamed: completedAt, completed: completedAt } : {}),
      },
      agent,
      model: {
        id: splitModel.id,
        providerID: splitModel.providerID,
        ...(message.reasoningEffort ? { variant: message.reasoningEffort } : {}),
      },
      content,
      ...(finished
        ? {
            finish: message.status === 'error' ? 'error' : 'stop',
          }
        : {}),
      cost: 0,
      tokens: mapUsage(message.usage),
      ...(errorSegment
        ? {
            error: {
              type: String(errorSegment.code || 'provider_error'),
              message: String(errorSegment.message || 'Assistant execution failed.'),
            },
          }
        : {}),
    };
  }

  mapApprovalToPermission(approval) {
    return {
      id: approval.approvalId,
      sessionID: approval.conversationId,
      action: approval.toolName || 'tool',
      resources: [approval.invocationSummary || approval.workspacePath || '*'],
      save: [approval.toolName || '*'],
      metadata: {
        toolName: approval.toolName,
        invocationSummary: approval.invocationSummary ?? '',
        workspacePath: approval.workspacePath ?? '',
        ...(approval.input !== undefined ? { input: approval.input } : {}),
      },
      message: approval.invocationSummary || `Approve ${approval.toolName}`,
    };
  }

  mapQuestionToForm(pending) {
    const questions = Array.isArray(pending.questions) ? pending.questions : [];
    const fields = questions.map((question, index) => {
      const options = Array.isArray(question.options)
        ? question.options.map((label, optionIndex) => ({
            value: String(label),
            label: String(label),
            ...(question.optionDescriptions?.[optionIndex]
              ? { description: String(question.optionDescriptions[optionIndex]) }
              : {}),
          }))
        : [];

      if (question.type === 'multiple_choice') {
        return {
          key: `q_${index}`,
          title: `Question ${index + 1}`,
          description: String(question.question ?? ''),
          required: true,
          type: 'multiselect',
          options,
          custom: true,
        };
      }

      return {
        key: `q_${index}`,
        title: `Question ${index + 1}`,
        description: String(question.question ?? ''),
        required: true,
        type: 'string',
        ...(options.length > 0 ? { options } : {}),
        custom: true,
      };
    });

    if (fields.length === 0) {
      fields.push({
        key: 'q_0',
        title: 'Question',
        description: 'Respond to Avi',
        required: true,
        type: 'string',
        custom: true,
      });
    }

    return {
      id: pending.questionId,
      sessionID: pending.conversationId,
      title: 'Avi Question',
      metadata: { kind: 'question' },
      fields,
    };
  }

  nextDurable(sessionID) {
    const next = (this.durableSequences.get(sessionID) ?? 0) + 1;
    this.durableSequences.set(sessionID, next);
    return { aggregateID: sessionID, seq: next, version: 1 };
  }

  emitEvent(type, data, { directory = null, durableSessionID = null } = {}) {
    if (this.pushEnabled()) {
      try {
        this.push.publish(type, data, directory, this.knownTitles.get(data.sessionID));
      } catch {
        console.warn('OpenCode Mobile notification storage unavailable.');
      }
    }
    if (this.subscribers.size === 0) return;
    const event = {
      id: `evt_${randomUUID().replaceAll('-', '')}`,
      created: Date.now(),
      type,
      ...(directory ? { location: { directory: resolve(directory) } } : {}),
      ...(durableSessionID ? { durable: this.nextDurable(durableSessionID) } : {}),
      data,
    };
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const subscriber of this.subscribers) {
      if (subscriber.types && !subscriber.types.has(type)) continue;
      subscriber.send(frame);
    }
  }

  publishSessionViewed(sessionID, idle) {
    if (this.activeRunSessionIds.has(sessionID)) return;
    this.emitEvent('session.viewed', { sessionID, idle }, {
      directory: this.conversationDirectory(sessionID),
      durableSessionID: sessionID,
    });
  }

  conversationDirectory(conversationId) {
    const path = this.resolveConversationProjectPath?.(conversationId);
    return resolve(path || homedir());
  }

  handleAviChatEvent(event) {
    if (!event || typeof event !== 'object' || !event.conversationId) return;
    const sessionID = event.conversationId;
    const directory = this.conversationDirectory(sessionID);

    if (event.type === 'run-state') {
      if (event.running) {
        this.failedRuns.delete(sessionID);
        this.activeRunSessionIds.add(sessionID);
        this.emitEvent('session.execution.started', { sessionID }, { directory, durableSessionID: sessionID });
        this.emitEvent('session.status', { sessionID, status: { type: 'busy' } }, { directory });
      } else {
        const wasRunning = this.activeRunSessionIds.delete(sessionID);
        const failed = this.failedRuns.delete(sessionID);
        this.finalizeProjectedSession(sessionID, directory, event.stoppedByUser ? 'interrupted' : 'succeeded');
        if (event.stoppedByUser) {
          this.emitEvent(
            'session.execution.interrupted',
            { sessionID, reason: 'user' },
            { directory, durableSessionID: sessionID },
          );
        } else if (wasRunning && !failed && !event.sleeping) {
          this.emitEvent('session.execution.succeeded', { sessionID }, { directory, durableSessionID: sessionID });
        }
        this.emitEvent('session.status', { sessionID, status: { type: 'idle' } }, { directory });
        this.emitEvent('session.idle', { sessionID }, { directory });
      }
      return;
    }

    if (event.type === 'conversation' && event.conversation) {
      if (typeof event.conversation.contextCheckpoint === 'string' && event.conversation.contextCheckpoint.trim()) {
        this.compactionCheckpoints.set(sessionID, event.conversation.contextCheckpoint.trim());
      }
      const title = event.conversation.title;
      if (typeof title === 'string' && title && this.knownTitles.get(sessionID) !== title) {
        this.knownTitles.set(sessionID, title);
        this.emitEvent('session.renamed', { sessionID, title }, { directory, durableSessionID: sessionID });
      }
      return;
    }

    if (event.type === 'permission-request') {
      this.emitEvent('permission.asked', this.mapApprovalToPermission(event), { directory });
      return;
    }

    if (event.type === 'permission-resolved' || event.type === 'permission-cancelled') {
      const reply = event.decision === 'allow'
        ? 'once'
        : event.decision === 'allow_all'
          ? 'always'
          : 'reject';
      this.emitEvent(
        'permission.replied',
        { sessionID, requestID: event.approvalId, reply },
        { directory },
      );
      return;
    }

    if (event.type === 'question-request') {
      const form = this.mapQuestionToForm(event);
      this.emitEvent('form.created', { sessionID, id: form.id, form }, { directory });
      return;
    }

    if (event.type === 'question-answered') {
      const answer = Object.fromEntries(event.answers.map((item, index) => [`q_${index}`, item.answer]));
      this.emitEvent('form.replied', { id: event.questionId, sessionID, answer }, { directory });
      return;
    }

    if (event.type === 'question-cancelled') {
      this.emitEvent('form.cancelled', { id: event.questionId, sessionID }, { directory });
      return;
    }

    if (event.type === 'error') {
      trackBoundedSet(this.failedRuns, sessionID);
      this.emitEvent(
        'session.execution.failed',
        { sessionID, error: { type: 'runtime_error', message: String(event.message || 'Execution error') } },
        { directory, durableSessionID: sessionID },
      );
      return;
    }

    if (event.type === 'message-delete') {
      const delivery = this.inboxDeliveries.get(event.messageId);
      this.inboxDeliveries.delete(event.messageId);
      if (event.wasPending || delivery) {
        this.emitEvent('session.inbox.cancelled', { sessionID, inboxID: event.messageId }, {
          directory,
          durableSessionID: sessionID,
        });
      }
      return;
    }

    if (event.type === 'message' && event.message) {
      this.projectMessageEvent(sessionID, directory, event.message, event.previousStatus);
    }
  }

  projectMessageEvent(sessionID, directory, message, previousStatus) {
    if (message.role === 'user') {
      if (message.hidden || this.emittedInboxDeliveredIds.has(message.id)) return;

      const delivery = inboxDelivery(message);
      const previousDelivery = this.inboxDeliveries.get(message.id) ?? inboxDelivery({ status: previousStatus });
      const inboxRef = { sessionID, inboxID: message.id };
      const eventOptions = { directory, durableSessionID: sessionID };

      if (delivery && this.subscribers.size === 0) return;
      if (!previousDelivery && this.subscribers.size > 0) {
        const item = {
          type: 'user',
          payload: mapAviUserPayload(message),
          delivery: delivery ?? 'queue',
        };
        this.emitEvent('session.inbox.enqueued', { ...inboxRef, item }, eventOptions);
      } else if (delivery && delivery !== previousDelivery) {
        this.emitEvent('session.inbox.delivery.changed', { ...inboxRef, delivery }, eventOptions);
      }

      if (delivery) {
        this.inboxDeliveries.set(message.id, delivery);
        if (this.inboxDeliveries.size > MAX_TRACKED_MESSAGE_IDS) {
          this.inboxDeliveries.delete(this.inboxDeliveries.keys().next().value);
        }
      } else {
        this.inboxDeliveries.delete(message.id);
        trackBoundedSet(this.emittedInboxDeliveredIds, message.id);
        this.emitEvent('session.inbox.delivered', inboxRef, eventOptions);
      }
      return;
    }

    if (message.role === 'system') {
      const segments = Array.isArray(message.segments) ? message.segments : [];
      const compression = segments.find((segment) => segment?.type === 'context-compression');
      if (!compression) return;
      const pending = this.pendingCompactions.get(sessionID) ?? {
        inputID: message.id,
        started: false,
        ended: false,
        model: this.splitModelId(this.sessionOverrides.get(sessionID)?.modelId || this.defaultAviModelId())
          ?? { providerID: 'avi', id: 'default' },
      };
      if (!this.pendingCompactions.has(sessionID)) this.pendingCompactions.set(sessionID, pending);
      if (message.status === 'streaming') {
        if (!pending.started) {
          pending.started = true;
          this.emitEvent(
            'session.compaction.started',
            { sessionID, reason: 'manual', inputID: pending.inputID },
            { directory, durableSessionID: sessionID },
          );
        }
        return;
      }
      if (pending.ended) return;
      pending.ended = true;
      if (!pending.started) {
        pending.started = true;
        this.emitEvent(
          'session.compaction.started',
          { sessionID, reason: 'manual', inputID: pending.inputID },
          { directory, durableSessionID: sessionID },
        );
      }
      if (message.status === 'completed') {
        const summaryText = this.compactionCheckpoints.get(sessionID) || 'Context compacted.';
        this.emitEvent(
          'session.compaction.ended',
          {
            sessionID,
            reason: 'manual',
            inputID: pending.inputID,
            text: summaryText,
            model: pending.model,
            cost: 0,
            tokens: {
              input: Number(compression.inputTokens) || 0,
              output: Number(compression.outputTokens) || 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
          },
          { directory, durableSessionID: sessionID },
        );
      } else {
        this.emitEvent(
          'session.compaction.failed',
          {
            sessionID,
            reason: 'manual',
            inputID: pending.inputID,
            error: {
              type: 'runtime_error',
              message: String(compression.error || 'Context compression failed.'),
            },
          },
          { directory, durableSessionID: sessionID },
        );
      }
      this.pendingCompactions.delete(sessionID);
      return;
    }

    if (message.role !== 'assistant') return;

    const finished = message.status !== 'streaming' && message.status !== 'waiting_mcp';
    if (this.completedAssistantMessageIds.has(message.id)) return;

    let state = this.streamProjection.get(message.id);
    if (!state && finished && !this.activeRunSessionIds.has(sessionID)) {
      // Ignore post-run cosmetic updates (e.g. async continuation suggestions or cleared continuations)
      // on already completed assistant messages so we never emit a stray session.step.started (busy).
      trackBoundedSet(this.completedAssistantMessageIds, message.id);
      return;
    }
    const splitModel = this.splitModelId(message.model || this.defaultAviModelId())
      ?? { providerID: 'avi', id: 'default' };
    const agent = mapAviModeToAgent(message.workMode, message.ultraMode);
    const modelRef = {
      id: splitModel.id,
      providerID: splitModel.providerID,
      ...(message.reasoningEffort ? { variant: message.reasoningEffort } : {}),
    };

    if (!state) {
      state = {
        sessionID,
        started: true,
        firstToken: false,
        ended: false,
        ordinal: 0,
        segments: new Map(),
      };
      this.streamProjection.set(message.id, state);
      this.emitEvent(
        'session.step.started',
        {
          sessionID,
          assistantMessageID: message.id,
          agent,
          model: modelRef,
          started: toUnixMs(message.createdAt),
        },
        { directory, durableSessionID: sessionID },
      );
    }

    const segments = Array.isArray(message.segments) ? message.segments : [];
    for (const segment of segments) {
      const segKey = segment.id || `${segment.type}:${segment.sequence ?? 0}`;
      let tracked = state.segments.get(segKey);

      if (segment.type === 'content' || segment.type === 'reasoning') {
        const text = String(segment.text ?? '');
        const kind = segment.type === 'content' ? 'text' : 'reasoning';
        if (!tracked) {
          tracked = { kind, ordinal: state.ordinal++, emittedLength: 0, ended: false };
          state.segments.set(segKey, tracked);
          this.emitEvent(
            `session.${kind}.started`,
            { sessionID, assistantMessageID: message.id, ordinal: tracked.ordinal },
            { directory, durableSessionID: sessionID },
          );
        }
        if (text.length > tracked.emittedLength) {
          if (!state.firstToken) {
            state.firstToken = true;
            this.emitEvent(
              'session.step.first-token',
              { sessionID, assistantMessageID: message.id },
              { directory, durableSessionID: sessionID },
            );
          }
          const delta = text.slice(tracked.emittedLength);
          tracked.emittedLength = text.length;
          this.emitEvent(
            `session.${kind}.delta`,
            { sessionID, assistantMessageID: message.id, ordinal: tracked.ordinal, delta },
            { directory },
          );
        }
        if (!tracked.ended && segment.status === 'completed') {
          tracked.ended = true;
          this.emitEvent(
            `session.${kind}.ended`,
            { sessionID, assistantMessageID: message.id, ordinal: tracked.ordinal, text },
            { directory, durableSessionID: sessionID },
          );
        }
      } else if (segment.type === 'tool-call') {
        const toolId = String(segment.callId || segment.id);
        const toolName = String(segment.name || 'tool');
        if (!tracked) {
          tracked = { kind: 'tool', toolId, called: false, settled: false };
          state.segments.set(segKey, tracked);
          this.emitEvent(
            'session.tool.input.started',
            { sessionID, assistantMessageID: message.id, id: toolId, name: toolName },
            { directory, durableSessionID: sessionID },
          );
        }
        if (!tracked.called) {
          tracked.called = true;
          const argsText = String(segment.argumentsText ?? '');
          this.emitEvent(
            'session.tool.input.ended',
            { sessionID, assistantMessageID: message.id, id: toolId, text: argsText },
            { directory, durableSessionID: sessionID },
          );
          this.emitEvent(
            'session.tool.called',
            {
              sessionID,
              assistantMessageID: message.id,
              id: toolId,
              input: parseJsonObjectSafe(argsText),
              executed: false,
            },
            { directory, durableSessionID: sessionID },
          );
        }
        if (!tracked.settled && (segment.status === 'completed' || segment.status === 'error')) {
          tracked.settled = true;
          const resultText = String(segment.resultText ?? '');
          if (segment.status === 'error') {
            this.emitEvent(
              'session.tool.failed',
              {
                sessionID,
                assistantMessageID: message.id,
                id: toolId,
                error: { type: segment.errorKind || 'tool_error', message: resultText || 'Tool failed' },
                content: [{ type: 'text', text: resultText }],
                executed: true,
              },
              { directory, durableSessionID: sessionID },
            );
          } else {
            this.emitEvent(
              'session.tool.success',
              {
                sessionID,
                assistantMessageID: message.id,
                id: toolId,
                content: [{ type: 'text', text: resultText }],
                executed: true,
              },
              { directory, durableSessionID: sessionID },
            );
          }
        }
      }
    }

    if (message.usage) {
      this.emitEvent(
        'session.usage.updated',
        { sessionID, assistantMessageID: message.id, cost: 0, tokens: mapUsage(message.usage) },
        { directory },
      );
    }

    if (finished && !state.ended) {
      state.ended = true;
      trackBoundedSet(this.completedAssistantMessageIds, message.id);
      for (const segment of segments) {
        const segKey = segment.id || `${segment.type}:${segment.sequence ?? 0}`;
        const tracked = state.segments.get(segKey);
        if (tracked && (tracked.kind === 'text' || tracked.kind === 'reasoning') && !tracked.ended) {
          tracked.ended = true;
          this.emitEvent(
            `session.${tracked.kind}.ended`,
            { sessionID, assistantMessageID: message.id, ordinal: tracked.ordinal, text: String(segment.text ?? '') },
            { directory, durableSessionID: sessionID },
          );
        }
      }
      this.emitEvent(
        'session.step.streamed',
        { sessionID, assistantMessageID: message.id },
        { directory, durableSessionID: sessionID },
      );
      if (message.status === 'error') {
        const errorSeg = segments.findLast((segment) => segment.type === 'error');
        this.emitEvent(
          'session.step.failed',
          {
            sessionID,
            assistantMessageID: message.id,
            error: {
              type: String(errorSeg?.code || 'provider_error'),
              message: String(errorSeg?.message || 'Step failed.'),
            },
            finish: 'error',
            cost: 0,
            tokens: mapUsage(message.usage),
          },
          { directory, durableSessionID: sessionID },
        );
      } else {
        this.emitEvent(
          'session.step.ended',
          {
            sessionID,
            assistantMessageID: message.id,
            finish: 'stop',
            cost: 0,
            tokens: mapUsage(message.usage),
          },
          { directory, durableSessionID: sessionID },
        );
      }
      this.streamProjection.delete(message.id);
    }
  }

  finalizeProjectedSession(sessionID, directory, outcome) {
    for (const [messageId, state] of this.streamProjection) {
      if (state.sessionID !== sessionID || state.ended) continue;
      state.ended = true;
      trackBoundedSet(this.completedAssistantMessageIds, messageId);
      this.emitEvent(
        'session.step.ended',
        {
          sessionID,
          assistantMessageID: messageId,
          finish: outcome === 'interrupted' ? 'unknown' : 'stop',
          cost: 0,
          tokens: mapUsage(null),
        },
        { directory, durableSessionID: sessionID },
      );
      this.streamProjection.delete(messageId);
    }
  }

  handleEventStream(request, url) {
    const typesParams = url.searchParams.getAll('types').filter(Boolean);
    const types = typesParams.length > 0 ? new Set(typesParams) : null;
    const encoder = new TextEncoder();
    const streamId = randomUUID();
    let heartbeat = null;
    let subscriber = null;
    let closed = false;

    const stream = new ReadableStream({
      start: (controller) => {
        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          heartbeat = null;
          if (subscriber) this.subscribers.delete(subscriber);
          try {
            controller.close();
          } catch {}
        };

        const send = (chunk) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup();
          }
        };

        subscriber = { types, send, close: cleanup };
        this.subscribers.add(subscriber);

        const connectedFrame = `data: ${JSON.stringify({
          id: `evt_${randomUUID().replaceAll('-', '')}`,
          type: 'server.connected',
          data: { stream: streamId },
        })}\n\n`;
        send(connectedFrame);

        heartbeat = setInterval(() => send(': heartbeat\n\n'), SSE_HEARTBEAT_MS);
        heartbeat.unref?.();

        request.signal?.addEventListener('abort', cleanup, { once: true });
      },
      cancel: () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        heartbeat = null;
        if (subscriber) this.subscribers.delete(subscriber);
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders(request),
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  async handleRequest(request, options = {}) {
    if (request.method === 'OPTIONS') return emptyResponse(request, 204);

    const url = new URL(request.url);
    let subPath = url.pathname;
    if (!isOpenCodePath(subPath)) return taggedError(request, 'InvalidRequestError', 'Not found', 404);
    if (subPath === '/opencode') subPath = '/';
    else if (subPath.startsWith('/opencode/')) subPath = subPath.slice('/opencode'.length);

    const pairingMatch = OPENCODE_PAIRING_PATH.exec(subPath);
    if (pairingMatch && request.method === 'GET') {
      return this.handlePairingRedeem(request, pairingMatch[1]);
    }

    if (!this.isRequestAuthorized(request, url, options)) {
      return this.unauthorizedResponse(request);
    }

    try {
      return await this.dispatch(request, url, subPath);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      const tag = error?.tag || (status === 404 ? 'LocationNotFoundError' : status === 400 ? 'InvalidRequestError' : 'ServiceUnavailableError');
      return taggedError(request, tag, error instanceof Error ? error.message : String(error), status);
    }
  }

  createPairingCode() {
    const now = Date.now();
    for (const [code, entry] of this.pairingCodes) {
      if (entry.expiresAt <= now) this.pairingCodes.delete(code);
    }
    while (this.pairingCodes.size >= MAX_PAIRING_CODES) {
      const oldest = this.pairingCodes.keys().next().value;
      if (oldest === undefined) break;
      this.pairingCodes.delete(oldest);
    }
    const keys = this.activeApiKeys();
    const signingKey = keys[0]?.value;
    if (!signingKey) return null;
    const code = randomBytes(16).toString('hex');
    const expiresAt = now + PAIRING_CODE_TTL_SECONDS * 1000;
    this.pairingCodes.set(code, { signingKey, expiresAt });
    return { code, expiresIn: PAIRING_CODE_TTL_SECONDS, expiresAt };
  }

  handlePairingCreate(request) {
    const pairing = this.createPairingCode();
    if (!pairing) {
      return taggedError(request, 'UnauthorizedError', 'No active Remote API key available for pairing.', 401);
    }
    return jsonResponse(request, { code: pairing.code, expires_in: pairing.expiresIn });
  }

  handlePairingRedeem(request, code) {
    const entry = this.pairingCodes.get(code);
    if (!entry || entry.expiresAt <= Date.now() || !this.activeApiKeys().some((key) => key.value === entry.signingKey)) {
      this.pairingCodes.delete(code);
      return this.unauthorizedResponse(request);
    }
    this.pairingCodes.delete(code);

    const expires = String(Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS);
    const token = `${expires}.${signSessionExpiry(entry.signingKey, expires)}`;
    const accept = (request.headers.get('accept') ?? '').toLowerCase();
    if (accept.includes('application/json') || !accept.includes('text/html')) {
      return jsonResponse(request, { token });
    }
    const cookieName = sessionCookieName(request.headers.get('host'));
    return new Response(null, {
      status: 302,
      headers: {
        ...corsHeaders(request),
        location: '/',
        'set-cookie': `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`,
      },
    });
  }

  async getSessionOr404(request, sessionID) {
    const conversations = await this.invokeApplicationRequest('conversations:list');
    const found = (Array.isArray(conversations) ? conversations : []).find((c) => c.id === sessionID);
    if (found) return found;
    if (this.createdSessions.has(sessionID)) return this.createdSessions.get(sessionID);
    try {
      const context = await this.invokeApplicationRequest('conversations:context', { conversationId: sessionID, limit: 1 });
      if (context?.conversation) return context.conversation;
    } catch {}
    return null;
  }

  async loadFullConversationMessages(sessionID) {
    const context = await this.invokeApplicationRequest('conversations:context', {
      conversationId: sessionID,
      limit: 500,
    });
    const rawMessages = Array.isArray(context?.messages) ? context.messages : [];
    const hydrated = [];
    for (const message of rawMessages) {
      // 2026-12-07: OpenCode deduplicates inbox items against history, so pending rows belong only in inbox.
      if (message.hidden || inboxDelivery(message)) continue;
      if (message.role === 'assistant' && Array.isArray(message.segments)) {
        const segments = [];
        for (const segment of message.segments) {
          if (segment.type === 'tool-call' && segment.detailsAvailable && !Object.hasOwn(segment, 'argumentsText')) {
            try {
              const details = await this.invokeApplicationRequest('conversations:tool-call-details', {
                conversationId: sessionID,
                messageId: message.id,
                segmentId: segment.id,
              });
              segments.push({
                ...segment,
                argumentsText: details.argumentsText ?? '',
                ...(details.hasResult ? { resultText: details.resultText ?? '' } : {}),
              });
              continue;
            } catch {}
          }
          segments.push(segment);
        }
        hydrated.push({ ...message, segments });
      } else {
        hydrated.push(message);
      }
    }
    return { context, messages: hydrated };
  }

  async buildProjectList() {
    const folders = await this.invokeApplicationRequest('folders:list').catch(() => []);
    const conversations = await this.invokeApplicationRequest('conversations:list').catch(() => []);
    const statsByPath = new Map();
    for (const conv of Array.isArray(conversations) ? conversations : []) {
      const dir = resolve(conv.projectPath || homedir());
      const created = toUnixMs(conv.createdAt);
      const updated = toUnixMs(conv.updatedAt, created);
      const current = statsByPath.get(dir);
      if (!current) statsByPath.set(dir, { created, updated, active: updated, gitBranch: conv.gitBranch });
      else {
        current.created = Math.min(current.created, created);
        current.updated = Math.max(current.updated, updated);
        current.active = Math.max(current.active, updated);
        if (!current.gitBranch && conv.gitBranch) current.gitBranch = conv.gitBranch;
      }
    }

    const now = Date.now();
    const list = (Array.isArray(folders) && folders.length > 0
      ? folders
      : [{ path: homedir(), name: basename(homedir()), gitBranch: null, color: null }]
    ).map((folder) => {
      const { id, directory } = this.registerProjectPath(folder.path);
      const stats = statsByPath.get(directory) ?? { created: now, updated: now, active: now, gitBranch: folder.gitBranch };
      const override = this.projectMetaOverrides.get(id);
      return {
        id,
        canonical: directory,
        ...(folder.gitBranch || stats.gitBranch ? { vcs: 'git' } : {}),
        name: override?.name ?? folder.name ?? basename(directory),
        ...(override?.icon || folder.color
          ? { icon: { ...(folder.color ? { color: folder.color } : {}), ...(override?.icon ?? {}) } }
          : {}),
        ...(override?.commands ? { commands: override.commands } : {}),
        time: {
          created: stats.created,
          updated: stats.updated,
          active: stats.active,
        },
        sandboxes: [],
      };
    });

    return list.sort((left, right) => right.time.active - left.time.active || left.id.localeCompare(right.id));
  }

  async dispatch(request, url, subPath) {
    const method = request.method;

    const device = /^\/api\/experimental\/push\/device\/([^/]+)$/.exec(subPath);
    const rpc = /^\/api\/rpc\/opencode-mobile-push\/(info|register|update|remove)$/.exec(subPath);
    if (device || rpc || subPath === '/api/experimental/push') {
      let operation;
      if (rpc && method === 'POST') operation = rpc[1];
      if (device) operation = { PUT: 'register', PATCH: 'update', DELETE: 'remove' }[method];
      if (subPath === '/api/experimental/push' && method === 'GET') operation = 'list';
      if (!operation) return taggedError(request, 'InvalidRequestError', 'Unsupported method.', 405);

      const secret = this.extractAuthSecret(request, url);
      const directKey = this.activeApiKeys().find((key) => key.value === secret);
      const key = directKey || this.sessionSigningKey(secret);
      if (!key) return this.unauthorizedResponse(request);
      const owner = { key, expiresAt: directKey ? null : Number(secret.split('.')[0]) * 1000 };
      let body;
      try {
        body = await this.readJsonBody(request);
      } catch {
        return taggedError(request, 'InvalidRequestError', 'Invalid push request.', 400);
      }
      const input = rpc ? body?.input : { ...body, deviceID: device?.[1] };
      try {
        const output = this.push.handle(operation, input, owner);
        if (rpc) return jsonResponse(request, { output });
        if (operation === 'remove' || operation === 'update') return emptyResponse(request, 204);
        return jsonResponse(request, { data: output });
      } catch (error) {
        if (!error.status) return taggedError(request, 'ServiceUnavailableError', 'Push storage unavailable.', 503);
        if (!rpc) throw error;
        return jsonResponse(request, {
          _tag: 'RpcError',
          type: error.status === 404 ? 'not_found' : 'invalid',
          message: error.message,
          data: { reason: error.message },
        }, 400);
      }
    }

    // 1. Server / bootstrap
    if (subPath === '/openapi.json' && method === 'GET') {
      return jsonResponse(request, OPENCODE_OPENAPI_SPEC);
    }

    if (subPath === '/api/health' && method === 'GET') {
      return jsonResponse(request, { healthy: true, version: OPENCODE_COMPAT_VERSION, pid: process.pid });
    }

    if (subPath === '/api/info' && method === 'GET') {
      const port = this.getPort?.();
      return jsonResponse(request, {
        version: OPENCODE_COMPAT_VERSION,
        pid: process.pid,
        hostname: hostname(),
        urls: port ? [`http://127.0.0.1:${port}/opencode`] : [],
        paths: { tmp: this.uploadRoot },
        capabilities: { persistentPty: false },
      });
    }

    if (subPath === '/api/pair' && method === 'POST') {
      return this.handlePairingCreate(request);
    }

    // 2. SSE event stream
    if (subPath === '/api/event' && method === 'GET') {
      return this.handleEventStream(request, url);
    }

    // 3. Location
    if (subPath === '/api/location' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      return jsonResponse(request, this.locationInfo(dir));
    }

    if (subPath === '/api/location/reload' && method === 'POST') {
      return emptyResponse(request, 204);
    }

    // 4. Projects
    if (subPath === '/api/project' && method === 'GET') {
      return jsonResponse(request, await this.buildProjectList());
    }

    const projectPatchMatch = /^\/api\/project\/([^/]+)$/.exec(subPath);
    if (projectPatchMatch && method === 'PATCH') {
      const projectID = safeDecodeURIComponent(projectPatchMatch[1]);
      const body = await this.readJsonBody(request);
      const current = this.projectMetaOverrides.get(projectID) ?? {};
      const next = {
        ...current,
        ...(body.name !== undefined ? { name: String(body.name) } : {}),
        ...(body.icon !== undefined ? { icon: { ...(current.icon ?? {}), ...body.icon } } : {}),
        ...(body.commands !== undefined ? { commands: { ...(current.commands ?? {}), ...body.commands } } : {}),
      };
      this.projectMetaOverrides.set(projectID, next);
      const folderPath = this.projectIdToPath.get(projectID);
      if (folderPath && typeof body?.icon?.color === 'string' && /^#[0-9a-f]{6}$/i.test(body.icon.color)) {
        await this.invokeApplicationRequest('folders:save-color', {
          path: folderPath,
          color: body.icon.color.toLowerCase(),
        }).catch(() => {});
      }
      const projects = await this.buildProjectList();
      const updated = projects.find((project) => project.id === projectID);
      if (!updated) return taggedError(request, 'LocationNotFoundError', 'Project not found', 404, { location: { directory: '' } });
      return jsonResponse(request, updated);
    }

    // 5. Agents
    if (subPath === '/api/agent' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      return jsonResponse(request, { location: this.locationRef(dir), data: AVI_AGENTS });
    }

    const agentMatch = /^\/api\/agent\/([^/]+)$/.exec(subPath);
    if (agentMatch && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const id = safeDecodeURIComponent(agentMatch[1]);
      const agent = AVI_AGENTS.find((item) => item.id === id);
      if (!agent) return taggedError(request, 'InvalidRequestError', `Unknown agent: ${id}`, 404);
      return jsonResponse(request, { location: this.locationRef(dir), data: agent });
    }

    // 6. Providers & Models
    if (subPath === '/api/provider' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      return jsonResponse(request, { location: this.locationRef(dir), data: this.listProviders() });
    }

    const providerMatch = /^\/api\/provider\/([^/]+)$/.exec(subPath);
    if (providerMatch && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const id = safeDecodeURIComponent(providerMatch[1]);
      const provider = this.listProviders().find((item) => item.id === id);
      if (!provider) return taggedError(request, 'InvalidRequestError', `Unknown provider: ${id}`, 404);
      return jsonResponse(request, { location: this.locationRef(dir), data: provider });
    }

    if (subPath === '/api/model' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const catalog = this.providerRegistry?.listModels?.() ?? [];
      const models = catalog.map((item) => this.mapModelInfo(item));
      const myModels = models.map((model, index) => ({
        ...model,
        providerID: MY_MODELS_PROVIDER.id,
        id: catalog[index].id,
        name: `${model.name} (${model.providerID})`,
      }));
      return jsonResponse(request, { location: this.locationRef(dir), data: [...myModels, ...models] });
    }

    if (subPath === '/api/model/default' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const models = this.providerRegistry?.listModels?.() ?? [];
      const defaultId = this.defaultAviModelId();
      const raw = models.find((item) => item.id === defaultId) ?? models[0] ?? null;
      if (!raw) {
        return taggedError(request, 'ModelNotFoundError', 'No default model configured', 404);
      }
      return jsonResponse(request, { location: this.locationRef(dir), data: this.mapModelInfo(raw) });
    }

    // 7. Config, Commands, Skills, MCP
    if (subPath === '/api/config' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const defaultModel = this.splitModelId(this.defaultAviModelId());
      return jsonResponse(request, {
        location: this.locationRef(dir),
        data: [
          {
            type: 'document',
            info: {
              default_agent: 'build',
              ...(defaultModel ? { model: { providerID: defaultModel.providerID, model: defaultModel.id } } : {}),
              username: 'avi',
            },
          },
        ],
      });
    }

    if (subPath === '/api/config/shell' && method === 'GET') {
      return jsonResponse(request, []);
    }

    if (subPath === '/api/command' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const raw = await this.invokeApplicationRequest('context:commands', dir).catch(() => []);
      const commands = (Array.isArray(raw) ? raw : [])
        .filter((item) => item && item.type !== 'interceptor' && item.name)
        .map((item) => ({
          name: String(item.name).replace(/^\//, ''),
          ...(item.description ? { description: String(item.description) } : {}),
        }));
      return jsonResponse(request, { location: this.locationRef(dir), data: commands });
    }

    if (subPath === '/api/skill' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      return jsonResponse(request, { location: this.locationRef(dir), data: [] });
    }

    if (subPath === '/api/mcp' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const state = await this.invokeApplicationRequest('mcp:state').catch(() => null);
      const rawServers = Array.isArray(state?.servers)
        ? state.servers
        : Array.isArray(state)
          ? state
          : [];
      const servers = rawServers.map((server) => ({
        name: String(server.name || server.key || 'mcp'),
        status: mapMcpStatus(server),
        ...(server.name ? { title: String(server.name) } : {}),
      }));
      return jsonResponse(request, { location: this.locationRef(dir), data: servers });
    }

    if (subPath === '/api/mcp/resource' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      return jsonResponse(request, { location: this.locationRef(dir), data: { resources: [], templates: [] } });
    }

    // 8. Sessions
    if (subPath === '/api/session' && method === 'GET') {
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { conversationIds: [] };
      const activeRuns = new Set(chatState.conversationIds ?? []);
      const raw = await this.invokeApplicationRequest('conversations:list');
      const byId = new Map();
      for (const conv of Array.isArray(raw) ? raw : []) {
        byId.set(conv.id, conv);
        this.createdSessions.delete(conv.id);
      }
      for (const [id, conv] of this.createdSessions) {
        if (!byId.has(id)) byId.set(id, conv);
      }

      const pendingInput = new Set([
        ...(chatState.approvals ?? []).map((approval) => approval.conversationId),
        ...(chatState.questions ?? []).map((question) => question.conversationId),
      ]);
      let list = [...byId.values()]
        .filter((conversation) => (
          conversation.createdBy !== 'agent'
          || pendingInput.has(conversation.id)
          || conversation.workStatus === 'blocked'
          || (conversation.needsAttention && !activeRuns.has(conversation.id))
        ))
        .map((conversation) => this.mapConversationToSession(conversation, activeRuns));

      const directoryFilter = url.searchParams.get('directory');
      const projectFilter = url.searchParams.get('project');
      const parentID = url.searchParams.get('parentID');
      const search = (url.searchParams.get('search') ?? '').trim().toLowerCase();
      const archivedParam = url.searchParams.get('archived');
      const order = url.searchParams.get('order') === 'asc' ? 'asc' : 'desc';
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      const offset = Math.max(0, Number(url.searchParams.get('cursor')) || 0);

      if (directoryFilter) {
        const target = resolve(directoryFilter);
        list = list.filter((s) => (
          process.platform === 'win32'
            ? s.location.directory.toLowerCase() === target.toLowerCase()
            : s.location.directory === target
        ));
      }
      if (projectFilter) {
        list = list.filter((s) => s.projectID === projectFilter);
      }
      if (parentID !== null) {
        if (parentID === '' || parentID === 'null') list = list.filter((s) => !s.parentID);
        else list = list.filter((s) => s.parentID === parentID);
      }
      if (archivedParam === 'true') {
        list = list.filter((s) => Boolean(s.time.archived));
      } else if (archivedParam === 'false') {
        list = list.filter((s) => !s.time.archived);
      }
      if (search) {
        list = list.filter((s) => (s.title ?? '').toLowerCase().includes(search));
      }

      list.sort((a, b) => (order === 'asc' ? a.time.updated - b.time.updated : b.time.updated - a.time.updated));
      const page = list.slice(offset, offset + limit);
      const nextCursor = offset + limit < list.length ? String(offset + limit) : null;
      const previousCursor = offset > 0 ? String(Math.max(0, offset - limit)) : null;

      return jsonResponse(request, {
        data: page,
        cursor: { previous: previousCursor, next: nextCursor },
      });
    }

    if (subPath === '/api/session' && method === 'POST') {
      const body = await this.readJsonBody(request);
      const projectPath = resolve(body?.location?.directory || this.resolveLocationDirectory(request, url));
      const modelId = body?.model ? this.resolveAviModelId(body.model) : this.defaultAviModelId();
      const created = await this.invokeApplicationRequest('conversations:create', {
        title: typeof body?.title === 'string' && body.title.trim() ? body.title.trim() : 'New chat',
        model: modelId,
        projectPath,
      });
      const agent = typeof body?.agent === 'string' && AVI_AGENTS.some((a) => a.id === body.agent)
        ? body.agent
        : 'build';
      const reasoningEffort = typeof body?.model?.variant === 'string' ? body.model.variant : null;
      this.sessionOverrides.set(created.id, { modelId, reasoningEffort, agent });
      this.createdSessions.set(created.id, created);
      const { workMode, ultraMode } = mapAgentToAviModes(agent);
      await this.invokeApplicationRequest('composer-state:save', {
        conversationId: created.id,
        model: modelId,
        reasoningEffort,
        workMode,
        ultraMode,
      }).catch(() => {});

      const session = this.mapConversationToSession(created);
      this.emitEvent(
        'session.created',
        {
          sessionID: session.id,
          projectID: session.projectID,
          location: session.location,
          slug: session.id,
          title: session.title,
          agent: session.agent,
          model: session.model,
          version: OPENCODE_COMPAT_VERSION,
        },
        { directory: projectPath, durableSessionID: session.id },
      );
      return jsonResponse(request, { data: session });
    }

    if (subPath === '/api/session/active' && method === 'GET') {
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { conversationIds: [] };
      const data = Object.fromEntries((chatState.conversationIds ?? []).map((id) => [id, { type: 'running' }]));
      return jsonResponse(request, { data });
    }

    const sessionRoute = /^\/api\/session\/([^/]+)(?:\/(.*))?$/.exec(subPath);
    if (sessionRoute) {
      const sessionID = safeDecodeURIComponent(sessionRoute[1]);
      const rest = sessionRoute[2] ?? '';
      return this.handleSessionRoute(request, url, sessionID, rest);
    }

    // 9. Global Permissions & Forms
    if (subPath === '/api/permission/request' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { approvals: [] };
      const data = (chatState.approvals ?? []).map((approval) => this.mapApprovalToPermission(approval));
      return jsonResponse(request, { location: this.locationRef(dir), data });
    }

    if (subPath === '/api/permission/saved' && method === 'GET') {
      return jsonResponse(request, { data: [] });
    }

    if (subPath === '/api/form' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { questions: [] };
      const data = (chatState.questions ?? []).map((pending) => this.mapQuestionToForm(pending));
      return jsonResponse(request, { location: this.locationRef(dir), data });
    }

    // 10. Filesystem
    if (subPath === '/api/fs/list' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const relPath = url.searchParams.get('path') ?? '';
      const entries = await this.fsOps.listWorkspaceDirectory(dir, relPath);
      return jsonResponse(request, {
        location: this.locationRef(dir),
        data: entries.map((entry) => ({
          path: normalizePosixPath(entry.path),
          type: entry.type === 'directory' ? 'directory' : 'file',
        })),
      });
    }

    if (subPath === '/api/fs/find' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const query = url.searchParams.get('query') ?? '';
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      const searchResult = await this.fsOps.searchWorkspaceFiles(dir, query);
      const files = (searchResult?.files ?? []).slice(0, limit).map((entry) => ({
        path: normalizePosixPath(entry.path),
        type: entry.type === 'directory' ? 'directory' : 'file',
      }));
      return jsonResponse(request, { location: this.locationRef(dir), data: files });
    }

    const fsReadMatch = /^\/api\/fs\/read\/(.+)$/.exec(subPath);
    if (fsReadMatch && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const relPath = fsReadMatch[1].split('/').map(safeDecodeURIComponent).join('/');
      const targetPath = this.fsOps.resolveWorkspacePath(dir, relPath, { allowExternalSymlinks: true });
      const info = await this.fsOps.stat(targetPath);
      if (!info.isFile()) {
        return taggedError(request, 'InvalidRequestError', 'Path is not a file', 400);
      }
      const bytes = await this.fsOps.readFile(targetPath);
      const ext = extname(targetPath).toLowerCase();
      return new Response(bytes, {
        status: 200,
        headers: {
          ...corsHeaders(request),
          'content-type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
          'content-length': String(bytes.byteLength),
          'cache-control': 'no-store',
        },
      });
    }

    if (subPath === '/api/experimental/fs/write' && method === 'POST') {
      const dir = this.resolveLocationDirectory(request, url);
      const rawPath = url.searchParams.get('path');
      if (!rawPath || !rawPath.trim()) {
        return taggedError(request, 'InvalidRequestError', 'Query parameter "path" is required', 400);
      }
      const targetPath = resolve(rawPath);
      if (!isPathInside(this.uploadRoot, targetPath) || targetPath === resolve(this.uploadRoot)) {
        return taggedError(
          request,
          'InvalidRequestError',
          'Upload path must reside inside the server temporary directory',
          403,
        );
      }
      const bytes = Buffer.from(await request.arrayBuffer());
      if (bytes.length > MAX_FS_WRITE_BYTES) {
        return taggedError(request, 'InvalidRequestError', 'Uploaded file exceeds 10 MB limit', 413);
      }
      await this.fsOps.mkdir(dirname(targetPath), { recursive: true });
      await this.fsOps.writeFile(targetPath, bytes);
      return jsonResponse(request, {
        location: this.locationRef(dir),
        data: { path: targetPath },
      });
    }

    // 11. VCS
    if (subPath === '/api/vcs' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const review = await this.fsOps.reviewGitWorkspace(dir).catch(() => null);
      const branch = review?.repositories?.[0]?.branch;
      return jsonResponse(request, {
        location: this.locationRef(dir),
        data: {
          ...(review?.repositories?.length ? { provider: 'git' } : {}),
          branch: { ...(branch && branch !== 'No commits' ? { current: branch } : {}) },
        },
      });
    }

    if (subPath === '/api/vcs/base' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      return jsonResponse(request, { location: this.locationRef(dir), data: null });
    }

    if (subPath === '/api/vcs/status' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const review = await this.fsOps.reviewGitWorkspace(dir).catch(() => ({ repositories: [] }));
      const files = (review?.repositories ?? []).flatMap((repo) =>
        (repo.files ?? []).map((file) => ({
          file: normalizePosixPath(repo.path === '.' ? file.path : `${repo.path}/${file.path}`),
          additions: Number(file.additions) || 0,
          deletions: Number(file.deletions) || 0,
          status: file.status === 'added' || file.status === 'untracked'
            ? 'added'
            : file.status === 'deleted'
              ? 'deleted'
              : 'modified',
        })),
      );
      return jsonResponse(request, { location: this.locationRef(dir), data: files });
    }

    if (subPath === '/api/vcs/branch' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const review = await this.fsOps.reviewGitWorkspace(dir).catch(() => null);
      const current = review?.repositories?.[0]?.branch;
      return jsonResponse(request, {
        location: this.locationRef(dir),
        data: current && current !== 'No commits' ? [current] : [],
      });
    }

    if (subPath === '/api/vcs/diff' && method === 'GET') {
      const dir = this.resolveLocationDirectory(request, url);
      const review = await this.fsOps.reviewGitWorkspace(dir).catch(() => ({ repositories: [] }));
      const diffs = (review?.repositories ?? []).flatMap((repo) =>
        (repo.files ?? []).map((file) => ({
          file: normalizePosixPath(repo.path === '.' ? file.path : `${repo.path}/${file.path}`),
          patch: String(file.diff ?? ''),
          additions: Number(file.additions) || 0,
          deletions: Number(file.deletions) || 0,
          status: file.status === 'added' || file.status === 'untracked'
            ? 'added'
            : file.status === 'deleted'
              ? 'deleted'
              : 'modified',
          ...(file.diffTruncated ? { more: true } : {}),
        })),
      );
      return jsonResponse(request, { location: this.locationRef(dir), data: diffs });
    }

    // 12. Optional read-only endpoints queried by the OpenCode App shell
    if (method === 'GET') {
      if (subPath === '/api/worktree') return jsonResponse(request, []);
      if (subPath === '/api/credential') return jsonResponse(request, { data: [] });
      if (subPath === '/api/experimental/migration/v1') return jsonResponse(request, { status: 'completed' });

      if (subPath === '/api/experimental/voice/models') return jsonResponse(request, { data: [] });
      if (subPath === '/api/experimental/automation' || subPath === '/api/experimental/job' || subPath === '/api/experimental/artifacts' || subPath === '/api/experimental/artifacts/providers') {
        return jsonResponse(request, { data: [] });
      }
      if (
        [
          '/api/plugin',
          '/api/integration',
          '/api/reference',
          '/api/shell',
          '/api/pty',
          '/api/websearch/provider',
        ].includes(subPath)
      ) {
        const dir = this.resolveLocationDirectory(request, url);
        return jsonResponse(request, { location: this.locationRef(dir), data: [] });
      }
      if (subPath === '/api/plugin/gui') {
        const dir = this.resolveLocationDirectory(request, url);
        return jsonResponse(request, { location: this.locationRef(dir), data: { plugins: [] } });
      }
      if (subPath === '/api/experimental/flag') {
        const dir = this.resolveLocationDirectory(request, url);
        return jsonResponse(request, { location: this.locationRef(dir), data: {} });
      }
      if (subPath === '/api/experimental/usage/limits') {
        const dir = this.resolveLocationDirectory(request, url);
        return jsonResponse(request, { location: this.locationRef(dir), data: null });
      }
    }

    if (subPath.startsWith('/api/pty') || subPath.startsWith('/api/experimental/persistent-pty')) {
      return taggedError(
        request,
        'PtyFeatureUnsupportedError',
        'Interactive PTY terminals are not supported over the Avi /opencode transport.',
        501,
        { feature: 'pty' },
      );
    }

    return taggedError(
      request,
      'ServiceUnavailableError',
      `Endpoint ${method} ${subPath} is not supported by Avi Remote Control /opencode transport.`,
      501,
      { service: 'avi-opencode' },
    );
  }

  async handleSessionRoute(request, url, sessionID, rest) {
    const method = request.method;

    // GET /api/session/:id
    if (rest === '' && method === 'GET') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { conversationIds: [] };
      return jsonResponse(request, {
        data: this.mapConversationToSession(conversation, new Set(chatState.conversationIds ?? [])),
      });
    }

    // PATCH /api/session/:id
    if (rest === '' && method === 'PATCH') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const body = await this.readJsonBody(request);
      const dir = resolve(conversation.projectPath || homedir());
      if (typeof body.title === 'string' && body.title.trim()) {
        await this.invokeApplicationRequest('conversations:update', { id: sessionID, title: body.title.trim() });
        this.knownTitles.set(sessionID, body.title.trim());
        this.emitEvent('session.renamed', { sessionID, title: body.title.trim() }, { directory: dir, durableSessionID: sessionID });
      }
      if (typeof body.archived === 'boolean') {
        await this.invokeApplicationRequest('conversations:archive', { conversationId: sessionID, archived: body.archived });
        this.emitEvent(
          body.archived ? 'session.archived' : 'session.unarchived',
          { sessionID },
          { directory: dir, durableSessionID: sessionID },
        );
      }
      return emptyResponse(request, 204);
    }

    // DELETE /api/session/:id
    if (rest === '' && method === 'DELETE') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const dir = resolve(conversation.projectPath || homedir());
      await this.invokeApplicationRequest('conversations:delete', sessionID);
      this.sessionOverrides.delete(sessionID);
      this.createdSessions.delete(sessionID);
      this.emitEvent('session.deleted', { sessionID }, { directory: dir, durableSessionID: sessionID });
      return emptyResponse(request, 204);
    }

    // POST /api/session/:id/model
    if (rest === 'model' && method === 'POST') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const body = await this.readJsonBody(request);
      const modelId = this.resolveAviModelId(body?.model);
      const reasoningEffort = typeof body?.model?.variant === 'string' ? body.model.variant : null;
      const current = this.sessionOverrides.get(sessionID) ?? {};
      this.sessionOverrides.set(sessionID, { ...current, modelId, reasoningEffort });
      const { workMode, ultraMode } = mapAgentToAviModes(current.agent ?? 'build');
      await this.invokeApplicationRequest('composer-state:save', {
        conversationId: sessionID,
        model: modelId,
        reasoningEffort,
        workMode,
        ultraMode,
      }).catch(() => {});
      const dir = resolve(conversation.projectPath || homedir());
      const splitModel = this.splitModelId(modelId) ?? body?.model;
      this.emitEvent(
        'session.model.selected',
        { sessionID, model: { ...splitModel, ...(reasoningEffort ? { variant: reasoningEffort } : {}) } },
        { directory: dir, durableSessionID: sessionID },
      );
      return emptyResponse(request, 204);
    }

    // POST /api/session/:id/agent
    if (rest === 'agent' && method === 'POST') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const body = await this.readJsonBody(request);
      const agent = typeof body?.agent === 'string' && AVI_AGENTS.some((a) => a.id === body.agent) ? body.agent : 'build';
      const current = this.sessionOverrides.get(sessionID) ?? {};
      const modelId = current.modelId ?? conversation.model ?? this.defaultAviModelId();
      this.sessionOverrides.set(sessionID, { ...current, agent, modelId });
      const { workMode, ultraMode } = mapAgentToAviModes(agent);
      await this.invokeApplicationRequest('composer-state:save', {
        conversationId: sessionID,
        model: modelId,
        reasoningEffort: current.reasoningEffort ?? conversation.lastReasoningEffort ?? null,
        workMode,
        ultraMode,
      }).catch(() => {});
      const dir = resolve(conversation.projectPath || homedir());
      this.emitEvent('session.agent.selected', { sessionID, agent }, { directory: dir, durableSessionID: sessionID });
      return emptyResponse(request, 204);
    }

    // POST /api/session/:id/prompt
    if (rest === 'prompt' && method === 'POST') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const body = await this.readJsonBody(request);
      const text = typeof body?.text === 'string' ? body.text : '';
      const delivery = body?.delivery === 'steer' ? 'steer' : 'queue';
      const clientMessageId = typeof body?.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(body.id)
        ? body.id
        : undefined;
      const attachments = [];
      const seenPaths = new Set();
      const conversationDir = resolve(conversation.projectPath || homedir());

      const pushPathAttachment = (rawPath, preferredName = null, preferredMime = null) => {
        if (typeof rawPath !== 'string' || !rawPath.trim()) return;
        const resolvedPath = resolve(rawPath);
        if (!isPathInside(this.uploadRoot, resolvedPath) && !isPathInside(conversationDir, resolvedPath)) return;
        if (seenPaths.has(resolvedPath)) return;
        seenPaths.add(resolvedPath);
        try {
          const converted = this.fsOps.filePathToAttachment(resolvedPath);
          if (!converted) return;
          attachments.push({
            ...converted,
            ...(preferredName ? { name: preferredName } : {}),
            ...(preferredMime && converted.mime === 'application/octet-stream' ? { mime: preferredMime } : {}),
          });
        } catch {}
      };

      if (Array.isArray(body?.files)) {
        for (let index = 0; index < body.files.length; index += 1) {
          const file = body.files[index];
          if (typeof file?.uri !== 'string' || !file.uri) continue;
          if (file.uri.startsWith('data:')) {
            const converted = buildAviAttachmentFromDataUrl(file, index);
            if (converted) attachments.push(converted);
          } else if (file.uri.startsWith('file:')) {
            pushPathAttachment(
              resolveFileUriPath(file.uri),
              typeof file.name === 'string' && file.name.trim() ? file.name.trim() : null,
              typeof file.mime === 'string' && file.mime.includes('/') ? file.mime.toLowerCase() : null,
            );
          }
        }
      }

      if (Array.isArray(body?.metadata?.attachments)) {
        for (const item of body.metadata.attachments) {
          if (typeof item?.path !== 'string' || !item.path.trim()) continue;
          pushPathAttachment(
            item.path,
            typeof item.name === 'string' && item.name.trim() ? item.name.trim() : null,
            typeof item.mime === 'string' && item.mime.includes('/') ? item.mime.toLowerCase() : null,
          );
        }
      }

      const override = this.sessionOverrides.get(sessionID);
      const composer = await this.invokeApplicationRequest('composer-state:get', sessionID).catch(() => null);
      const model = override?.modelId || composer?.model || conversation.model || this.defaultAviModelId();
      const reasoningEffort = override?.reasoningEffort ?? composer?.reasoningEffort ?? conversation.lastReasoningEffort ?? null;
      const { workMode, ultraMode } = override?.agent
        ? mapAgentToAviModes(override.agent)
        : { workMode: composer?.workMode ?? null, ultraMode: Boolean(composer?.ultraMode) };

      const result = await this.invokeApplicationRequest('chat:send', {
        conversationId: sessionID,
        ...(clientMessageId ? { messageId: clientMessageId } : {}),
        model,
        text,
        attachments,
        steer: delivery === 'steer',
        reasoningEffort,
        workMode,
        ultraMode,
        permissionMode: composer?.permissionMode ?? 'approve_for_me',
      });

      const createdMessage = result?.message ?? {
        id: clientMessageId || `msg_${randomUUID().replaceAll('-', '')}`,
        createdAt: Date.now(),
      };
      const payload = mapAviUserPayload({ content: text, attachments: createdMessage.attachments ?? attachments });
      return jsonResponse(request, {
        data: {
          id: createdMessage.id,
          sessionID,
          time: { created: toUnixMs(createdMessage.createdAt) },
          type: 'user',
          payload: {
            ...payload,
            ...(body?.metadata && typeof body.metadata === 'object' ? { metadata: body.metadata } : {}),
          },
          delivery,
        },
      });
    }

    // POST /api/session/:id/command
    if (rest === 'command' && method === 'POST') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const body = await this.readJsonBody(request);
      const name = String(body?.name ?? '').replace(/^\//, '');
      const text = `/${name}${body?.text ? ` ${body.text}` : ''}`;
      const override = this.sessionOverrides.get(sessionID);
      const model = override?.modelId || conversation.model || this.defaultAviModelId();
      await this.invokeApplicationRequest('chat:send', {
        conversationId: sessionID,
        model,
        text,
        steer: body?.delivery === 'steer',
      });
      return emptyResponse(request, 204);
    }

    // POST /api/session/:id/interrupt
    if (rest === 'interrupt' && method === 'POST') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      await this.invokeApplicationRequest('chat:stop', sessionID);
      return jsonResponse(request, { interrupted: true });
    }

    // POST /api/session/:id/compact
    if (rest === 'compact' && method === 'POST') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const body = await this.readJsonBody(request);
      const model = this.sessionOverrides.get(sessionID)?.modelId || conversation.model || this.defaultAviModelId();
      const splitModel = this.splitModelId(model) ?? { providerID: 'avi', id: 'default' };
      const compactionId = typeof body?.id === 'string' && body.id.trim()
        ? body.id.trim()
        : `msg_${randomUUID().replaceAll('-', '')}`;
      const delivery = body?.delivery === 'queue' ? 'queue' : 'steer';
      const dir = resolve(conversation.projectPath || homedir());
      const state = {
        inputID: compactionId,
        started: false,
        ended: false,
        model: splitModel,
      };
      this.pendingCompactions.set(sessionID, state);

      void Promise.resolve()
        .then(() => this.invokeApplicationRequest('chat:compress', { conversationId: sessionID, model }))
        .then((updatedConversation) => {
          if (typeof updatedConversation?.contextCheckpoint === 'string' && updatedConversation.contextCheckpoint.trim()) {
            this.compactionCheckpoints.set(sessionID, updatedConversation.contextCheckpoint.trim());
          }
          if (state.ended) return;
          state.ended = true;
          if (!state.started) {
            state.started = true;
            this.emitEvent(
              'session.compaction.started',
              { sessionID, reason: 'manual', inputID: compactionId },
              { directory: dir, durableSessionID: sessionID },
            );
          }
          const summaryText = this.compactionCheckpoints.get(sessionID) || 'Context compacted.';
          this.emitEvent(
            'session.compaction.ended',
            {
              sessionID,
              reason: 'manual',
              inputID: compactionId,
              text: summaryText,
              model: splitModel,
              cost: 0,
              tokens: mapUsage(null),
            },
            { directory: dir, durableSessionID: sessionID },
          );
          if (this.pendingCompactions.get(sessionID) === state) this.pendingCompactions.delete(sessionID);
        })
        .catch((error) => {
          if (state.ended) return;
          state.ended = true;
          if (!state.started) {
            state.started = true;
            this.emitEvent(
              'session.compaction.started',
              { sessionID, reason: 'manual', inputID: compactionId },
              { directory: dir, durableSessionID: sessionID },
            );
          }
          this.emitEvent(
            'session.compaction.failed',
            {
              sessionID,
              reason: 'manual',
              inputID: compactionId,
              error: {
                type: 'runtime_error',
                message: error instanceof Error ? error.message : String(error),
              },
            },
            { directory: dir, durableSessionID: sessionID },
          );
          if (this.pendingCompactions.get(sessionID) === state) this.pendingCompactions.delete(sessionID);
        });

      return jsonResponse(request, {
        data: {
          id: compactionId,
          sessionID,
          time: { created: Date.now() },
          type: 'compaction',
          payload: {},
          delivery,
        },
      });
    }

    // POST /api/session/:id/fork
    if (rest === 'fork' && method === 'POST') {
      const body = await this.readJsonBody(request);
      const forked = await this.invokeApplicationRequest('conversations:fork', {
        conversationId: sessionID,
        ...(body?.before ? { throughMessageId: body.before } : {}),
      });
      if (!forked?.conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      return jsonResponse(request, { data: this.mapConversationToSession(forked.conversation) });
    }

    // POST /api/session/:id/view
    if (rest === 'view' && method === 'POST') {
      const body = await this.readJsonBody(request);
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });

      const idle = toUnixMs(conversation.lastMessageUpdatedAt, null);
      const viewed = toUnixMs(conversation.lastSeenAt, null);
      const running = this.chatRunner?.reloadSnapshot?.()?.conversationIds?.includes(sessionID);
      if (
        !running
        && idle !== null
        && (viewed === null || viewed < idle)
        && (body?.idle === undefined || body.idle === idle)
      ) {
        this.onSeen(sessionID, idle);
      }
      return emptyResponse(request, 204);
    }

    // GET /api/session/:id/message
    if (rest === 'message' && method === 'GET') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const { messages } = await this.loadFullConversationMessages(sessionID);
      const typeFilter = url.searchParams.get('type');
      const order = url.searchParams.get('order') === 'desc' ? 'desc' : 'asc';
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
      const offset = Math.max(0, Number(url.searchParams.get('cursor')) || 0);

      let mapped = messages
        .map((msg) => this.mapAviMessageToOpenCode(msg, conversation.model, conversation))
        .filter(Boolean);
      if (typeFilter) mapped = mapped.filter((msg) => msg.type === typeFilter);
      if (order === 'desc') mapped.reverse();
      const page = mapped.slice(offset, offset + limit);
      const next = offset + limit < mapped.length ? String(offset + limit) : null;
      const previous = offset > 0 ? String(Math.max(0, offset - limit)) : null;

      return jsonResponse(request, { data: page, cursor: { previous, next } });
    }

    // GET /api/session/:id/message/:messageID
    const singleMessageMatch = /^message\/([^/]+)$/.exec(rest);
    if (singleMessageMatch && method === 'GET') {
      const messageID = safeDecodeURIComponent(singleMessageMatch[1]);
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const { messages } = await this.loadFullConversationMessages(sessionID);
      const found = messages.find((msg) => msg.id === messageID);
      const mapped = found ? this.mapAviMessageToOpenCode(found, conversation.model, conversation) : null;
      if (!mapped) return taggedError(request, 'MessageNotFoundError', 'Message not found', 404, { sessionID, messageID });
      return jsonResponse(request, { data: mapped });
    }

    // GET /api/session/:id/context
    if (rest === 'context' && method === 'GET') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const { messages } = await this.loadFullConversationMessages(sessionID);
      return jsonResponse(request, {
        data: messages
          .map((msg) => this.mapAviMessageToOpenCode(msg, conversation.model, conversation))
          .filter(Boolean),
      });
    }

    // GET /api/session/:id/diff
    if (rest === 'diff' && method === 'GET') {
      const conversation = await this.getSessionOr404(request, sessionID);
      if (!conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const dir = resolve(conversation.projectPath || homedir());
      const review = await this.fsOps.reviewGitWorkspace(dir).catch(() => ({ repositories: [] }));
      const diffs = (review?.repositories ?? []).flatMap((repo) =>
        (repo.files ?? []).map((file) => ({
          file: normalizePosixPath(repo.path === '.' ? file.path : `${repo.path}/${file.path}`),
          patch: String(file.diff ?? ''),
          additions: Number(file.additions) || 0,
          deletions: Number(file.deletions) || 0,
          status: file.status === 'added' || file.status === 'untracked'
            ? 'added'
            : file.status === 'deleted'
              ? 'deleted'
              : 'modified',
          ...(file.diffTruncated ? { more: true } : {}),
        })),
      );
      return jsonResponse(request, { data: diffs });
    }

    // GET /api/session/:id/inbox
    if (rest === 'inbox' && method === 'GET') {
      const context = await this.invokeApplicationRequest('conversations:context', {
        conversationId: sessionID,
        limit: 1,
      }).catch(() => null);
      if (!context?.conversation) return taggedError(request, 'SessionNotFoundError', 'Session not found', 404, { sessionID });
      const steer = (context.queue?.steer ?? []).map((msg) => ({
        id: msg.id,
        sessionID,
        time: { created: toUnixMs(msg.createdAt) },
        type: 'user',
        payload: mapAviUserPayload(msg),
        delivery: 'steer',
      }));
      const queued = (context.queue?.queued ?? []).map((msg) => ({
        id: msg.id,
        sessionID,
        time: { created: toUnixMs(msg.createdAt) },
        type: 'user',
        payload: mapAviUserPayload(msg),
        delivery: 'queue',
      }));
      return jsonResponse(request, { data: [...steer, ...queued] });
    }

    // DELETE /api/session/:id/inbox/:inboxID
    const inboxDeleteMatch = /^inbox\/([^/]+)$/.exec(rest);
    if (inboxDeleteMatch && method === 'DELETE') {
      const inboxID = safeDecodeURIComponent(inboxDeleteMatch[1]);
      await this.invokeApplicationRequest('chat:cancel-queued', { conversationId: sessionID, messageId: inboxID });
      return emptyResponse(request, 204);
    }

    // Session permissions
    if (rest === 'permission' && method === 'GET') {
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { approvals: [] };
      const approvals = (chatState.approvals ?? [])
        .filter((item) => item.conversationId === sessionID)
        .map((item) => this.mapApprovalToPermission(item));
      return jsonResponse(request, { data: approvals });
    }

    const permReplyMatch = /^permission\/([^/]+)\/reply$/.exec(rest);
    if (permReplyMatch && method === 'POST') {
      const requestID = safeDecodeURIComponent(permReplyMatch[1]);
      const body = await this.readJsonBody(request);
      const decision = body?.decision === 'once'
        ? 'allow'
        : body?.decision === 'always'
          ? 'allow_all'
          : 'disallow';
      const resolved = await this.invokeApplicationRequest('chat:resolve-approval', {
        conversationId: sessionID,
        approvalId: requestID,
        decision,
      });
      if (!resolved) {
        return taggedError(request, 'PermissionNotFoundError', 'Permission request not found', 404, { requestID });
      }
      return emptyResponse(request, 204);
    }

    // Session forms (Avi ask_question)
    if (rest === 'form' && method === 'GET') {
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { questions: [] };
      const forms = (chatState.questions ?? [])
        .filter((item) => item.conversationId === sessionID)
        .map((item) => this.mapQuestionToForm(item));
      return jsonResponse(request, { data: forms });
    }

    const formReplyMatch = /^form\/([^/]+)\/reply$/.exec(rest);
    if (formReplyMatch && method === 'POST') {
      const formID = safeDecodeURIComponent(formReplyMatch[1]);
      const body = await this.readJsonBody(request);
      const chatState = this.chatRunner?.reloadSnapshot?.() ?? { questions: [] };
      const pending = (chatState.questions ?? []).find(
        (item) => item.conversationId === sessionID && item.questionId === formID,
      );
      if (!pending) {
        return taggedError(request, 'FormNotFoundError', 'Form not found', 404, { id: formID });
      }
      const rawAnswer = body?.answer && typeof body.answer === 'object' ? body.answer : {};
      const answers = (pending.questions ?? []).map((question, index) => {
        const value = rawAnswer[`q_${index}`];
        if (question.type === 'multiple_choice') {
          const list = Array.isArray(value)
            ? value.map((v) => String(v)).filter(Boolean)
            : value !== undefined && value !== null && String(value).trim()
              ? [String(value)]
              : [];
          return { question: question.question, answer: list };
        }
        return {
          question: question.question,
          answer: Array.isArray(value) ? value.map(String).join(', ') : String(value ?? ''),
        };
      });
      await this.invokeApplicationRequest('chat:answer-question', {
        conversationId: sessionID,
        questionId: formID,
        cancelled: false,
        answers,
      });

      return emptyResponse(request, 204);
    }

    const formCancelMatch = /^form\/([^/]+)$/.exec(rest);
    if (formCancelMatch && method === 'DELETE') {
      const formID = safeDecodeURIComponent(formCancelMatch[1]);
      const ok = await this.invokeApplicationRequest('chat:answer-question', {
        conversationId: sessionID,
        questionId: formID,
        cancelled: true,
        answers: [],
      });
      if (!ok) return taggedError(request, 'FormNotFoundError', 'Form not found', 404, { id: formID });
      return emptyResponse(request, 204);
    }

    return taggedError(
      request,
      'ServiceUnavailableError',
      `Session endpoint ${method} /api/session/:id/${rest} is not supported by Avi Remote Control /opencode transport.`,
      501,
      { service: 'avi-opencode' },
    );
  }
}
