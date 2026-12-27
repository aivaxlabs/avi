import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

// The default profile lives under homedir()/.aivax (see src/main/profiles.js),
// so HOME/USERPROFILE must point at a temporary home before any src/main
// import resolves profile paths; otherwise the real user profile is touched.
// Decision: 2026-12-26. Review when profile resolution stops using homedir().
const root = fileURLToPath(new URL('..', import.meta.url));
const timestamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-') + '-UTC';
const artifactsRoot = join(tmpdir(), '.avi', 'visualizations', timestamp, 'browser-settings');
mkdirSync(artifactsRoot, { recursive: true });
const profileHome = mkdtempSync(join(artifactsRoot, 'profile-'));
process.env.HOME = profileHome;
process.env.USERPROFILE = profileHome;
delete process.env.VITE_DEV_SERVER_URL;
delete process.env.CHAT_APP_SMOKE_TEST;
delete process.env.CHAT_APP_OPEN_DEVTOOLS;
app.setPath('userData', join(profileHome, '.aivax', 'user-data'));
app.setAppPath(root);

// Pick a free port up front so enabling Remote Control never depends on the
// default port being free on the developer machine.
const freePort = await new Promise((resolvePort, rejectPort) => {
  const probe = createServer();
  probe.once('error', rejectPort);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolvePort(port));
  });
});

const timeout = setTimeout(() => app.exit(2), 120_000);
let mainWindow;

app.whenReady().then(async () => {
try {
  // Real runtime: creates the main window with preload loading dist/index.html.
  await import('../src/main/runtime.js');
  mainWindow = await waitForMainWindow();
  const evaluate = (source) => mainWindow.webContents.executeJavaScript(source);

  // Native local renderer (not the web client) served from the built dist.
  await waitFor(evaluate, 'window.chatApp && !window.chatApp.isWeb && document.querySelector(".activity-bar")', 'native app boot', 60_000);
  assert.equal(await evaluate('Boolean(window.chatApp.isWeb)'), false, 'local renderer must not be the web client');
  assert.ok((await evaluate('location.pathname')).replaceAll('\\', '/').includes('/dist/index.html'), 'renderer must load from dist/index.html');

  // Settings -> Remote control, through the real navigation controls.
  await evaluate(`(() => {
    const remoteNav = [...document.querySelectorAll('.settings-navigation button')]
      .find((button) => button.textContent.trim() === 'Remote control');
    if (!remoteNav || !remoteNav.getClientRects().length) {
      document.querySelector('.activity-bar button[aria-label="Settings"]')?.click();
    }
    return true;
  })()`);
  await waitFor(evaluate, `(() => {
    const button = [...document.querySelectorAll('.settings-navigation button')]
      .find((item) => item.textContent.trim() === 'Remote control');
    return button && button.getClientRects().length > 0;
  })()`, 'Settings Remote control navigation');
  await evaluate(`[...document.querySelectorAll('.settings-navigation button')]
    .find((button) => button.textContent.trim() === 'Remote control').click()`);
  await waitFor(evaluate, 'document.querySelector(\'[role=tablist][aria-label="Remote control"]\')', 'Remote control tabs');

  const tabLabels = await evaluate(`[...document.querySelectorAll('[role=tablist][aria-label="Remote control"] [role=tab]')]
    .map((tab) => tab.textContent.trim())`);
  assert.ok(tabLabels.includes('Browser'), 'Remote control must have a Browser tab');
  assert.ok(tabLabels.includes('Avi App'), 'Remote control must have an Avi App tab');

  const panelVisible = (id, text) => `(() => {
    const panel = document.getElementById('${id}');
    return panel && !panel.hidden && panel.getClientRects().length > 0
      && panel.textContent.includes(${JSON.stringify(text)});
  })()`;
  const generateCodeButton = (panelId) => `(() => {
    const button = [...document.querySelectorAll('#${panelId} button')]
      .find((item) => item.textContent.trim() === 'Generate code');
    return button ? { disabled: button.disabled } : null;
  })()`;
  const clickTab = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);

  // Browser has its own tabpanel; Generate code is present but disabled while
  // Remote Control is off (fresh profile default).
  await clickTab('remote-tab-browser');
  await waitFor(evaluate, panelVisible('remote-panel-browser', 'Use Avi in a browser'), 'Browser tabpanel');
  assert.deepEqual(await evaluate(generateCodeButton('remote-panel-browser')), { disabled: true },
    'Generate code must be disabled before Remote Control is enabled');

  // Turn Remote Control on from the Local tab, on the probed free port.
  await clickTab('remote-tab-local');
  await waitFor(evaluate, panelVisible('remote-panel-local', 'Local MCP and RPC'), 'Local tabpanel');
  assert.equal(await evaluate(`(() => {
    const input = document.querySelector('#remote-panel-local .remote-port-input');
    if (!input) return false;
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(String(freePort))});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
    return true;
  })()`), true, 'port input must exist on the Local tab');
  await waitForRemoteState(evaluate, (state) => state.port === freePort, 'port saved through the Local tab UI');
  await evaluate(`document.querySelector('#remote-panel-local input.toggle').click()`);
  await waitForRemoteState(evaluate, (state) => state.enabled && state.running, 'Remote Control running after Local toggle');

  // Back on Browser: its own panel is visible again and Generate code enables.
  await clickTab('remote-tab-browser');
  await waitFor(evaluate, panelVisible('remote-panel-browser', 'Use Avi in a browser'), 'Browser tabpanel after enabling');
  assert.deepEqual(await evaluate(generateCodeButton('remote-panel-browser')), { disabled: false },
    'Generate code must enable once Remote Control is running');
  assert.equal(await evaluate(`document.getElementById('remote-panel-browser').textContent.includes('Turn on Remote Control in Local first.')`), false,
    'Browser panel must not ask to enable Remote Control once running');

  // Round trip Browser -> Avi App -> Browser keeps each own tabpanel.
  await clickTab('remote-tab-avi-app');
  await waitFor(evaluate, panelVisible('remote-panel-avi-app', 'Pair Avi App'), 'Avi App tabpanel');
  assert.equal(await evaluate(`document.getElementById('remote-panel-browser').hidden`), true,
    'Browser panel must hide while Avi App is selected');
  await clickTab('remote-tab-browser');
  await waitFor(evaluate, panelVisible('remote-panel-browser', 'Use Avi in a browser'), 'Browser tabpanel after Avi App');
  assert.deepEqual(await evaluate(generateCodeButton('remote-panel-browser')), { disabled: false },
    'Generate code must stay enabled after returning to Browser');

  // Generating through the enabled button shows a one-time code field.
  // Only presence/length are asserted; the code value is never printed.
  await evaluate(`[...document.querySelectorAll('#remote-panel-browser button')]
    .find((button) => button.textContent.trim() === 'Generate code').click()`);
  await waitFor(evaluate, 'document.querySelector(\'#remote-panel-browser [aria-label="One-time pairing code"]\')', 'pairing code field');
  assert.deepEqual(await evaluate(`(() => {
    const input = document.querySelector('#remote-panel-browser [aria-label="One-time pairing code"]');
    return { present: Boolean(input), hasValue: Boolean(input?.value) };
  })()`), { present: true, hasValue: true }, 'Generate code must reveal a filled pairing code field');

  console.log('Browser settings UI tests passed.');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
  try { mainWindow?.destroy(); } catch { /* window may already be gone on boot failure */ }
  try { rmSync(profileHome, { recursive: true, force: true }); } catch { /* open DB handles can block cleanup on Windows */ }
  app.exit(process.exitCode || 0);
}
});

async function waitForMainWindow() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const windows = BrowserWindow.getAllWindows().filter((candidate) => !candidate.isDestroyed());
    const main = windows.find((candidate) => candidate.webContents.getURL().replaceAll('\\', '/').includes('/dist/index.html'))
      ?? windows[0];
    if (main) return main;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error('Timed out waiting for the main window');
}

async function waitFor(evaluate, condition, label, deadlineMs = 15_000) {
  const matched = await evaluate(`new Promise((finish) => {
    const deadline = Date.now() + ${deadlineMs};
    function check() {
      if (${condition}) finish(true);
      else if (Date.now() >= deadline) finish(false);
      else setTimeout(check, 50);
    }
    check();
  })`);
  assert.ok(matched, `UI timeout: ${label}`);
}

async function waitForRemoteState(evaluate, matches, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const state = await evaluate(`window.chatApp.remote.state()
      .then((value) => ({ enabled: value.enabled, running: value.running, port: value.port }))
      .catch(() => null)`);
    if (state && matches(state)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Timed out waiting for remote state: ${label}`);
}
