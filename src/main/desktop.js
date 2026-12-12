import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  shell,
  systemPreferences,
  Tray,
} from 'electron';
import { execFile, spawn } from 'node:child_process';
import { copyFile, lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, release } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createPluginBridge } from './plugin-bridge.js';
import { connectPeer } from './core-ipc.js';
import { setTraceLevel, traceError } from './trace-log.js';
import { createVideoFileResponse } from './files.js';
import { AppUpdater } from './app-updater.js';
import {
  activeProfile,
  clearProfileInstance,
  createProfile,
  deleteProfile,
  isProfileRunning,
  listProfiles,
  recordProfileInstance,
  updateProfile,
} from './profiles.js';
import { createProfileAppIcon, createProfileBadge } from './profile-icon.js';
import { exportProfile, importProfile } from './profile-transfer.js';
const __dirname = dirname(fileURLToPath(import.meta.url));
let startHidden = process.argv.includes('--hidden');
let mainWindow;
let tray;
const quickChatWindows = new Map();
let shutdownStarted = false;
let shutdownReady = false;
let isQuitting = false;
let updateCheckInterval;
let appUpdater;
const attachmentPreviews = new Map();
const attachmentPreviewLifetimeMs = 60 * 60 * 1_000;
const attachmentPreviewExtensions = new Set([
  '.avi',
  '.avif',
  '.bmp',
  '.gif',
  '.jpeg',
  '.jpg',
  '.m4v',
  '.mkv',
  '.mov',
  '.mp4',
  '.pdf',
  '.png',
  '.webm',
  '.webp',
]);
const execFileAsync = promisify(execFile);

async function systemHourCycle() {
  if (process.platform === 'darwin') {
    if (systemPreferences.getUserDefault('AppleICUForce24HourTime', 'boolean')) return 'h23';
    if (systemPreferences.getUserDefault('AppleICUForce12HourTime', 'boolean')) return 'h12';
  }
  const options = { timeout: 1500, windowsHide: true };
  if (process.platform === 'win32') {
    const registry = join(process.env.SystemRoot, 'System32', 'reg.exe');
    const result = await execFileAsync(registry, ['query', 'HKCU\\Control Panel\\International', '/v', 'sShortTime'], options).catch(() => null);
    const pattern = result?.stdout.match(/sShortTime\s+REG_SZ\s+([^\r\n]+)/i)?.[1];
    const hour = pattern?.replace(/'[^']*'/g, '').match(/[hH]/)?.[0];
    if (hour) return hour === 'H' ? 'h23' : 'h12';
  }
  if (process.platform === 'linux' && /gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? '')) {
    const result = await execFileAsync('gsettings', ['get', 'org.gnome.desktop.interface', 'clock-format'], options).catch(() => null);
    if (result?.stdout.includes('24h')) return 'h23';
    if (result?.stdout.includes('12h')) return 'h12';
  }
  return undefined;
}

function deleteAttachmentPreview(token) {
  const preview = attachmentPreviews.get(token);
  if (!preview) return;
  clearTimeout(preview.expiry);
  attachmentPreviews.delete(token);
}

protocol.handle('avi-attachment', async (request) => {
  const token = new URL(request.url).hostname;
  const preview = attachmentPreviews.get(token);
  if (!preview || preview.expiresAt <= Date.now()) {
    deleteAttachmentPreview(token);
    return new Response(null, { status: 404 });
  }
  try {
    const path = await realpath(preview.path);
    if (!(await lstat(path)).isFile() || !attachmentPreviewExtensions.has(extname(path).toLowerCase())) {
      deleteAttachmentPreview(token);
      return new Response(null, { status: 404 });
    }
    return createVideoFileResponse(path, request.headers.get('range'));
  } catch {
    deleteAttachmentPreview(token);
    return new Response(null, { status: 404 });
  }
});
appUpdater = new AppUpdater({
  app,
  onChange: (state) => sendRendererEvent('app:update', state),
  requestQuit: () => setTimeout(() => app.quit(), 250),
});

const localHandlers = new Map();
const applicationIpc = { handle: (channel, handler) => localHandlers.set(channel, handler) };

let desktopSettings;
let recentChats = [];
const executable = process.platform === 'win32' ? 'avi-core.exe' : 'avi-core';
const args = app.isPackaged ? [] : ['--no-env-file', join(__dirname, 'core.js')];
args.push(`--profile=${activeProfile.id}`);
for (const flag of ['--inactive-bots', '--memory-trace']) {
  if (process.argv.includes(flag)) args.push(flag);
}
const child = spawn(app.isPackaged ? join(process.resourcesPath, 'core', executable) : 'bun', args, {
  stdio: ['pipe', 'inherit', 'inherit', 'ipc', 'pipe'],
  windowsHide: true,
});
const handlers = {
  encrypt(value) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage unavailable.');
    return safeStorage.encryptString(value).toString('base64');
  },
  decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
  event({ channel, payload, sessionId, all }) {
    if (!sessionId) sendRendererEvent(channel, payload);
    const target = sessionId ?? (channel === 'chat:event' ? payload.conversationId ?? payload.conversation?.id : null);
    for (const [id, window] of quickChatWindows) {
      if ((all || id === target) && !window.isDestroyed()) window.webContents.send(channel, payload);
    }
  },
  tray(items) {
    recentChats = items;
    refreshTrayMenu();
  },
  registerShortcut({ accelerator, id }) {
    return globalShortcut.register(accelerator, () => {
      invokeCore('shortcuts:execute', id).catch((error) => sendRendererEvent('shortcuts:error', error.message));
    });
  },
  unregisterShortcut: (accelerator) => globalShortcut.unregister(accelerator),
  shortcut: ({ shortcut, senderId }) => executeShortcut(shortcut,
    BrowserWindow.getAllWindows().find((window) => window.webContents.id === senderId)?.webContents),
  openQuickWindow,
  closeQuickWindow: (id) => quickChatWindows.get(id)?.close(),
  navigate: openMainView,
  hourCycle: systemHourCycle,
  material: () => getNativeWindowOptions().backgroundMaterial ?? null,
  async desktopSettings(value) {
    desktopSettings = value;
    await applyLoginSettings();
    applyNativeWindowEffect();
  },
  notification(options) {
    if (Notification.isSupported()) new Notification(options).show();
  },
  reload: () => mainWindow?.webContents.reload(),
  openDialog: (options) => dialog.showOpenDialog(mainWindow, options),
  messageBox: (options) => dialog.showMessageBox(mainWindow, options),
  external: (url) => shell.openExternal(url),
  openPath: (path) => shell.openPath(path),
  trash: (path) => shell.trashItem(path),
  reveal: (path) => shell.showItemInFolder(path),
  clipboard: (text) => clipboard.writeText(text),
  uri: (uri) => clipboard.writeBuffer('text/uri-list', Buffer.from(`${uri}\r\n`)),
};
const core = connectPeer(child, handlers);
Object.assign(handlers, createPluginBridge(core, false).handlers);

async function invokeCore(channel, payload) {
  const result = await core.call('invoke', { channel, payload });
  if (!result.ok) throw Object.assign(new Error(result.error.message), result.error);
  return result.value;
}

async function invokeApplicationRequest(event, { channel, payload } = {}) {
  if (!event.senderFrame?.url || !isTrustedRendererUrl(event.senderFrame.url)) {
    return { ok: false, error: { name: 'Error', message: 'Untrusted renderer request.' } };
  }
  try {
    const local = localHandlers.get(channel);
    if (local) return { ok: true, value: await local(event, payload) };
    const quickSession = [...quickChatWindows].find(([, window]) => window.webContents === event.sender)?.[0];
    return await core.call('invoke', {
      channel,
      payload,
      senderId: event.sender.id,
      main: event.sender === mainWindow?.webContents,
      quickSession,
    });
  } catch (error) {
    const { name, message, code, status } = error;
    return { ok: false, error: { name, message, code, status } };
  }
}

child.once('exit', (code, signal) => {
  if (isQuitting) return;
  traceError('app.core-exit', { error: `Core exited: ${code ?? signal}` });
  process.exitCode = 1;
  app.quit();
});
app.on('before-quit', (event) => {
  if (shutdownReady) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  isQuitting = true;
  clearInterval(updateCheckInterval);
  globalShortcut.unregisterAll();
  const timeout = setTimeout(() => child.kill(), 12_000);
  core.call('shutdown').catch((error) => traceError('app.shutdown-error', { error: error.message }))
    .finally(() => {
      clearTimeout(timeout);
      clearProfileInstance();
      shutdownReady = true;
      app.quit();
    });
});
const startupTimeout = setTimeout(() => child.kill(), 90_000);
const startup = await core.call('start', {
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
  execPath: process.execPath,
  packaged: app.isPackaged,
  name: app.getName(),
  version: app.getVersion(),
}).finally(() => clearTimeout(startupTimeout));
desktopSettings = startup.desktop;
setTraceLevel(startup.logLevel);
registerDesktopHandlers();
powerMonitor.on('resume', () => core.notify('resume'));
app.on('activate', () => {
  if (mainWindow && !mainWindow.isDestroyed()) showMainWindow();
  else createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !desktopSettings?.closeToTray) app.quit();
});
await app.whenReady();
recordProfileInstance();
for (const event of ['resume', 'unlock-screen']) powerMonitor.on(event, () => {});
if (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin) startHidden = true;
ipcMain.handle('avi:invoke', invokeApplicationRequest);
await applyLoginSettings();
createTray();
createWindow();
if (app.isPackaged && process.env.CHAT_APP_SMOKE_TEST !== '1') {
  void appUpdater.check();
  updateCheckInterval = setInterval(() => void appUpdater.check(), 6 * 60 * 60 * 1_000);
  updateCheckInterval.unref();
}
function isTrustedRendererUrl(url) {
  try {
    const target = new URL(url);
    if (process.env.VITE_DEV_SERVER_URL) {
      return target.origin === new URL(process.env.VITE_DEV_SERVER_URL).origin;
    }
    const renderer = new URL(pathToFileURL(join(app.getAppPath(), 'dist', 'index.html')).href);
    return target.protocol === 'file:' && target.pathname === renderer.pathname;
  } catch {
    return false;
  }
}

function sendRendererEvent(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function openMainView(payload) {
  showMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const sendNavigation = () => mainWindow?.webContents.send('app:navigate', payload);
  if (mainWindow.webContents.isLoadingMainFrame()) {
    mainWindow.webContents.once('did-finish-load', sendNavigation);
  } else {
    sendNavigation();
  }
}

async function executeShortcut(shortcut, contents = BrowserWindow.getFocusedWindow()?.webContents) {
  if (shortcut.id === 'quick-chat') {
    void createQuickChatWindow().catch((error) => {
      traceError('quick-chat.open-failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return;
  }
  if (!contents || contents.isDestroyed()) return;
  if (shortcut.id.startsWith('zoom.')) {
    const level = contents.getZoomLevel();
    contents.setZoomLevel(shortcut.id === 'zoom.reset' ? 0 : Math.max(-5, Math.min(5, level + (shortcut.id === 'zoom.in' ? 0.5 : -0.5))));
    return;
  }
  contents.send('shortcuts:execute', { id: shortcut.id });
}

function createQuickChatWindow(projectPath) {
  return invokeCore('quick-chat:open', projectPath);
}

function openQuickWindow(conversation) {
  const icon = nativeImage.createFromPath(join(__dirname, '../../assets/icon/avi-bg.png'));
  const quickWindow = new BrowserWindow({
    title: 'Quick chat',
    width: 720,
    height: 780,
    minWidth: 420,
    minHeight: 520,
    frame: true,
    show: false,
    maximizable: true,
    fullscreenable: false,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  quickChatWindows.set(conversation.id, quickWindow);
  quickWindow.setMenu(null);
  quickWindow.on('closed', () => {
    quickChatWindows.delete(conversation.id);
    core.notify('closeQuickChat', conversation.id);
  });
  quickWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  quickWindow.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedRendererUrl(url)) {
      event.preventDefault();
      if (/^https?:/.test(url)) void shell.openExternal(url);
    }
  });
  quickWindow.once('ready-to-show', () => quickWindow.show());
  if (process.env.VITE_DEV_SERVER_URL) {
    const url = new URL(process.env.VITE_DEV_SERVER_URL);
    url.searchParams.set('window', 'quick-chat');
    url.searchParams.set('conversation', conversation.id);
    void quickWindow.loadURL(url.href);
  } else {
    void quickWindow.loadFile(join(app.getAppPath(), 'dist', 'index.html'), {
      query: { window: 'quick-chat', conversation: conversation.id },
    });
  }
  return { conversationId: conversation.id, sessionId: conversation.id };
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return showMainWindow();
  const icon = nativeImage.createFromPath(join(__dirname, '../../assets/icon/avi-bg.png'));
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    title: 'Avi',
    width: 1180,
    height: 780,
    x: 160,
    y: 100,
    show: false,
    icon,
    ...getNativeWindowOptions(),
    webPreferences: {
      preload: join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.setMenu(null);
  mainWindow.on('page-title-updated', (event) => {
    if (!activeProfile.isDefault) event.preventDefault();
  });
  applyProfileIdentity();
  // Windows drops overlay icons set before the taskbar button exists or after the window was hidden to the tray.
  mainWindow.on('show', applyProfileIdentity);
  mainWindow.on('close', (event) => {
    if (!isQuitting && desktopSettings?.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  const closeQuickQuestions = () => {
    core.notify('closeQuestions');
  };
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) closeQuickQuestions();
  });
  mainWindow.on('closed', () => {
    closeQuickQuestions();
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedRendererUrl(url)) {
      event.preventDefault();
      if (/^https?:/.test(url)) void shell.openExternal(url);
    }
  });
  mainWindow.once('ready-to-show', () => {
    if (!startHidden) mainWindow.show();
  });
  if (process.env.CHAT_APP_OPEN_DEVTOOLS === '1') {
    mainWindow.webContents.once('dom-ready', () => mainWindow.webContents.openDevTools());
  }
  if (process.env.CHAT_APP_SMOKE_TEST === '1') {
    const smokeTimeout = setTimeout(() => {
      console.error('Avi smoke test timed out.');
      process.exitCode = 1;
      app.quit();
    }, 20_000);
    mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
      console.error(`Avi renderer failed to load: ${code} ${description}`);
    });
    mainWindow.webContents.once('did-finish-load', async () => {
      clearTimeout(smokeTimeout);
      try {
        const passed = await mainWindow.webContents.executeJavaScript(
          'window.chatApp?.models?.list().then(Array.isArray).catch(() => false)',
        );
        console.log(passed ? 'Avi smoke test passed.' : 'Avi smoke test failed.');
        process.exitCode = passed ? 0 : 1;
      } catch (error) {
        console.error(error);
        process.exitCode = 1;
      }
      app.quit();
    });
  }
  if (process.env.VITE_DEV_SERVER_URL) void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void mainWindow.loadFile(join(app.getAppPath(), 'dist', 'index.html'));
}

function createTray() {
  if (tray) return;
  const iconPath = join(__dirname, '../../assets/icon/avi-bg.png');
  const trayIcon = nativeImage.createFromPath(iconPath);
  tray = new Tray(trayIcon);
  tray.setToolTip('Avi');
  applyProfileIdentity();
  refreshTrayMenu();
  tray.on('click', showMainWindow);
}

function applyProfileIdentity() {
  if (activeProfile.isDefault) return;
  const label = `Avi - ${activeProfile.name}`;
  const iconPath = join(__dirname, '../../assets/icon/avi-bg.png');
  tray?.setImage(createProfileAppIcon(iconPath, activeProfile.color, 32));
  tray?.setToolTip(label);
  if (process.platform === 'darwin') app.dock?.setIcon(createProfileAppIcon(iconPath, activeProfile.color));
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setTitle(label);
  if (process.platform === 'win32') {
    mainWindow.setOverlayIcon(createProfileBadge(activeProfile.color), `Profile: ${activeProfile.name}`);
  } else if (process.platform === 'linux') {
    mainWindow.setIcon(createProfileAppIcon(iconPath, activeProfile.color));
  }
}

function refreshTrayMenu() {
  if (!tray) return;
  const entries = recentChats.map(({ label, id }) => ({
    label,
    click: () => openMainView({ view: 'conversation', conversationId: id }),
  }));
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(entries.length > 0 ? [...entries, { type: 'separator' }] : []),
    { label: 'Quick chat', click: () => {
      void createQuickChatWindow().catch((error) => {
        traceError('quick-chat.open-failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } },
    { label: 'Open Avi', click: showMainWindow },
    { type: 'separator' },
    { label: 'Settings', click: () => openMainView({ view: 'settings' }) },
    { label: 'Exit', click: () => { isQuitting = true; app.quit(); } },
  ]));
}

export function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function applyLoginSettings() {
  const openAtLogin = Boolean(desktopSettings?.openAtLogin);
  const profileArguments = activeProfile.isDefault ? [] : [`--profile=${activeProfile.id}`];
  if (process.platform === 'win32' || (process.platform === 'darwin' && activeProfile.isDefault)) {
    app.setLoginItemSettings({
      openAtLogin,
      openAsHidden: openAtLogin,
      args: openAtLogin ? [...profileArguments, '--hidden'] : [],
      ...(activeProfile.isDefault ? {} : { name: `net.aivax.avi.profile.${activeProfile.id}` }),
    });
    return;
  }
  // macOS login items start the app bundle without arguments, so only the Default profile can open at login there.
  if (process.platform === 'darwin') return;
  const autostartDirectory = join(homedir(), '.config', 'autostart');
  const autostartPath = join(
    autostartDirectory,
    activeProfile.isDefault ? 'net.aivax.avi.desktop' : `net.aivax.avi.profile.${activeProfile.id}.desktop`,
  );
  if (!openAtLogin) {
    await rm(autostartPath, { force: true });
    return;
  }
  await mkdir(autostartDirectory, { recursive: true });
  const executable = process.execPath.replaceAll('"', '\"');
  await writeFile(autostartPath, [
    '[Desktop Entry]',
    'Type=Application',
    activeProfile.isDefault ? 'Name=Avi' : `Name=Avi - ${activeProfile.name}`,
    `Exec="${executable}" ${[...profileArguments, '--hidden'].join(' ')}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n'));
}

function getNativeWindowOptions() {
  const options = { transparent: false, titleBarStyle: 'default' };
  if (!desktopSettings.sidebarTransparency) return options;
  if (process.platform === 'win32') {
    const windowsBuild = Number(release().split('.')[2] ?? 0);
    return {
      ...options,
      backgroundColor: '#00000000',
      backgroundMaterial: windowsBuild >= 22_000 ? 'tabbed' : 'acrylic',
    };
  }
  if (process.platform === 'darwin') {
    return {
      ...options,
      backgroundColor: '#00000000',
      vibrancy: 'sidebar',
      visualEffectState: 'followWindow',
    };
  }
  return options;
}

function applyNativeWindowEffect() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const options = getNativeWindowOptions();
  if (process.platform === 'win32') {
    mainWindow.setBackgroundColor(options.backgroundColor ?? '#00000000');
    mainWindow.setBackgroundMaterial(options.backgroundMaterial ?? 'none');
  } else if (process.platform === 'darwin') {
    mainWindow.setBackgroundColor(options.backgroundColor ?? '#00000000');
    mainWindow.setVibrancy(options.vibrancy ?? null);
  }
}
function registerDesktopHandlers() {
  applicationIpc.handle('app:update-state', () => appUpdater.snapshot());
  applicationIpc.handle('app:check-for-updates', () => appUpdater.check());
  applicationIpc.handle('app:install-update', () => appUpdater.install());
  applicationIpc.handle('app:open-external', (_event, url) => {
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol)) {
      throw new Error('Only HTTP and HTTPS links can be opened.');
    }
    return shell.openExternal(target.href);
  });
  applicationIpc.handle('plugins:docs', async () => {
    const docsPath = app.isPackaged
      ? join(process.resourcesPath, 'docs', 'Plugins.md')
      : join(app.getAppPath(), 'docs', 'Plugins.md');
    const error = await shell.openPath(docsPath);
    if (error) throw new Error(`Could not open plugin documentation: ${error}`);
    return true;
  });
  applicationIpc.handle('plugins:restart-avi', () => {
    app.relaunch();
    app.quit();
    return true;
  });
  applicationIpc.handle('attachments:preview', async (event, attachment = {}) => {
    if (
      !(['image_url', 'video_url'].includes(attachment.kind) || attachment.mime === 'application/pdf')
      || typeof attachment.path !== 'string'
    ) {
      throw new Error('A local image, video, or PDF attachment is required.');
    }
    const path = await realpath(attachment.path);
    if (!(await lstat(path)).isFile() || !attachmentPreviewExtensions.has(extname(path).toLowerCase())) {
      throw new Error('The attachment is not a supported image, video, or PDF file.');
    }
    const token = crypto.randomUUID();
    const preview = {
      path,
      ownerId: event.sender.id,
      expiresAt: Date.now() + attachmentPreviewLifetimeMs,
      expiry: null,
    };
    attachmentPreviews.set(token, preview);
    preview.expiry = setTimeout(() => deleteAttachmentPreview(token), attachmentPreviewLifetimeMs);
    preview.expiry.unref();
    return {
      token,
      url: `avi-attachment://${token}/${attachment.kind === 'video_url' ? 'video' : attachment.kind === 'image_url' ? 'image' : 'document.pdf'}`,
      expiresAt: preview.expiresAt,
    };
  });
  applicationIpc.handle('attachments:release-preview', (event, token) => {
    const preview = attachmentPreviews.get(token);
    if (preview?.ownerId === event.sender.id) deleteAttachmentPreview(token);
    return true;
  });
  applicationIpc.handle('attachments:image-action', async (_event, payload = {}) => {
    const imageExtensions = ['.bmp', '.gif', '.jpeg', '.jpg', '.png', '.webp'];

    if (typeof payload.path !== 'string') {
      const match = /^data:image\/([a-z+]+);base64,/i.exec(payload.dataUrl ?? '');
      if (!match) throw new TypeError('An image path or data URL is required.');

      const bytes = Buffer.from(payload.dataUrl.slice(match[0].length), 'base64');
      switch (payload.action) {
        case 'copy-image': {
          const image = nativeImage.createFromBuffer(bytes);
          if (image.isEmpty()) throw new Error('Could not read image for clipboard.');
          clipboard.writeImage(image);
          return true;
        }
        case 'save-as': {
          const extension = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
          const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
            defaultPath: extname(payload.name ?? '') ? payload.name : `${payload.name || 'image'}.${extension}`,
          });
          if (!canceled && filePath) await writeFile(filePath, bytes);
          return !canceled;
        }
        default:
          throw new TypeError('Unsupported action for an embedded image.');
      }
    }

    if (!isAbsolute(payload.path)) throw new TypeError('Image path must be absolute.');
    const resolvedImagePath = await realpath(payload.path);
    if (
      !(await lstat(resolvedImagePath)).isFile()
      || !imageExtensions.includes(extname(resolvedImagePath).toLowerCase())
    ) {
      throw new TypeError('Attachment must be a supported image file.');
    }

    switch (payload.action) {
      case 'open': {
        const error = await shell.openPath(resolvedImagePath);
        if (error) throw new Error(`Could not open image: ${error}`);
        return true;
      }
      case 'reveal':
        shell.showItemInFolder(resolvedImagePath);
        return true;
      case 'copy-image': {
        const image = nativeImage.createFromPath(resolvedImagePath);
        if (image.isEmpty()) throw new Error('Could not read image for clipboard.');
        clipboard.writeImage(image);
        return true;
      }
      case 'copy-path':
        clipboard.writeText(resolvedImagePath);
        return true;
      case 'save-as': {
        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          defaultPath: basename(resolvedImagePath),
        });
        if (!canceled && filePath) await copyFile(resolvedImagePath, filePath);
        return !canceled;
      }
      default:
        throw new TypeError('Unsupported image action.');
    }
  });
  const describeProfiles = () => ({
    activeId: activeProfile.id,
    profiles: listProfiles().map((profile) => ({ ...profile, running: isProfileRunning(profile) })),
  });
  const findProfile = (id) => {
    const profile = listProfiles().find((entry) => entry.id === id);
    if (!profile) throw new Error('Profile not found.');
    return profile;
  };
  const changedProfiles = () => {
    const state = describeProfiles();
    sendRendererEvent('profiles:changed', state);
    return state;
  };
  applicationIpc.handle('profiles:list', () => describeProfiles());
  applicationIpc.handle('profiles:create', (_event, payload = {}) => {
    createProfile(payload);
    return changedProfiles();
  });
  applicationIpc.handle('profiles:update', (_event, payload = {}) => {
    updateProfile(payload.id, payload);
    applyProfileIdentity();
    return changedProfiles();
  });
  applicationIpc.handle('profiles:delete', async (_event, payload = {}) => {
    const profile = findProfile(payload.id);
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Remove profile?',
      message: `Remove ${profile.name}?`,
      detail: 'This permanently deletes its conversations, settings, bots, media, and credentials.',
      buttons: ['Cancel', 'Remove'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) return describeProfiles();
    deleteProfile(profile.id);
    return changedProfiles();
  });
  applicationIpc.handle('profiles:open', (_event, payload = {}) => {
    const profile = findProfile(payload.id);
    if (profile.id === activeProfile.id) {
      showMainWindow();
      return describeProfiles();
    }
    const argumentsForProfile = [
      ...(app.isPackaged ? [] : [app.getAppPath()]),
      ...(profile.isDefault ? [] : [`--profile=${profile.id}`]),
    ];
    spawn(process.execPath, argumentsForProfile, { detached: true, stdio: 'ignore', env: process.env }).unref();
    return describeProfiles();
  });
  applicationIpc.handle('profiles:export', async (_event, payload = {}) => {
    const profile = findProfile(payload.id);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: `Export ${profile.name}`,
      defaultPath: join(app.getPath('downloads'), `Avi profile - ${profile.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')}.aviprofile`),
      filters: [{ name: 'Avi profile', extensions: ['aviprofile'] }],
    });
    if (canceled || !filePath) return null;
    if (profile.id === activeProfile.id) await core.call('flush');
    return exportProfile(profile, filePath);
  });
  applicationIpc.handle('profiles:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Import profile',
      properties: ['openFile'],
      filters: [{ name: 'Avi profile', extensions: ['aviprofile'] }],
    });
    if (canceled || !filePaths[0]) return null;
    const profile = await importProfile(filePaths[0]);
    return { ...changedProfiles(), importedId: profile.id };
  });
  applicationIpc.handle('projects:select', async (event, payload = {}) => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
      defaultPath: payload.defaultPath || homedir(),
      properties: ['openDirectory'],
    });
    return canceled ? null : invokeCore('projects:inspect', filePaths[0]);
  });
}
