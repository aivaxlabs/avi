import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { ORPC_PROTOCOL, OrpcPeer } from '../src/shared/orpc.js';

// Contract covered here (2026-12-26): server.webDesktop.createPairing(origin)
// issues a single-use pairing code bound to the exact origin; POST /desktop/pair
// exchanges it for a bridge token; the /desktop/bridge socket only forwards
// allowed channels through 'desktop.invoke' and receives published events
// through 'desktop.events'. Remote API keys never authenticate on this surface.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const testProfile = mkdtempSync(join(tmpdir(), 'avi-web-desktop-test-'));
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = resolvedProfile;

const database = await import('../src/main/database.js');
const { RemoteMcpServer } = await import('../src/main/remote-mcp-server.js');
const { browserSessions } = database;
const { startup } = await import('../src/main/cli/options.js');

const apiKey = 'web-desktop-test-key';
const expiredApiKey = 'web-desktop-expired-key';
const fakeProviderSecret = 'web-desktop-fake-provider-secret';

const HTTPS_ORIGIN = 'https://web-desktop.example.com';

const applicationCalls = [];
let failProvidersList = false;

const invokeApplicationRequest = async (channel, payload) => {
  applicationCalls.push({ channel, payload });
  if (channel === 'providers:list') {
    if (failProvidersList) {
      const error = new Error('Synthetic provider failure');
      error.code = 'TEST_PROVIDER_FAILURE';
      throw error;
    }
    return [
      {
        id: 'test-provider',
        name: 'Test Provider',
        interface: 'test-interface',
        apiKey: fakeProviderSecret,
        baseUrl: 'https://provider.invalid',
        credentials: { authorization: fakeProviderSecret },
      },
      {
        id: 'second-provider',
        name: 'Second Provider',
        interface: 'other-interface',
        apiKey: fakeProviderSecret,
        enabled: true,
      },
    ];
  }
  // Privileged channels must be rejected by the bridge before reaching this
  // stub. Returning a marker here makes a leak visible if they ever arrive.
  return { reachedApplication: true, channel };
};

const chatEventListeners = new Set();

const server = new RemoteMcpServer({
  chatRunner: {
    runs: new Map(),
    reloadSnapshot: () => ({
      conversationIds: [],
      runsStartedAt: {},
      approvals: [],
      questions: [],
      semaphoreWaits: [],
    }),
  },
  botManager: {},
  providerRegistry: {
    listModels: () => [],
    listTypes: () => [],
  },
  getPreferences: () => ({
    lastModel: 'test:model',
    defaultModels: { subagents: { enabled: false } },
    tuning: {},
  }),
  getApiKeys: () => [
    { value: apiKey, expiresAt: null },
    { value: expiredApiKey, expiresAt: new Date(Date.now() - 60_000).toISOString() },
  ],
  saveAviAppSession: () => {},
  invokeApplicationRequest,
  getServerContextRoots: () => [],
  resolveConversationProjectPath: () => null,
  subscribeChatEvents: (listener) => {
    chatEventListeners.add(listener);
    return () => chatEventListeners.delete(listener);
  },
});

let failure = null;
const sockets = [];

const watchdog = setTimeout(() => {
  console.error('Web desktop tests timed out.');
  process.exit(1);
}, 30_000);

function assertLifetime(expiresAt, requestedAt, lifetime) {
  assert.ok(Number.isSafeInteger(expiresAt), 'expiresAt must be a Unix millisecond timestamp');
  assert.ok(expiresAt >= requestedAt + lifetime, 'The deadline is too early');
  assert.ok(expiresAt <= Date.now() + lifetime, 'The deadline is too late');
}

function pairExchange({ code, origin }) {
  return new Promise((resolveExchange, rejectExchange) => {
    const headers = { 'Content-Type': 'application/json' };
    if (origin !== undefined) headers.Origin = origin;
    const exchangeRequest = request(
      `http://127.0.0.1:${server.port}/desktop/pair`,
      { method: 'POST', headers },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* error bodies need not be JSON */ }
          resolveExchange({ status: response.statusCode, json, text });
        });
      },
    );
    exchangeRequest.once('error', rejectExchange);
    exchangeRequest.end(JSON.stringify({ code }));
  });
}

async function assertPairRejected(options) {
  const response = await pairExchange(options);
  assert.equal(response.status, 401);
}

function openBridge({ origin, protocols, headers = {} }) {
  return new Promise((resolveOpen, rejectOpen) => {
    const socketHeaders = { ...headers };
    if (origin !== undefined) socketHeaders.Origin = origin;
    const socket = new WebSocket(
      `ws://127.0.0.1:${server.port}/desktop/bridge`,
      protocols,
      { headers: socketHeaders },
    );
    sockets.push(socket);

    const inbox = { events: [], waiters: [] };
    const peer = new OrpcPeer({
      send: (frame) => socket.send(Buffer.from(frame)),
      isOpen: () => socket.readyState === WebSocket.OPEN,
      bufferedAmount: () => socket.bufferedAmount,
      limits: { attemptMs: 5_000, overallMs: 10_000, retries: 0 },
      onRequest: (method, content) => {
        let payload = null;
        try { payload = JSON.parse(textDecoder.decode(content)); } catch { payload = null; }
        const event = { method, payload };
        const waiter = inbox.waiters.shift();
        if (waiter) waiter.resolve(event);
        else inbox.events.push(event);
        // The bridge contract requires the client to acknowledge published
        // events with an empty byte payload.
        return new Uint8Array(0);
      },
    });

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.terminate();
      rejectOpen(new Error('WebSocket bridge connection timed out'));
    }, 5_000);

    socket.on('message', (data, isBinary) => {
      if (isBinary) peer.receive(new Uint8Array(data));
    });
    socket.once('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveOpen({ socket, peer, inbox });
    });
    socket.once('error', (error) => {
      socket.on('error', () => {});
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectOpen(error);
    });
    socket.once('close', () => {
      socket.on('error', () => {});
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectOpen(new Error('WebSocket bridge closed before open'));
    });
  });
}

function bridgeProtocols(token) {
  return [ORPC_PROTOCOL, `avi-desktop.${token}`];
}

async function invokeBridge(bridge, channel, payload = null) {
  const bytes = await bridge.peer.call(
    'desktop.invoke',
    textEncoder.encode(JSON.stringify({ channel, payload })),
  );
  return JSON.parse(textDecoder.decode(bytes));
}

function assertInvokeError(response) {
  assert.equal(response?.ok, false);
  assert.equal(typeof response.error?.message, 'string');
  assert.ok(response.error.message.length > 0, 'error.message must not be empty');
  assert.ok(
    response.error.code !== undefined
      && response.error.code !== null
      && String(response.error.code).length > 0,
    'error.code must be present',
  );
}

function nextBridgeEvent(bridge) {
  if (bridge.inbox.events.length > 0) return Promise.resolve(bridge.inbox.events.shift());
  return new Promise((resolveEvent, rejectEvent) => {
    const waiter = {
      resolve: (event) => {
        clearTimeout(waiter.timer);
        resolveEvent(event);
      },
    };
    waiter.timer = setTimeout(() => rejectEvent(new Error('Timed out waiting for desktop.events')), 5_000);
    bridge.inbox.waiters.push(waiter);
  });
}

function socketClosed(socket) {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolveClose) => socket.once('close', resolveClose));
}

const restrictedMutationChannels = [
  'routers:save',
  'routers:remove',
  'context:create',
  'context:delete',
  'context:write',
  'context:reset',
  'context:refine',
  'context:set-visibility',
];

// 2026-12-27: WebDesktop stores the session id as the SHA-256 hex digest of
// the bridge token, so tests can address a single session for revocation.
function sessionIdForToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function assertRestrictedMutationsBlocked(bridge) {
  for (const channel of restrictedMutationChannels) {
    const callsBefore = applicationCalls.length;
    const response = await invokeBridge(bridge, channel, { id: 'web-desktop-test' });
    assertInvokeError(response);
    assert.equal(applicationCalls.length, callsBefore, `${channel} must not reach the application`);
  }
}

async function assertRestrictedMutationsAllowed(bridge) {
  for (const channel of restrictedMutationChannels) {
    const callsBefore = applicationCalls.length;
    const response = await invokeBridge(bridge, channel, { id: 'web-desktop-test' });
    assert.equal(response.ok, true, `${channel} must be allowed: ${JSON.stringify(response)}`);
    assert.deepEqual(response.value, { reachedApplication: true, channel });
    assert.equal(applicationCalls.length, callsBefore + 1);
    assert.equal(applicationCalls.at(-1).channel, channel);
  }
}

async function closeBridge(bridge) {
  bridge.socket.close();
  await socketClosed(bridge.socket);
}

// Captures a synchronous throw or an async rejection without inspecting the
// failure message or code, which are not part of the contract under test.
async function invokeOutcome(callback) {
  try {
    const result = callback();
    if (result && typeof result.then === 'function') await result;
    return { signaled: false, error: null };
  } catch (error) {
    return { signaled: true, error };
  }
}

try {
  await server.start(0);
  const loopbackOrigin = `http://127.0.0.1:${server.port}`;

  assert.ok(server.webDesktop, 'RemoteMcpServer must expose webDesktop');
  assert.equal(typeof server.webDesktop.createPairing, 'function');
  assert.equal(typeof server.webDesktop.revokeAll, 'function');
  assert.equal(typeof server.webDesktop.publish, 'function');

  // createPairing accepts only the running server origin over loopback http,
  // or an explicit https origin, and is synchronous.
  for (const invalidOrigin of [
    '',
    'not-a-url',
    'http://example.com',
    'http://127.0.0.1:1',
    `ftp://127.0.0.1:${server.port}`,
  ]) {
    assert.throws(() => server.webDesktop.createPairing(invalidOrigin));
  }
  assert.throws(() => server.webDesktop.createPairing(undefined));
  assert.throws(() => server.webDesktop.createPairing(null));

  function createPairing(origin) {
    const requestedAt = Date.now();
    const pairing = server.webDesktop.createPairing(origin);
    assert.ok(pairing && typeof pairing === 'object', 'pairing must be an object');
    assert.equal(typeof pairing.then, 'undefined', 'createPairing must be synchronous');
    assert.equal(typeof pairing.code, 'string');
    assert.ok(pairing.code.length >= 6, 'pairing code must be non-trivial');
    assertLifetime(pairing.expiresAt, requestedAt, 5 * 60_000);
    return pairing;
  }

  // Pairing exchange: invalid codes, API keys and wrong origins are rejected
  // without consuming a code issued for a different origin.
  {
    const pairing = createPairing(loopbackOrigin);
    await assertPairRejected({ code: 'invalid-code', origin: loopbackOrigin });
    await assertPairRejected({ code: apiKey, origin: loopbackOrigin });
    await assertPairRejected({ code: pairing.code, origin: HTTPS_ORIGIN });
    await assertPairRejected({ code: pairing.code, origin: undefined });
  }
  {
    const pairing = createPairing(HTTPS_ORIGIN);
    await assertPairRejected({ code: pairing.code, origin: loopbackOrigin });
  }

  // A correct exchange issues a token exactly once; the code cannot be reused.
  const mainPairing = createPairing(loopbackOrigin);
  const requestedAt = Date.now();
  const mainExchange = await pairExchange({ code: mainPairing.code, origin: loopbackOrigin });
  assert.equal(mainExchange.status, 200);
  assert.equal(typeof mainExchange.json?.token, 'string');
  assert.ok(mainExchange.json.token.length >= 16, 'bridge token must be non-trivial');
  assertLifetime(mainExchange.json.expiresAt, requestedAt, 120 * 86_400_000);
  const mainToken = mainExchange.json.token;
  await assertPairRejected({ code: mainPairing.code, origin: loopbackOrigin });

  // The bridge rejects API keys, wrong/missing origins and malformed protocol
  // sets even when presented with an otherwise valid token.
  await assert.rejects(openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols(apiKey),
  }));
  await assert.rejects(openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols(expiredApiKey),
  }));
  await assert.rejects(openBridge({
    origin: loopbackOrigin,
    protocols: [ORPC_PROTOCOL],
    headers: { Authorization: `Bearer ${apiKey}` },
  }));
  await assert.rejects(openBridge({
    origin: HTTPS_ORIGIN,
    protocols: bridgeProtocols(mainToken),
  }));
  await assert.rejects(openBridge({
    origin: undefined,
    protocols: bridgeProtocols(mainToken),
  }));
  await assert.rejects(openBridge({
    origin: loopbackOrigin,
    protocols: [`avi-desktop.${mainToken}`],
  }));
  await assert.rejects(openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols('not-a-real-token'),
  }));

  const bridge = await openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols(mainToken),
  });
  assert.equal(bridge.socket.protocol, ORPC_PROTOCOL);

  // An allowed channel passes through, and providers:list is projected to
  // exactly { id, name, interface } with no credential material.
  const callsBeforeList = applicationCalls.length;
  const listResponse = await invokeBridge(bridge, 'providers:list');
  assert.equal(listResponse.ok, true);
  const providers = Array.isArray(listResponse.value)
    ? listResponse.value
    : listResponse.value?.providers;
  assert.deepEqual(providers, [
    { id: 'test-provider', name: 'Test Provider', interface: 'test-interface' },
    { id: 'second-provider', name: 'Second Provider', interface: 'other-interface' },
  ]);
  const serializedList = JSON.stringify(listResponse.value);
  assert.equal(serializedList.includes(fakeProviderSecret), false);
  assert.equal(serializedList.includes('apiKey'), false);
  assert.equal(applicationCalls.length, callsBeforeList + 1);
  assert.equal(applicationCalls.at(-1).channel, 'providers:list');

  // Another allowed channel passes through to the application unchanged.
  const shortcutsResponse = await invokeBridge(bridge, 'shortcuts:list');
  assert.equal(shortcutsResponse.ok, true);
  assert.deepEqual(shortcutsResponse.value, { reachedApplication: true, channel: 'shortcuts:list' });
  assert.equal(applicationCalls.at(-1).channel, 'shortcuts:list');

  // Desktop-only and unknown channels are isolated: they fail with the invoke
  // error shape and never reach the application handler. Mutating owner
  // actions such as chat:send are deliberately allowed by the bridge.
  for (const channel of [
    'providers:save',
    'providers:remove',
    'providers:import-from-url',
    'secret-vault:list',
    'secret-vault:reveal',
    'web-desktop-test:unknown',
  ]) {
    const callsBefore = applicationCalls.length;
    const response = await invokeBridge(bridge, channel, { id: 'test-provider' });
    assertInvokeError(response);
    assert.equal(applicationCalls.length, callsBefore, `${channel} must not reach the application`);
  }

  // Failures from an allowed channel are reported in the same error shape.
  failProvidersList = true;
  try {
    const failedResponse = await invokeBridge(bridge, 'providers:list');
    assertInvokeError(failedResponse);
    assert.equal(JSON.stringify(failedResponse).includes(fakeProviderSecret), false);
  } finally {
    failProvidersList = false;
  }
  const recoveredResponse = await invokeBridge(bridge, 'providers:list');
  assert.equal(recoveredResponse.ok, true);

  // Published events arrive as one 'desktop.events' call carrying an array
  // with a single { channel, payload } entry; the client ack is empty bytes.
  server.webDesktop.publish('providers:changed', { source: 'web-desktop-test' });
  const event = await nextBridgeEvent(bridge);
  assert.equal(event.method, 'desktop.events');
  assert.deepEqual(event.payload, [
    { channel: 'providers:changed', payload: { source: 'web-desktop-test' } },
  ]);

  // Restricted mutations require full access from both the pairing and the
  // running process. startup.fullAccess is mutated below and restored in
  // finally; reconnecting the same token after each change exercises both
  // directions (allowed -> blocked and blocked -> allowed).
  try {
    startup.fullAccess = false;
    const restrictedPairing = createPairing(loopbackOrigin);
    const restrictedExchange = await pairExchange({ code: restrictedPairing.code, origin: loopbackOrigin });
    assert.equal(restrictedExchange.status, 200);
    const restrictedToken = restrictedExchange.json.token;
    const restrictedBridge = await openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(restrictedToken),
    });
    await assertRestrictedMutationsBlocked(restrictedBridge);
    await closeBridge(restrictedBridge);

    // Process full access alone must not promote a restricted pairing.
    startup.fullAccess = true;
    const restrictedReconnect = await openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(restrictedToken),
    });
    await assertRestrictedMutationsBlocked(restrictedReconnect);
    await closeBridge(restrictedReconnect);

    startup.fullAccess = true;
    const fullPairing = createPairing(loopbackOrigin);
    const fullExchange = await pairExchange({ code: fullPairing.code, origin: loopbackOrigin });
    assert.equal(fullExchange.status, 200);
    const fullToken = fullExchange.json.token;
    const fullBridge = await openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(fullToken),
    });
    await assertRestrictedMutationsAllowed(fullBridge);
    await closeBridge(fullBridge);

    // Losing process full access blocks the same token on reconnect.
    startup.fullAccess = false;
    const fullBlockedReconnect = await openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(fullToken),
    });
    await assertRestrictedMutationsBlocked(fullBlockedReconnect);
    await closeBridge(fullBlockedReconnect);

    // Regaining process full access allows the same token again.
    startup.fullAccess = true;
    const fullRestoredReconnect = await openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(fullToken),
    });
    await assertRestrictedMutationsAllowed(fullRestoredReconnect);
    await closeBridge(fullRestoredReconnect);
  } finally {
    startup.fullAccess = false;
  }

  // Revocation drops live bridges, invalidates outstanding tokens and pending
  // pairings, and does not prevent issuing a fresh pairing afterwards.
  const secondPairing = createPairing(loopbackOrigin);
  const secondExchange = await pairExchange({ code: secondPairing.code, origin: loopbackOrigin });
  assert.equal(secondExchange.status, 200);
  const secondBridge = await openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols(secondExchange.json.token),
  });
  const pendingPairing = createPairing(loopbackOrigin);
  const mainClosed = socketClosed(bridge.socket);
  const secondClosed = socketClosed(secondBridge.socket);

  server.webDesktop.revokeAll();

  await Promise.race([
    Promise.all([mainClosed, secondClosed]),
    new Promise((resolveRace) => setTimeout(resolveRace, 5_000)),
  ]);
  assert.equal(bridge.socket.readyState, WebSocket.CLOSED, 'revokeAll must close live bridges');
  assert.equal(secondBridge.socket.readyState, WebSocket.CLOSED, 'revokeAll must close every live bridge');

  await assertPairRejected({ code: pendingPairing.code, origin: loopbackOrigin });
  await assert.rejects(openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols(mainToken),
  }));
  await assert.rejects(openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols(secondExchange.json.token),
  }));

  const freshPairing = createPairing(loopbackOrigin);
  const freshExchange = await pairExchange({ code: freshPairing.code, origin: loopbackOrigin });
  assert.equal(freshExchange.status, 200);
  const freshBridge = await openBridge({
    origin: loopbackOrigin,
    protocols: bridgeProtocols(freshExchange.json.token),
  });
  const freshList = await invokeBridge(freshBridge, 'providers:list');
  assert.equal(freshList.ok, true);
  freshBridge.socket.close();
  await socketClosed(freshBridge.socket);

  const realNow = Date.now;
  try {
    Date.now = () => freshExchange.json.expiresAt;
    assert.equal(server.webDesktop.state().sessions, 0);
    await assert.rejects(openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(freshExchange.json.token),
    }));
  } finally {
    Date.now = realNow;
  }

  // A failing SQLite write during revocation must still end the affected
  // sessions and keep their tokens from reconnecting while deletion keeps
  // failing. The statement is restored in finally; afterwards a repeated
  // global revocation must succeed and keep the token revoked. Only the
  // global failure is asserted as signalled, never its message or code.
  {
    const failingRun = () => {
      throw new Error('Synthetic SQLite write failure');
    };

    const singlePairing = createPairing(loopbackOrigin);
    const singleExchange = await pairExchange({ code: singlePairing.code, origin: loopbackOrigin });
    assert.equal(singleExchange.status, 200);
    const singleToken = singleExchange.json.token;
    const singleBridge = await openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(singleToken),
    });
    const singleClosed = socketClosed(singleBridge.socket);
    const originalRevokeRun = browserSessions.revoke.run;
    browserSessions.revoke.run = failingRun;
    try {
      await invokeOutcome(() => server.webDesktop.revoke(sessionIdForToken(singleToken)));
      await Promise.race([
        singleClosed,
        new Promise((resolveRace) => setTimeout(resolveRace, 5_000)),
      ]);
      assert.equal(singleBridge.socket.readyState, WebSocket.CLOSED, 'failed revoke must still close the live bridge');
      await assert.rejects(openBridge({
        origin: loopbackOrigin,
        protocols: bridgeProtocols(singleToken),
      }));
    } finally {
      browserSessions.revoke.run = originalRevokeRun;
    }
    await server.webDesktop.revoke(sessionIdForToken(singleToken));
    await assert.rejects(openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(singleToken),
    }));

    const globalPairing = createPairing(loopbackOrigin);
    const globalExchange = await pairExchange({ code: globalPairing.code, origin: loopbackOrigin });
    assert.equal(globalExchange.status, 200);
    const globalToken = globalExchange.json.token;
    const globalBridge = await openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(globalToken),
    });
    const globalClosed = socketClosed(globalBridge.socket);
    const originalRevokeAllRun = browserSessions.revokeAll.run;
    browserSessions.revokeAll.run = failingRun;
    try {
      const failureOutcome = await invokeOutcome(() => server.webDesktop.revokeAll());
      assert.equal(failureOutcome.signaled, true, 'revokeAll must signal the SQLite write failure');
      await Promise.race([
        globalClosed,
        new Promise((resolveRace) => setTimeout(resolveRace, 5_000)),
      ]);
      assert.equal(globalBridge.socket.readyState, WebSocket.CLOSED, 'failed revokeAll must still close live bridges');
      await assert.rejects(openBridge({
        origin: loopbackOrigin,
        protocols: bridgeProtocols(globalToken),
      }));
    } finally {
      browserSessions.revokeAll.run = originalRevokeAllRun;
    }
    const repeatedOutcome = await invokeOutcome(() => server.webDesktop.revokeAll());
    assert.equal(repeatedOutcome.signaled, false, 'repeated revokeAll must succeed once writes work again');
    await assert.rejects(openBridge({
      origin: loopbackOrigin,
      protocols: bridgeProtocols(globalToken),
    }));
  }

  console.log('Web desktop tests passed.');
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  clearTimeout(watchdog);
  for (const socket of sockets) {
    try { socket.terminate(); } catch { /* already closed */ }
  }
  await server.close().catch(() => {});
  database.closeDatabase();
  rmSync(resolvedProfile, { recursive: true, force: true });
}
process.exit(failure ? 1 : 0);
