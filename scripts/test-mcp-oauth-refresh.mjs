import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let savedSessions;
mock.module('../src/main/database.js', () => ({
  getMcpOAuthSessions: () => ({}),
  setMcpOAuthSessions: (sessions) => { savedSessions = structuredClone(sessions); },
}));
const { McpManager } = await import('../src/main/mcp-manager.js');

const issuer = 'https://oauth.invalid';
const url = `${issuer}/mcp`;
const tokenEndpoint = `${issuer}/token`;
const originalFetch = globalThis.fetch;
const manager = new McpManager({
  globalRoot: join(tmpdir(), crypto.randomUUID()),
  sendEvent: () => {},
  managedServers: [{
    name: 'Test',
    config: {
      type: 'streamable-http',
      url,
      auth: { type: 'oauth2', clientId: 'test' },
    },
  }],
});

function tokens(generation) {
  return {
    access_token: `access-${generation}`,
    refresh_token: `refresh-${generation}`,
    token_type: 'Bearer',
  };
}

const exchanges = [];
let generation = 1;
let expired = false;
let revoked = false;
let rejected = 0;
const bothSent = Promise.withResolvers();
const lateSent = Promise.withResolvers();
const deliverLate = Promise.withResolvers();

globalThis.fetch = async (target, init) => {
  if (String(target) === tokenEndpoint) {
    const refresh = new URLSearchParams(init.body).get('refresh_token');
    exchanges.push(refresh);
    if (revoked || refresh !== tokens(generation).refresh_token) {
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    expired = false;
    generation += 1;
    return Response.json(tokens(generation));
  }

  assert.equal(String(target), url);
  if (init.method !== 'POST') return new Response(null, { status: 405 });
  const { id, method, params } = JSON.parse(init.body);
  if (method === 'notifications/initialized') return new Response(null, { status: 202 });
  const reply = (result) => Response.json({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    return reply({
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'Test', version: '1' },
    });
  }

  assert.equal(method, 'tools/list');
  assert.equal(new Headers(init.headers).get('authorization'), `Bearer access-${generation}`);
  if (!expired) return reply({ tools: [] });

  // 2026-12-30: Synchronize on actual POSTs so the first two 401s race and the third
  // arrives only after a different request has already rotated the session.
  rejected += 1;
  if (rejected === 1) await bothSent.promise;
  if (rejected === 2) bothSent.resolve();
  if (rejected === 3) {
    lateSent.resolve();
    await deliverLate.promise;
  }
  return new Response(null, { status: 401 });
};

const timeout = setTimeout(() => { throw new Error('OAuth regression test stalled.'); }, 10000);
try {
  const scope = await manager.loadScope(manager.globalRoot, 'global');
  const record = scope.records.get('Test');
  manager.oauthSessions[record.key] = {
    tokens: tokens(1),
    discoveryState: {
      authorizationServerUrl: issuer,
      resourceMetadata: { resource: url },
      authorizationServerMetadata: {
        issuer,
        token_endpoint: tokenEndpoint,
        authorization_endpoint: `${issuer}/authorize`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      },
    },
  };
  await manager.connectRecord(record);
  assert.equal(record.status, 'ready');
  const list = () => record.client.listTools();

  expired = true;
  const results = await Promise.allSettled([list(), list()]);
  assert.deepEqual(exchanges, ['refresh-1']);
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'fulfilled']);
  assert.equal(savedSessions[record.key].tokens.refresh_token, 'refresh-2');

  expired = true;
  const late = list();
  await lateSent.promise;
  await list();
  deliverLate.resolve();
  await late;
  assert.deepEqual(exchanges, ['refresh-1', 'refresh-2']);
  assert.equal(savedSessions[record.key].tokens.refresh_token, 'refresh-3');
  assert.equal(manager.oauthStates.size, 0);

  expired = true;
  revoked = true;
  await assert.rejects(list(), /Unauthorized/);
  assert.equal(record.status, 'auth-required');
  assert.equal(manager.oauthStates.size, 1);
  assert.equal(savedSessions[record.key].tokens, undefined);
  console.log('MCP OAuth refresh regression test passed.');
} finally {
  clearTimeout(timeout);
  await manager.closeAll();
  globalThis.fetch = originalFetch;
}
