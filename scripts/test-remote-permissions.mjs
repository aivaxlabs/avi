import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';
import WebSocket from 'ws';
import { ORPC_PROTOCOL, OrpcPeer } from '../src/shared/orpc.js';

const timestamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-') + '-UTC';
const testRoot = join(tmpdir(), '.avi', 'visualizations', timestamp, 'remote-permissions-test');
mkdirSync(testRoot, { recursive: true });
const profile = mkdtempSync(join(testRoot, 'profile-'));
process.env.USERPROFILE = profile;
process.env.HOME = profile;
app.setPath('userData', profile);
app.setAppPath(fileURLToPath(new URL('..', import.meta.url)));

const {
  createConversation,
  getConversation,
  getPreferences,
  getRemoteApiKeys,
  setRemoteSettings,
  setTuningSettings,
} = await import('../src/main/database.js');
const { ChatRunner } = await import('../src/main/chat-runner.js');
const { RemoteMcpServer } = await import('../src/main/remote-mcp-server.js');

const applyDefault = (permissionMode) => setTuningSettings({
  ...getPreferences().tuning,
  defaultPermissionMode: permissionMode,
});
applyDefault('read_only');
setRemoteSettings({ enabled: true });

let server;
let serverStarted;
const start = RemoteMcpServer.prototype.start;
RemoteMcpServer.prototype.start = function () {
  server = this;
  serverStarted = start.call(this, 0);
  return serverStarted;
};

const sends = [];
ChatRunner.prototype.send = async function (payload) {
  sends.push(payload);
  return { conversation: getConversation(payload.conversationId) };
};

const sockets = [];
const timeout = setTimeout(() => {
  console.error('Remote permission tests timed out.');
  app.exit(1);
}, 25_000);

async function runTest() {
  await import('../src/main/runtime.js');
  assert.ok(serverStarted, 'Remote Control should start');
  await serverStarted;
  const { value: apiKey } = getRemoteApiKeys()[0];
  const authorization = `Bearer ${apiKey}`;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  async function connect(path) {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, ORPC_PROTOCOL, {
      headers: { Authorization: authorization },
    });
    sockets.push(socket);
    const peer = new OrpcPeer({
      send: (frame) => socket.send(Buffer.from(frame)),
      isOpen: () => socket.readyState === WebSocket.OPEN,
      bufferedAmount: () => socket.bufferedAmount,
      onRequest: () => encoder.encode('OK'),
    });
    socket.on('message', (data, isBinary) => {
      if (isBinary) peer.receive(new Uint8Array(data));
    });
    await once(socket, 'open');
    return async (method, params) => {
      const bytes = await peer.call(method.replace(':', '.'), encoder.encode(JSON.stringify({
        operationId: crypto.randomUUID(),
        expiresAt: Date.now() + 10_000,
        params,
      })));
      const response = JSON.parse(decoder.decode(bytes));
      assert.ok(!response.error, JSON.stringify(response.error));
      return response.result;
    };
  }

  async function postOpenCode(path, body, expectedStatus) {
    const response = await fetch(`http://127.0.0.1:${server.port}/opencode/api/session${path}`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, expectedStatus);
    if (expectedStatus !== 204) return (await response.json()).data;
  }

  const globalRpc = await connect('/rpc');
  const { id: rpcThread } = await globalRpc('conversations:create', { projectPath: profile, orchestrationMode: 'plan' });
  const rpc = await connect(`/rpc/conversations/streams/${rpcThread}`);
  const { id: session } = await postOpenCode('', { location: { directory: profile } }, 200);
  const sessionRpc = await connect(`/rpc/conversations/streams/${session}`);
  const rpcContext = await rpc('conversations:context', { limit: 1 });
  assert.equal(rpcContext.composer.permissionMode, 'read_only');
  assert.equal(rpcContext.composer.workMode, 'plan');
  assert.equal((await sessionRpc('conversations:context', { limit: 1 })).composer.permissionMode, 'read_only');

  applyDefault('ask_for_approval');
  const { id: nextThread } = await globalRpc('conversations:create', { projectPath: profile });
  const nextRpc = await connect(`/rpc/conversations/streams/${nextThread}`);
  assert.equal((await nextRpc('conversations:context', { limit: 1 })).composer.permissionMode, 'ask_for_approval');
  assert.equal((await rpc('composer-state:save', { draftText: 'Draft' })).permissionMode, 'read_only');

  const legacyThread = createConversation({ projectPath: profile });
  const legacyRpc = await connect(`/rpc/conversations/streams/${legacyThread.id}`);
  await legacyRpc('chat:send', { text: 'Keep the legacy fallback' });
  await rpc('chat:send', { text: 'Use saved permission' });
  await rpc('chat:send', { text: 'Use explicit permission', permissionMode: 'approve_for_me' });
  await postOpenCode(`/${session}/agent`, { agent: 'plan' }, 204);
  await postOpenCode(`/${session}/prompt`, { text: 'Use saved OpenCode permission' }, 200);
  await postOpenCode(`/${session}/command`, { command: 'review' }, 204);
  assert.deepEqual(sends.map(({ permissionMode }) => permissionMode), [
    undefined,
    'read_only',
    'approve_for_me',
    'read_only',
    'read_only',
  ]);
  console.log('Remote permission tests passed.');
}

app.whenReady().then(runTest).finally(async () => {
  clearTimeout(timeout);
  for (const socket of sockets) socket.terminate();
  await server?.close();
}).then(() => app.exit(0));
