import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import WebSocket from 'ws';
import { getAivaxAccessToken } from './database.js';
import { REASONING_EFFORTS } from './provider-api.js';
import { diagnosticFetch as fetch, withRequestDiagnostics } from './request-diagnostics.js';

const AIVAX_API_BASE_URL = 'https://inference.aivax.net';
export const AIVAX_LONG_INFERENCE_BASE_URL = 'https://direct.inference.aivax.net';

const AIVAX_OAUTH_CALLBACK_PATH = '/aivax/oauth/callback';
const AIVAX_OAUTH_TIMEOUT_MS = 10 * 60 * 1000;
const AIVAX_OAUTH_PERMISSIONS = [
  'InferenceText',
  'InferenceGenerations',
  'ResourcesRead',
  'ResourcesWrite',
  'RagRead',
  'RagWrite',
  'ManagementAnalytics',
  'Account',
  'WebUtilities',
];

export async function authorizeAivax({ openExternal, signal } = {}) {
  const state = randomBytes(24).toString('hex');
  let settle;
  const callback = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  callback.catch(() => {});

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== AIVAX_OAUTH_CALLBACK_PATH || url.searchParams.get('state') !== state) {
      response.writeHead(404).end('Not found');
      return;
    }

    const accessToken = url.searchParams.get('access_token');
    response.writeHead(accessToken ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(accessToken
      ? '<h1>AIVAX connected</h1><p>You can close this window and return to Avi.</p>'
      : '<h1>AIVAX was not connected</h1><p>Return to Avi to try again.</p>');

    if (accessToken) settle.resolve(accessToken);
    else settle.reject(new Error(url.searchParams.get('error') === 'access_denied'
      ? 'AIVAX authorization was denied.'
      : 'AIVAX did not return an access token.'));
  });

  const cancel = () => settle.reject(new Error('AIVAX authorization was canceled.'));
  const timer = setTimeout(
    () => settle.reject(new Error('AIVAX authorization timed out. Try again.')),
    AIVAX_OAUTH_TIMEOUT_MS,
  );
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    const returnUrl = new URL(`http://127.0.0.1:${server.address().port}${AIVAX_OAUTH_CALLBACK_PATH}`);
    returnUrl.searchParams.set('state', state);
    const { authorizationUrl } = await requestAivax('/api/v1/auth/oauth', {
      accessToken: null,
      body: {
        clientName: 'Avi Desktop',
        reason: 'Use AIVAX models, memory, web, media, search, and Remote Control features from Avi on this computer.',
        permissions: AIVAX_OAUTH_PERMISSIONS,
        returnUrl: returnUrl.href,
      },
      responseType: 'object',
      signal,
    });
    if (typeof authorizationUrl !== 'string' || !authorizationUrl.startsWith('https://')) {
      throw new Error('AIVAX returned an invalid authorization address.');
    }

    await openExternal(authorizationUrl);
    return await callback;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    server.close();
    server.closeAllConnections();
  }
}

export async function requestAivax(path, {
  accessToken = getAivaxAccessToken(),
  baseUrl = AIVAX_API_BASE_URL,
  body,
  headers = {},
  includeResponseEnvelope = false,
  includeResponseMetadata = false,
  method = body === undefined ? 'GET' : 'POST',
  responseType,
  signal,
} = {}) {
  return withRequestDiagnostics({ method, url: new URL(path, baseUrl).href }, async () => {
  if (accessToken === undefined || accessToken === '') {
    throw new Error('Connect an AIVAX account in Settings first.');
  }

  const rawBody = body instanceof FormData || body instanceof Blob;
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(body === undefined || rawBody ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: rawBody ? body : JSON.stringify(body) }),
    signal,
  });
  const text = await response.text();
  let value = null;
  try {
    value = text ? JSON.parse(text) : null;
  } catch {
    value = text;
  }
  if (!response.ok) {
    const message = typeof value === 'object' && value
      ? value.error?.message ?? value.error ?? value.message
      : value;
    const error = new Error(message || `AIVAX returned ${response.status} ${response.statusText}.`);
    error.status = response.status;
    throw error;
  }
  const result = value && typeof value === 'object' && !Array.isArray(value) && 'data' in value
    ? value.data
    : value;
  if (responseType === 'array' && !Array.isArray(result)) {
    throw new Error('AIVAX returned an invalid response: expected an array.');
  }
  if (responseType === 'object' && (!result || typeof result !== 'object' || Array.isArray(result))) {
    throw new Error('AIVAX returned an invalid response: expected an object.');
  }
  if (includeResponseMetadata) {
    return {
      data: result,
      consumedCredits: Number(response.headers.get('Consumed-Credits')) || 0,
      status: response.status,
    };
  }
  if (includeResponseEnvelope) return value;
  return result;
  });
}

export async function lookupAivaxModel(name) {
  if (!name) return null;

  const groups = await requestAivax(
    `/api/v1/information/models.json?name=${encodeURIComponent(name)}`,
    { accessToken: null, responseType: 'array' },
  );
  const model = groups.flatMap((group) => group.models ?? [])[0];
  return model ? toAviModel(model) : null;
}

export async function listAivaxSubscriptionModels() {
  const [account, groups] = await Promise.all([
    requestAivax('/api/v1/information/balance', { responseType: 'object' }),
    requestAivax('/api/v1/information/models.json', { accessToken: null, responseType: 'array' }),
  ]);
  if (!account.planLimits?.includesSubscriptionModels) return [];

  return groups
    .flatMap((group) => group.models ?? [])
    .filter((model) => model.flags?.isSubscription && model.flags.isAvailable !== false)
    .map((model) => ({ ...toAviModel(model), description: model.description }));
}

function toAviModel(model) {
  const limits = (model.providers ?? [])
    .filter((provider) => !provider.isDisabled)
    .map((provider) => provider.technicalInfo ?? {});
  const smallest = (key) => {
    const values = limits.map((limit) => limit[key]).filter((value) => value > 0);
    return values.length ? Math.min(...values) : null;
  };
  const contextWindow = smallest('contextWindow');
  const publishedOutput = smallest('maxOutputTokens');
  const capabilities = model.capabilities ?? [];
  // 2026-12-09: Let the server set the output limit for the offer actually selected by a subscription router.
  const output = model.flags?.isSubscription && capabilities.includes('ModelRouter') ? null : publishedOutput;
  const efforts = model.modelInformation?.reasoningEfforts ?? [];

  const displayName = typeof model.displayName === 'string' ? model.displayName.trim() : '';
  const name = displayName || (model.description?.match(/^(.{1,40}?) is /)?.[1] ?? model.name.split('/').pop());

  return {
    id: model.name,
    name,
    context: {
      // Avi's input limit excludes the output budget, while the catalog reports the whole window.
      input: contextWindow && publishedOutput && contextWindow > publishedOutput
        ? contextWindow - publishedOutput
        : contextWindow,
      output,
    },
    capabilities: {
      images: capabilities.includes('ImageInput'),
      video: capabilities.includes('VideoInput'),
      audio: capabilities.includes('AudioInput'),
      pdfFiles: capabilities.includes('FileInput'),
    },
    reasoning: REASONING_EFFORTS.filter((effort) => efforts.includes(effort)),
  };
}

export async function summarizeWithAivax(text, instructions, options = {}) {
  const [summary] = await requestAivax('/api/v1/generations/summarize', {
    baseUrl: AIVAX_LONG_INFERENCE_BASE_URL,
    ...options,
    body: { instructions, documents: [{ type: 'text', text }] },
    responseType: 'array',
  });
  if (typeof summary !== 'string' || !summary.trim()) {
    throw new Error('AIVAX returned an empty summary.');
  }
  return summary.trim();
}

const IMPORT_FLUSH_BYTES = 256 * 1024;
const IMPORT_FLUSH_MS = 1_000;
const IMPORT_KEEPALIVE_MS = 15_000;
const IMPORT_MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

export function aivaxImportUrl(collectionId, { sync = true, baseUrl = AIVAX_API_BASE_URL } = {}) {
  const url = new URL(
    `/api/v2/collections/${encodeURIComponent(collectionId)}/documents/index-jsonl`,
    baseUrl,
  );
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  if (sync) url.searchParams.set('insert-mode', 'sync');
  return url;
}

export function toImportLine(document) {
  const docId = document?.docId ?? document?.docid;
  if (typeof docId !== 'string' || !docId.trim() || document?.text == null) {
    throw new Error('Each JSONL line must contain docId and text.');
  }
  return {
    docId: docId.trim(),
    text: String(document.text),
    ...(document.__ref == null ? {} : { __ref: document.__ref }),
    ...(document.__tags == null ? {} : { __tags: document.__tags }),
    ...(document.__meta == null ? {} : { __meta: document.__meta }),
  };
}

export async function importAivaxDocuments(collectionId, documents, {
  accessToken = getAivaxAccessToken(),
  baseUrl,
  onProgress,
  signal,
  sync = true,
  WebSocket: Socket = WebSocket,
} = {}) {
  if (accessToken === undefined || accessToken === '') {
    throw new Error('Connect an AIVAX account in Settings first.');
  }

  const socket = new Socket(aivaxImportUrl(collectionId, { sync, baseUrl }), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  let buffer = '';
  let lastSentAt = Date.now();
  let failure = null;
  let settled = false;
  let resultResolve;
  let resultReject;
  const result = new Promise((resolve, reject) => {
    resultResolve = resolve;
    resultReject = reject;
  });
  result.catch(() => {});

  const fail = (error) => {
    if (settled) return;
    settled = true;
    failure = error;
    resultReject(error);
  };
  const succeed = (value) => {
    if (settled) return;
    settled = true;
    resultResolve(value);
  };

  socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(String(data));
    } catch (error) {
      fail(error instanceof Error ? error : new Error('AIVAX sent an invalid import message.'));
      return;
    }
    if (message.type === 'progress') onProgress?.(message);
    else if (message.type === 'completed') succeed(message);
    else if (message.type === 'error') {
      fail(Object.assign(
        new Error(`${message.message} (line ${message.line}, ${message.committed} committed)`),
        { status: 0, committed: message.committed },
      ));
    }
  });
  socket.on('error', (error) => {
    fail(failure ?? (error instanceof Error ? error : new Error('Could not open the import WebSocket.')));
  });
  socket.on('unexpected-response', (_request, response) => {
    fail(Object.assign(
      new Error(`AIVAX refused the import connection (${response?.statusCode ?? 'unknown'}).`),
      { status: response?.statusCode },
    ));
    socket.terminate?.();
  });
  socket.on('close', (code, reason) => {
    if (settled) return;
    const text = Buffer.isBuffer(reason) ? reason.toString() : String(reason ?? '');
    fail(Object.assign(
      new Error(`Import connection closed (${code}${text ? `: ${text}` : ''}).`),
      { status: code },
    ));
  });

  const abort = () => {
    fail(new Error('The import was interrupted.'));
    socket.terminate?.() ?? socket.close?.();
  };
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });

  const flush = (force = false) => {
    if (failure) throw failure;
    if (!force && buffer.length === 0 && Date.now() - lastSentAt < IMPORT_KEEPALIVE_MS) return;
    socket.send(buffer || '\n');
    buffer = '';
    lastSentAt = Date.now();
  };
  const timer = setInterval(() => {
    if (failure || Date.now() - lastSentAt < IMPORT_FLUSH_MS) return;
    try {
      flush();
    } catch {
      // The result promise already rejected.
    }
  }, IMPORT_FLUSH_MS);
  timer.unref?.();

  try {
    if (socket.readyState !== 1) {
      await new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', () => reject(failure ?? new Error('Could not open the import WebSocket.')));
        socket.once('unexpected-response', () => reject(failure ?? new Error('Could not open the import WebSocket.')));
      });
    }
    for await (const document of documents) {
      buffer += `${JSON.stringify(toImportLine(document))}\n`;
      if (buffer.length >= IMPORT_FLUSH_BYTES) flush(true);
      while ((socket.bufferedAmount ?? 0) > IMPORT_MAX_BUFFERED_BYTES && !failure) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (failure) throw failure;
    }
    buffer += 'END\n';
    flush(true);
    const completed = await result;
    socket.close();
    return {
      received: completed.received ?? 0,
      updated: completed.updated ?? 0,
      skipped: completed.skipped ?? 0,
      removed: completed.removed ?? 0,
    };
  } catch (error) {
    socket.terminate?.() ?? socket.close?.();
    throw error;
  } finally {
    clearInterval(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export function getDocumentEmbeddingUsage(timeStart, timeEnd, options = {}) {
  const search = new URLSearchParams({
    timeStart: timeStart.toISOString(),
    timeEnd: timeEnd.toISOString(),
  });
  return requestAivax(`/api/v1/information/usage?${search}`, {
    ...options,
    responseType: 'object',
  }).then((usage) => (usage?.usageDetails?.modelUsageDiscriminations ?? [])
    .filter((item) => item.category === 'embedding.tokenization.document')
    .reduce((total, item) => ({
      tokens: total.tokens + (Number(item.tokenCount) || 0),
      cost: total.cost + (Number(item.totalUsage) || 0),
    }), { tokens: 0, cost: 0 }));
}
