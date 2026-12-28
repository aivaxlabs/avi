import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import electron from 'electron';
import WebSocket from 'ws';
import { OrpcPeer, ORPC_PROTOCOL } from '../src/shared/orpc.js';

const dir = mkdtempSync(join(tmpdir(), 'avi-headless-test-'));
const env = { ...process.env, USERPROFILE: dir, HOME: dir, APPDATA: join(dir, 'AppData/Roaming'), LOCALAPPDATA: join(dir, 'AppData/Local') };
for (const path of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(path, { recursive: true });
const base = [`--user-data-dir=${join(dir, 'user-data')}`, '.', '--profile', 'CLI fixture'];
function cli(...args) {
  const result = spawnSync(electron, [...base, ...args], { env, encoding: 'utf8', timeout: 25_000 });
  assert.equal(result.status, 0, result.stderr || 'Command failed');
  return JSON.parse(result.stdout);
}
async function check(flags, fullAccess, browserEnabled) {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  const origin = `http://127.0.0.1:${port}`;
  let child;
  let closed;
  let socket;
  let startupError = '';
  const launch = () => {
    startupError = '';
    child = spawn(electron, [...base, '--headless', '--remote-control', '--remote-control-port', String(port), ...flags], { env });
    closed = once(child, 'exit');
    child.stderr.on('data', (chunk) => { startupError += chunk; });
  };
  const waitReady = async () => {
    const deadline = Date.now() + 20_000;
    while (true) {
      assert.equal(child.exitCode, null, `Headless startup failed: ${startupError.slice(0, 300)}`);
      if (await fetch(origin).catch(() => null)) break;
      if (Date.now() > deadline) throw new Error('Headless startup timed out.');
      await delay(100);
    }
  };
  const stopChild = async () => {
    socket?.terminate();
    socket = undefined;
    child.kill();
    await closed;
  };
  const assertRunning = () => {
    const state = cli('remote', 'status');
    assert.equal(state.running, true);
    assert.equal(state.port, port);
    assert.equal(state.browserEnabled, browserEnabled);
  };
  const connect = async (tokenToConnect) => {
    socket = new WebSocket(`ws://127.0.0.1:${port}/desktop/bridge`, [ORPC_PROTOCOL, `avi-desktop.${tokenToConnect}`], { origin });
    const peer = new OrpcPeer({ send: (bytes) => socket.send(bytes), isOpen: () => socket.readyState === WebSocket.OPEN });
    socket.on('message', (bytes) => peer.receive(bytes));
    socket.once('close', () => peer.terminate());
    socket.on('error', () => {});
    try {
      await once(socket, 'open');
    } catch {
      // 2026-12-26: Keep authentication headers out of test diagnostics.
      throw new Error('Desktop bridge connection failed.');
    }
    return async (method, body = {}) => JSON.parse(new TextDecoder().decode(await peer.call(method, Buffer.from(JSON.stringify(body)))));
  };
  try {
    launch();
    await waitReady();
    assert.equal((await fetch(`${origin}/desktop/`)).status, browserEnabled ? 200 : 404);
    assert.equal((await fetch(`${origin}/openapi.json`)).status === 404, flags.includes('--no-remote-opencode'));
    assertRunning();
    if (!flags.length) {
      for (const flag of ['--no-remote-browser', '--no-remote-opencode']) {
        const retry = spawnSync(electron, [...base, flag], { env, encoding: 'utf8', timeout: 15_000 });
        assert.equal(retry.status, 1);
        assert.match(retry.stderr, /already running/);
      }
    }
    if (!browserEnabled) return;
    const pairing = cli('remote', 'pair-browser');
    assert.equal(pairing.fullAccess, fullAccess);
    const response = await fetch(`${origin}/desktop/pair`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ code: pairing.code }),
    });
    assert.equal(response.status, 200);
    const { token } = await response.json();
    const call = await connect(token);
    const capabilities = await call('desktop.capabilities');
    assert.equal(capabilities.fullAccess, fullAccess);
    assert.equal(capabilities.headless, true);
    assert.match(capabilities.draftScope, /^[a-f0-9]{64}$/);
    for (const channel of ['remote:state', 'secret-vault:list', 'plugins:list']) {
      const result = await call('desktop.invoke', { channel, fullAccess: true });
      assert.equal(result.ok, fullAccess, channel);
    }

    // 2026-12-26: Resume the same session in a fresh process without exchanging a second code.
    await stopChild();
    launch();
    await waitReady();
    assert.equal((await fetch(`${origin}/desktop/`)).status, 200);
    assertRunning();
    const reconnectCall = await connect(token);
    assert.deepEqual(await reconnectCall('desktop.capabilities'), capabilities);
    const disconnected = once(socket, 'close');
    cli('remote', 'revoke-browsers', '--yes');
    await disconnected;

    await stopChild();
    launch();
    await waitReady();
    assertRunning();
    socket = new WebSocket(`ws://127.0.0.1:${port}/desktop/bridge`, [ORPC_PROTOCOL, `avi-desktop.${token}`], { origin });
    await assert.rejects(once(socket, 'open'), /Unexpected server response: 401/);
  } finally {
    await stopChild();
  }
}
try {
  // 2026-12-26: Finish first-run Chromium storage initialization before forcibly stopping Windows services.
  assert.equal(cli('info').profile.name, 'CLI fixture');
  await check(['--no-remote-opencode', '--remote-browser', '--browser-dangerous-full-access'], true, true);
  await check(['--remote-opencode', '--no-remote-browser'], false, false);
  await check([], false, true);
  assert.equal(cli('remote', 'status').enabled, false);
  console.log('Headless CLI tests passed.');
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
