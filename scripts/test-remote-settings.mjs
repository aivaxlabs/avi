import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';

// Regression coverage for remote-control settings precedence (2026-12-27):
// saved profile preferences must never absorb one-launch startup overrides
// (--remote-control / --no-remote-control / --remote-control-port), and only
// a valid, non-overridden deactivation may end browser sessions. This file
// exercises the real runtime handler through server.invokeApplicationRequest
// (the same dispatch the web bridge uses) with a mutable `startup` object to
// simulate relaunches with different flags inside one Electron process.
// Review when startup flags stop being read from the shared `startup` object
// or when a dedicated test:remote-settings harness replaces this simulation.
//
// The default profile lives under homedir()/.aivax (see src/main/profiles.js),
// so every home-derived root must point at a temporary home before any
// src/main import; otherwise the real user profile would be touched.
const root = fileURLToPath(new URL('..', import.meta.url));
const timestamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-') + '-UTC';
const artifactsRoot = join(tmpdir(), '.avi', 'visualizations', timestamp, 'remote-settings');
mkdirSync(artifactsRoot, { recursive: true });
const profileHome = mkdtempSync(join(artifactsRoot, 'profile-'));
process.env.HOME = profileHome;
process.env.USERPROFILE = profileHome;
process.env.APPDATA = join(profileHome, 'AppData', 'Roaming');
process.env.LOCALAPPDATA = join(profileHome, 'AppData', 'Local');
delete process.env.VITE_DEV_SERVER_URL;
delete process.env.CHAT_APP_SMOKE_TEST;
delete process.env.CHAT_APP_OPEN_DEVTOOLS;
app.setPath('userData', join(profileHome, '.aivax', 'user-data'));
app.setPath('sessionData', join(profileHome, '.aivax', 'user-data', 'session-data'));
app.setAppPath(root);

// Reserve distinct free loopback ports up front so no phase depends on the
// default port (or a port from a previous phase) being free on this machine.
async function reserveFreePort(reservedPorts) {
  for (;;) {
    const port = await new Promise((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once('error', rejectPort);
      probe.listen(0, '127.0.0.1', () => {
        const { port: probedPort } = probe.address();
        probe.close(() => resolvePort(probedPort));
      });
    });
    if (!reservedPorts.has(port)) {
      reservedPorts.add(port);
      return port;
    }
  }
}

const reservedPorts = new Set();
const savedPortInitial = await reserveFreePort(reservedPorts);
const portFromUiToggle = await reserveFreePort(reservedPorts);
const portFromPortOnlySave = await reserveFreePort(reservedPorts);
const startupPortOverride = await reserveFreePort(reservedPorts);
const portForSessionPhase = await reserveFreePort(reservedPorts);
const portChangedWhileTemporarilyOff = await reserveFreePort(reservedPorts);

const { getRemoteSettings, setRemoteSettings } = await import('../src/main/database.js');
const { startup } = await import('../src/main/cli/options.js');
const { RemoteMcpServer } = await import('../src/main/remote-mcp-server.js');

// Capture the server instance the runtime creates, without changing the port
// it was asked to listen on (unlike test-web-renderer, which forces port 0).
let server;
const originalStart = RemoteMcpServer.prototype.start;
RemoteMcpServer.prototype.start = function captureServer(...args) {
  server = this;
  return originalStart.apply(this, args);
};

// Boot condition for the first phase: profile saved disabled, but this launch
// forces Remote Control on via startup.enabled (e.g. --remote-control).
setRemoteSettings({ enabled: false, port: savedPortInitial });
startup.enabled = true;
startup.port = undefined;

const timeout = setTimeout(() => app.exit(2), 120_000);

app.whenReady().then(runTest).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(timeout);
  app.exit(process.exitCode || 0);
});

async function runTest() {
  try {
    await import('../src/main/runtime.js');
    await waitForServerOn(savedPortInitial);

    const save = (payload) => server.invokeApplicationRequest('remote:save', payload);
    const state = () => server.invokeApplicationRequest('remote:state');
    const saved = () => getRemoteSettings();
    const sessionCount = () => server.webDesktop.state().sessions;
    const pendingUntil = () => server.webDesktop.state().pendingUntil;
    const originFor = (port) => `http://127.0.0.1:${port}`;

    // --- Boot: saved.enabled=false, startup.enabled=true -------------------
    assert.deepEqual(saved(), { enabled: false, port: savedPortInitial },
      'boot precondition: saved profile stays disabled on the initial saved port');
    assertListenerShape(await state(), { enabled: true, port: savedPortInitial, running: true },
      'boot: effective state follows startup.enabled=true');
    assert.equal((await state()).enabledOverridden, true, 'boot: enabled override is reported');
    assert.equal((await state()).portOverridden, false, 'boot: port is not overridden');
    await assertListenerResponds(savedPortInitial);

    // A valid browser session plus a pending pairing code, used to prove that
    // later rejected saves do not revoke sessions or drop the pending code.
    await createBrowserSession(originFor(savedPortInitial));
    assert.equal(sessionCount(), 1, 'setup: one valid browser session exists');
    const pendingAfterSetup = await createPendingPairing(originFor(savedPortInitial));
    assert.ok(pendingAfterSetup > Date.now(), 'setup: a pairing code is pending');

    // --- Phase 1: UI toggle save echoes the effective enabled value --------
    // The Local tab toggle sends { enabled: true, port: <effective port> }.
    const afterToggleSave = await save({ enabled: true, port: portFromUiToggle });
    assert.deepEqual(saved(), { enabled: false, port: portFromUiToggle },
      'UI save with startup.enabled=true must keep saved.enabled=false and persist only the new port');
    assertListenerShape(afterToggleSave, { enabled: true, port: portFromUiToggle, running: true },
      'UI save: effective state stays enabled on the new port');
    assert.equal(server.port, portFromUiToggle, 'UI save: listener moved to the new port');
    await assertListenerResponds(portFromUiToggle);
    assert.equal(sessionCount(), 1, 'UI save: the persisted browser session is not revoked by a port change');

    // --- Phase 2: port-only save (no enabled field) -------------------------
    const afterPortOnlySave = await save({ port: portFromPortOnlySave });
    assert.deepEqual(saved(), { enabled: false, port: portFromPortOnlySave },
      'port-only save must keep saved.enabled=false and change only the saved port');
    assertListenerShape(afterPortOnlySave, { enabled: true, port: portFromPortOnlySave, running: true },
      'port-only save: listener continues enabled on the newest port');
    assert.equal(server.port, portFromPortOnlySave, 'port-only save: listener moved to the newest port');
    await assertListenerResponds(portFromPortOnlySave);
    assert.equal(sessionCount(), 1, 'port-only save: the persisted browser session survives');

    // --- Phase 3: conflicting enabled override rejects without effects -----
    await assertSaveRejects(
      save({ enabled: false, port: portFromPortOnlySave }),
      /overridden by startup options/,
      'disabling against startup.enabled=true',
    );
    assert.deepEqual(saved(), { enabled: false, port: portFromPortOnlySave },
      'conflicting enabled save must not change saved preferences');
    assertListenerShape(await state(), { enabled: true, port: portFromPortOnlySave, running: true },
      'conflicting enabled save must not stop or move the listener');
    assert.equal(server.port, portFromPortOnlySave, 'conflicting enabled save: listener port unchanged');
    await assertListenerResponds(portFromPortOnlySave);
    assert.equal(sessionCount(), 1, 'conflicting enabled save must not revoke the browser session');

    // --- Phase 4: startup.port override is never persisted ------------------
    // Simulate a relaunch with --remote-control-port and no enabled override.
    // Closing the listener is only the relaunch simulation (a real process
    // restart starts with no listener); persisted sessions remain in the DB.
    startup.enabled = undefined;
    startup.port = startupPortOverride;
    await server.close();
    assertListenerShape(await state(), { enabled: false, port: startupPortOverride, running: false },
      'relaunch with only a port override: effective port is the override, saved enabled still applies');
    assert.equal((await state()).portOverridden, true, 'port override is reported');

    // UI toggle on sends the effective (overridden) port along with enabled.
    const afterToggleWithPortOverride = await save({ enabled: true, port: startupPortOverride });
    assert.deepEqual(saved(), { enabled: true, port: portFromPortOnlySave },
      'toggling enabled must not persist startup.port into the saved profile');
    assertListenerShape(afterToggleWithPortOverride, { enabled: true, port: startupPortOverride, running: true },
      'listener uses the startup port for this launch');
    assert.equal(server.port, startupPortOverride, 'listener is on the startup port');
    await assertListenerResponds(startupPortOverride);

    // Toggling back off is valid here (enabled is not overridden) and must
    // still leave the saved port untouched while ending sessions.
    const afterDisableWithPortOverride = await save({ enabled: false, port: startupPortOverride });
    assert.deepEqual(saved(), { enabled: false, port: portFromPortOnlySave },
      'disabling must not persist startup.port either');
    assertListenerShape(afterDisableWithPortOverride, { enabled: false, port: startupPortOverride, running: false },
      'valid disable under a port override stops the listener');
    assert.equal(server.port, null, 'valid disable: no listener port remains');
    assert.equal(sessionCount(), 0, 'valid disable ends browser sessions');
    assert.equal(pendingUntil(), null, 'valid disable drops any pending pairing code');

    // --- Phase 5: conflicting port override rejects without effects --------
    await assertSaveRejects(
      save({ port: portForSessionPhase }),
      /overridden by startup options/,
      'port-only save against startup.port',
    );
    await assertSaveRejects(
      save({ enabled: true, port: portForSessionPhase }),
      /overridden by startup options/,
      'toggle save with a non-override port',
    );
    assert.deepEqual(saved(), { enabled: false, port: portFromPortOnlySave },
      'conflicting port saves must not change saved preferences');
    assertListenerShape(await state(), { enabled: false, port: startupPortOverride, running: false },
      'conflicting port saves must not start a listener');
    assert.equal(server.port, null, 'conflicting port saves: still no listener');

    // --- Phase 6: invalid save with a live session rejects cleanly ---------
    // Relaunch simulation with no overrides; enable through the real handler.
    startup.port = undefined;
    const enabledForSessionPhase = await save({ enabled: true, port: portForSessionPhase });
    assert.deepEqual(saved(), { enabled: true, port: portForSessionPhase },
      'setup: enabling without overrides persists enabled and port');
    assertListenerShape(enabledForSessionPhase, { enabled: true, port: portForSessionPhase, running: true },
      'setup: listener runs on the session-phase port');
    await assertListenerResponds(portForSessionPhase);

    await createBrowserSession(originFor(portForSessionPhase));
    assert.equal(sessionCount(), 1, 'setup: one valid browser session for the invalid-save phase');
    const pendingBeforeInvalidSave = await createPendingPairing(originFor(portForSessionPhase));
    assert.ok(pendingBeforeInvalidSave > Date.now(), 'setup: pairing code pending before invalid save');

    await assertSaveRejects(
      save({ enabled: false, port: 0 }),
      /Remote settings are invalid/,
      'save with port 0',
    );
    assert.deepEqual(saved(), { enabled: true, port: portForSessionPhase },
      'invalid save must not change saved preferences');
    assertListenerShape(await state(), { enabled: true, port: portForSessionPhase, running: true },
      'invalid save must not stop the listener');
    assert.equal(server.port, portForSessionPhase, 'invalid save: listener port unchanged');
    await assertListenerResponds(portForSessionPhase);
    assert.equal(sessionCount(), 1, 'invalid save must not revoke the valid browser session');
    assert.equal(pendingUntil(), pendingBeforeInvalidSave,
      'invalid save must not drop or replace the pending pairing code');

    // The pending code must still be redeemable, proving it survived intact.
    // (Only the outcome is asserted; the code and token are never printed.)
    const redeemed = await redeemPendingPairing(originFor(portForSessionPhase));
    assert.equal(redeemed, true, 'pending pairing code still redeems after the rejected save');
    assert.equal(sessionCount(), 2, 'redeeming the surviving code creates its session');
    assert.equal(pendingUntil(), null, 'redeemed code is consumed');
    const pendingBeforeDisable = await createPendingPairing(originFor(portForSessionPhase));
    assert.ok(pendingBeforeDisable > Date.now(), 'setup: fresh pairing code pending before valid disable');

    // --- Phase 7: a valid deactivation ends sessions and stops listening ---
    const afterValidDisable = await save({ enabled: false, port: portForSessionPhase });
    assert.deepEqual(saved(), { enabled: false, port: portForSessionPhase },
      'valid disable persists enabled=false with the current port');
    assertListenerShape(afterValidDisable, { enabled: false, port: portForSessionPhase, running: false },
      'valid disable reports the listener stopped');
    assert.equal(server.port, null, 'valid disable: listener port cleared');
    await assertListenerDown(portForSessionPhase);
    assert.equal(sessionCount(), 0, 'valid disable revokes all browser sessions');
    assert.equal(pendingUntil(), null, 'valid disable drops the pending pairing code');

    // --- Phase 8: --no-remote-control (temporary off) preserves sessions ---
    // Re-enable normally and create a session, then simulate a relaunch with
    // startup.enabled=false while the profile preference remains enabled=true.
    await save({ enabled: true, port: portForSessionPhase });
    await createBrowserSession(originFor(portForSessionPhase));
    assert.equal(sessionCount(), 1, 'setup: session exists before the temporary-off relaunch');
    startup.enabled = false;
    await server.close(); // relaunch simulation: no listener in the new process
    assert.deepEqual(saved(), { enabled: true, port: portForSessionPhase },
      'temporary-off relaunch keeps the saved enabled=true preference');
    assertListenerShape(await state(), { enabled: false, port: portForSessionPhase, running: false },
      'temporary-off relaunch: effective state is off for this launch only');
    assert.equal(sessionCount(), 1, 'temporary-off relaunch alone does not revoke sessions');

    // Changing the port while temporarily off updates the saved port only.
    const afterPortChangeWhileOff = await save({ port: portChangedWhileTemporarilyOff });
    assert.deepEqual(saved(), { enabled: true, port: portChangedWhileTemporarilyOff },
      'port change while temporarily off persists the new saved port and keeps saved.enabled=true');
    assertListenerShape(afterPortChangeWhileOff, { enabled: false, port: portChangedWhileTemporarilyOff, running: false },
      'port change while temporarily off does not start a listener');
    assert.equal(sessionCount(), 1, 'port change while temporarily off must not destroy sessions');

    // Echoing the effective enabled=false (as a disabled toggle would) is not
    // a user deactivation: it must not revoke sessions or rewrite the profile.
    const afterEchoWhileOff = await save({ enabled: false, port: portChangedWhileTemporarilyOff });
    assert.deepEqual(saved(), { enabled: true, port: portChangedWhileTemporarilyOff },
      'echoing startup.enabled=false must not persist enabled=false');
    assertListenerShape(afterEchoWhileOff, { enabled: false, port: portChangedWhileTemporarilyOff, running: false },
      'echoing startup.enabled=false keeps this launch off');
    assert.equal(sessionCount(), 1, 'echoing startup.enabled=false must not revoke sessions');

    // Trying to enable against --no-remote-control conflicts and changes nothing.
    await assertSaveRejects(
      save({ enabled: true, port: portChangedWhileTemporarilyOff }),
      /overridden by startup options/,
      'enabling against startup.enabled=false',
    );
    assert.deepEqual(saved(), { enabled: true, port: portChangedWhileTemporarilyOff },
      'conflicting enable while temporarily off changes no saved preferences');
    assert.equal(sessionCount(), 1, 'conflicting enable while temporarily off preserves sessions');

    // A later normal launch (no override) listens on the port saved while
    // temporarily off, and the sessions persisted through that launch remain.
    startup.enabled = undefined;
    const afterNormalRelaunch = await save({ enabled: true, port: portChangedWhileTemporarilyOff });
    assertListenerShape(afterNormalRelaunch, { enabled: true, port: portChangedWhileTemporarilyOff, running: true },
      'normal relaunch after temporary off listens on the saved port');
    assert.equal(server.port, portChangedWhileTemporarilyOff, 'normal relaunch: listener on the saved port');
    await assertListenerResponds(portChangedWhileTemporarilyOff);
    assert.equal(sessionCount(), 1, 'sessions survive a temporary-off launch and a later normal launch');

    console.log('Remote settings tests passed.');
  } finally {
    clearTimeout(timeout);
    try { await server?.close(); } catch { /* already closed by a phase */ }
    try { rmSync(profileHome, { recursive: true, force: true }); } catch { /* open DB handles can block cleanup on Windows */ }
  }
}

function assertListenerShape(state, expected, label) {
  assert.deepEqual(
    { enabled: state.enabled, port: state.port, running: state.running },
    expected,
    label,
  );
}

async function assertSaveRejects(promise, messagePattern, label) {
  await assert.rejects(promise, messagePattern, `${label} must reject`);
}

async function waitForServerOn(expectedPort) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server?.running && server.port === expectedPort) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error('Timed out waiting for the remote listener to start on the saved port');
}

// The pairing code and session token are credentials: they are only passed
// between the server and the loopback request below, never logged.
let lastPairingCode;
async function createPendingPairing(origin) {
  const pairing = server.webDesktop.createPairing(origin);
  lastPairingCode = pairing.code;
  return pairing.expiresAt;
}

async function createBrowserSession(origin) {
  await createPendingPairing(origin);
  assert.equal(await redeemPendingPairing(origin), true, 'setup: pairing redemption must succeed');
}

async function redeemPendingPairing(origin) {
  const { status } = await loopbackRequest(origin, '/desktop/pair', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ code: lastPairingCode }),
  });
  return status === 200;
}

async function assertListenerResponds(port) {
  const { status } = await loopbackRequest(`http://127.0.0.1:${port}`, '/');
  assert.equal(status, 404, 'listener must answer HTTP on the expected port');
}

async function assertListenerDown(port) {
  let error;
  try {
    await loopbackRequest(`http://127.0.0.1:${port}`, '/');
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'listener must refuse connections after a valid disable');
  assert.ok(
    ['ECONNREFUSED', 'ECONNRESET'].includes(error.code),
    `listener-down probe must fail to connect (got ${error.code ?? 'no error code'})`,
  );
}

function loopbackRequest(origin, path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(path, origin);
  return new Promise((resolveRequest, rejectRequest) => {
    const request = httpRequest({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method,
      headers,
      timeout: 5_000,
    }, (response) => {
      response.resume();
      response.once('end', () => resolveRequest({ status: response.statusCode }));
    });
    request.once('timeout', () => request.destroy(new Error('loopback request timed out')));
    request.once('error', rejectRequest);
    if (body !== undefined) request.write(body);
    request.end();
  });
}
