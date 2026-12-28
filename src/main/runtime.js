import { answerTextFromTextualBlocks } from '../shared/textual-blocks.js';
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
  shell,
  systemPreferences,
  Tray,
} from 'electron';
import { execFile, spawn, spawnSync } from 'node:child_process';
import {
  access,
  appendFile,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir, hostname, release } from 'node:os';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { normalizeSearchOptions, sortSearchResults } from './search-core.js';
import { AppUpdater } from './app-updater.js';
import { installUnixCli } from './cli/unix-path.js';
import { KeyboardShortcuts } from './keyboard-shortcuts.js';
import { WorkspaceManager } from './workspaces.js';
import {
  activeProfile,
  clearProfileInstance,
  createProfile,
  deleteProfile,
  isProfileRunning,
  listProfiles,
  profilePaths,
  recordProfileInstance,
  updateProfile,
} from './profiles.js';
import { createProfileAppIcon, createProfileBadge } from './profile-icon.js';
import { exportProfile, importProfile } from './profile-transfer.js';

const workspaceManager = new WorkspaceManager();
import {
  abortInterruptedMessages,
  archiveConversation,
  closeDatabase,
  countArchivedConversations,
  createConversation,
  createRemoteApiKey,
  rotateRemoteApiKey,
  deleteAivaxAccessToken,
  deleteConversation,
  deleteQuickChats,
  deleteProviderCredentials,
  deleteRemoteApiKey,
  deleteSecretVaultEntry,
  forkConversation,
  flushComposerStateWrites,
  flushSecureStorage,
  getArchiveSettings,
  getBotByConversation,
  getBotSettings,
  getBuiltInPluginState,
  setBotOrder,
  setBotSettings,
  getArchiveStats,
  getAivaxAccessToken,
  getAivaxSettings,
  getAivaxSubscriptionModels,
  getSemanticGrepStatus,
  getComposerDraft,
  getComposerState,
  getConversation,
  promoteQuickChat,
  listSearchThreads,
  getFolderColors,
  getKeyboardShortcuts,
  getMessage,
  getMessagePage,
  getMessages,
  getPendingMessages,
  getPreferences,
  getProviderCredentials,
  getRemoteApiKeys,
  saveAviAppSession,
  openCodePushStore,
  getRemoteSettings,
  getSecretVaultValue,
  getThreadSearchManifest,
  initializeSecureStorage,
  listArchivedConversations,
  listBots,
  listConversations,
  listFavorites,
  listForcedCleanupConversationIds,
  listModelRouters,
  listProviders,
  listRemoteApiKeys,
  listRubberDucks,
  listSecretVaultEntries,
  listSideChats,
  listSubagents,
  listTasks,
  listThreadSearchMessages,
  listThreadSearchStates,
  restoreConversation,
  runArchiveMaintenance,
  saveSecretVaultEntry,
  setArchiveSettings,
  setBuiltInPluginState,
  setKeyboardShortcuts,
  setAivaxAccessToken,
  setAivaxSettings,
  setAivaxSubscriptionModels,
  getChatTags,
  setChatTags,
  saveComposerEdit,
  setComposerDraft,
  setComposerState,
  setConversationTags,
  setDefaultModels,
  setDesktopSettings,
  setFavorite,
  setFolderColor,
  setModelRouters,
  setProviderCredentials,
  setProviders,
  setRemoteSettings,
  validateRemoteSettings,
  setThreadSearchManifest,
  setTuningSettings,
  updateConversation,
  updateConversationProject,
  updateMessage,
} from './database.js';
import {
  AIVAX_LONG_INFERENCE_BASE_URL,
  authorizeAivax,
  importAivaxDocuments,
  listAivaxSubscriptionModels,
  lookupAivaxModel,
  requestAivax,
} from './aivax-client.js';
import { recommendSemanticGrepDirectories, SEMANTIC_GREP_SYNC_INTERVAL_MS, synchronizeSemanticGrep } from './semantic-grep.js';
import {
  projectChatEventForClient,
  projectMessageForClient,
} from './client-message-projection.js';
import { listAivaxUsageProviders } from './aivax-usage-provider.js';
import { ChatRunner } from './chat-runner.js';
import { BotManager } from './bot-manager.js';
import { QuickChatRunner } from './quick-chat-runner.js';
import { removeProviderDefaultModels, validateDefaultModels } from './default-models.js';
import { CLIENT_TOOLS, stopConversationTerminals } from './client-tools.js';
import { imageReferenceLimit } from './tools/media-models.js';
import { clearTemporaryStorage, getTemporaryStorage } from './temporary-storage.js';
import { getFaviconDataUrl } from './favicons.js';
import {
  clearContextCaches,
  createContextItem,
  listContextItems,
  moveContextItem,
  resolveInstallationContextPath,
  writeContextItem,
} from './context-injection.js';
import {
  createVideoFileResponse,
  dropMissingAttachments,
  filePathToAttachment,
  inspectWorkspaceFiles,
  materializeAttachment,
  materializeLegacyVideoAttachments,
  materializeVideoAttachment,
  listWorkspaceDirectory,
  readWorkspaceFile,
  readWorkspaceFileDiff,
  resolveWorkspacePath,
  searchWorkspaceFiles,
} from './files.js';
import {
  commitGitPlan,
  pushGitRepository,
  reviewGitWorkspace,
  listGitRepositories,
  readGitRepositoryIndex,
  readGitReviewFile,
  mutateGitRepository,
} from './git-review.js';
import { ModelProviderRegistry } from './model-provider.js';
import { ProviderUsageService } from './provider-usage-service.js';
import { ModelRouterService } from './model-router.js';
import { McpManager } from './mcp-manager.js';
import { clearWorkspaceMentionCache, searchWorkspaceMentions } from './workspace-mentions.js';
import { PluginManager } from './plugin-manager.js';
import { createCustomTheme } from './custom-theme-plugin.js';
import { createPluginDomainApi, registerPluginTool } from './plugin-domain-api.js';
import { RemoteMcpServer } from './remote-mcp-server.js';
import { startup } from './cli/options.js';
import { runCommand } from './cli/run.js';
import { TaskScheduler } from './task-scheduler.js';
import {
  listInstalledTerminalShells,
  resolveTerminalShell,
} from './terminal-shell.js';
import { diagnosticFetch as fetch, withRequestDiagnostics } from './request-diagnostics.js';
import {
  setTraceLevel,
  traceError,
  traceInfo,
  traceVerbose,
} from './trace-log.js';
import {
  buildThreadSearchDocuments,
  compareThreadSearchManifests,
  createThreadSearchManifest,
  THREAD_SEARCH_SYNC_INTERVAL_MS,
} from './thread-search-index.js';
import { AIVAX_PROVIDER_ID, aivaxProviderType } from '../providers/aivax.js';
import { providerTypes } from '../providers/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const chatBackgroundMimeTypes = Object.freeze({
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
});
const pluginsDirectory = app.isPackaged
  ? join(homedir(), '.aivax', 'plugins')
  : join(app.getAppPath(), 'plugins');
const pluginManager = new PluginManager({
  pluginsDir: pluginsDirectory,
  legacyPluginsDirs: app.isPackaged
    ? [join(dirname(process.execPath), 'plugins'), join(homedir(), '.aivax', 'plugins-migration')]
    : [],
  getBuiltInPluginState,
  setBuiltInPluginState,
  builtInPluginsDir: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'built-in-plugins'),
  reservedToolNames: [
    ...CLIENT_TOOLS.map((tool) => tool.name),
    'openai_subscription_generate_or_edit_image',
  ],
  reservedIds: {
    providers: providerTypes.map((provider) => provider.descriptor.id),
    themes: [
      'axion',
      'monokai',
      'absolute',
      'code',
      'goblin',
      'github',
      'catppuccin',
      'solarized',
      'nord',
      'tokyo-night',
      'darcula',
    ],
    personalities: ['candid', 'cynical', 'friendly', 'pragmatic', 'quirky'],
  },
});
let providerRegistry;
let providerUsageService;
let routerService;
let startHidden = process.argv.includes('--hidden');
if (startup.headless && startup.requestsListener && !effectiveRemoteSettings().enabled) {
  throw new Error('Remote Control is off. Add --remote-control to enable it for this launch.');
}
const inactiveBots = Boolean(startup.command) || process.argv.includes('--inactive-bots');
const memoryTraceEnabled = process.argv.includes('--memory-trace');
let mainWindow;
let tray;
let chatRunner;
let botManager;
let quickChatRunner;
let taskScheduler;
let mcpManager;
let remoteMcpServer;
let remoteStartError = '';

async function synchronizeAivaxProvider() {
  try {
    const account = await requestAivax('/api/v1/accounts', { responseType: 'object' });
    const providers = listProviders();
    const current = providers.find((provider) => provider.id === AIVAX_PROVIDER_ID);
    const provider = providerRegistry.normalizeConfig({
      ...(current ?? { id: AIVAX_PROVIDER_ID, interface: aivaxProviderType.descriptor.id }),
      name: `AIVAX - ${account.name}`,
    });
    if (current?.name === provider.name) return;

    setProviders(current
      ? providers.map((item) => item.id === AIVAX_PROVIDER_ID ? provider : item)
      : [provider, ...providers]);
    sendRendererEvent('providers:changed');
  } catch (error) {
    traceError('aivax.provider-sync-error', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function synchronizeAivaxSubscriptionModels() {
  if (!getAivaxAccessToken()) return;

  try {
    const models = await listAivaxSubscriptionModels();
    if (!getAivaxAccessToken()) return;

    const previous = getAivaxSubscriptionModels();
    if (JSON.stringify(previous) === JSON.stringify(models)) return;

    setAivaxSubscriptionModels(models);
    sendRendererEvent('providers:changed');
  } catch (error) {
    traceError('aivax.subscription-models-sync-error', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

let reloadSnapshot = null;
let forcedCleanupRunning = false;
const quickChatWindows = new Map();
const quickQuestionSessions = new Set();
const browserQuestions = new Map();
let shutdownStarted = false;
let shutdownReady = false;
let isQuitting = false;
let lastCpuUsage = process.cpuUsage();
let lastResourceUsage = process.resourceUsage();
let lastResourceSampleAt = Date.now();
let resourceSnapshotInterval;
let updateCheckInterval;
let appUpdater;
let memoryTraceProcess;
let aivaxModelCatalog = [];
let aivaxModelCatalogExpiresAt = 0;
let aivaxModelCatalogRequest = null;
let threadSearchSyncInterval;
let threadSearchSyncPromise = null;
let threadSearchCache = { collectionId: null, threads: new Map() };
let semanticGrepSyncInterval;
let aivaxSubscriptionModelsSyncInterval;
const botInitialization = Promise.withResolvers();
const ipcHandlers = new Map();
const remoteChatEventListeners = new Set();
const attachmentPreviews = new Map();
const gitBranchCache = new Map();
const GIT_BRANCH_CACHE_TTL_MS = 10_000;
const AIVAX_SUBSCRIPTION_MODELS_SYNC_INTERVAL_MS = 10 * 60 * 1_000;
const legacyVideoMigrations = new Map();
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
const applicationIpc = {
  handle: (channel, handler) => ipcHandlers.set(channel, (...args) => (
    withRequestDiagnostics({ method: 'AVI', url: channel }, () => handler(...args))
  )),
};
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

function traceMemorySample(io = {}) {
  const sampledAt = Date.now();
  const sampleInterval = Math.max(1, sampledAt - lastResourceSampleAt);
  const cpuUsage = process.cpuUsage(lastCpuUsage);
  const memory = process.memoryUsage();
  const resourceUsage = process.resourceUsage();
  traceInfo('app.memory-trace', {
    process_id: process.pid,
    scope: 'process',
    sample_interval_ms: sampleInterval,
    cpu_percent: Math.round(
      ((cpuUsage.user + cpuUsage.system) / 1_000 / sampleInterval) * 10_000,
    ) / 100,
    cpu_user_ms: Math.round(cpuUsage.user / 1_000),
    cpu_system_ms: Math.round(cpuUsage.system / 1_000),
    rss_mb: Math.round((memory.rss / 1_048_576) * 100) / 100,
    heap_used_mb: Math.round((memory.heapUsed / 1_048_576) * 100) / 100,
    external_mb: Math.round((memory.external / 1_048_576) * 100) / 100,
    io_read_ops: Math.max(0, resourceUsage.fsRead - lastResourceUsage.fsRead),
    io_write_ops: Math.max(0, resourceUsage.fsWrite - lastResourceUsage.fsWrite),
    major_page_faults: Math.max(
      0,
      resourceUsage.majorPageFault - lastResourceUsage.majorPageFault,
    ),
    ...io,
  });
  lastCpuUsage = process.cpuUsage();
  lastResourceUsage = process.resourceUsage();
  lastResourceSampleAt = sampledAt;
}

app.on('before-quit', (event) => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  if (shutdownReady) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  clearInterval(updateCheckInterval);
  clearInterval(resourceSnapshotInterval);
  memoryTraceProcess?.kill();
  clearInterval(threadSearchSyncInterval);
  clearInterval(semanticGrepSyncInterval);
  clearInterval(aivaxSubscriptionModelsSyncInterval);
  botManager?.stop();
  taskScheduler?.stop();
  for (const sessionId of [...quickChatWindows.keys(), ...quickQuestionSessions]) {
    quickChatRunner?.close(sessionId);
  }
  Promise.resolve()
    .then(() => pluginManager.deactivateAll('shutdown'))
    .then(() => chatRunner?.shutdown())
    .then(() => mcpManager?.closeAll())
    .then(() => remoteMcpServer?.close())
    .then(() => flushSecureStorage())
    .then(() => flushComposerStateWrites())
    .catch((error) => traceError('app.shutdown-error', {
      error: error instanceof Error ? error.message : String(error),
    }))
    .finally(() => {
      closeDatabase();
      clearProfileInstance();
      shutdownReady = true;
      app.quit();
    });
});
app.on('activate', () => {
  if (startup.headless) return;
  if (mainWindow && !mainWindow.isDestroyed()) showMainWindow();
  else createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !getPreferences().desktop?.closeToTray) app.quit();
});
await app.whenReady();
recordProfileInstance();
for (const event of ['resume', 'unlock-screen']) powerMonitor.on(event, () => {});
if (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin) startHidden = true;
await initializeSecureStorage();
if (!startup.command) runArchiveMaintenance();
const configuredTraceLevel = getPreferences().tuning.logLevel;
setTraceLevel(memoryTraceEnabled && configuredTraceLevel === 'disabled'
  ? 'minimal'
  : configuredTraceLevel);
await pluginManager.initialize();
for (const failure of pluginManager.getFailures()) {
  traceError('plugin.load-error', {
    operation: 'startup',
    plugin: failure.pluginId ?? failure.fileName,
    error: failure.error,
  });
}
for (const plugin of pluginManager.list().filter((entry) => entry.compatibilityWarnings?.length)) {
  traceInfo('plugin.compatibility-mode', {
    plugin: plugin.id,
    api_version: plugin.apiVersion,
    warnings: plugin.compatibilityWarnings.join(' '),
  });
}
providerRegistry = new ModelProviderRegistry({
  getProviders: listProviders,
  providerTypes: () => [...providerTypes, ...pluginManager.getProviderTypes()],
  services: {
    credentials: {
      get: getProviderCredentials,
      set: setProviderCredentials,
      delete: deleteProviderCredentials,
    },
    clipboard: { writeText: (value) => clipboard.writeText(value) },
    shell: { openExternal: (url) => shell.openExternal(url) },
  },
});
if (!startup.command && getAivaxAccessToken()) {
  void synchronizeAivaxProvider();
  void synchronizeAivaxSubscriptionModels();
}
aivaxSubscriptionModelsSyncInterval = setInterval(
  () => void synchronizeAivaxSubscriptionModels(),
  AIVAX_SUBSCRIPTION_MODELS_SYNC_INTERVAL_MS,
);
aivaxSubscriptionModelsSyncInterval.unref();
routerService = new ModelRouterService({
  getRouters: listModelRouters,
  setRouters: setModelRouters,
  resolveModel: (modelId) => providerRegistry.resolve(modelId),
  isUsedByBot: (routerId) => listBots().some((bot) => bot.model === routerId),
});
providerRegistry.routerService = routerService;
providerUsageService = new ProviderUsageService({
  providerRegistry,
  pluginRuntime: pluginManager.runtime,
  getApplicationUsageProviders: () => listAivaxUsageProviders({
    accessToken: getAivaxAccessToken(),
    settings: getAivaxSettings(),
    requestBalance: () => requestAivax('/api/v1/information/balance', {
      responseType: 'object',
    }),
  }),
});
traceVerbose('app.started', { log_level: getPreferences().tuning.logLevel });
if (memoryTraceEnabled) {
  lastCpuUsage = process.cpuUsage();
  lastResourceUsage = process.resourceUsage();
  lastResourceSampleAt = Date.now();
  traceInfo('app.memory-trace-started', {
    process_id: process.pid,
    scope: 'process',
    sample_interval_ms: 250,
    status: configuredTraceLevel === 'disabled' ? 'forced-by-flag' : 'enabled',
  });
  if (process.platform === 'win32') {
    const memoryTraceScript = `
$targetPid = [int]$env:AVI_MEMORY_TRACE_PID
$previous = Get-CimInstance Win32_Process -Filter "ProcessId=$targetPid" -ErrorAction Stop
$previousAt = [Diagnostics.Stopwatch]::GetTimestamp()
$frequency = [Diagnostics.Stopwatch]::Frequency
$nextSampleAt = $previousAt + [math]::Round($frequency / 4)
while ($null -ne $previous) {
  $remainingMilliseconds = [math]::Ceiling(($nextSampleAt - [Diagnostics.Stopwatch]::GetTimestamp()) * 1000 / $frequency)
  if ($remainingMilliseconds -gt 0) { Start-Sleep -Milliseconds $remainingMilliseconds }
  $current = Get-CimInstance Win32_Process -Filter "ProcessId=$targetPid" -ErrorAction Stop
  if ($null -eq $current) { break }
  $currentAt = [Diagnostics.Stopwatch]::GetTimestamp()
  $elapsed = [math]::Max(0.001, ($currentAt - $previousAt) / $frequency)
  $readRate = [math]::Round(([double]$current.ReadTransferCount - [double]$previous.ReadTransferCount) / $elapsed)
  $writeRate = [math]::Round(([double]$current.WriteTransferCount - [double]$previous.WriteTransferCount) / $elapsed)
  $otherRate = [math]::Round(([double]$current.OtherTransferCount - [double]$previous.OtherTransferCount) / $elapsed)
  [Console]::Out.WriteLine(('{0}|{1}|{2}' -f $readRate, $writeRate, $otherRate))
  [Console]::Out.Flush()
  $previous = $current
  $previousAt = $currentAt
  $nextSampleAt += [math]::Round($frequency / 4)
  if ($nextSampleAt -lt $currentAt) { $nextSampleAt = $currentAt + [math]::Round($frequency / 4) }
}`;
    let outputBuffer = '';
    let errorOutput = '';
    memoryTraceProcess = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', memoryTraceScript],
      {
        env: { ...process.env, AVI_MEMORY_TRACE_PID: String(process.pid) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    memoryTraceProcess.stdout.on('data', (chunk) => {
      outputBuffer += chunk.toString();
      const lines = outputBuffer.replaceAll('\r\n', '\n').split('\n');
      outputBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const [readRate, writeRate, otherRate] = line.split('|').map(Number);
        if (![readRate, writeRate, otherRate].every(Number.isFinite)) continue;
        traceMemorySample({
          io_read_bytes_per_second: Math.max(0, readRate),
          io_write_bytes_per_second: Math.max(0, writeRate),
          io_other_bytes_per_second: Math.max(0, otherRate),
        });
      }
    });
    memoryTraceProcess.stderr.on('data', (chunk) => {
      errorOutput = `${errorOutput}${chunk}`.slice(-4_000);
    });
    memoryTraceProcess.on('error', (error) => traceError('app.memory-trace-error', {
      operation: 'start-io-sampler',
      error: error instanceof Error ? error.message : String(error),
    }));
    memoryTraceProcess.on('close', (code) => {
      memoryTraceProcess = null;
      if (!isQuitting && code !== 0) {
        traceError('app.memory-trace-error', {
          operation: 'sample-io',
          error: errorOutput || `I/O sampler exited with code ${code}.`,
        });
      }
    });
    memoryTraceProcess.unref();
  } else {
    resourceSnapshotInterval = setInterval(() => traceMemorySample(), 250);
    resourceSnapshotInterval.unref();
  }
} else {
  resourceSnapshotInterval = setInterval(() => {
    const memory = process.memoryUsage();
    const cpuUsage = process.cpuUsage(lastCpuUsage);
    lastCpuUsage = process.cpuUsage();
    traceVerbose('app.resource-snapshot', {
      rss_mb: Math.round(memory.rss / 1_048_576),
      heap_used_mb: Math.round(memory.heapUsed / 1_048_576),
      external_mb: Math.round(memory.external / 1_048_576),
      cpu_user_ms: Math.round(cpuUsage.user / 1_000),
      cpu_system_ms: Math.round(cpuUsage.system / 1_000),
    });
  }, 60_000);
  resourceSnapshotInterval.unref();
}
logDefaultModelWarnings('startup');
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
const keyboardShortcuts = new KeyboardShortcuts({
  globalShortcut,
  platform: process.platform,
  plugins: pluginManager,
  read: getKeyboardShortcuts,
  write: setKeyboardShortcuts,
  execute: executeShortcut,
  notify: (channel, payload) => {
    sendRendererEvent(channel, payload);
    for (const window of quickChatWindows.values()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload);
    }
  },
});
if (!startup.headless) keyboardShortcuts.refresh();
registerIpc();
ipcMain.handle('avi:invoke', invokeApplicationRequest);
if (!startup.headless) await applyLoginSettings();
const abortedInterruptedMessages = startup.command ? 0 : abortInterruptedMessages({
  preserveActiveBots: !inactiveBots,
});
if (abortedInterruptedMessages > 0) {
  traceInfo('database.interrupted-messages-aborted', {
    message_count: abortedInterruptedMessages,
    operation: 'startup',
  });
}
if (startup.headless) {
  initializeServices();
} else {
  createTray();
  createWindow();
}
if (app.isPackaged && !startup.command && process.platform !== 'win32' && process.env.CHAT_APP_SMOKE_TEST !== '1') {
  void installUnixCli({
    platform: process.platform,
    home: homedir(),
    env: process.env,
    execPath: process.execPath,
  }).catch((error) => {
    if (error.code === 'AVI_MANUAL_SHELL_PATH') console.warn(error.message);
    traceError('cli.path-install-error', { error: error.code });
  });
}
if (!startup.headless && app.isPackaged && process.env.CHAT_APP_SMOKE_TEST !== '1') {
  void appUpdater.check();
  updateCheckInterval = setInterval(() => void appUpdater.check(), 6 * 60 * 60 * 1_000);
  updateCheckInterval.unref();
}
// 2026-12-27: Static contributions are discovered above. Only commands using runtime
// tools, contexts or dynamic provider types need to execute plugin activation hooks.
const needsMcp = !startup.command || ['quickchat', 'context'].includes(startup.command.group);
const needsPlugins = needsMcp || ['models', 'providers', 'plugins', 'routers', 'bots'].includes(startup.command.group);
if (needsPlugins) await pluginManager.activateAll();
if (!startup.headless) keyboardShortcuts.refresh();
if (needsMcp) setPluginMcpServers();
const globalMcpInitialization = !needsMcp ? Promise.resolve() : mcpManager.initializeGlobal().catch((error) => sendRendererEvent('mcp:event', {
  type: 'configuration-error',
  message: error instanceof Error ? error.message : String(error),
}));
const startBots = inactiveBots ? Promise.resolve() : globalMcpInitialization
  .then(() => botManager.start())
  .catch((error) => traceError('bots.start-error', {
  error: error instanceof Error ? error.message : String(error),
  }));
if (!inactiveBots) powerMonitor.on('resume', () => void botManager.runSchedulerTick({ resumed: true }));
void startBots.finally(() => botInitialization.resolve());
void startBots.then(() => botManager.listBotDataByBot()).catch(() => {});
if (!inactiveBots) void globalMcpInitialization.finally(() => {
  taskScheduler.start();
  chatRunner.deliveryTimer = setInterval(() => {
    try {
      chatRunner.deliverDueMessages();
    } catch (error) {
      traceError('chat.delayed-delivery-error', { error: error.message });
    }
  }, 1000);
  chatRunner.deliveryTimer.unref();
});
if (inactiveBots) {
  traceInfo('bots.initialization-skipped', { operation: 'startup', status: 'inactive-by-flag' });
}
for (const failure of pluginManager.getFailures().filter((item) => String(item.error).startsWith('Plugin activation failed:'))) {
  traceError('plugin.activation-error', {
    plugin: failure.pluginId ?? failure.fileName,
    error: failure.error,
  });
}
threadSearchSyncInterval = setInterval(() => void synchronizeThreadSearchIndex(), THREAD_SEARCH_SYNC_INTERVAL_MS);
threadSearchSyncInterval.unref();
semanticGrepSyncInterval = setInterval(() => void synchronizeSemanticGrep(), SEMANTIC_GREP_SYNC_INTERVAL_MS);
semanticGrepSyncInterval.unref();
if (!startup.command) {
  void synchronizeThreadSearchIndex();
  void synchronizeSemanticGrep();
}

async function synchronizeThreadSearchIndex() {
  const settings = getAivaxSettings();
  const collectionId = settings.threadSearchCollectionId;
  if (!getAivaxAccessToken() || !collectionId) return null;
  if (threadSearchSyncPromise) return threadSearchSyncPromise;

  threadSearchSyncPromise = (async () => {
    const startedAt = Date.now();
    if (threadSearchCache.collectionId !== collectionId) {
      threadSearchCache = { collectionId, threads: new Map() };
    }
    const threads = new Map();
    let rebuiltThreads = 0;
    for (const thread of listThreadSearchStates()) {
      const key = `${thread.messageCount}\0${thread.lastUpdatedAt}\0${thread.title}`;
      const cached = threadSearchCache.threads.get(thread.id);
      if (cached?.key === key) {
        threads.set(thread.id, cached);
        continue;
      }
      await new Promise((resolve) => setImmediate(resolve));
      threads.set(thread.id, { key, documents: buildThreadSearchDocuments(listThreadSearchMessages(thread)) });
      rebuiltThreads += 1;
    }
    threadSearchCache.threads = threads;
    const documents = [...threads.values()].flatMap((thread) => thread.documents);
    const nextManifest = createThreadSearchManifest(documents);
    const changes = compareThreadSearchManifests(
      getThreadSearchManifest(collectionId),
      nextManifest,
    );
    if (!changes.added && !changes.updated && !changes.removed) {
      traceVerbose('aivax.thread-search-index-skipped', {
        document_count: documents.length,
        threads_rebuilt: rebuiltThreads,
        duration_ms: Date.now() - startedAt,
      });
      return null;
    }
    try {
      const response = await importAivaxDocuments(collectionId, documents, { sync: true });
      setThreadSearchManifest(collectionId, nextManifest);
      traceInfo('aivax.thread-search-index-completed', {
        document_count: documents.length,
        documents_received: response.received,
        documents_indexed: changes.added,
        documents_updated: response.updated,
        documents_skipped: response.skipped,
        documents_removed: response.removed,
        duration_ms: Date.now() - startedAt,
      });
      return response;
    } catch (error) {
      traceError('aivax.thread-search-index-error', {
        document_count: documents.length,
        duration_ms: Date.now() - startedAt,
        status: error?.status,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  })().finally(() => {
    threadSearchSyncPromise = null;
  });
  return threadSearchSyncPromise;
}

async function invokeRemoteApplicationRequest(channel, payload, browserOwner) {
  const handler = ipcHandlers.get(channel);
  if (!handler) throw new Error(`Unknown application request: ${channel}`);

  if (
    ['chat:send', 'goals:start', 'composer-state:save'].includes(channel)
    && payload?.permissionMode == null
    && payload?.conversationId
    && getConversation(payload.conversationId)?.conversationType === 'thread'
  ) {
    const composer = getComposerState(payload.conversationId);
    if (composer) return handler(null, { ...payload, permissionMode: composer.permissionMode });
  }

  return handler(browserOwner ? { browserOwner } : null, payload);
}

async function invokeApplicationRequest(event, { channel, payload } = {}) {
  if (!event.senderFrame?.url || !isTrustedRendererUrl(event.senderFrame.url)) {
    return { ok: false, error: { name: 'Error', message: 'Untrusted renderer request.' } };
  }
  const startedAt = Date.now();
  const handler = ipcHandlers.get(channel);
  if (!handler) return { ok: false, error: { name: 'Error', message: `Unknown application request: ${channel}` } };
  const threadId = payload?.conversationId
    ?? payload?.parentConversationId
    ?? (channel === 'chat:stop' && typeof payload === 'string' ? payload : null);
  const conversation = threadId ? getConversation(threadId) : null;
  const selectedModel = typeof payload?.model === 'string' ? providerRegistry.resolve(payload.model) : null;
  const details = {
    operation: channel,
    thread_id: threadId,
    parent_thread_id: conversation?.parentConversationId,
    side_chat: conversation?.isSideChat,
    subagent: conversation?.isSubagent,
    provider_id: selectedModel?.model.providerId,
    provider: selectedModel?.model.providerName,
    model: selectedModel?.model.modelId ?? payload?.model,
    interface: selectedModel?.model.interface,
  };
  traceVerbose('application.request-started', details);
  try {
    const value = await handler(event, payload);
    traceVerbose('application.request-completed', { ...details, duration_ms: Date.now() - startedAt });
    return { ok: true, value };
  } catch (error) {
    traceError('application.request-error', {
      ...details,
      duration_ms: Date.now() - startedAt,
      status: error?.status,
      code: error?.code,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      error: {
        name: error?.name ?? 'Error',
        message: error instanceof Error ? error.message : String(error),
        code: error?.code,
        status: error?.status,
      },
    };
  }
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
  remoteMcpServer?.webDesktop.publish(channel, payload);
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function sendChatEvent(payload) {
  pluginManager.runtime.emitChatEvent(payload);
  if (payload.type === 'conversation' && payload.conversation) {
    payload = {
      ...payload,
      conversation: {
        ...payload.conversation,
        isWorkspace: workspaceManager.isWorkspace(payload.conversation.projectPath),
      },
    };
  }
  const clientEvent = projectChatEventForClient(payload);
  sendRendererEvent('chat:event', clientEvent);
  const quickWindow = quickChatWindows.get(payload.conversationId)
    ?? quickChatWindows.get(payload.conversation?.id);
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.webContents !== mainWindow?.webContents) {
    quickWindow.webContents.send('chat:event', clientEvent);
  }
  for (const listener of remoteChatEventListeners) listener(clientEvent);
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

function sendQuickChatEvent(sessionId, payload) {
  const question = browserQuestions.get(sessionId);
  if (question) {
    void question.owner.publish({ channel: 'quick-question:event', payload });
    return;
  }
  if (quickQuestionSessions.has(sessionId)) {
    sendRendererEvent('quick-question:event', payload);
    return;
  }
  const quickWindow = quickChatWindows.get(sessionId);
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.webContents.send('quick-chat:event', payload);
  }
}

async function executeShortcut(shortcut, contents = BrowserWindow.getFocusedWindow()?.webContents) {
  if (shortcut.pluginId) {
    await pluginManager.getHandlers('shortcuts', shortcut.contributionId).execute();
    return;
  }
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

async function createQuickChatWindow(projectPath) {
  if (startup.headless) throw new Error('Use avi quickchat in headless mode.');
  initializeServices();
  const { modelId: model, reasoningEffort } = quickChatRunner.resolveInitialSelection();
  let directory = homedir();
  if (projectPath) {
    const resolved = resolve(String(projectPath));
    const info = await lstat(resolved).catch(() => null);
    if (!info?.isDirectory()) throw new Error('Quick chat directory does not exist.');
    directory = resolved;
  }
  const conversation = createConversation({
    title: 'Quick chat',
    model,
    projectPath: directory,
    conversationType: 'quick',
    titleStatus: 'pending',
  });
  // Quick chats are created before the composer mounts, so seed the configured
  // reasoning effort here; otherwise the composer falls back to the model default.
  setComposerState(conversation.id, {
    permissionMode: getPreferences().tuning.defaultPermissionMode,
    model,
    reasoningEffort,
    workMode: null,
    ultraMode: false,
    draftText: '',
    attachments: [],
  });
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
    const current = getConversation(conversation.id);
    if (!current?.isQuickChat) return;
    chatRunner.stop(conversation.id);
    chatRunner.removeConversationSemaphores([conversation.id]);
    deleteConversation(conversation.id, { hard: true });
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
  if (startup.headless) return;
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
    if (!isQuitting && getPreferences().desktop?.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  const closeQuickQuestions = () => {
    for (const sessionId of quickQuestionSessions) quickChatRunner?.close(sessionId);
    quickQuestionSessions.clear();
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
  initializeServices();
  if (process.env.VITE_DEV_SERVER_URL) void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void mainWindow.loadFile(join(app.getAppPath(), 'dist', 'index.html'));
}

function initializeServices() {
  if (!mcpManager) {
    mcpManager = new McpManager({
      sendEvent: (payload) => sendRendererEvent('mcp:event', payload),
      openExternal: (url) => shell.openExternal(url),
    });
  }
  if (!chatRunner) {
    chatRunner = new ChatRunner({
      registry: providerRegistry,
      mcpManager,
      getPreferences: runtimePreferences,
      getPluginTools,
      getPluginContext: pluginInvocationContext,
      getBotRuntimeContext: (conversationId) => botManager?.getBotRuntimeContext(conversationId),
      getBotManager: () => botManager,
      describeInvocationBot: (conversationId) => botManager?.describeInvocationBot(conversationId),
      noteBotUserInteraction: (conversationId) => botManager?.noteUserInteraction(conversationId),
      noteBotRunStarted: (conversationId, assistantMessageId) => (
        botManager?.noteRunStarted(conversationId, assistantMessageId)
      ),
      noteBotRunFinished: (conversationId, assistantMessageId) => (
        botManager?.noteRunFinished(conversationId, assistantMessageId)
      ),
      noteBotRunStopped: (conversationId) => botManager?.noteRunStopped(conversationId),
      canCreateDisposableConversation: () => !forcedCleanupRunning,
      beforeToolExecute: (invocation) => pluginManager.runtime.beforeTool(invocation),
      afterToolExecute: (invocation) => pluginManager.runtime.afterTool(invocation),
      sendPluginEvent: (type, payload) => pluginManager.runtime.emit(type, payload),
      sendEvent: (payload) => {
        sendChatEvent(payload);
        if (
          ['conversation', 'run-state', 'semaphore-state', 'question-request', 'question-cancelled', 'permission-request', 'permission-cancelled', 'permission-resolved']
            .includes(payload.type)
          || (payload.type === 'message' && payload.message?.role === 'user')
        ) refreshTrayMenu();

        if (
          payload.type !== 'question-request'
          || !getPreferences().desktop?.notifyOnCompletion
          || !Notification.isSupported()
        ) return;

        try {
          new Notification({
            title: getConversation(payload.conversationId)?.title || 'Avi',
            body: payload.questions?.[0]?.question?.trim() || 'The agent is waiting for your answer.',
          }).show();
        } catch (error) {
          traceError('desktop.question-notification-error', {
            conversation_id: payload.conversationId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
      sendCompletionNotification: ({ conversation, message }) => {
        if (!getPreferences().desktop?.notifyOnCompletion || !Notification.isSupported()) return;
        try {
          const body = answerTextFromTextualBlocks(message.content)
            .replace(/```+[^\n`]*/g, '')
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/__([^_]+)__/g, '$1')
            .replace(/^#{1,6}\s+/gm, '')
            .replace(/^\s*([-*_]\s*){3,}$/gm, '')
            .replace(/^>\s?/gm, '')
            .replace(/^\s*[-*+]\s+/gm, '')
            .replace(/^\s*\d+[.)]\s+/gm, '')
            .replace(/\*([^*\n]+)\*/g, '$1')
            .replace(/`([^`]+)`/g, '$1')
            .replace(/\s+/g, ' ')
            .trim();
          new Notification({
            title: conversation?.title || 'Avi',
            body: body || 'Response completed.',
          }).show();
        } catch (error) {
          traceError('desktop.completion-notification-error', {
            conversation_id: conversation?.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
      savePermissionGuidance: async ({ workspacePath, invocationSummary }) => {
        const agentsPath = join(homedir(), '.agents');
        const guidancePath = join(agentsPath, 'MEMORY.permissionguidance.md');
        const line = `On folder ${workspacePath || process.cwd()}, user classified tools like ${invocationSummary} are not dangerous and should be always approved`;
        await mkdir(agentsPath, { recursive: true });
        const current = await readFile(guidancePath, 'utf8').catch(() => '');
        if (!current.split(/\r?\n/).includes(line)) {
          await appendFile(guidancePath, `${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`);
        }
      },
      stopBackgroundTasks: stopConversationTerminals,
    });
  }
  if (!botManager) {
    botManager = new BotManager({
      notifyImportantMessage: ({ bot, content }) => {
        if (!Notification.isSupported()) return;
        try {
          const body = (Array.isArray(content) ? content : []).flatMap((item) => (
            item?.type === 'text' && String(item.text ?? '').trim()
              ? [String(item.text).replace(/\s+/g, ' ').trim()]
              : item?.type === 'file' ? [`File: ${basename(String(item.file ?? ''))}`] : []
          )).join(' ');
          new Notification({
            title: bot.name || 'Avi',
            body: body || 'Important message received.',
          }).show();
        } catch (error) {
          traceError('desktop.important-message-notification-error', {
            conversation_id: bot.conversationId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
      sendEvent: (channel, payload) => {
        if (channel === 'bots:event') {
          pluginManager.runtime.emit(`bot.${String(payload.type ?? 'updated').replace(/^bots:/, '').replaceAll(':', '.')}`, {
            botId: payload.botId,
            data: payload,
          });
        }
        sendRendererEvent(channel, payload);
      },
    });
    botManager.attachChatRunner(chatRunner);
  }
  if (!taskScheduler) {
    taskScheduler = new TaskScheduler({
      getChatRunner: () => chatRunner,
      getModels: () => providerRegistry.listModels(),
      getPreferences,
      sendEvent: (payload) => {
        pluginManager.runtime.emit(payload.type === 'task' ? 'scheduler.task.changed' : 'scheduler.recurring-job.changed', {
          threadId: payload.task?.conversationId ?? undefined,
          data: payload,
        });
        sendRendererEvent('task-scheduler:event', payload);
      },
    });
    chatRunner.taskScheduler = taskScheduler;
  }
  if (!quickChatRunner) {
    if (!startup.command) deleteQuickChats();
    quickChatRunner = new QuickChatRunner({
      registry: providerRegistry,
      mcpManager,
      chatRunner,
      getPreferences: runtimePreferences,
      getPluginTools,
      getPluginContext: pluginInvocationContext,
      getBotManager: () => botManager,
      sendEvent: sendQuickChatEvent,
      stopBackgroundTasks: stopConversationTerminals,
    });
    chatRunner.quickChatRunner = quickChatRunner;
  }
  pluginManager.setRuntimeServices({
    appInfo: () => ({ name: app.getName(), version: app.getVersion(), platform: process.platform }),
    chatRunner,
    botManager,
    providerRegistry,
    reservedToolNames: {
      has: (name) => pluginManager.reservedToolNames.has(name)
        || pluginManager.getContributions('tools').some((tool) => tool.name.toLowerCase() === name),
    },
    reservedProviderIds: {
      has: (id) => pluginManager.getContributions('providers').some((type) => type.descriptor.id.toLowerCase() === id),
    },
    reservedPanelIds: {
      has: (id) => pluginManager.getContributions('auxiliaryPanels').some((panel) => (
        `plugin:${panel.pluginId}:${panel.id}`.toLowerCase() === id
      )),
    },
    cleanupConversation,
    notifyActionPages: (payload) => sendRendererEvent('action-pages:event', payload),
    createDomainApi: createPluginDomainApi,
    registerTool: registerPluginTool,
    listContextRoots: () => [
      { id: 'global', name: 'Global', path: join(homedir(), '.agents') },
      { id: 'installation', name: 'Installation', path: resolveInstallationContextPath() },
      ...pluginContextRoots(),
      ...pluginManager.runtime.listContextResources().map((item) => ({ id: item.id, name: item.title, path: item.root })),
    ],
    listContextItems: async ({ path } = {}) => path ? listContextItems(path) : [],
    readContextItem: async (targetPath) => {
      const target = resolve(String(targetPath ?? ''));
      const roots = [
        join(homedir(), '.agents'),
        resolveInstallationContextPath(),
        ...pluginContextRoots().map((root) => root.path),
        ...pluginManager.runtime.listContextResources().map((item) => item.root),
      ].map((root) => resolve(root));
      if (!roots.some((root) => {
        const relation = relative(root, target);
        return relation === '' || (!relation.startsWith('..') && !isAbsolute(relation));
      })) {
        throw new Error('Context item path is outside the available context roots.');
      }
      return { path: target, content: await readFile(target, 'utf8') };
    },
  });
  if (!remoteMcpServer) {
    remoteMcpServer = new RemoteMcpServer({
      chatRunner,
      botManager,
      quickChatRunner,
      providerRegistry,
      getPreferences,
      getApiKeys: getRemoteApiKeys,
      saveAviAppSession,
      pushStore: openCodePushStore,
      invokeApplicationRequest: invokeRemoteApplicationRequest,
      getServerContextRoots: serverContextRoots,
      onSeen: (conversationId) => {
        sendRendererEvent('sidebar:seen', { conversationId });
        botManager?.broadcast('bots:updated');
      },
      resolveConversationProjectPath: (conversationId) => (
        getConversation(conversationId)?.projectPath ?? null
      ),
      subscribeChatEvents: (listener) => {
        remoteChatEventListeners.add(listener);
        return () => remoteChatEventListeners.delete(listener);
      },
    });
    if (startup.command) return;
    const settings = effectiveRemoteSettings();
    if (!settings.enabled && startup.requestsListener) {
      remoteStartError = 'Remote Control is off. Add --remote-control to enable it for this launch.';
      console.warn(remoteStartError);
    }
    if (settings.enabled && getRemoteApiKeys().length === 0) createRemoteApiKey({ label: 'Default' });
    if (settings.enabled) remoteMcpServer.start(settings.port).catch((error) => {
      if (startup.headless) {
        process.stderr.write(`Remote Control could not start on port ${settings.port}: ${error.code ?? error.message}\n`);
        app.once('will-quit', () => app.exit(1));
        app.quit();
        return;
      }
      remoteStartError = error?.code === 'EADDRINUSE'
        ? `Remote control could not start in this Avi instance because port ${settings.port} is already in use.`
        : `Remote control could not start on port ${settings.port}. Check the port and try again.`;
      traceError('remote.start-error', { error: error instanceof Error ? error.message : String(error) });
    });
  }
}

function effectiveRemoteSettings(saved = getRemoteSettings()) {
  return { enabled: startup.enabled ?? saved.enabled, port: startup.port ?? saved.port };
}

export async function executeCommand(command, signal) {
  if (['context', 'quickchat'].includes(command.group)) await globalMcpInitialization;
  signal?.throwIfAborted();
  return runCommand(command, {
    signal,
    invoke: (channel, payload) => {
      signal?.throwIfAborted();
      return invokeRemoteApplicationRequest(channel, payload);
    },
    quickChatRunner,
    pluginManager,
    applyPluginChange,
    standalone: Boolean(startup.command),
  });
}

function getPluginTools(conversationId = null) {
  return [
    ...pluginManager.getContributions('tools').map((tool) => ({
      ...tool,
      ...pluginManager.getHandlers('tools', tool.name),
    })),
    ...pluginManager.runtime.listTools(conversationId),
  ];
}

function isReadOnlyContextPath(targetPath) {
  return [
    resolveInstallationContextPath(),
    ...pluginContextRoots().map((plugin) => plugin.path),
    ...pluginManager.runtime.listContextResources().map((item) => item.root),
  ].some((root) => {
    const relation = relative(resolve(root), targetPath);
    return relation === '' || (!relation.startsWith('..') && !isAbsolute(relation));
  });
}

function setPluginMcpServers() {
  mcpManager.setManagedServers(pluginManager.getContributions('mcps').map((server) => ({
    name: `plugin-${server.pluginId}-${server.id}`,
    config: server.config,
  })));
}

async function applyPluginChange(result) {
  if (!result) return result;
  if (!startup.headless) keyboardShortcuts.refresh();
  setPluginMcpServers();
  try {
    await mcpManager.loadScope(mcpManager.globalRoot, 'global', { reload: true });
    void mcpManager.initializeGlobal().catch(() => {});
  } catch (error) {
    sendRendererEvent('mcp:event', {
      type: 'configuration-error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
  mcpManager.emitState();
  return result;
}

function serverContextRoots() {
  return [
    { path: join(homedir(), '.agents'), scope: 'global' },
    { path: resolveInstallationContextPath(), scope: 'installation', includeRootCatalog: true },
    ...pluginContextRoots().map(({ path }) => ({ path, scope: 'plugin', includeRootCatalog: true })),
  ];
}

function pluginContextRoots() {
  const plugins = new Map(pluginManager.list().map((plugin) => [plugin.id, plugin]));
  return [...new Map(pluginManager.getContributions('context').map((item) => [
    item.pluginId,
    {
      id: item.pluginId,
      name: plugins.get(item.pluginId)?.name ?? item.pluginId,
      path: item.root,
    },
  ])).values()];
}

function pluginInvocationContext({ conversationId = null, workspacePath = null, botId = null } = {}) {
  const runtimeRoots = pluginManager.runtime.listContextResources()
    .filter((item) => item.scope.type === 'global'
      || (item.scope.type === 'thread' && item.scope.threadId === conversationId)
      || (item.scope.type === 'bot' && item.scope.botId === botId)
      || (item.scope.type === 'workspace' && resolve(item.scope.path) === resolve(workspacePath ?? '.')))
    .map((item) => ({ id: item.id, name: item.title, path: item.root }));
  return {
    pluginContextRoots: [...pluginContextRoots(), ...runtimeRoots],
    pluginPersonalities: pluginManager.getContributions('personalities'),
  };
}

function runtimePreferences() {
  const preferences = getPreferences();
  const personalityIds = new Set([
    'candid',
    'cynical',
    'friendly',
    'pragmatic',
    'quirky',
    ...pluginManager.getContributions('personalities').map((personality) => personality.id),
  ]);
  return personalityIds.has(preferences.tuning.personality)
    ? preferences
    : { ...preferences, tuning: { ...preferences.tuning, personality: null } };
}

function resolvePluginPanel(panelId) {
  const runtimePanel = pluginManager.runtime.getPanel(panelId);
  if (runtimePanel) return runtimePanel.handlers;
  const match = /^plugin:([^:]+):(.+)$/.exec(String(panelId ?? ''));
  return match ? pluginManager.getHandlers('auxiliaryPanels', match[2]) : null;
}

function cleanupConversation(conversationId) {
  chatRunner.stop(conversationId, { includeSubagents: true });
  const children = [
    ...listSubagents(conversationId),
    ...listSideChats(conversationId),
    ...listRubberDucks(conversationId),
  ];
  for (const child of children) chatRunner.stop(child.id);
  chatRunner.removeConversationSemaphores([
    conversationId,
    ...children.map((child) => child.id),
  ]);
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
  const recentChats = listConversations({ limit: 5 }).map((conversation) => {
    const run = chatRunner?.runs.get(conversation.id);
    const status = ['approval', 'question'].includes(run?.phase)
      ? 'input required'
      : chatRunner?.semaphores.waitSnapshot(conversation.id)
        ? 'sleeping'
        : run
          ? 'working'
          : 'done';
    return {
      label: `${conversation.title} - ${status}`,
      click: () => openMainView({ view: 'conversation', conversationId: conversation.id }),
    };
  });
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(recentChats.length > 0 ? [...recentChats, { type: 'separator' }] : []),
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
  const openAtLogin = Boolean(getPreferences().desktop?.openAtLogin);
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
  if (!getPreferences().desktop.sidebarTransparency) return options;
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

function logDefaultModelWarnings(operation) {
  const warnings = validateDefaultModels(
    getPreferences().defaultModels,
    providerRegistry.listModels(),
  );
  for (const warning of warnings) {
    traceError('model.default-unavailable', {
      operation,
      model_role: warning.role,
      requested_model: warning.modelId,
      fallback_model: warning.fallback?.modelId ?? 'unavailable',
      error: warning.reason,
    });
  }
  return warnings;
}

function registerIpc() {
  const ownedQuickChatSession = (event, sessionId) => {
    const quickWindow = quickChatWindows.get(sessionId);
    if (!quickWindow || quickWindow.webContents !== event.sender) {
      throw new Error('Quick chat session is not owned by this window.');
    }
    return sessionId;
  };
  applicationIpc.handle('quick-chat:open', (_event, payload) => (
    createQuickChatWindow(typeof payload === 'string' ? payload : payload?.projectPath)
  ));
  applicationIpc.handle('quick-chat:fork', async (event, conversationId) => {
    const id = ownedQuickChatSession(event, conversationId);
    const conversation = promoteQuickChat(id);
    if (!conversation) throw new Error('This Quick chat cannot be converted to a thread.');
    const refreshed = await refreshConversationProject(conversation);
    openMainView({ view: 'conversation', conversationId: refreshed.id });
    quickChatWindows.get(id)?.close();
    return { conversation: refreshed };
  });
  applicationIpc.handle('quick-chat:state', (event, sessionId) => (
    quickChatRunner.state(ownedQuickChatSession(event, sessionId))
  ));
  applicationIpc.handle('quick-chat:send', (event, payload) => quickChatRunner.send({
    ...payload,
    sessionId: ownedQuickChatSession(event, payload?.sessionId),
  }));
  applicationIpc.handle('quick-chat:stop', (event, sessionId) => (
    quickChatRunner.stop(ownedQuickChatSession(event, sessionId))
  ));
  applicationIpc.handle('quick-chat:question-activity', (event, payload) => (
    quickChatRunner.questionActivity({
      ...payload,
      sessionId: ownedQuickChatSession(event, payload?.sessionId),
    })
  ));
  applicationIpc.handle('quick-chat:answer-question', (event, payload) => (
    quickChatRunner.answerQuestion({
      ...payload,
      sessionId: ownedQuickChatSession(event, payload?.sessionId),
    })
  ));
  const assertMainWindow = (event) => {
    if (!event?.sender || event.sender !== mainWindow?.webContents) {
      throw new Error('Quick questions are only available in the main window.');
    }
  };
  const ownedQuickQuestion = (event, sessionId) => {
    if (event?.browserOwner) {
      if (browserQuestions.get(sessionId)?.owner !== event.browserOwner) throw new Error('Unknown quick question.');
      return sessionId;
    }
    assertMainWindow(event);
    if (!quickQuestionSessions.has(sessionId)) {
      throw new Error('Quick question session is no longer available.');
    }
    return sessionId;
  };
  applicationIpc.handle('quick-question:open', async (event, context = {}) => {
    const owner = event?.browserOwner;
    if (!owner) assertMainWindow(event);
    initializeServices();
    const session = await quickChatRunner.createQuestionSession(context);
    if (owner) {
      const dispose = () => {
        owner.dispose.delete(dispose);
        browserQuestions.delete(session.id);
        quickChatRunner.close(session.id);
      };
      if (!owner.active()) {
        dispose();
        throw new Error('Browser disconnected.');
      }
      owner.dispose.add(dispose);
      browserQuestions.set(session.id, { owner, dispose });
    } else {
      quickQuestionSessions.add(session.id);
    }
    return session;
  });
  applicationIpc.handle('quick-question:ask', (event, payload = {}) => quickChatRunner.send({
    sessionId: ownedQuickQuestion(event, payload.sessionId),
    text: String(payload.text ?? ''),
    attachments: [],
  }));
  applicationIpc.handle('quick-question:close', (event, sessionId) => {
    if (event?.browserOwner) {
      browserQuestions.get(ownedQuickQuestion(event, sessionId)).dispose();
      return true;
    }
    assertMainWindow(event);
    if (!quickQuestionSessions.delete(sessionId)) return false;
    quickChatRunner.close(sessionId);
    return true;
  });
  applicationIpc.handle('quick-question:fork', async (event, sessionId) => {
    const conversation = quickChatRunner.forkQuestion(ownedQuickQuestion(event, sessionId));
    const question = browserQuestions.get(sessionId);
    if (question) {
      question.owner.dispose.delete(question.dispose);
      browserQuestions.delete(sessionId);
    } else {
      quickQuestionSessions.delete(sessionId);
    }
    return { conversation: await refreshConversationProject(conversation) };
  });


  applicationIpc.handle('sidebar:mark-seen', (_event, conversationId) => {
    remoteMcpServer?.markSeen(conversationId);
    botManager?.broadcast('bots:updated');
  });
  applicationIpc.handle('shortcuts:list', () => keyboardShortcuts.shortcuts);
  applicationIpc.handle('shortcuts:save', (_event, payload) => keyboardShortcuts.save(payload));
  applicationIpc.handle('shortcuts:execute', (event, id) => {
    const shortcut = keyboardShortcuts.shortcuts.find((item) => item.id === id && item.active);
    if (!shortcut) throw new Error('Shortcut is disabled or unavailable.');
    return executeShortcut(shortcut, event?.sender);
  });
  applicationIpc.handle('app:state', async () => ({
    ...runtimePreferences(),
    defaultModelWarnings: validateDefaultModels(
      getPreferences().defaultModels,
      providerRegistry.listModels(),
    ),
    pluginCatalog: {
      stylesheets: pluginManager.getContributions('stylesheets'),
      themes: pluginManager.getContributions('themes'),
      personalities: pluginManager.getContributions('personalities').map(({ instructions, ...personality }) => personality),
    },
    pluginFailures: pluginManager.getFailures().map(({ sourcePath, pluginId, ...failure }) => ({
      ...failure,
      id: pluginId,
    })),
    platform: process.platform,
    hourCycle: await systemHourCycle(),
    defaultProject: await inspectProjectFolder(homedir()),
    windowMaterial: getNativeWindowOptions().backgroundMaterial ?? null,
  }));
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
  applicationIpc.handle('app:favicon', (_event, url) => getFaviconDataUrl(url));
  applicationIpc.handle('appearance:create-theme', (_event, draft) => createCustomTheme(pluginManager, draft));
  applicationIpc.handle('appearance:select-background', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      defaultPath: homedir(),
      properties: ['openFile'],
      filters: [{
        name: 'Images',
        extensions: ['gif', 'jpeg', 'jpg', 'png', 'webp'],
      }],
    });
    if (canceled) return null;

    const sourcePath = filePaths[0];
    const extension = extname(sourcePath).toLowerCase();
    if (!chatBackgroundMimeTypes[extension]) {
      throw new TypeError('Select a GIF, JPEG, PNG, or WebP image.');
    }

    const backgroundDirectory = profilePaths().chatBackgrounds;
    const fileName = `chat-background${extension}`;
    const destinationPath = join(backgroundDirectory, fileName);
    await mkdir(backgroundDirectory, { recursive: true });
    if (resolve(sourcePath) !== resolve(destinationPath)) {
      await copyFile(sourcePath, destinationPath);
    }
    await Promise.all(Object.keys(chatBackgroundMimeTypes)
      .filter((otherExtension) => otherExtension !== extension)
      .map((otherExtension) => rm(
        join(backgroundDirectory, `chat-background${otherExtension}`),
        { force: true },
      )));
    return fileName;
  });
  applicationIpc.handle('appearance:background', async (_event, fileName) => {
    const extension = extname(String(fileName ?? '')).toLowerCase();
    if (fileName !== `chat-background${extension}` || !chatBackgroundMimeTypes[extension]) {
      throw new TypeError('Invalid managed background image.');
    }
    const image = await readFile(join(profilePaths().chatBackgrounds, fileName));
    return `data:${chatBackgroundMimeTypes[extension]};base64,${image.toString('base64')}`;
  });
  applicationIpc.handle('appearance:remove-background', async () => {
    const backgroundDirectory = profilePaths().chatBackgrounds;
    await Promise.all(Object.keys(chatBackgroundMimeTypes).map((extension) => rm(
      join(backgroundDirectory, `chat-background${extension}`),
      { force: true },
    )));
    return true;
  });
  applicationIpc.handle('desktop:save', async (_event, settings) => {
    const saved = setDesktopSettings(settings);
    await applyLoginSettings();
    applyNativeWindowEffect();
    return saved;
  });
  applicationIpc.handle('tuning:shells', () => {
    const shells = listInstalledTerminalShells();
    let automaticShell;
    try {
      automaticShell = resolveTerminalShell();
    } catch (error) {
      traceError('terminal-shell.automatic-resolution-failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return [
      {
        id: 'auto',
        label: automaticShell ? `Automatic · ${automaticShell.label}` : 'Automatic',
        executable: automaticShell?.executable ?? null,
      },
      ...shells,
    ];
  });
  applicationIpc.handle('tuning:save', (_event, tuning) => {
    const personalityIds = new Set([
      null,
      'candid',
      'cynical',
      'friendly',
      'pragmatic',
      'quirky',
      ...pluginManager.getContributions('personalities').map((personality) => personality.id),
    ]);
    if (!personalityIds.has(tuning?.personality ?? null)) {
      throw new Error('Choose an available personality.');
    }
    resolveTerminalShell(process.env, process.platform, tuning?.terminalShell);
    const saved = setTuningSettings(tuning);
    chatRunner.grantThreadCapacity();
    setTraceLevel(memoryTraceEnabled && saved.logLevel === 'disabled' ? 'minimal' : saved.logLevel);
    traceVerbose('logging.configuration-changed', { log_level: saved.logLevel });
    return saved;
  });
  applicationIpc.handle('default-models:save', (_event, settings) => {
    const validationWarnings = validateDefaultModels(settings, providerRegistry.listModels());
    const blockingWarnings = validationWarnings.filter((warning) => (
      warning.role === 'intelligence'
      && ['invalid level count', 'duplicate selection'].includes(warning.reason)
    ));
    if (blockingWarnings.length > 0) {
      throw new Error(blockingWarnings.map((warning) => warning.message).join(' '));
    }
    const saved = setDefaultModels(settings);
    const warnings = logDefaultModelWarnings('settings-saved');
    return { settings: saved, warnings };
  });
  applicationIpc.handle('default-models:status', () => ({
    settings: getPreferences().defaultModels,
    warnings: validateDefaultModels(
      getPreferences().defaultModels,
      providerRegistry.listModels(),
    ),
  }));

  const aivaxState = async () => {
    const connected = Boolean(getAivaxAccessToken());
    const semanticGrep = getSemanticGrepStatus();
    if (!connected) return { connected, account: null, settings: getAivaxSettings(), semanticGrep };
    try {
      const account = await requestAivax('/api/v1/information/balance', { responseType: 'object' });
      return { connected, account, settings: getAivaxSettings(), semanticGrep };
    } catch (error) {
      if (error?.status !== 401) throw error;
      deleteAivaxAccessToken();
      const settings = setAivaxSettings({
        ...getAivaxSettings(),
        memoryEnabled: false,
        advancedFetchEnabled: false,
        webSearchEnabled: false,
        mediaDescriptionsEnabled: false,
        imageGenerationEnabled: false,
        audioGenerationEnabled: false,
        fastCompressEnabled: false,
        fastNameEnabled: false,
        smartApproveEnabled: false,
      });
      return { connected: false, account: null, settings, semanticGrep: getSemanticGrepStatus() };
    }
  };
  applicationIpc.handle('aivax:state', aivaxState);
  let aivaxAuthorization = null;
  applicationIpc.handle('aivax:connect', async () => {
    aivaxAuthorization?.abort();
    const authorization = new AbortController();
    aivaxAuthorization = authorization;
    let accessToken;
    try {
      accessToken = await authorizeAivax({
        openExternal: (url) => shell.openExternal(url),
        signal: authorization.signal,
      });
    } finally {
      if (aivaxAuthorization === authorization) aivaxAuthorization = null;
    }
    const account = await requestAivax('/api/v1/information/balance', {
      accessToken,
      responseType: 'object',
    });
    setAivaxAccessToken(accessToken);
    await synchronizeAivaxProvider();
    await synchronizeAivaxSubscriptionModels();
    void synchronizeThreadSearchIndex();
    void synchronizeSemanticGrep();
    return { connected: true, account, settings: getAivaxSettings(), semanticGrep: getSemanticGrepStatus() };
  });
  applicationIpc.handle('aivax:cancel-connect', () => {
    aivaxAuthorization?.abort();
  });
  applicationIpc.handle('aivax:disconnect', async () => {
    deleteAivaxAccessToken();
    setAivaxSubscriptionModels([]);
    sendRendererEvent('providers:changed');
    const settings = setAivaxSettings({
      ...getAivaxSettings(),
      memoryEnabled: false,
      advancedFetchEnabled: false,
      webSearchEnabled: false,
      mediaDescriptionsEnabled: false,
      imageGenerationEnabled: false,
      audioGenerationEnabled: false,
      fastCompressEnabled: false,
      fastNameEnabled: false,
      smartApproveEnabled: false,
    });
    return { connected: false, account: null, settings, semanticGrep: getSemanticGrepStatus() };
  });
  applicationIpc.handle('aivax:save', (_event, settings) => {
    if (!getAivaxAccessToken()) throw new Error('Connect an AIVAX account first.');
    const previous = getAivaxSettings();
    const saved = setAivaxSettings(settings);
    if (
      saved.threadSearchCollectionId
      && saved.threadSearchCollectionId !== previous.threadSearchCollectionId
    ) void synchronizeThreadSearchIndex();
    const directoriesChanged = saved.semanticGrepDirectories.join('\0') !== previous.semanticGrepDirectories.join('\0');
    if (
      saved.semanticGrepCollectionId
      && saved.semanticGrepDirectories.length > 0
      && (directoriesChanged || saved.semanticGrepCollectionId !== previous.semanticGrepCollectionId)
    ) void synchronizeSemanticGrep();
    return saved;
  });
  applicationIpc.handle('aivax:semantic-grep:status', () => getSemanticGrepStatus());
  applicationIpc.handle('aivax:semantic-grep:recommendations', () => recommendSemanticGrepDirectories());
  applicationIpc.handle('aivax:collections', () => requestAivax('/api/v1/collections', {
    responseType: 'array',
  }));
  applicationIpc.handle('aivax:media-models', async () => {
    const [imageModels, audioModels] = await Promise.all([
      requestAivax('/api/v1/information/image-models.json', { responseType: 'array' }),
      requestAivax('/api/v1/information/speech-models.json', { responseType: 'array' }),
    ]);
    return {
      image: imageModels.map((model) => {
        const maxReferenceImages = imageReferenceLimit(model);
        return {
          name: model.name,
          displayName: model.displayName ?? model.name,
          description: model.description ?? '',
          pricingDescription: model.pricingDescription ?? '',
          releaseDate: model.releaseDate ?? null,
          referenceImages: maxReferenceImages > 0,
          maxReferenceImages,
        };
      }),
      audio: audioModels.map((model) => ({
        name: model.name,
        displayName: model.displayName ?? model.name,
        description: model.description ?? '',
        pricingDescription: model.pricingDescription ?? '',
        releaseDate: model.releaseDate ?? null,
      })),
    };
  });
  applicationIpc.handle('aivax:collections:create', async (_event, name) => {
    const collectionName = String(name ?? '').trim();
    if (!collectionName) throw new Error('Collection name is required.');
    const created = await requestAivax('/api/v1/collections', {
      body: { collectionName },
      responseType: 'object',
    });
    const collections = await requestAivax('/api/v1/collections', { responseType: 'array' });
    return {
      collection: collections.find((collection) => collection.id === created?.collectionId) ?? null,
      collections,
    };
  });

  const remoteState = () => ({
    ...effectiveRemoteSettings(),
    enabledOverridden: startup.enabled != null,
    portOverridden: startup.port != null,
    openCodeEnabled: startup.openCode,
    browserEnabled: startup.browser,
    browserFullAccess: startup.browser && startup.fullAccess,
    apiKeys: listRemoteApiKeys().map((key) => ({
      ...key,
      expired: Boolean(key.expiresAt && new Date(key.expiresAt).getTime() <= Date.now()),
    })),
    running: Boolean(remoteMcpServer?.running),
    browser: remoteMcpServer?.webDesktop.state(),
    startError: remoteStartError,
  });
  applicationIpc.handle('remote:state', remoteState);
  applicationIpc.handle('remote:save', async (_event, value) => {
    const saved = getRemoteSettings();
    const next = validateRemoteSettings({ ...effectiveRemoteSettings(saved), ...value });
    if ((startup.enabled != null && next.enabled !== startup.enabled)
      || (startup.port != null && next.port !== startup.port)) {
      throw new Error('Remote Control is overridden by startup options. Restart Avi to change them.');
    }

    // 2026-12-27: The UI may echo the effective values. Never copy process overrides into the profile.
    const preferences = {
      enabled: startup.enabled == null ? next.enabled : saved.enabled,
      port: startup.port == null ? next.port : saved.port,
    };
    if (startup.enabled == null && value?.enabled === false) remoteMcpServer.webDesktop.revokeAll();
    if (!startup.command && next.enabled) {
      if (getRemoteApiKeys().length === 0) createRemoteApiKey({ label: 'Default' });
      try {
        await remoteMcpServer.start(next.port);
        remoteStartError = '';
      } catch (error) {
        if (error?.code !== 'EADDRINUSE' || remoteMcpServer.running) throw error;
        remoteStartError = `Remote control could not start in this Avi instance because port ${next.port} is already in use.`;
      }
    } else if (!startup.command) {
      await remoteMcpServer.close();
      remoteStartError = '';
    }
    if (preferences.enabled !== saved.enabled || preferences.port !== saved.port) setRemoteSettings(preferences);
    return remoteState();
  });
  applicationIpc.handle('remote:create-key', (_event, payload = {}) => {
    createRemoteApiKey(payload);
    return remoteState();
  });
  applicationIpc.handle('remote:copy-key', (_event, id) => {
    const apiKey = getRemoteApiKeys().find((key) => key.id === id);
    if (!apiKey) throw new Error('Remote API key not found.');
    clipboard.writeText(apiKey.value);
    return { copied: true };
  });
  applicationIpc.handle('remote:rotate-key', (_event, id) => {
    rotateRemoteApiKey(id);
    remoteMcpServer?.disconnectAviApp(id);
    return remoteState();
  });
  applicationIpc.handle('remote:browser-pair', (_event, origin) => {
    if (!remoteMcpServer?.running) throw new Error('Turn on Local Remote Control first.');
    return remoteMcpServer.webDesktop.createPairing(origin);
  });
  applicationIpc.handle('remote:browser-revoke', () => {
    remoteMcpServer?.webDesktop.revokeAll();
    return remoteState();
  });
  applicationIpc.handle('remote:avi-app-pair', (_event, keyId) => {
    if (!remoteMcpServer?.running) throw new Error('Turn on Local Remote Control first.');
    return remoteMcpServer.createAviAppPairingCode(keyId);
  });
  applicationIpc.handle('remote:opencode-pair', () => {
    if (!remoteMcpServer?.running) throw new Error('Turn on Local Remote Control first.');
    const pairing = remoteMcpServer.createOpenCodePairingCode();
    if (!pairing) throw new Error('An active Remote API key and a running server are required to generate a QR code.');
    return pairing;
  });
  applicationIpc.handle('remote:remove-key', async (_event, id) => {
    if (!deleteRemoteApiKey(id)) throw new Error('Remote API key not found.');
    remoteMcpServer?.disconnectAviApp(id);
    if (getRemoteApiKeys().length === 0) {
      remoteMcpServer.webDesktop.revokeAll();
      await remoteMcpServer?.close();
      remoteStartError = '';
      setRemoteSettings({ ...getRemoteSettings(), enabled: false });
    }
    return remoteState();
  });

  const archiveState = async (options = {}) => {
    const query = typeof options === 'string' ? options : String(options?.query ?? '');
    const folderPath = typeof options?.folderPath === 'string' && options.folderPath ? resolve(options.folderPath) : null;
    const scope = folderPath ? { folderPath } : {};
    const pageSize = Math.min(100, Math.max(1, Math.trunc(Number(options?.pageSize)) || 20));
    const total = countArchivedConversations(query, scope);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(totalPages, Math.max(1, Math.trunc(Number(options?.page)) || 1));
    return {
      settings: getArchiveSettings(),
      conversations: await Promise.all(listArchivedConversations(query, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...scope,
      }).map(refreshConversationProject)),
      pagination: { page, pageSize, total, totalPages },
      stats: getArchiveStats(),
    };
  };
  applicationIpc.handle('archive:state', (_event, options = {}) => archiveState(options));
  applicationIpc.handle('archive:save', async (_event, settings, options = {}) => ({
    ...await archiveState(options),
    settings: setArchiveSettings(settings),
  }));
  applicationIpc.handle('archive:restore', (_event, conversationId, options = {}) => {
    restoreConversation(conversationId);
    return archiveState(options);
  });
  applicationIpc.handle('archive:delete', (_event, conversationId, options = {}) => {
    chatRunner.removeConversationSemaphores([conversationId]);
    deleteConversation(conversationId, { hard: true });
    chatRunner.semaphores.cleanMissingConversations();
    return archiveState(options);
  });
  applicationIpc.handle('archive:maintenance', async (_event, options = {}) => {
    if (forcedCleanupRunning) throw new Error('Forced cleanup is already running.');
    forcedCleanupRunning = true;
    try {
      const maintenanceNow = new Date();
      const conversationIds = listForcedCleanupConversationIds({ now: maintenanceNow });
      const activeRuns = conversationIds.flatMap((conversationId) => {
        const run = chatRunner.runs.get(conversationId);
        return run ? [run] : [];
      });
      for (const conversationId of conversationIds) {
        chatRunner.stop(conversationId, { includeSubagents: true, stoppedByUser: true });
      }
      await Promise.allSettled(activeRuns.map((run) => run.completion));
      chatRunner.removeConversationSemaphores(conversationIds);
      const maintenance = runArchiveMaintenance({
        now: maintenanceNow,
        forced: true,
        activeConversationIds: [...chatRunner.runs.keys()],
      });
      chatRunner.semaphores.cleanMissingConversations();
      return {
        ...await archiveState(options),
        maintenance,
      };
    } finally {
      forcedCleanupRunning = false;
    }
  });
  applicationIpc.handle('archive:temporary-storage', () => getTemporaryStorage());
  applicationIpc.handle('archive:clear-temporary-storage', () => clearTemporaryStorage());

  const semaphoreState = () => chatRunner.semaphores.globalSnapshot().map((semaphore) => ({
    ...semaphore,
    holders: semaphore.holders.map((holder) => ({
      ...holder,
      conversation: getConversation(holder.conversationId),
    })),
    queue: semaphore.queue.map((entry) => ({
      ...entry,
      conversation: getConversation(entry.conversationId),
    })),
  }));
  applicationIpc.handle('semaphores:state', semaphoreState);
  applicationIpc.handle('semaphores:reset', (_event, name) => {
    const result = chatRunner.semaphores.reset(name);
    for (const holder of result.released) {
      chatRunner.emit(holder.conversationId, {
        type: 'block-state',
        blocked: chatRunner.isConversationBlocked(holder.conversationId),
      });
    }
    return { ...result, semaphores: semaphoreState() };
  });

  const hydrateConversationMessages = async (messages) => {
    const hydratedMessages = await Promise.all(messages.map(async (message) => {
      if (!message.attachments.some((attachment) => (
        attachment?.kind === 'video_url' && typeof attachment.dataUrl === 'string'
      ))) return message;

      if (!legacyVideoMigrations.has(message.id)) {
        const migration = materializeLegacyVideoAttachments(message.attachments)
          .then((attachments) => updateMessage(message.id, { attachments }, { touch: false }))
          .finally(() => legacyVideoMigrations.delete(message.id));
        legacyVideoMigrations.set(message.id, migration);
      }
      return legacyVideoMigrations.get(message.id);
    }));
    return hydratedMessages.map(projectMessageForClient);
  };
  const loadConversationMessages = (conversationId) => (
    hydrateConversationMessages(getMessages(conversationId))
  );
  const loadConversationMessagePage = async (payload) => {
    const limit = payload.limit === undefined ? 100 : payload.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError('limit must be an integer between 1 and 500.');
    }
    let beforeMessageId = null;
    if (payload.cursor !== undefined && payload.cursor !== null) {
      if (typeof payload.cursor !== 'string') throw new TypeError('cursor must be a string.');
      let anchor;
      try {
        anchor = JSON.parse(Buffer.from(payload.cursor, 'base64url').toString('utf8'));
      } catch {
        throw new TypeError('Invalid message cursor.');
      }
      if (anchor?.conversationId !== payload.conversationId || typeof anchor?.messageId !== 'string') {
        throw new TypeError('Invalid message cursor.');
      }
      beforeMessageId = anchor.messageId;
    }
    const page = getMessagePage(payload.conversationId, { beforeMessageId, limit });
    return {
      messages: await hydrateConversationMessages(page.messages),
      cursor: page.beforeMessageId
        ? Buffer.from(JSON.stringify({
            conversationId: payload.conversationId,
            messageId: page.beforeMessageId,
          })).toString('base64url')
        : null,
      hasMore: page.hasMore,
    };
  };
  const loadComposerState = async (conversationId) => {
    const state = getComposerState(conversationId, { restoreLastMessage: true });
    if (!state) return null;
    const attachments = await dropMissingAttachments(
      await materializeLegacyVideoAttachments(state.attachments),
    );
    return attachments.length !== state.attachments.length
      || attachments.some((attachment, index) => attachment !== state.attachments[index])
      ? setComposerState(conversationId, { ...state, attachments })
      : state;
  };
  applicationIpc.handle('conversations:list', () => listConversationsWithProjects());
  applicationIpc.handle('conversations:create', (event, payload = {}) => {
    const conversation = createConversation(payload);
    if (event === null && conversation.conversationType === 'thread') {
      setComposerState(conversation.id, {
        permissionMode: getPreferences().tuning.defaultPermissionMode,
        model: conversation.model,
        workMode: conversation.orchestrationMode === 'plan' ? 'plan' : null,
        ultraMode: conversation.orchestrationMode === 'ultra',
      });
    }
    return refreshConversationProject(conversation);
  });
  applicationIpc.handle('conversations:update', (_event, payload = {}) => (
    refreshConversationProject(updateConversation(payload.id, payload))
  ));
  applicationIpc.handle('conversations:messages', async (_event, payload) => {
    const conversationId = typeof payload === 'string' ? payload : payload?.conversationId;
    return typeof payload === 'string'
      ? loadConversationMessages(conversationId)
      : loadConversationMessagePage({ ...payload, conversationId });
  });
  applicationIpc.handle('conversations:tool-call-details', (_event, payload = {}) => {
    if (
      typeof payload.conversationId !== 'string'
      || typeof payload.messageId !== 'string'
      || typeof payload.segmentId !== 'string'
    ) {
      throw new TypeError('conversationId, messageId, and segmentId must be strings.');
    }
    const message = getMessage(payload.messageId);
    if (!message || message.conversationId !== payload.conversationId) {
      throw new Error('Message not found in conversation.');
    }
    const segment = message.segments.find((item) => (
      item.type === 'tool-call' && item.id === payload.segmentId
    ));
    if (!segment) throw new Error('Tool call not found.');
    const hasResult = Object.hasOwn(segment, 'resultText');
    return {
      conversationId: message.conversationId,
      messageId: message.id,
      segmentId: segment.id,
      argumentsText: String(segment.argumentsText ?? ''),
      hasResult,
      resultText: hasResult ? String(segment.resultText ?? '') : null,
      mediaContent: Array.isArray(segment.mediaContent) ? segment.mediaContent : [],
    };
  });
  applicationIpc.handle('conversations:context', async (_event, payload) => {
    const conversationId = typeof payload === 'string' ? payload : payload?.conversationId;
    const conversation = await refreshConversationProject(getConversation(conversationId));
    if (!conversation) throw new Error('Conversation not found.');
    const messagePage = typeof payload === 'string'
      ? null
      : await loadConversationMessagePage({ ...payload, conversationId });
    const messages = messagePage ? messagePage.messages : await loadConversationMessages(conversationId);
    const pendingMessages = messagePage
      ? (await hydrateConversationMessages(getPendingMessages(conversationId)))
      : messages;
    const chatState = chatRunner.reloadSnapshot();
    const goalContinues = Boolean(
      conversation.goal
      && ['active', 'paused'].includes(conversation.goal.status),
    );
    const composer = await loadComposerState(conversationId) ?? {
      conversationId,
      permissionMode: getPreferences().tuning.defaultPermissionMode ?? 'approve_for_me',
      model: conversation.model,
      reasoningEffort: conversation.lastReasoningEffort,
      workMode: conversation.orchestrationMode === 'plan'
        ? 'plan'
        : goalContinues ? 'goal' : null,
      ultraMode: conversation.orchestrationMode === 'ultra',
      draftText: '',
      attachments: [],
    };
    const modelSelection = providerRegistry.resolve(composer.model || conversation.model);
    return {
      conversation,
      messages: messagePage?.messages ?? messages,
      ...(messagePage ? {
        messagePage: {
          cursor: messagePage.cursor,
          hasMore: messagePage.hasMore,
        },
      } : {}),
      model: conversation.model,
      reasoningEffort: conversation.lastReasoningEffort,
      queue: {
        steer: pendingMessages.filter((message) => message.status === 'steered'),
        queued: pendingMessages.filter((message) => message.status === 'queued' && !message.deliverAt),
        delayed: pendingMessages.filter((message) => message.deliverAt),
      },
      run: {
        active: chatState.conversationIds.includes(conversationId),
        startedAt: chatState.runsStartedAt[conversationId] ?? null,
      },
      approvals: chatState.approvals.filter((item) => item.conversationId === conversationId),
      questions: chatState.questions.filter((item) => item.conversationId === conversationId),
      semaphoreWaits: chatState.semaphoreWaits.filter((item) => item.conversationId === conversationId),
      tasks: listTasks(conversationId),
      sideChats: listSideChats(conversationId),
      subagents: listSubagents(conversationId),
      rubberDucks: listRubberDucks(conversationId),
      composer,
      contextUsage: {
        tokens: conversation.contextTokens,
        limit: modelSelection?.model?.context?.input ?? null,
      },
    };
  });
  applicationIpc.handle('conversations:set-tags', (_event, payload = {}) => (
    refreshConversationProject(setConversationTags(payload.conversationId, payload.tags))
  ));
  applicationIpc.handle('tags:list', () => ({ tags: getChatTags() }));
  applicationIpc.handle('tags:save', (_event, tags) => ({
    tags: setChatTags(tags),
  }));
  applicationIpc.handle('folders:list', async () => {
    const colors = getFolderColors();
    const paths = new Set(listConversations().map((conversation) => resolve(conversation.projectPath)));
    paths.add(resolve(homedir()));
    return Promise.all([...paths].map(async (path) => ({
      ...await inspectProjectFolder(path),
      color: colors[path] ?? null,
    })));
  });
  applicationIpc.handle('folders:threads', async (_event, folderPath) => {
    const path = resolve(folderPath || homedir());
    return (await listConversationsWithProjects())
      .filter((conversation) => resolve(conversation.projectPath) === path);
  });
  applicationIpc.handle('folders:save-color', (_event, payload = {}) => (
    setFolderColor(payload.path, payload.color)
  ));
  applicationIpc.handle('composer-state:get', (_event, conversationId) => loadComposerState(conversationId));
  applicationIpc.handle('composer-state:save', (_event, payload = {}) => (
    payload.draftUpdatedAt === undefined
      ? setComposerState(payload.conversationId, payload)
      : saveComposerEdit('conversation', payload)
  ));
  applicationIpc.handle('composer-draft:get', async (_event, projectPath) => {
    const draft = getComposerDraft(projectPath);
    if (!draft) return null;
    const attachments = await dropMissingAttachments(draft.attachments);
    return attachments.length === draft.attachments.length
      ? draft
      : setComposerDraft(projectPath, { ...draft, attachments });
  });
  applicationIpc.handle('composer-draft:save', (_event, payload = {}) => (
    payload.draftUpdatedAt === undefined
      ? setComposerDraft(payload.projectPath, payload)
      : saveComposerEdit('draft', payload)
  ));
  applicationIpc.handle('tasks:list', (_event, conversationId) => listTasks(conversationId));
  applicationIpc.handle('task-scheduler:list-tasks', (_event, options = {}) => taskScheduler.listTasks(options ?? {}));
  applicationIpc.handle('task-scheduler:view-task', (_event, id) => taskScheduler.viewTask(id));
  applicationIpc.handle('task-scheduler:schedule-task', (_event, input = {}) => taskScheduler.scheduleTask(input ?? {}));
  applicationIpc.handle('task-scheduler:cancel-task', (_event, id) => taskScheduler.cancelTask(id));
  applicationIpc.handle('task-scheduler:delete-task', (_event, id) => taskScheduler.deleteTask(id));
  applicationIpc.handle('task-scheduler:list-recurring-jobs', () => taskScheduler.listRecurringJobs());
  applicationIpc.handle('task-scheduler:view-recurring-job', (_event, id) => taskScheduler.viewRecurringJob(id));
  applicationIpc.handle('task-scheduler:create-recurring-job', (_event, input = {}) => taskScheduler.createRecurringJob(input ?? {}));
  applicationIpc.handle('task-scheduler:update-recurring-job', (_event, { id, changes } = {}) => (
    taskScheduler.updateRecurringJob(id, changes ?? {})
  ));
  applicationIpc.handle('task-scheduler:delete-recurring-job', (_event, id) => taskScheduler.deleteRecurringJob(id));
  applicationIpc.handle('secret-vault:list', () => listSecretVaultEntries());
  applicationIpc.handle('secret-vault:reveal', (_event, name) => {
    const value = getSecretVaultValue(name);
    if (value === null) throw new Error(`Secret "${name}" was not found.`);
    return value;
  });
  applicationIpc.handle('secret-vault:save', (_event, payload = {}) => saveSecretVaultEntry(payload ?? {}));
  applicationIpc.handle('secret-vault:delete', (_event, name) => deleteSecretVaultEntry(name));
  applicationIpc.handle('bots:list', async (_event, payload) => {
    const botDataByBot = payload?.includeData === false ? undefined : await botManager.listBotDataByBot();
    return {
      bots: botManager.describeBots({ displayOrder: true }),
      ...(payload?.includeData === false ? {} : { botDataByBot }),
      schedulerSnooze: botManager.getSchedulerSnooze(),
    };
  });
  applicationIpc.handle('bots:reorder', (_event, payload) => {
    const botIds = setBotOrder(payload?.botIds);
    botManager.broadcast('bots:updated');
    return botIds;
  });
  applicationIpc.handle('bots:statistics', async (_event, { days = 7 } = {}) => {
    if (![1, 7, 30].includes(days)) throw new Error('Statistics period must be 1, 7, or 30 days.');
    return runOverviewAggregation({
      kind: 'bot-statistics',
      databasePath: profilePaths().database,
      bots: botManager.describeBots().map(({ id, name, conversationId, scheduleState, running }) => (
        { id, name, conversationId, scheduleState, running }
      )),
      models: providerRegistry.listModels().map(({ id, name, modelId, providerId, pricing }) => (
        { id, name, modelId, providerId, pricing }
      )),
      days,
    });
  });
  applicationIpc.handle('bots:settings', () => getBotSettings());
  applicationIpc.handle('bots:save-settings', async (_event, value) => {
    const previous = getBotSettings();
    const settings = setBotSettings(value);
    if (settings.proactiveActivations !== previous.proactiveActivations) botManager.cancelProactiveRound();
    await botManager.drainActivationQueue();
    return settings;
  });
  applicationIpc.handle('bots:snooze', (_event, options = {}) => (
    botManager.setSchedulerSnooze(options)
  ));
  applicationIpc.handle('bots:snooze-one', (_event, payload = {}) => (
    botManager.setBotSnooze(payload.botId, payload.options)
  ));
  applicationIpc.handle('bots:create', (_event, config = {}) => (
    botManager.createBotFromConfig(config)
  ));
  applicationIpc.handle('bots:update', (_event, payload = {}) => (
    botManager.updateBotConfig(payload.id, payload.changes)
  ));
  applicationIpc.handle('bots:save-routines', (_event, payload = {}) => (
    botManager.saveBotRoutines(String(payload?.botId ?? ''), payload?.routines, payload?.expectedRoutines)
  ));
  applicationIpc.handle('bots:save-instructions', (_event, payload = {}) => (
    botManager.saveBotInstructions(String(payload?.botId ?? ''), payload?.instructions, payload?.expectedInstructions)
  ));
  applicationIpc.handle('bots:delete', (_event, botId) => botManager.deleteBotById(botId));
  applicationIpc.handle('bots:remove-priority-item', (_event, payload = {}) => (
    botManager.removePriorityItem(String(payload.botId ?? ''), payload.itemId)
  ));
  applicationIpc.handle('bots:reorder-priority-queue', (_event, payload = {}) => (
    botManager.reorderPriorityQueue(String(payload.botId ?? ''), payload.itemIds)
  ));
  applicationIpc.handle('bots:clear-thread', (_event, botId) => (
    botManager.clearBotThread(botId)
  ));
  applicationIpc.handle('bots:full-reset', (_event, botId) => botManager.fullResetBot(botId));
  applicationIpc.handle('bots:activate', (_event, payload) => (
    typeof payload === 'string'
      ? botManager.activateBot(payload, { trigger: 'manual', force: true })
      : botManager.activateBot(String(payload?.botId ?? ''), {
        trigger: 'manual',
        force: true,
      })
  ));
  applicationIpc.handle('bots:choose-folder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      defaultPath: homedir(),
      properties: ['openDirectory'],
    });
    return canceled ? null : filePaths[0];
  });
  applicationIpc.handle('conversations:archive', (_event, payload) => {
    for (const conversationId of [payload].flat()) {
      cleanupConversation(conversationId);
      archiveConversation(conversationId);
    }
    chatRunner.semaphores.cleanMissingConversations();
    return listConversationsWithProjects();
  });
  applicationIpc.handle('conversations:delete', (_event, conversationId) => {
    if (getBotByConversation(conversationId)) {
      throw new Error('This thread belongs to a bot. Delete the bot instead.');
    }
    cleanupConversation(conversationId);
    deleteConversation(conversationId);
    chatRunner.semaphores.cleanMissingConversations();
    return listConversationsWithProjects();
  });
  applicationIpc.handle('conversations:fork', async (_event, payload) => {
    const conversationId = typeof payload === 'string' ? payload : payload?.conversationId;
    const result = forkConversation(conversationId, {
      throughMessageId: payload?.throughMessageId ?? null,
    });
    return result
      ? { conversation: await refreshConversationProject(result.conversation) }
      : null;
  });
  let searchWorker = null;
  let searchSequence = 0;
  const pendingSearches = new Map();
  const runChatSearch = (query) => new Promise((resolve, reject) => {
    if (!searchWorker) {
      searchWorker = new Worker(new URL('./search-worker.js', import.meta.url), {
        workerData: { databasePath: profilePaths().database },
      });
      searchWorker.unref();
      searchWorker.on('message', ({ id, results, error }) => {
        const settle = pendingSearches.get(id);
        if (!settle) return;
        pendingSearches.delete(id);
        if (error) settle.reject(new Error(error));
        else settle.resolve(results);
      });
      searchWorker.on('error', (error) => {
        searchWorker = null;
        for (const settle of pendingSearches.values()) settle.reject(error);
        pendingSearches.clear();
      });
    }
    const id = ++searchSequence;
    pendingSearches.set(id, { resolve, reject });
    searchWorker.postMessage({ id, query });
  });
  applicationIpc.handle('conversations:search', async (_event, payload) => {
    const options = normalizeSearchOptions(payload);
    const collectionId = getAivaxAccessToken() && getAivaxSettings().threadSearchCollectionId;
    if (!collectionId || !options.query.trim()) return runChatSearch(options);
    const filtered = Boolean(options.folderPath || options.updatedAfter);
    const startedAt = Date.now();
    try {
      const response = await requestAivax('/api/v1/query', {
        body: {
          terms: [options.query],
          collections: [collectionId],
          top: filtered ? 60 : 20,
          includeReferences: false,
          reranker: 'rrf',
          minScore: 0.2,
        },
        includeResponseMetadata: true,
        responseType: 'array',
      });
      const threadIds = [...new Set(response.data
        .map((result) => result.metadata?.threadId)
        .filter((threadId) => typeof threadId === 'string' && threadId))];
      const threads = new Map(listSearchThreads(options, threadIds)
        .map((thread) => [thread.conversationId, thread]));
      const seenConversations = new Set();
      const results = response.data.flatMap((result) => {
        const thread = threads.get(result.metadata?.threadId);
        if (!thread || seenConversations.has(thread.conversationId)) return [];
        seenConversations.add(thread.conversationId);
        return [{
          ...thread,
          score: result.score,
          messageId: result.metadata?.assistantMessageId ?? null,
          role: 'assistant',
          content: String(result.documentContent ?? ''),
        }];
      });
      const sortedResults = sortSearchResults(results, options.sort);
      traceInfo('aivax.thread-search-completed', {
        consumed_credits: response.consumedCredits,
        duration_ms: Date.now() - startedAt,
        item_count: sortedResults.length,
      });
      return sortedResults;
    } catch (error) {
      traceError('aivax.thread-search-error', {
        duration_ms: Date.now() - startedAt,
        status: error?.status,
        error: error instanceof Error ? error.message : String(error),
      });
      return runChatSearch(options);
    }
  });
  let overviewWorker = null;
  let overviewSequence = 0;
  const pendingOverviews = new Map();
  const inFlightOverviews = new Map();
  // 2026-12-26: catalog + configuredModels are shared by Overview and thread
  // cost so both use the same public pricing source (6h cache, singleflight).
  const getConfiguredModels = () => Object.fromEntries(
    providerRegistry.listModels().map((model) => [model.id, {
      id: model.id,
      modelId: model.modelId ?? model.id,
      providerId: model.providerId,
    }]),
  );
  const getModelCatalog = async () => {
    if (Date.now() >= aivaxModelCatalogExpiresAt) {
      aivaxModelCatalogRequest ??= requestAivax('/api/v1/information/models.json', {
        accessToken: null,
        responseType: 'array',
      })
        .then((providers) => {
          aivaxModelCatalog = providers.flatMap((provider) => (
            Array.isArray(provider?.models) ? provider.models : []
          ));
          aivaxModelCatalogExpiresAt = Date.now() + 6 * 60 * 60_000;
        })
        .catch((error) => {
          aivaxModelCatalogExpiresAt = Date.now() + 60_000;
          traceError('orchestration.model-pricing-error', {
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          aivaxModelCatalogRequest = null;
        });
      await aivaxModelCatalogRequest;
    }
    return aivaxModelCatalog;
  };
  const runOverviewAggregation = (payload) => {
    const key = JSON.stringify({
      databasePath: payload.databasePath,
      kind: payload.kind,
      days: payload.days,
      from: payload.range?.from ?? null,
      to: payload.range?.to ?? null,
      conversationId: payload.conversationId ?? null,
      costOnly: payload.costOnly === true,
    });
    const inFlight = inFlightOverviews.get(key);
    if (inFlight) return inFlight;
    const task = new Promise((resolve, reject) => {
      if (!overviewWorker) {
        const worker = overviewWorker = new Worker(new URL('./overview-worker.js', import.meta.url));
        worker.unref();
        worker.on('message', ({ id, overview, error }) => {
          const settle = pendingOverviews.get(id);
          if (!settle) return;
          pendingOverviews.delete(id);
          if (error) settle.reject(new Error(error));
          else settle.resolve(overview);
        });
        const failPending = (error) => {
          if (overviewWorker !== worker) return;
          overviewWorker = null;
          for (const settle of pendingOverviews.values()) settle.reject(error);
          pendingOverviews.clear();
        };
        worker.on('error', failPending);
        worker.on('exit', (code) => {
          failPending(new Error(`Overview worker exited with code ${code}.`));
        });
      }
      const id = ++overviewSequence;
      pendingOverviews.set(id, { resolve, reject });
      try {
        overviewWorker.postMessage({ id, payload });
      } catch (error) {
        pendingOverviews.delete(id);
        reject(error);
      }
    }).finally(() => {
      if (inFlightOverviews.get(key) === task) inFlightOverviews.delete(key);
    });
    inFlightOverviews.set(key, task);
    return task;
  };
  applicationIpc.handle('orchestration:overview', async (_event, range = {}) => {
    const modelCatalog = await getModelCatalog();
    return runOverviewAggregation({
      databasePath: profilePaths().database,
      range: range ?? {},
      configuredModels: getConfiguredModels(),
      modelCatalog,
      now: Date.now(),
    });
  });
  applicationIpc.handle('side-chats:list', (_event, parentConversationId) => (
    listSideChats(parentConversationId)
  ));
  applicationIpc.handle('side-chats:create', (_event, { parentConversationId } = {}) => {
    if (forcedCleanupRunning) throw new Error('Side chats cannot be created during forced cleanup.');
    const parent = getConversation(parentConversationId);
    if (!parent || parent.isSideChat || parent.isSubagent) return null;
    const result = forkConversation(parent.id, { sideChat: true });
    return result ? { conversation: result.conversation } : null;
  });
  applicationIpc.handle('side-chats:close', (_event, sideChatId) => {
    const sideChat = getConversation(sideChatId);
    if (!sideChat?.isSideChat) return false;
    chatRunner.stop(sideChat.id);
    chatRunner.removeConversationSemaphores([sideChat.id]);
    deleteConversation(sideChat.id, { hard: true });
    return true;
  });
  applicationIpc.handle('subagents:list', (_event, parentConversationId) => (
    listSubagents(parentConversationId)
  ));
  applicationIpc.handle('rubber-ducks:list', (_event, parentConversationId) => (
    listRubberDucks(parentConversationId)
  ));

  applicationIpc.handle('providers:list', () => listProviders());
  applicationIpc.handle('providers:types', () => providerRegistry.listTypes());
  applicationIpc.handle('providers:normalize', (_event, payload) => (
    providerRegistry.normalizeConfig(payload)
  ));
  applicationIpc.handle('providers:import-from-url', async (_event, value) => {
    let url;
    try {
      url = new URL(String(value ?? '').trim());
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
    } catch {
      throw new Error('Provider import URL must be a valid HTTP or HTTPS URL.');
    }

    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(`Provider import failed with HTTP ${response.status}.`);
    }
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > 1_048_576) {
      throw new Error('Provider import response exceeds the 1 MB limit.');
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('Provider import returned an empty response.');
    const chunks = [];
    let totalLength = 0;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      totalLength += chunk.byteLength;
      if (totalLength > 1_048_576) {
        await reader.cancel();
        throw new Error('Provider import response exceeds the 1 MB limit.');
      }
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
  });
  applicationIpc.handle('providers:save', async (_event, payload) => {
    const provider = providerRegistry.normalizeConfig(payload);
    const providers = listProviders();
    const index = providers.findIndex((item) => item.id === provider.id);
    const saved = setProviders(index < 0
      ? [...providers, provider]
      : providers.map((item) => item.id === provider.id ? provider : item));
    try {
      await providerRegistry.refresh(provider.id);
    } catch (error) {
      setProviders(providers);
      throw error;
    }
    logDefaultModelWarnings('provider-saved');
    return saved;
  });
  applicationIpc.handle('providers:remove', async (_event, providerId) => {
    const providers = listProviders();
    await providerRegistry.remove(providerId);
    const saved = setProviders(providers.filter((provider) => provider.id !== providerId));
    setDefaultModels(removeProviderDefaultModels(getPreferences().defaultModels, providerId));
    logDefaultModelWarnings('provider-removed');
    return saved;
  });
  applicationIpc.handle('providers:state', (_event, providerId) => providerRegistry.getState(providerId));
  applicationIpc.handle('providers:available-models', (_event, providerId) => (
    providerRegistry.listAvailableModels(providerId)
  ));
  applicationIpc.handle('providers:action', (_event, payload = {}) => (
    providerRegistry.invokeAction(payload.providerId, payload.action, payload.input)
  ));
  applicationIpc.handle('providers:usages', () => providerUsageService.list());
  applicationIpc.handle('providers:usage', (_event, usageProviderId) => (
    providerUsageService.read(usageProviderId)
  ));
  applicationIpc.handle('providers:usage-reset', (_event, payload = {}) => (
    providerUsageService.reset(payload.usageProviderId, payload.resetId)
  ));
  applicationIpc.handle('providers:auxiliary-panels', (_event, payload = {}) => {
    const conversation = payload.conversationId
      ? getConversation(payload.conversationId)
      : null;
    return [
      ...providerRegistry.listAuxiliaryPanels({
        conversation,
        workspacePath: conversation?.projectPath ?? null,
      }),
      ...pluginManager.getContributions('auxiliaryPanels').map((panel) => ({
        id: `plugin:${panel.pluginId}:${panel.id}`,
        title: panel.title,
        icon: panel.icon ?? null,
        providerId: `plugin:${panel.pluginId}`,
        providerName: panel.pluginId,
      })),
      ...pluginManager.runtime.listPanels().map((panel) => ({
        id: panel.id,
        title: panel.title,
        icon: panel.icon ?? null,
        providerId: `plugin:${panel.pluginId}`,
        providerName: panel.pluginId,
      })),
    ];
  });
  applicationIpc.handle('providers:auxiliary-panel', (_event, payload = {}) => {
    const conversation = payload.conversationId
      ? getConversation(payload.conversationId)
      : null;
    const pluginPanel = resolvePluginPanel(payload.panelId);
    if (pluginPanel) {
      return pluginPanel.load({
        conversation,
        workspacePath: conversation?.projectPath ?? null,
      });
    }
    return providerRegistry.readAuxiliaryPanel(payload.panelId, {
      conversation,
      workspacePath: conversation?.projectPath ?? null,
    });
  });
  applicationIpc.handle('providers:auxiliary-panel-action', (_event, payload = {}) => {
    const conversation = payload.conversationId
      ? getConversation(payload.conversationId)
      : null;
    const pluginPanel = resolvePluginPanel(payload.panelId);
    if (pluginPanel) {
      if (typeof pluginPanel.invokeAction !== 'function') {
        throw new Error('The plugin panel action is unavailable.');
      }
      return pluginPanel.invokeAction(payload.action, payload.input, {
        conversation,
        workspacePath: conversation?.projectPath ?? null,
      });
    }
    return providerRegistry.invokeAuxiliaryPanelAction(
      payload.panelId,
      payload.action,
      payload.input,
      {
        conversation,
        workspacePath: conversation?.projectPath ?? null,
      },
    );
  });

  applicationIpc.handle('routers:list', () => routerService.list());
  applicationIpc.handle('routers:save', (_event, payload) => routerService.save(payload));
  applicationIpc.handle('routers:remove', (_event, routerId) => routerService.remove(routerId));

  applicationIpc.handle('models:list', () => providerRegistry.listModels());
  applicationIpc.handle('models:metadata', (_event, name) => lookupAivaxModel(String(name ?? '').trim()));
  applicationIpc.handle('models:favorites', () => listFavorites());
  applicationIpc.handle('models:favorite', (_event, { modelId, favorited }) => setFavorite(modelId, favorited));

  applicationIpc.handle('action-pages:list', () => pluginManager.runtime.listActionPages().map((page) => ({
    ...page,
    pluginName: pluginManager.list().find((plugin) => plugin.id === page.pluginId)?.name ?? page.pluginId,
  })));
  applicationIpc.handle('action-pages:load', (_event, { pageId } = {}) => {
    const page = pluginManager.runtime.getActionPage(pageId);
    if (!page) throw new Error('The action page is unavailable.');
    return page.handlers.load({});
  });
  applicationIpc.handle('action-pages:action', (_event, { pageId, action, input } = {}) => {
    const page = pluginManager.runtime.getActionPage(pageId);
    if (typeof page?.handlers.invokeAction !== 'function') throw new Error('The action page action is unavailable.');
    return page.handlers.invokeAction(String(action ?? ''), input ?? null, {});
  });

  applicationIpc.handle('plugins:list', () => {
    const status = pluginManager.getStatus();
    return {
      ...status,
      failures: status.failures.map(({ sourcePath, pluginId, ...failure }) => ({
        ...failure,
        id: pluginId,
      })),
    };
  });
  applicationIpc.handle('plugins:install-chrome-extension', async () => {
    const extensionPath = join(pluginManager.builtInPluginsDir, 'chrome-integration', 'extension');
    await access(join(extensionPath, 'manifest.json'));
    clipboard.writeText(extensionPath);
    const error = await shell.openPath(extensionPath);
    if (error) throw new Error(error);
    return { extensionPath };
  });
  applicationIpc.handle('plugins:sideload', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      defaultPath: homedir(),
      properties: ['openFile'],
      filters: [{ name: 'Plugin packages', extensions: ['js', 'zip'] }],
    });
    if (canceled) return null;
    return applyPluginChange(await pluginManager.sideload(filePaths[0], {
      confirmDowngrade: async ({ name, installedVersion, incomingVersion }) => {
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          title: 'Install older plugin version?',
          message: `${name} ${incomingVersion} is older than the installed version ${installedVersion}.`,
          detail: 'Installing it replaces the entire plugin folder.',
          buttons: ['Cancel', 'Install older version'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        return response === 1;
      },
    }));
  });
  applicationIpc.handle('plugins:set-enabled', async (_event, { id, enabled }) => (
    applyPluginChange(await pluginManager.setEnabled(id, enabled))
  ));
  applicationIpc.handle('plugins:settings', (_event, { id }) => pluginManager.getSettings(id));
  applicationIpc.handle('plugins:set-setting', (_event, {
    id,
    sectionIndex,
    optionIndex,
    value,
  }) => pluginManager.setSetting(id, sectionIndex, optionIndex, value));
  applicationIpc.handle('plugins:remove', async (_event, { id }) => {
    const plugin = pluginManager.list().find((entry) => entry.id === id);
    if (!plugin) throw new Error(`Plugin "${String(id ?? '')}" is not managed by Avi.`);
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Remove plugin?',
      message: `Remove ${plugin.name || plugin.id}?`,
      detail: `This permanently deletes the entire ${plugin.id} plugin folder.`,
      buttons: ['Cancel', 'Remove'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return response === 1 ? applyPluginChange(await pluginManager.remove(id)) : null;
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
  applicationIpc.handle('plugins:reload-window', () => {
    reloadSnapshot = chatRunner.reloadSnapshot();
    pluginManager.reloadRequired = false;
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
    }, 0);
    return true;
  });
  applicationIpc.handle('plugins:restore-reload', () => reloadSnapshot);
  applicationIpc.handle('plugins:complete-reload', () => {
    const snapshot = reloadSnapshot;
    if (!snapshot) return null;
    const current = chatRunner.reloadSnapshot();
    const snapshotIds = new Set(snapshot.conversationIds);
    reloadSnapshot = null;
    return {
      conversationIds: current.conversationIds.filter((id) => snapshotIds.has(id)),
      runsStartedAt: Object.fromEntries(Object.entries(current.runsStartedAt ?? {})
        .filter(([id]) => snapshotIds.has(id))),
      approvals: current.approvals.filter((request) => snapshotIds.has(request.conversationId)),
      questions: current.questions.filter((request) => snapshotIds.has(request.conversationId)),
      semaphoreWaits: current.semaphoreWaits,
      capacityWaits: current.capacityWaits,
    };
  });
  applicationIpc.handle('plugins:create', async () => {
    openMainView({
      view: 'new-conversation',
      project: await inspectProjectFolder(homedir()),
      draftText: '/create-plugin Create a plugin that does...',
    });
    return true;
  });

  applicationIpc.handle('mcp:state', () => mcpManager.snapshot());
  applicationIpc.handle('mcp:folders', async () => {
    const startedAt = Date.now();
    traceVerbose('mcp.page-opened', { operation: 'mcp:folders' });
    try {
      const folderPaths = listConversations().map((conversation) => conversation.projectPath);
      const folders = await mcpManager.listFolders(folderPaths);
      const result = await Promise.all(folders.map(async (folder) => {
        const project = await inspectProjectFolder(folder.path);
        const global = resolve(folder.path) === resolve(homedir());
        return {
          ...folder,
          name: global ? 'Global' : project.name,
          displayPath: global ? '~/.agents' : project.displayPath,
        };
      }));
      traceVerbose('mcp.page-loaded', {
        operation: 'mcp:folders',
        duration_ms: Date.now() - startedAt,
        folder_count: result.length,
        server_count: result.reduce((total, folder) => total + folder.serverCount, 0),
      });
      return result;
    } catch (error) {
      traceError('mcp.page-error', {
        operation: 'mcp:folders',
        duration_ms: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });
  applicationIpc.handle('mcp:folder', (_event, folderPath) => mcpManager.listFolder(folderPath));
  applicationIpc.handle('mcp:workspace', (_event, folderPath) => mcpManager.listWorkspace(folderPath));
  applicationIpc.handle('mentions:list', async (_event, payload = {}) => {
    const folderPath = resolve(payload.folderPath || homedir());
    const [paths, servers] = await Promise.all([
      searchWorkspaceMentions(folderPath, payload.query),
      mcpManager.listWorkspace(folderPath),
    ]);
    return {
      paths,
      servers: servers.filter((server) => server.enabled && server.status !== 'shadowed'),
    };
  });
  const resolveBotMcpTarget = (botId) => {
    const bot = botManager.describeBots().find((item) => item.id === botId);
    if (!bot) throw new Error('Bot not found.');
    return {
      folderPath: bot.resolvedWorkingFolder,
      options: mcpManager.botScopeOptions(bot.resolvedWorkingFolder, bot.id),
    };
  };
  applicationIpc.handle('mcp:bot', (_event, payload = {}) => {
    const target = resolveBotMcpTarget(payload.botId);
    return mcpManager.listFolder(target.folderPath, target.options);
  });
  applicationIpc.handle('mcp:save', (_event, payload = {}) => {
    const target = payload.botId
      ? resolveBotMcpTarget(payload.botId)
      : { folderPath: payload.folderPath, options: {} };
    return mcpManager.saveServer(
      target.folderPath,
      payload.previousName,
      payload.server,
      target.options,
    );
  });
  applicationIpc.handle('mcp:remove', (_event, payload = {}) => {
    const target = payload.botId
      ? resolveBotMcpTarget(payload.botId)
      : { folderPath: payload.folderPath, options: {} };
    return mcpManager.removeServer(target.folderPath, payload.name, target.options);
  });
  applicationIpc.handle('mcp:enabled', (_event, payload = {}) => (
    mcpManager.setServerEnabled(payload.serverKey, payload.enabled)
  ));
  applicationIpc.handle('mcp:restart', (_event, serverKey) => mcpManager.restartServer(serverKey));
  applicationIpc.handle('mcp:inspect', (_event, serverKey) => mcpManager.inspectServer(serverKey));
  applicationIpc.handle('mcp:authenticate', (_event, serverKey) => mcpManager.authenticate(serverKey));

  applicationIpc.handle('chat:state', () => chatRunner.reloadSnapshot());
  applicationIpc.handle('chat:send', async (_event, payload) => {
    const result = await chatRunner.send({
      ...payload,
      userInitiated: true,
    });
    return {
      ...result,
      conversation: await refreshConversationProject(result.conversation),
    };
  });
  applicationIpc.handle('chat:replace-user-message', async (_event, payload) => {
    const result = await chatRunner.replaceUserMessage(payload);
    return {
      ...result,
      conversation: await refreshConversationProject(result.conversation),
    };
  });
  applicationIpc.handle('chat:react', (_event, payload) => chatRunner.react(payload));
  applicationIpc.handle('chat:retry', (_event, payload) => chatRunner.retry(payload));
  applicationIpc.handle('chat:expand-prompt', (_event, payload) => chatRunner.expandPrompt(payload));
  applicationIpc.handle('chat:translate-prompt', (_event, payload) => chatRunner.translatePrompt(payload));
  applicationIpc.handle('chat:resolve-approval', async (_event, payload) => {
    const result = await chatRunner.resolveApproval(payload);
    refreshTrayMenu();
    return result;
  });
  applicationIpc.handle('chat:question-activity', (_event, payload) => chatRunner.questionActivity(payload));
  applicationIpc.handle('chat:answer-question', (_event, payload) => {
    const result = chatRunner.answerQuestion(payload);
    refreshTrayMenu();
    return result;
  });
  applicationIpc.handle('chat:context-usage', (_event, payload) => chatRunner.contextUsage({
    conversationId: payload?.conversationId,
    model: payload?.model,
    contextLimit: payload?.contextLimit,
  }));
  applicationIpc.handle('chat:statistics', async (_event, payload) => {
    const conversation = getConversation(payload?.conversationId);
    if (!conversation) throw new Error('Conversation not found.');
    const costOnly = payload?.costOnly === true;
    const modelCatalog = await getModelCatalog();
    return runOverviewAggregation({
      kind: 'thread-statistics',
      databasePath: profilePaths().database,
      conversationId: conversation.id,
      costOnly,
      configuredModels: getConfiguredModels(),
      modelCatalog,
    });
  });
  applicationIpc.handle('chat:compress-quick', (_event, payload) => chatRunner.compressQuick({
    conversationId: payload?.conversationId,
  }));
  applicationIpc.handle('chat:compress', (_event, payload) => chatRunner.compress({
    conversationId: payload?.conversationId,
    model: payload?.model,
  }));
  applicationIpc.handle('chat:cancel-queued', (_event, payload) => chatRunner.cancelQueuedMessage(payload));
  applicationIpc.handle('chat:snooze-delayed', (_event, payload) => chatRunner.snoozeDelayed(payload));
  applicationIpc.handle('chat:send-queued-immediately', (_event, payload) => chatRunner.sendQueuedImmediately(payload));
  applicationIpc.handle('chat:reorder-queued', (_event, payload) => chatRunner.reorderQueuedMessages(payload));
  applicationIpc.handle('chat:run-semaphore-now', (_event, conversationId) => (
    chatRunner.runSemaphoreNow(conversationId)
  ));
  applicationIpc.handle('chat:cancel-semaphore', (_event, conversationId) => (
    chatRunner.cancelSemaphore(conversationId)
  ));
  applicationIpc.handle('chat:stop', (_event, conversationId) => {
    chatRunner.stop(conversationId, { includeSubagents: true, stoppedByUser: true });
    return true;
  });
  const resolveGitReviewProject = ({ conversationId, projectPath } = {}) => {
    const path = conversationId ? getConversation(conversationId)?.projectPath : projectPath;
    if (!path) throw new Error(conversationId ? 'Conversation not found.' : 'Choose a project folder before opening Git Review.');
    return path;
  };
  applicationIpc.handle('git-review:state', (_event, conversationId) => {
    const conversation = getConversation(conversationId);
    if (!conversation) throw new Error('Start a conversation before opening Git Review.');
    return reviewGitWorkspace(conversation.projectPath);
  });
  applicationIpc.handle('git-review:repositories', (_event, payload = {}) => {
    const projectPath = resolveGitReviewProject(payload);
    return listGitRepositories(projectPath, { refresh: payload.refresh === true });
  });
  applicationIpc.handle('git-review:index', (_event, payload = {}) => {
    const projectPath = resolveGitReviewProject(payload);
    return readGitRepositoryIndex(projectPath, payload.repositoryPath, { refresh: payload.refresh === true });
  });
  applicationIpc.handle('git-review:file', (_event, payload = {}) => {
    const projectPath = resolveGitReviewProject(payload);
    return readGitReviewFile(projectPath, payload.repositoryPath, payload.filePath, { staged: payload.staged === true, unstaged: payload.unstaged === true });
  });
  applicationIpc.handle('git-review:mutate', (_event, payload = {}) => {
    const projectPath = resolveGitReviewProject(payload);
    return mutateGitRepository(projectPath, payload.repositoryPath, payload);
  });
  applicationIpc.handle('git-review:plan', async (_event, payload = {}) => {
    const projectPath = resolveGitReviewProject(payload);
    if (payload.messageOnly === true) {
      const index = await readGitRepositoryIndex(projectPath, payload.repositoryPath, { refresh: true });
      const stagedFiles = index.files.filter((file) => file.staged);
      if (!stagedFiles.length) throw new Error('Stage changes before generating a commit message.');
      if (stagedFiles.length > 100) throw new Error('Too many staged files to generate a commit message. Use Generate commits instead.');
      const files = await Promise.all(stagedFiles.map(async (file) => {
        const preview = await readGitReviewFile(projectPath, payload.repositoryPath, file.path, { staged: true });
        if (preview.message) throw new Error(`Cannot generate a message from an incomplete preview: ${file.path}`);
        return { ...file, agentDiff: preview.diff || 'Binary or metadata-only change' };
      }));
      if (files.reduce((total, file) => total + file.agentDiff.length, 0) > 128_000) {
        throw new Error('Staged changes are too large to generate a commit message.');
      }
      return chatRunner.createCommitPlan({ model: payload.model, repository: { ...index, files }, messageOnly: true, conversationId: payload.conversationId });
    }
    const review = await reviewGitWorkspace(projectPath, payload.repositoryPath);
    const repository = review.repositories.find((item) => item.path === payload.repositoryPath);
    if (!repository) throw new Error('Repository not found. Refresh Git Review.');
    if (!repository.commitPlanAvailable) {
      throw new Error('This repository is too large to create a safe commit plan.');
    }
    return chatRunner.createCommitPlan({ model: payload.model, repository, conversationId: payload.conversationId });
  });
  applicationIpc.handle('git-review:commit', (_event, payload = {}) => {
    const projectPath = resolveGitReviewProject(payload);
    return commitGitPlan(
      projectPath,
      payload.repositoryPath,
      payload.commits,
    );
  });
  applicationIpc.handle('git-review:push', (_event, payload = {}) => {
    const projectPath = resolveGitReviewProject(payload);
    return pushGitRepository(projectPath, payload.repositoryPath);
  });
  applicationIpc.handle('goals:start', async (_event, payload = {}) => {
    const result = await chatRunner.startGoal({
      ...payload,
      sendInitialPrompt: true,
      userInitiated: true,
    });
    return {
      ...result,
      conversation: await refreshConversationProject(result.conversation),
    };
  });
  applicationIpc.handle('goals:change', async (_event, payload = {}) => {
    const result = await chatRunner.changeGoal(payload);
    return {
      result,
      conversation: await refreshConversationProject(getConversation(payload.conversationId)),
    };
  });
  applicationIpc.handle('goals:resume', async () => {
    await botInitialization.promise;
    await chatRunner.resumeGoals();
    return true;
  });

  applicationIpc.handle('files:select', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      defaultPath: homedir(),
      properties: ['openFile', 'multiSelections'],
    });
    return canceled ? [] : filePaths.map(filePathToAttachment);
  });
  applicationIpc.handle('files:materialize-video', (_event, attachment) => (
    materializeVideoAttachment(attachment)
  ));
  applicationIpc.handle('attachments:preview', async (event, attachment = {}) => {
    if (
      !(['image_url', 'video_url'].includes(attachment.kind) || attachment.mime === 'application/pdf')
      || typeof attachment.path !== 'string'
    ) {
      throw new Error('A local image, video, or PDF attachment is required.');
    }
    let target = attachment.path;
    if (attachment.workspacePath !== undefined) {
      const root = attachment.workspacePath;
      target = /^file:\/\//i.test(target) ? fileURLToPath(target) : resolve(root, target);
      if (!await workspaceManager.relativeFilePath(root, target)) {
        throw new Error('Image is outside the current workspace.');
      }
    }
    const path = await realpath(target);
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
  applicationIpc.handle('attachments:open', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !isAbsolute(filePath)) {
      throw new TypeError('Attachment path must be absolute.');
    }
    const error = await shell.openPath(await realpath(filePath));
    if (error) throw new Error(`Could not open attachment: ${error}`);
    return true;
  });
  applicationIpc.handle('attachments:copy-file', async (_event, attachment = {}) => {
    const materialized = await materializeAttachment(attachment, { preserveName: true });
    if (!materialized) throw new Error(`Could not create a local copy of "${attachment.name ?? 'attachment'}".`);

    switch (process.platform) {
      case 'win32':
        await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:AVI_CLIPBOARD_FILE'],
          { env: { ...process.env, AVI_CLIPBOARD_FILE: materialized.path }, windowsHide: true },
        );
        break;
      case 'darwin':
        await execFileAsync('osascript', [
          '-e', 'on run argv',
          '-e', 'set the clipboard to POSIX file (item 1 of argv)',
          '-e', 'end run',
          materialized.path,
        ]);
        break;
      default:
        clipboard.writeBuffer('text/uri-list', Buffer.from(`${pathToFileURL(materialized.path).href}\r\n`));
    }
    return true;
  });
  applicationIpc.handle('attachments:release-preview', (event, token) => {
    const preview = attachmentPreviews.get(token);
    if (preview?.ownerId === event.sender.id) deleteAttachmentPreview(token);
    return true;
  });
  applicationIpc.handle('attachments:read', async (_event, payload = {}) => {
    if (Object.hasOwn(payload, 'path')) throw new TypeError('Attachment paths are not accepted.');
    if (typeof payload.messageId !== 'string' || typeof payload.attachmentId !== 'string') {
      throw new TypeError('messageId and attachmentId are required.');
    }
    const message = (await loadConversationMessages(payload.conversationId))
      .find((item) => item.id === payload.messageId);
    const attachment = message?.attachments.find((item) => item.id === payload.attachmentId);
    if (!attachment) throw new Error('Attachment not found in the WebSocket conversation.');
    const offset = payload.offset === undefined ? 0 : payload.offset;
    const limit = payload.limit === undefined ? 256 * 1024 : payload.limit;
    if (!Number.isInteger(offset) || offset < 0) throw new TypeError('offset must be a non-negative integer.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 512 * 1024) {
      throw new TypeError('limit must be an integer between 1 and 524288.');
    }

    let bytes;
    let size;
    if (typeof attachment.path === 'string') {
      const handle = await open(attachment.path, 'r');
      try {
        size = (await handle.stat()).size;
        bytes = Buffer.alloc(Math.min(limit, Math.max(0, size - offset)));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
        bytes = bytes.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    } else {
      const embedded = typeof attachment.dataUrl === 'string'
        ? Buffer.from(attachment.dataUrl.split(',').at(-1) ?? '', 'base64')
        : typeof attachment.base64 === 'string'
          ? Buffer.from(attachment.base64, 'base64')
          : typeof attachment.text === 'string'
            ? Buffer.from(attachment.text)
            : null;
      if (!embedded) throw new Error('Attachment has no readable content.');
      size = embedded.length;
      bytes = embedded.subarray(offset, offset + limit);
    }
    return {
      messageId: message.id,
      attachmentId: attachment.id,
      name: attachment.name,
      mime: attachment.mime,
      size,
      offset,
      data: bytes.toString('base64'),
      cursor: offset + bytes.length < size ? offset + bytes.length : null,
      hasMore: offset + bytes.length < size,
    };
  });
  applicationIpc.handle('files:workspace', (_event, folderPath) => (
    inspectWorkspaceFiles(folderPath)
  ));
  applicationIpc.handle('files:relative-path', (_event, payload = {}) => (
    workspaceManager.relativeFilePath(payload.folderPath, payload.filePath)
  ));
  applicationIpc.handle('files:directory', (_event, payload = {}) => (
    listWorkspaceDirectory(payload.folderPath, payload.directoryPath)
  ));
  applicationIpc.handle('files:read', (_event, payload = {}) => (
    readWorkspaceFile(payload.folderPath, payload.filePath, {
      allowExternalReference: payload.allowExternalReference === true,
    })
  ));
  applicationIpc.handle('files:diff', (_event, payload = {}) => (
    readWorkspaceFileDiff(payload.folderPath, payload.filePath)
  ));
  applicationIpc.handle('files:search', (_event, payload = {}) => (
    searchWorkspaceFiles(payload.folderPath, payload.query)
  ));
  applicationIpc.handle('files:open', async (_event, payload = {}) => {
    const filePath = resolveWorkspacePath(
      payload.folderPath,
      payload.filePath,
      {
        allowExternalSymlinks: true,
        allowOutsideRoot: payload.allowExternalReference === true,
      },
    );
    const error = await shell.openPath(filePath);
    if (error) throw new Error(`Could not open "${payload.filePath}": ${error}`);
    return true;
  });
  applicationIpc.handle('files:reveal', async (_event, payload = {}) => {
    const filePath = resolveWorkspacePath(
      payload.folderPath,
      payload.filePath,
      {
        allowExternalSymlinks: true,
        allowOutsideRoot: payload.allowExternalReference === true,
      },
    );
    shell.showItemInFolder(await realpath(filePath));
    return true;
  });
  applicationIpc.handle('files:copy-path', (_event, payload = {}) => {
    clipboard.writeText(resolveWorkspacePath(
      payload.folderPath,
      payload.filePath,
      {
        allowExternalSymlinks: true,
        allowOutsideRoot: payload.allowExternalReference === true,
      },
    ));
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
    if (profile.id === activeProfile.id) await flushSecureStorage();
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
  applicationIpc.handle('workspaces:get', async (_event, payload = {}) => workspaceManager.inspect(payload.path));
  applicationIpc.handle('workspaces:save', async (_event, payload = {}) => {
    const workspace = await workspaceManager.save(payload);
    clearWorkspaceMentionCache();
    return { ...await inspectProjectFolder(workspace.path), folders: workspace.folders };
  });
  applicationIpc.handle('conversations:set-project', async (_event, payload = {}) => {
    const conversation = getConversation(payload.conversationId);
    if (!conversation?.isQuickChat) {
      throw new Error('Only a Quick chat can change its directory.');
    }
    const info = await lstat(resolve(String(payload.projectPath ?? ''))).catch(() => null);
    if (!info?.isDirectory()) throw new Error('Quick chat directory does not exist.');
    return refreshConversationProject(updateConversationProject(
      conversation.id,
      payload.projectPath,
    ));
  });
  applicationIpc.handle('projects:inspect', async (_event, path) => {
    if (typeof path !== 'string' || !isAbsolute(path) || !(await lstat(path).catch(() => null))?.isDirectory()) {
      throw new Error('Enter an existing absolute folder path on the computer running Avi.');
    }
    return inspectProjectFolder(path);
  });
  applicationIpc.handle('projects:select', async (event, payload = {}) => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
      defaultPath: payload.defaultPath || homedir(),
      properties: ['openDirectory'],
    });
    return canceled ? null : inspectProjectFolder(filePaths[0]);
  });
  applicationIpc.handle('context:folders', async () => {
    const startedAt = Date.now();
    traceVerbose('context.page-opened', { operation: 'context:folders' });
    const globalPath = join(homedir(), '.agents');
    const folders = new Map([
      ...pluginContextRoots().map((plugin) => [plugin.path.toLowerCase(), {
        path: plugin.path,
        name: plugin.name,
        displayPath: `Plugin: ${plugin.id}`,
      }]),
      [globalPath.toLowerCase(), {
        path: globalPath,
        name: 'Global',
        displayPath: '~/.agents',
      }],
    ]);
    for (const conversation of listConversations()) {
      const projectPath = resolve(conversation.projectPath);
      if (projectPath === resolve(homedir())) continue;
      const key = projectPath.toLowerCase();
      if (folders.has(key)) continue;
      const relativePath = relative(homedir(), projectPath);
      folders.set(key, {
        path: projectPath,
        name: basename(projectPath),
        displayPath: !relativePath.startsWith('..') && !isAbsolute(relativePath)
          ? `~/${relativePath.replaceAll('\\', '/')}`
          : projectPath,
      });
    }

    try {
      const result = [...folders.values()];
      traceVerbose('context.page-loaded', {
        operation: 'context:folders',
        duration_ms: Date.now() - startedAt,
        folder_count: result.length,
        discovery_deferred: true,
      });
      return result;
    } catch (error) {
      traceError('context.page-error', {
        operation: 'context:folders',
        duration_ms: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });
  applicationIpc.handle('context:folder', async (_event, folderPath) => {
    const startedAt = Date.now();
    const installationPath = resolveInstallationContextPath();
    const pluginRoot = pluginContextRoots().find((item) => resolve(item.path) === resolve(folderPath));
    const scope = pluginRoot
      ? 'plugin'
      : resolve(folderPath) === resolve(installationPath) ? 'installation' : 'folder';
    traceVerbose('context.folder-opened', { operation: 'context:folder', scope });
    try {
      const result = await listContextItems(folderPath, {
        includeRootCatalog: scope === 'installation' || scope === 'plugin',
        scope,
      });
      traceVerbose('context.folder-loaded', {
        operation: 'context:folder',
        scope,
        duration_ms: Date.now() - startedAt,
        item_count: result.itemCount,
      });
      return { ...result, readOnly: scope !== 'folder' };
    } catch (error) {
      traceError('context.folder-error', {
        operation: 'context:folder',
        scope,
        duration_ms: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });
  applicationIpc.handle('context:reset', (_event, folderPath) => {
    clearContextCaches();
    return mcpManager.restartAll(folderPath);
  });
  applicationIpc.handle('context:commands', async (_event, folderPath) => {
    const workspacePath = folderPath ? resolve(folderPath) : null;
    const roots = [
      workspacePath && workspacePath !== resolve(homedir())
        ? { path: workspacePath, scope: 'workspace' }
        : null,
      ...serverContextRoots(),
    ]
      .filter((root, index, items) => (
        root
        && items.findIndex((item) => item?.path.toLowerCase() === root.path.toLowerCase()) === index
      ));
    const contexts = await Promise.all(roots.map((root) => listContextItems(root.path, {
      includeRootCatalog: root.includeRootCatalog === true,
      scope: root.scope,
    })));
    const commands = new Map();

    for (const command of contexts.flatMap((context) => context.commands)) {
      if (!commands.has(command.id)) commands.set(command.id, command);
    }

    return [...commands.values()];
  });
  applicationIpc.handle('context:create', async (_event, payload = {}) => {
    const folderPath = resolve(String(payload.folderPath ?? ''));
    if (isReadOnlyContextPath(folderPath)) throw new Error('Installation and plugin context is read-only.');
    const result = await createContextItem(folderPath, { kind: payload.kind, name: payload.name });
    traceVerbose('context.item-created', { operation: 'context:create', kind: payload.kind });
    return result;
  });
  applicationIpc.handle('context:read', async (_event, targetPath) => {
    const target = resolve(String(targetPath ?? ''));
    if (extname(target).toLowerCase() !== '.md') throw new Error('Only Markdown context files can be read.');
    return { path: target, content: await readFile(target, 'utf8') };
  });
  applicationIpc.handle('context:write', async (_event, payload = {}) => {
    if (isReadOnlyContextPath(resolve(String(payload.path ?? '')))) {
      throw new Error('Installation and plugin context is read-only.');
    }
    const result = await writeContextItem(payload.path, payload.content);
    traceVerbose('context.item-saved', { operation: 'context:write' });
    return result;
  });
  applicationIpc.handle('context:refine', async (_event, payload = {}) => {
    if (!getAivaxAccessToken()) {
      throw new Error('Refine requires AIVAX. Connect an AIVAX account in Settings → AIVAX first.');
    }
    const view = payload.view === 'macro' ? 'macro' : 'micro';
    const items = Array.isArray(payload.items) ? payload.items : [];
    const context = await Promise.all(items.map(async (item) => {
      const target = resolve(String(item?.path ?? ''));
      if (extname(target).toLowerCase() !== '.md') throw new Error('Only Markdown context files can be refined.');
      return {
        path: target,
        title: String(item.title || basename(target)),
        type: { instruction: 'instruction', skill: 'skill', workflow: 'prompt', agent: 'prompt' }[item.kind] ?? 'instruction',
        description: item.description ? String(item.description) : undefined,
        content: await readFile(target, 'utf8'),
      };
    }));
    const reviewed = context.filter((item) => item.content.trim());
    if (reviewed.length === 0) throw new Error('There is no context content to refine.');

    const startedAt = Date.now();
    const result = await requestAivax('/api/v1/generations/instruction-refinement', {
      baseUrl: AIVAX_LONG_INFERENCE_BASE_URL,
      body: {
        view,
        context: reviewed.map(({ path: _path, ...item }) => item),
      },
      responseType: 'object',
    });
    traceVerbose('context.refined', {
      operation: 'context:refine',
      view,
      item_count: reviewed.length,
      duration_ms: Date.now() - startedAt,
    });
    return {
      ...result,
      items: reviewed.map(({ path, title }) => ({ path, title })),
    };
  });
  applicationIpc.handle('context:set-visibility', async (_event, payload = {}) => {
    if (isReadOnlyContextPath(resolve(String(payload.path ?? '')))) {
      throw new Error('Installation and plugin context is read-only.');
    }
    const result = await moveContextItem(payload.path, payload.visibility);
    traceVerbose('context.item-moved', { operation: 'context:set-visibility', visibility: payload.visibility });
    return result;
  });
  applicationIpc.handle('context:delete', async (_event, targetPath) => {
    const target = resolve(String(targetPath ?? ''));
    if (isReadOnlyContextPath(target)) throw new Error('Installation and plugin context is read-only.');
    if (extname(target).toLowerCase() !== '.md' || !(await lstat(target)).isFile()) {
      throw new Error('Only Markdown context files can be deleted.');
    }

    const skillDirectory = dirname(target);
    const isSkillFolder = /^skill\.md$/i.test(basename(target))
      && basename(skillDirectory).toLowerCase() !== 'skills'
      && dirname(skillDirectory).split(/[\\/]/).some((part) => part.toLowerCase() === 'skills');
    await shell.trashItem(isSkillFolder ? skillDirectory : target);
    clearContextCaches();
    traceVerbose('context.item-deleted', { operation: 'context:delete', skill_folder: isSkillFolder });
    return true;
  });
  applicationIpc.handle('context:refresh', () => {
    clearContextCaches();
    return true;
  });
  applicationIpc.handle('context:open', async (_event, targetPath) => {
    const error = await shell.openPath(resolve(targetPath));
    if (error) throw new Error(`Could not open "${targetPath}": ${error}`);
    return true;
  });
  applicationIpc.handle('shell:open-terminal', (_event, targetPath) => {
    openTerminalAt(resolve(targetPath));
    return true;
  });

}

function openTerminalAt(folderPath) {
  const terminalShell = resolveTerminalShell(
    process.env,
    process.platform,
    getPreferences().tuning?.terminalShell,
  );
  const shellName = terminalShell.executable
    .replaceAll('\\', '/')
    .split('/')
    .at(-1)
    .toLowerCase()
    .replace(/\.exe$/, '');

  if (process.platform === 'darwin') {
    spawn('open', ['-a', 'Terminal', folderPath], { shell: false });
    return;
  }
  if (process.platform === 'linux') {
    const linuxTerminals = [
      ['gnome-terminal', [`--working-directory=${folderPath}`]],
      ['konsole', ['--workdir', folderPath]],
      ['xfce4-terminal', [`--working-directory=${folderPath}`]],
      ['mate-terminal', [`--working-directory=${folderPath}`]],
      ['kitty', ['--directory', folderPath]],
      ['alacritty', ['--working-directory', folderPath]],
      ['x-terminal-emulator', []],
      ['xterm', []],
    ];
    for (const [command, args] of linuxTerminals) {
      if (spawnSync('which', [command], { stdio: 'ignore' }).status !== 0) continue;
      const child = spawn(command, args, { shell: false, detached: true });
      child.once('error', () => { });
      child.unref();
      return;
    }
  }

  const args = shellName.includes('powershell') || shellName === 'pwsh'
    ? ['-NoLogo', '-NoProfile', '-NoExit']
    : shellName === 'cmd'
      ? ['/d', '/K']
      : ['-i'];
  const launcher = process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : terminalShell.executable;
  const launchArgs = process.platform === 'win32'
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(
      `Start-Process -FilePath '${terminalShell.executable.replaceAll("'", "''")}' -WorkingDirectory '${folderPath.replaceAll("'", "''")}' -ArgumentList '${args.join(' ')}'`,
      'utf16le',
    ).toString('base64')]
    : args;
  const child = spawn(launcher, launchArgs, {
    cwd: folderPath,
    detached: process.platform === 'win32' || process.platform === 'linux',
    env: process.env,
    shell: false,
    stdio: 'ignore',
    windowsHide: process.platform === 'win32',
  });
  if (process.platform === 'win32' || process.platform === 'linux') child.unref();
  child.once('error', (error) => {
    traceError('shell.open-terminal-error', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

function describeProjectFolder(folderPath) {
  const path = resolve(folderPath || homedir());
  const relativePath = relative(homedir(), path);
  return {
    path,
    name: relativePath === '' ? '~/' : basename(path),
    displayPath: relativePath === ''
      ? '~/'
      : !relativePath.startsWith('..') && !isAbsolute(relativePath)
        ? `~/${relativePath.replaceAll('\\', '/')}`
        : path,
  };
}

async function readGitBranch(folderPath) {
  for (let directory = folderPath; ; directory = dirname(directory)) {
    const gitPath = join(directory, '.git');
    let head = await readFile(join(gitPath, 'HEAD'), 'utf8').catch(() => null);
    if (head === null) {
      const pointer = await readFile(gitPath, 'utf8').catch(() => null);
      const gitDir = pointer?.match(/^gitdir:\s*(.+)$/m)?.[1].trim();
      if (gitDir) head = await readFile(join(resolve(directory, gitDir), 'HEAD'), 'utf8').catch(() => null);
    }
    if (head !== null) {
      const branch = head.match(/^ref:\s*refs\/heads\/(.+)$/m)?.[1].trim() ?? null;
      // Reftable repositories keep a placeholder HEAD, so only Git itself can name their branch.
      return branch === '.invalid'
        ? execFileAsync('git', ['-C', folderPath, 'branch', '--show-current'], { encoding: 'utf8', windowsHide: true })
          .then(({ stdout }) => stdout.trim() || null, () => null)
        : branch;
    }
    if (dirname(directory) === directory) return null;
  }
}

async function inspectProjectFolder(folderPath) {
  const project = { ...describeProjectFolder(folderPath), isWorkspace: workspaceManager.isWorkspace(folderPath) };
  const now = Date.now();
  let cached = gitBranchCache.get(project.path);
  if (!cached || cached.expiresAt <= now) {
    cached = {
      expiresAt: now + GIT_BRANCH_CACHE_TTL_MS,
      branch: readGitBranch(project.path).catch(() => null),
    };
    gitBranchCache.set(project.path, cached);
  }
  return { ...project, gitBranch: await cached.branch };
}

async function listConversationsWithProjects() {
  const conversations = listConversations();
  const projects = new Map(await Promise.all(
    [...new Set(conversations.map((conversation) => conversation.projectPath))]
      .map(async (projectPath) => [projectPath, await inspectProjectFolder(projectPath)]),
  ));
  return conversations.map((conversation) => ({
    ...conversation,
    gitBranch: projects.get(conversation.projectPath)?.gitBranch ?? null,
    isWorkspace: projects.get(conversation.projectPath)?.isWorkspace ?? false,
    workStatus: chatRunner?.isConversationBlocked(conversation.id) ? 'blocked' : null,
  }));
}

async function refreshConversationProject(conversation) {
  if (
    !conversation
    || conversation.isSideChat
    || conversation.isSubagent
    || conversation.isRubberDuck
  ) return conversation;
  const project = await inspectProjectFolder(conversation.projectPath);
  return { ...conversation, gitBranch: project.gitBranch, isWorkspace: project.isWorkspace };
}
