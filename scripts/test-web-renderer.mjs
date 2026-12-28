import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const timestamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-') + '-UTC';
const root = join(tmpdir(), '.avi', 'visualizations', timestamp, 'web-renderer');
mkdirSync(root, { recursive: true });
const profile = mkdtempSync(join(root, 'profile-'));
process.env.USERPROFILE = profile;
process.env.HOME = profile;
app.setPath('userData', profile);
app.setAppPath(fileURLToPath(new URL('..', import.meta.url)));
const { setRemoteSettings, insertMessage, getComposerState, setComposerState } = await import('../src/main/database.js');
const { RemoteMcpServer } = await import('../src/main/remote-mcp-server.js');
setRemoteSettings({ enabled: true });
let server;
let listening;
const start = RemoteMcpServer.prototype.start;
RemoteMcpServer.prototype.start = function () {
  server = this;
  listening = start.call(this, 0);
  return listening;
};

// 2026-12-28: Allow time for two interrupted WebSocket handshakes.
const timeout = setTimeout(() => app.exit(1), 60_000);
app.whenReady().then(runTest).then(() => app.exit(0));

async function runTest() {
await import('../src/main/runtime.js');
await listening;
const origin = `http://127.0.0.1:${server.port}`;
const errors = [];
function createBrowser() {
  const window = new BrowserWindow({
    show: false, useContentSize: true, width: 390, height: 844,
    webPreferences: { backgroundThrottling: false, sandbox: true, nodeIntegration: false, contextIsolation: true, partition: 'web-test' },
  });
  window.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error') errors.push(message.slice(0, 200));
  });
  return window;
}
let browser = createBrowser();
const evaluate = (source) => browser.webContents.executeJavaScript(source);
const waitFor = async (condition) => {
  const matched = await evaluate(`new Promise((finish) => {
    const deadline = Date.now() + 12000;
    function check() {
      if (${condition}) finish(true);
      else if (Date.now() >= deadline) finish(false);
      else setTimeout(check, 50);
    }
    check();
  })`);
  assert.ok(matched, `${condition}: ${errors.join('; ')} ${await evaluate('document.body.innerText.slice(0, 220)')}`);
};
try {
  assert.equal((await fetch(`${origin}/desktop/src/main/runtime.js`)).status, 404);
  await browser.loadURL(`${origin}/desktop/`);
  await waitFor('document.querySelector("#browser-code")');
  assert.equal(await evaluate('typeof window.chatApp'), 'undefined');
  assert.equal(await evaluate('!!document.querySelector("html[data-phone], link[rel=manifest]")'), false);
  assert.equal(await evaluate('navigator.serviceWorker.getRegistrations().then(items => items.length)'), 0);
  const { code } = server.webDesktop.createPairing(origin);
  await evaluate('document.querySelector("#browser-code").focus()');
  await browser.webContents.insertText(code);
  await evaluate('document.querySelector("form").requestSubmit()');
  await waitFor('window.chatApp?.isWeb && document.querySelector(".activity-bar")');
  assert.equal(await evaluate('typeof window.require'), 'undefined');
  const thread = await evaluate(`window.chatApp.conversations.create({ title: 'Browser fixture' })`);
  insertMessage({ role: 'user', conversationId: thread.id, content: 'Browser fixture' });
  const page = await evaluate(`window.chatApp.conversations.messages({ conversationId: '${thread.id}', limit: 10 })`);
  assert.equal(page.messages[0].content, 'Browser fixture');
  await browser.loadURL(`${origin}/desktop/`);
  await waitFor('window.chatApp?.isWeb && document.querySelector(".activity-bar")');
  assert.equal(await evaluate('window.chatApp.conversations.list().then(rows => rows.length)'), 1);
  browser.destroy();
  browser = createBrowser();
  await browser.loadURL(`${origin}/desktop/`);
  await waitFor('document.querySelector(".activity-bar, #browser-code")');
  assert.equal(await evaluate('Boolean(window.chatApp?.isWeb)'), true, 'A new tab should resume the existing browser session');
  assert.equal(server.webDesktop.state().sessions, 1);
  await evaluate('window.chatApp.remote.disconnect()');
  await waitFor('document.body.innerText.includes("Session ended")');
  assert.equal(server.webDesktop.state().sessions, 0);
  assert.equal(await evaluate('localStorage.getItem("avi.desktop.session") === null'), true);
  const contents = browser.webContents;
  const capture = async (name) => {
    if (!process.env.AVI_PHONE_CAPTURE) return;
    await evaluate('Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))).then(() => true)');
    await evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    writeFileSync(join(root, `${name}.png`), (await browser.webContents.capturePage()).toPNG());
  };
  if (process.env.AVI_PHONE_CAPTURE) console.log('Phone captures:', root);
  contents.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36');
  await browser.loadURL(`${origin}/desktop/`);
  await waitFor('document.querySelector("html[data-phone] #browser-code")');
  await capture('pair');
  assert.equal(await evaluate('document.querySelector("link[rel=manifest]").href'), `${origin}/desktop/manifest.webmanifest`);
  const manifest = await (await fetch(`${origin}/desktop/manifest.webmanifest`)).json();
  assert.equal(manifest.scope, '/desktop/');
  assert.equal(manifest.start_url, manifest.scope);
  assert.equal(manifest.id, manifest.scope);
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    const bytes = Buffer.from(await (await fetch(`${origin}/desktop/${icon.src}`)).arrayBuffer());
    assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes);
  }
  assert.equal(await evaluate('navigator.serviceWorker.ready.then(r => r.active && r.scope)'), `${origin}/desktop/`);
  await evaluate('document.querySelector("#browser-code").focus()');
  await contents.insertText(server.webDesktop.createPairing(origin).code);
  await evaluate('document.querySelector("form").requestSubmit()');
  await waitFor('window.chatApp?.isPhone && document.querySelector(".phone-header") && document.querySelector(".composer textarea")');
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  if (await evaluate('!!document.querySelector(".settings-active")')) {
    await click('.phone-header button');
    await waitFor('!document.querySelector(".settings-active")');
  }
  await click('.phone-header button[aria-label="New chat"]');
  await waitFor('document.querySelector(".chat-empty-home")?.checkVisibility()');
  await capture('home');
  await click('.navigation-toggle');
  await waitFor('document.querySelector(".navigation-open .conversation-main")?.getBoundingClientRect().left >= 0 && history.state?.aviPhone === "navigation"');
  await capture('drawer');
  await evaluate('history.back()');
  await waitFor('!document.querySelector(".navigation-open")');
  await click('.navigation-toggle');
  await waitFor('document.querySelector(".navigation-open")');
  await click('.conversation-main');
  await waitFor('document.querySelector(".messages-column")?.innerText.includes("Browser fixture")');
  await capture('thread');
  await click('.permission-mode-trigger');
  await waitFor('document.querySelector(".permission-mode-menu")');
  await evaluate(`Promise.all(document.querySelector('.permission-mode-menu').getAnimations().map(a => a.finished)).then(() => true)`);
  await capture('permissions');
  assert.equal(await evaluate(`(() => {
    const menu = document.querySelector('.permission-mode-menu');
    const rect = menu.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight && menu.contains(document.elementFromPoint(rect.x + 30, rect.y + 30));
  })()`), true);
  await click('.permission-mode-trigger');
  // 2026-12-28: Offline reconnect regression for the phone fixture. Terminating the bridge
  // socket and shadowing WebDesktop.upgrade drops the connection without revoking the browser
  // session; deleting the shadow restores the prototype upgrade for the automatic reconnect.
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const interruptWebSocket = () => {
    let interrupted = 0;
    for (const clients of server.webDesktop.connections.values()) {
      for (const client of clients.keys()) {
        client.terminate();
        interrupted += 1;
      }
    }
    return interrupted;
  };
  const blockWebSocketHandshake = () => {
    server.webDesktop.upgrade = (_server, _request, socket) => socket.destroy();
  };
  const allowWebSocketHandshake = () => {
    delete server.webDesktop.upgrade;
  };
  const waitForServerDraft = async (predicate, label) => {
    const deadline = Date.now() + 12_000;
    let state = getComposerState(thread.id);
    while (!predicate(state) && Date.now() < deadline) {
      await sleep(100);
      state = getComposerState(thread.id);
    }
    assert.ok(predicate(state), `${label}: ${JSON.stringify(state)}`);
    return state;
  };
  const typeInComposer = async (text) => {
    await evaluate('document.querySelector(".composer textarea").focus()');
    await contents.insertText(text);
  };
  await evaluate(`(() => {
    window.__aviReconnects = 0;
    window.addEventListener('avi:reconnected', () => { window.__aviReconnects += 1; });
    document.querySelector('.composer textarea').dataset.offlineProbe = 'preserved';
    return true;
  })()`);
  const onlineDraftText = 'offline draft v1';
  await typeInComposer(onlineDraftText);
  await waitForServerDraft(
    (state) => state?.draftText === onlineDraftText,
    'Online composer save should reach the server draft',
  );
  blockWebSocketHandshake();
  assert.ok(interruptWebSocket() > 0, 'Expected a live phone bridge socket to interrupt');
  const firstDropAt = Date.now();
  await sleep(2_500);
  assert.equal(
    await evaluate('!!document.querySelector(".web-connection-status")'),
    false,
    'Connection status must not appear within 3s of losing the socket',
  );
  assert.equal(server.webDesktop.state().sessions, 1, 'Interruption must not revoke the browser session');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("avi.desktop.session")).token.length'), 43);
  assert.equal(await evaluate('document.body.innerText.includes("Session ended")'), false);
  assert.ok(await evaluate('document.querySelector(".messages-column")?.innerText.includes("Browser fixture")'));
  const offlineDraftText = `${onlineDraftText} offline edit`;
  await typeInComposer(' offline edit');
  await waitFor(`document.querySelector('.composer textarea')?.value === ${JSON.stringify(offlineDraftText)}`);
  await evaluate(`(() => {
    const textarea = document.querySelector('.composer textarea');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['offline attachment body'], 'offline-note.txt', { type: 'text/plain' }));
    textarea.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
    return true;
  })()`);
  await waitFor('document.querySelector(".attachment-chip .attachment-name")?.textContent === "offline-note.txt"');
  await waitFor('!!document.querySelector(".web-connection-status")');
  assert.ok(Date.now() - firstDropAt > 3_000, 'Connection status should only appear after more than 3s');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".web-connection-status")).pointerEvents'), 'none');
  assert.ok(await evaluate('document.querySelector(".web-connection-status").innerText.includes("Reconnecting")'));
  const readBackup = () => evaluate(`(async () => {
    const databases = await indexedDB.databases();
    const entry = databases.find(item => item.name.startsWith('avi.desktop.drafts.'));
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(entry.name);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(['drafts', 'attachments']);
        const draft = tx.objectStore('drafts').get('${thread.id}');
        const files = tx.objectStore('attachments').get('${thread.id}');
        tx.oncomplete = () => {
          db.close();
          resolve([draft.result?.draftText ?? null, files.result?.[0]?.name ?? null]);
        };
      };
    });
  })()`);
  assert.deepEqual(await readBackup(), [offlineDraftText, 'offline-note.txt']);
  const editableOfflineText = `${offlineDraftText} still editable`;
  await typeInComposer(' still editable');
  await waitFor(`document.querySelector('.composer textarea')?.value === ${JSON.stringify(editableOfflineText)}`);
  assert.equal(getComposerState(thread.id)?.draftText, onlineDraftText, 'Offline edits must not reach the server draft yet');
  allowWebSocketHandshake();
  await waitFor('window.__aviReconnects >= 1');
  await waitFor('!document.querySelector(".web-connection-status")');
  assert.equal(await evaluate('document.querySelector(".composer textarea").dataset.offlineProbe'), 'preserved', 'Reconnect must preserve the composer DOM instead of reloading');
  const flushedDraft = await waitForServerDraft(
    (state) => state?.draftText === editableOfflineText,
    'Offline draft should be flushed to the server after reconnect',
  );
  assert.ok(Date.parse(flushedDraft.updatedAt) >= firstDropAt, 'Flushed draft should carry the offline edit timestamp');
  assert.ok(flushedDraft.attachments.some((attachment) => attachment.name === 'offline-note.txt'), 'Offline attachment should be flushed with the draft');
  const flushedFixture = await evaluate(`window.chatApp.composerState.get('${thread.id}')`);
  assert.equal(flushedFixture.draftText, editableOfflineText);
  assert.equal(flushedFixture.updatedAt, flushedDraft.updatedAt);
  assert.equal(
    await evaluate(`window.chatApp.conversations.messages({ conversationId: '${thread.id}', limit: 10 }).then(page => page.messages.length)`),
    1,
    'Reconnect must recover the draft without replaying a send',
  );
  assert.deepEqual(await readBackup(), [null, null]);
  const reconnectsBeforeSecondDrop = await evaluate('window.__aviReconnects');
  blockWebSocketHandshake();
  assert.ok(interruptWebSocket() > 0, 'Expected a live phone bridge socket to interrupt again');
  const staleLocalText = `${editableOfflineText} stale local edit`;
  await typeInComposer(' stale local edit');
  await waitFor(`document.querySelector('.composer textarea')?.value === ${JSON.stringify(staleLocalText)}`);
  await sleep(800);
  const serverNewerText = 'server newer draft';
  const serverBeforeSecondSave = getComposerState(thread.id);
  const serverSaved = setComposerState(thread.id, { ...serverBeforeSecondSave, draftText: serverNewerText });
  assert.ok(Date.parse(serverSaved.updatedAt) > Date.parse(serverBeforeSecondSave.updatedAt));
  allowWebSocketHandshake();
  await waitFor(`window.__aviReconnects > ${reconnectsBeforeSecondDrop}`);
  await waitFor(`document.querySelector('.composer textarea')?.value === ${JSON.stringify(serverNewerText)}`);
  await sleep(500);
  assert.equal(
    getComposerState(thread.id)?.draftText,
    serverNewerText,
    'A stale offline draft must not overwrite a newer server draft on reconnect',
  );
  const serverFixture = await evaluate(`window.chatApp.composerState.get('${thread.id}')`);
  assert.equal(serverFixture.draftText, serverNewerText);
  assert.equal(serverFixture.updatedAt, serverSaved.updatedAt);
  assert.equal(await evaluate('document.querySelector(".composer textarea").dataset.offlineProbe'), 'preserved');
  const fixtureThread = await evaluate(`window.chatApp.conversations.create({ title: 'Draft fixture' })`);
  // 2026-12-28: Creating a conversation can also create its initial composer state.
  const fixtureSavedAt = new Date().toISOString();
  const fixtureSaved = await evaluate(`window.chatApp.composerState.save({ conversationId: '${fixtureThread.id}', draftText: 'fixture draft', attachments: [], draftUpdatedAt: '${fixtureSavedAt}' })`);
  assert.equal(fixtureSaved.updatedAt, fixtureSavedAt);
  const fixtureLoaded = await evaluate(`window.chatApp.composerState.get('${fixtureThread.id}')`);
  assert.equal(fixtureLoaded.draftText, 'fixture draft');
  assert.equal(fixtureLoaded.updatedAt, fixtureSavedAt);
  const projectDraftSavedAt = new Date(Date.now() - 1_000).toISOString();
  const projectDraftSaved = await evaluate(`window.chatApp.composerDraft.save({ projectPath: ${JSON.stringify(profile)}, draftText: 'project fixture draft', attachments: [], draftUpdatedAt: '${projectDraftSavedAt}' })`);
  assert.equal(projectDraftSaved.updatedAt, projectDraftSavedAt);
  const projectDraftLoaded = await evaluate(`window.chatApp.composerDraft.get(${JSON.stringify(profile)})`);
  assert.equal(projectDraftLoaded.draftText, 'project fixture draft');
  assert.equal(projectDraftLoaded.updatedAt, projectDraftSavedAt);
  await click('.navigation-toggle');
  await waitFor('document.querySelector(".navigation-open")');
  await click('.activity-bar button[aria-label="Settings"]');
  await waitFor('document.querySelector(".settings-active .settings-content")');
  await capture('settings');
  await click('.phone-header button');
  await waitFor('!document.querySelector(".settings-active")');
  for (const [width, height] of [[844, 390], [320, 370]]) {
    browser.setContentSize(width, height);
    await waitFor(`innerWidth === ${width} && +getComputedStyle(document.body).height.slice(0, -2) === ${height}`);
    await capture(`chat-${width}`);
    assert.ok(await evaluate(`document.querySelector('.app-shell.narrow-window') && [...document.querySelectorAll('.chat-view-slot .composer textarea, .chat-view-slot .send-button')].every(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && box.height >= 36;
    })`));
  }
  const paths = await evaluate(`caches.keys().then(async names => {
    const cache = await caches.open(names.find(name => name.startsWith('avi-phone-')));
    return (await cache.keys()).map(r => new URL(r.url).pathname);
  })`);
  assert.equal(paths.length, 3);
  assert.ok(paths.every(path => /^\/desktop\/(offline\.html|assets\/(avi-192\.png|styles-[\w-]+\.css))$/.test(path)));
  const deadline = await evaluate('JSON.parse(localStorage.getItem("avi.desktop.session")).expiresAt');
  assert.ok(deadline > Date.now());
  const phoneAgent = contents.getUserAgent();
  browser.destroy();
  browser = createBrowser();
  browser.webContents.setUserAgent(phoneAgent);
  await browser.loadURL(`${origin}/desktop/`);
  await waitFor('window.chatApp?.isPhone && document.querySelector(".phone-header")');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("avi.desktop.session")).expiresAt'), deadline);
  server.webDesktop.revokeAll();
  await waitFor('document.body.innerText.includes("Session ended")');
  assert.equal(await evaluate('localStorage.getItem("avi.desktop.session") === null'), true);
  await evaluate(`localStorage.setItem('avi.desktop.session', JSON.stringify({ token: 'x'.repeat(43), expiresAt: Date.now() - 1 }))`);
  await browser.loadURL(`${origin}/desktop/`);
  await waitFor('document.querySelector("#browser-code")');
  assert.equal(await evaluate('localStorage.getItem("avi.desktop.session") === null'), true);
  // 2026-12-27: Denial can happen on the storage getter, not just when saving a token.
  await evaluate(`Object.defineProperty(window, 'localStorage', {
    get() { throw new DOMException('Storage blocked', 'SecurityError'); }
  }); true`);
  await evaluate('document.querySelector("#browser-code").focus()');
  await browser.webContents.insertText(server.webDesktop.createPairing(origin).code);
  await evaluate('document.querySelector("form").requestSubmit()');
  await waitFor('window.chatApp?.isWeb && document.querySelector(".activity-bar")');
  await evaluate('window.chatApp.remote.disconnect()');
  await waitFor('document.body.innerText.includes("Session ended")');
  assert.equal(server.webDesktop.state().sessions, 0);

  await server.close();
  await browser.loadURL(`${origin}/desktop/`);
  await waitFor('document.querySelector(".web-connection a")?.textContent === "Try again"');
  await capture('offline');
  assert.deepEqual(errors, []);
  console.log('Web renderer tests passed.');
} finally {
  clearTimeout(timeout);
  browser.destroy();
  await server.close();
}
}
