const { contextBridge, ipcRenderer, webUtils } = require('electron');

const fatalErrorText = (value) => {
  if (value && typeof value === 'object') {
    if (typeof value.stack === 'string') return value.stack;
    if (typeof value.message === 'string') return value.message;
  }
  return String(value);
};
const reportRendererFatal = (type, operation, error) => {
  try {
    ipcRenderer.send('avi:renderer-fatal', {
      type,
      operation,
      error: fatalErrorText(error),
    });
  } catch {
    // Fatal reporting must not cause another renderer failure.
  }
};

process.on('uncaughtException', (error) => {
  reportRendererFatal('preload-uncaught-exception', 'preload', error);
});
process.on('unhandledRejection', (reason) => {
  reportRendererFatal('preload-unhandled-rejection', 'preload', reason);
});

const invoke = async (channel, payload) => {
  const response = await ipcRenderer.invoke('avi:invoke', { channel, payload });
  if (response?.ok) return response.value;
  const error = new Error(response?.error?.message ?? 'Application request failed.');
  error.name = response?.error?.name ?? 'Error';
  if (response?.error?.code !== undefined) error.code = response.error.code;
  if (response?.error?.status !== undefined) error.status = response.error.status;
  throw error;
};
const subscribe = (channel, callback) => {
  if (typeof callback !== 'function') throw new TypeError('Event callback must be a function.');
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

const createChatApp = ({ invoke, subscribe, reportRendererFatal, pathForFile }) => ({
  diagnostics: {
    reportWindowError: (error) => reportRendererFatal(
      'window-error',
      'window.error',
      error,
    ),
    reportWindowRejection: (error) => reportRendererFatal(
      'window-unhandled-rejection',
      'window.unhandledrejection',
      error,
    ),
    reportReactFatal: (error) => reportRendererFatal(
      'react-uncaught-error',
      'react.render',
      error,
    ),
  },
  app: {
    state: () => invoke('app:state'),
    updateState: () => invoke('app:update-state'),
    checkForUpdates: () => invoke('app:check-for-updates'),
    installUpdate: () => invoke('app:install-update'),
    onUpdate: (callback) => subscribe('app:update', callback),
    openExternal: (url) => invoke('app:open-external', url),
    favicon: (url) => invoke('app:favicon', url),
    onNavigate: (callback) => subscribe('app:navigate', callback),
  },
  sidebar: {
    markSeen: (conversationId) => invoke('sidebar:mark-seen', conversationId),
    onSeen: (callback) => subscribe('sidebar:seen', callback),
  },
  shortcuts: {
    list: () => invoke('shortcuts:list'),
    save: (payload) => invoke('shortcuts:save', payload),
    execute: (id) => invoke('shortcuts:execute', id),
    onChanged: (callback) => subscribe('shortcuts:changed', callback),
    onExecute: (callback) => subscribe('shortcuts:execute', callback),
    onError: (callback) => subscribe('shortcuts:error', callback),
  },
  quickChat: {
    open: (payload) => invoke('quick-chat:open', payload),
    fork: (conversationId) => invoke('quick-chat:fork', conversationId),
    state: (sessionId) => invoke('quick-chat:state', sessionId),
    send: (payload) => invoke('quick-chat:send', payload),
    stop: (sessionId) => invoke('quick-chat:stop', sessionId),
    questionActivity: (payload) => invoke('quick-chat:question-activity', payload),
    answerQuestion: (payload) => invoke('quick-chat:answer-question', payload),
    onEvent: (callback) => subscribe('quick-chat:event', callback),
  },
  quickQuestion: {
    open: (context) => invoke('quick-question:open', context),
    ask: (payload) => invoke('quick-question:ask', payload),
    close: (sessionId) => invoke('quick-question:close', sessionId),
    fork: (sessionId) => invoke('quick-question:fork', sessionId),
    onEvent: (callback) => subscribe('quick-question:event', callback),
  },
  appearance: {
    createTheme: (draft) => invoke('appearance:create-theme', draft),
    selectBackground: () => invoke('appearance:select-background'),
    background: (fileName) => invoke('appearance:background', fileName),
    removeBackground: () => invoke('appearance:remove-background'),
  },
  desktop: {
    save: (settings) => invoke('desktop:save', settings),
  },
  defaultModels: {
    status: () => invoke('default-models:status'),
    save: (settings) => invoke('default-models:save', settings),
  },
  aivax: {
    state: () => invoke('aivax:state'),
    connect: () => invoke('aivax:connect'),
    cancelConnect: () => invoke('aivax:cancel-connect'),
    disconnect: () => invoke('aivax:disconnect'),
    save: (settings) => invoke('aivax:save', settings),
    collections: () => invoke('aivax:collections'),
    createCollection: (name) => invoke('aivax:collections:create', name),
    mediaModels: () => invoke('aivax:media-models'),
    semanticGrepStatus: () => invoke('aivax:semantic-grep:status'),
    semanticGrepRecommendations: () => invoke('aivax:semantic-grep:recommendations'),
  },
  tuning: {
    shells: () => invoke('tuning:shells'),
    save: (settings) => invoke('tuning:save', settings),
  },
  archive: {
    state: (options) => invoke('archive:state', options),
    save: (settings, options) => invoke('archive:save', settings, options),
    restore: (conversationId, options) => invoke('archive:restore', conversationId, options),
    delete: (conversationId, options) => invoke('archive:delete', conversationId, options),
    maintenance: (options) => invoke('archive:maintenance', options),
    temporaryStorage: () => invoke('archive:temporary-storage'),
    clearTemporaryStorage: () => invoke('archive:clear-temporary-storage'),
  },
  semaphores: {
    state: () => invoke('semaphores:state'),
    reset: (name) => invoke('semaphores:reset', name),
  },
  taskScheduler: {
    listTasks: (options) => invoke('task-scheduler:list-tasks', options),
    viewTask: (id) => invoke('task-scheduler:view-task', id),
    scheduleTask: (input) => invoke('task-scheduler:schedule-task', input),
    cancelTask: (id) => invoke('task-scheduler:cancel-task', id),
    deleteTask: (id) => invoke('task-scheduler:delete-task', id),
    listRecurringJobs: () => invoke('task-scheduler:list-recurring-jobs'),
    viewRecurringJob: (id) => invoke('task-scheduler:view-recurring-job', id),
    createRecurringJob: (input) => invoke('task-scheduler:create-recurring-job', input),
    updateRecurringJob: (payload) => invoke('task-scheduler:update-recurring-job', payload),
    deleteRecurringJob: (id) => invoke('task-scheduler:delete-recurring-job', id),
    onEvent: (callback) => subscribe('task-scheduler:event', callback),
  },
  secretVault: {
    list: () => invoke('secret-vault:list'),
    reveal: (name) => invoke('secret-vault:reveal', name),
    save: (entry) => invoke('secret-vault:save', entry),
    remove: (name) => invoke('secret-vault:delete', name),
  },
  conversations: {
    list: () => invoke('conversations:list'),
    create: (payload) => invoke('conversations:create', payload),
    update: (payload) => invoke('conversations:update', payload),
    messages: (payload) => invoke('conversations:messages', payload),
    toolCallDetails: (payload) => invoke('conversations:tool-call-details', payload),
    context: (conversationId) => invoke('conversations:context', conversationId),
    archive: (conversationId) => invoke('conversations:archive', conversationId),
    delete: (conversationId) => invoke('conversations:delete', conversationId),
    fork: (payload) => invoke('conversations:fork', payload),
    setProject: (payload) => invoke('conversations:set-project', payload),
    search: (payload) => invoke('conversations:search', payload),
    setTags: (conversationId, tags) => invoke('conversations:set-tags', { conversationId, tags }),
  },
  tags: {
    save: (tags) => invoke('tags:save', tags),
  },
  folders: {
    list: () => invoke('folders:list'),
    threads: (folderPath) => invoke('folders:threads', folderPath),
    saveColor: (payload) => invoke('folders:save-color', payload),
  },
  composerState: {
    get: (conversationId) => invoke('composer-state:get', conversationId),
    save: (payload) => invoke('composer-state:save', payload),
  },
  composerDraft: {
    get: (projectPath) => invoke('composer-draft:get', projectPath),
    save: (payload) => invoke('composer-draft:save', payload),
  },
  orchestration: {
    overview: (range) => invoke('orchestration:overview', range),
  },
  sideChats: {
    list: (parentConversationId) => invoke('side-chats:list', parentConversationId),
    create: (payload) => invoke('side-chats:create', payload),
    close: (sideChatId) => invoke('side-chats:close', sideChatId),
  },
  subagents: {
    list: (parentConversationId) => invoke('subagents:list', parentConversationId),
  },
  rubberDucks: {
    list: (parentConversationId) => invoke('rubber-ducks:list', parentConversationId),
  },
  bots: {
    settings: () => invoke('bots:settings'),
    saveSettings: (value) => invoke('bots:save-settings', value),
    statistics: (days) => invoke('bots:statistics', { days }),
    list: () => invoke('bots:list'),
    reorder: (botIds) => invoke('bots:reorder', { botIds }),
    snooze: (options) => invoke('bots:snooze', options),
    snoozeOne: (botId, options) => invoke('bots:snooze-one', { botId, options }),
    create: (payload) => invoke('bots:create', payload),
    update: (payload) => invoke('bots:update', payload),
    saveRoutines: (payload) => invoke('bots:save-routines', payload),
    saveInstructions: (payload) => invoke('bots:save-instructions', payload),
    delete: (botId) => invoke('bots:delete', botId),
    removePriorityItem: (payload) => invoke('bots:remove-priority-item', payload),
    reorderPriorityQueue: (payload) => invoke('bots:reorder-priority-queue', payload),
    clearThread: (botId) => invoke('bots:clear-thread', botId),
    fullReset: (botId) => invoke('bots:full-reset', botId),
    activate: (botId) => invoke('bots:activate', botId),
    chooseFolder: () => invoke('bots:choose-folder'),
  },
  providers: {
    list: () => invoke('providers:list'),
    types: () => invoke('providers:types'),
    normalize: (provider) => invoke('providers:normalize', provider),
    importFromUrl: (url) => invoke('providers:import-from-url', url),
    save: (provider) => invoke('providers:save', provider),
    remove: (providerId) => invoke('providers:remove', providerId),
    onChanged: (callback) => subscribe('providers:changed', callback),
    state: (providerId) => invoke('providers:state', providerId),
    availableModels: (providerId) => invoke('providers:available-models', providerId),
    action: (payload) => invoke('providers:action', payload),
    usages: () => invoke('providers:usages'),
    usage: (usageProviderId) => invoke('providers:usage', usageProviderId),
    resetUsage: (payload) => invoke('providers:usage-reset', payload),
    auxiliaryPanels: (payload) => invoke('providers:auxiliary-panels', payload),
    auxiliaryPanel: (payload) => invoke('providers:auxiliary-panel', payload),
    auxiliaryPanelAction: (payload) => invoke('providers:auxiliary-panel-action', payload),
  },
  routers: {
    list: () => invoke('routers:list'),
    save: (router) => invoke('routers:save', router),
    remove: (routerId) => invoke('routers:remove', routerId),
  },
  models: {
    list: () => invoke('models:list'),
    metadata: (name) => invoke('models:metadata', name),
    favorites: () => invoke('models:favorites'),
    favorite: (payload) => invoke('models:favorite', payload),
  },
  actionPages: {
    list: () => invoke('action-pages:list'),
    load: (payload) => invoke('action-pages:load', payload),
    invokeAction: (payload) => invoke('action-pages:action', payload),
    onEvent: (callback) => subscribe('action-pages:event', callback),
  },
  plugins: {
    list: () => invoke('plugins:list'),
    installChromeExtension: () => invoke('plugins:install-chrome-extension'),
    sideload: () => invoke('plugins:sideload'),
    setEnabled: (payload) => invoke('plugins:set-enabled', payload),
    settings: (payload) => invoke('plugins:settings', payload),
    setSetting: (payload) => invoke('plugins:set-setting', payload),
    remove: (payload) => invoke('plugins:remove', payload),
    docs: () => invoke('plugins:docs'),
    restartAvi: () => invoke('plugins:restart-avi'),
    reloadWindow: () => invoke('plugins:reload-window'),
    restoreReload: () => invoke('plugins:restore-reload'),
    completeReload: () => invoke('plugins:complete-reload'),
    create: () => invoke('plugins:create'),
  },
  mcp: {
    state: () => invoke('mcp:state'),
    folders: () => invoke('mcp:folders'),
    folder: (folderPath) => invoke('mcp:folder', folderPath),
    workspace: (folderPath) => invoke('mcp:workspace', folderPath),
    bot: (botId) => invoke('mcp:bot', { botId }),
    save: (payload) => invoke('mcp:save', payload),
    remove: (payload) => invoke('mcp:remove', payload),
    enabled: (payload) => invoke('mcp:enabled', payload),
    restart: (serverKey) => invoke('mcp:restart', serverKey),
    inspect: (serverKey) => invoke('mcp:inspect', serverKey),
    authenticate: (serverKey) => invoke('mcp:authenticate', serverKey),
  },
  remote: {
    state: () => invoke('remote:state'),
    save: (settings) => invoke('remote:save', settings),
    createKey: (payload) => invoke('remote:create-key', payload),
    copyKey: (id) => invoke('remote:copy-key', id),
    rotateKey: (id) => invoke('remote:rotate-key', id),
    removeKey: (id) => invoke('remote:remove-key', id),
    createAviAppPairing: (keyId) => invoke('remote:avi-app-pair', keyId),
    createOpenCodePairing: (options) => invoke('remote:opencode-pair', options),
    pairBrowser: (origin) => invoke('remote:browser-pair', origin),
    revokeBrowsers: () => invoke('remote:browser-revoke'),
  },
  chat: {
    state: () => invoke('chat:state'),
    send: (payload) => invoke('chat:send', payload),
    replaceUserMessage: (payload) => invoke('chat:replace-user-message', payload),
    react: (payload) => invoke('chat:react', payload),
    retry: (payload) => invoke('chat:retry', payload),
    expandPrompt: (payload) => invoke('chat:expand-prompt', payload),
    translatePrompt: (payload) => invoke('chat:translate-prompt', payload),
    resolveApproval: (payload) => invoke('chat:resolve-approval', payload),
    questionActivity: (payload) => invoke('chat:question-activity', payload),
    answerQuestion: (payload) => invoke('chat:answer-question', payload),
    contextUsage: (payload) => invoke('chat:context-usage', payload),
    statistics: (payload) => invoke('chat:statistics', payload),
    compressQuick: (payload) => invoke('chat:compress-quick', payload),
    compress: (payload) => invoke('chat:compress', payload),
    cancelQueued: (payload) => invoke('chat:cancel-queued', payload),
    snoozeDelayed: (payload) => invoke('chat:snooze-delayed', payload),
    sendQueuedImmediately: (payload) => invoke('chat:send-queued-immediately', payload),
    reorderQueued: (payload) => invoke('chat:reorder-queued', payload),
    runSemaphoreNow: (conversationId) => invoke('chat:run-semaphore-now', conversationId),
    cancelSemaphore: (conversationId) => invoke('chat:cancel-semaphore', conversationId),
    stop: (conversationId) => invoke('chat:stop', conversationId),
  },
  tasks: {
    list: (conversationId) => invoke('tasks:list', conversationId),
  },
  goals: {
    start: (payload) => invoke('goals:start', payload),
    change: (payload) => invoke('goals:change', payload),
    resume: () => invoke('goals:resume'),
  },
  files: {
    select: () => invoke('files:select'),
    pathForFile,
    materializeVideo: (attachment) => invoke('files:materialize-video', attachment),
    workspace: (folderPath) => invoke('files:workspace', folderPath),
    relativePath: (payload) => invoke('files:relative-path', payload),
    directory: (payload) => invoke('files:directory', payload),
    read: (payload) => invoke('files:read', payload),
    diff: (payload) => invoke('files:diff', payload),
    search: (payload) => invoke('files:search', payload),
    open: (payload) => invoke('files:open', payload),
    reveal: (payload) => invoke('files:reveal', payload),
    copyPath: (payload) => invoke('files:copy-path', payload),
  },
  gitReview: {
    repositories: (payload) => invoke('git-review:repositories', payload),
    index: (payload) => invoke('git-review:index', payload),
    file: (payload) => invoke('git-review:file', payload),
    mutate: (payload) => invoke('git-review:mutate', payload),
    state: (conversationId) => invoke('git-review:state', conversationId),
    plan: (payload) => invoke('git-review:plan', payload),
    commit: (payload) => invoke('git-review:commit', payload),
    push: (payload) => invoke('git-review:push', payload),
  },
  attachments: {
    imageAction: (payload) => invoke('attachments:image-action', payload),
    copyFile: (attachment) => invoke('attachments:copy-file', attachment),
    open: (path) => invoke('attachments:open', path),
    preview: (attachment) => invoke('attachments:preview', attachment),
    releasePreview: (token) => invoke('attachments:release-preview', token),
  },
  projects: {
    select: (payload) => invoke('projects:select', payload),
    inspect: (path) => invoke('projects:inspect', path),
  },
  workspaces: {
    get: (payload) => invoke('workspaces:get', payload),
    save: (payload) => invoke('workspaces:save', payload),
  },
  profiles: {
    list: () => invoke('profiles:list'),
    create: (payload) => invoke('profiles:create', payload),
    update: (payload) => invoke('profiles:update', payload),
    remove: (id) => invoke('profiles:delete', { id }),
    open: (id) => invoke('profiles:open', { id }),
    export: (id) => invoke('profiles:export', { id }),
    import: () => invoke('profiles:import'),
    onChanged: (callback) => subscribe('profiles:changed', callback),
  },
  context: {
    folders: () => invoke('context:folders'),
    folder: (folderPath) => invoke('context:folder', folderPath),
    commands: (folderPath) => invoke('context:commands', folderPath),
    reset: (folderPath) => invoke('context:reset', folderPath),
    refresh: () => invoke('context:refresh'),
    delete: (targetPath) => invoke('context:delete', targetPath),
    open: (targetPath) => invoke('context:open', targetPath),
    create: (payload) => invoke('context:create', payload),
    read: (targetPath) => invoke('context:read', targetPath),
    write: (payload) => invoke('context:write', payload),
    refine: (payload) => invoke('context:refine', payload),
    setVisibility: (payload) => invoke('context:set-visibility', payload),
  },
  mentions: {
    list: (payload) => invoke('mentions:list', payload),
  },
  shell: {
    openTerminal: (targetPath) => invoke('shell:open-terminal', targetPath),
  },
  onChatEvent: (callback) => subscribe('chat:event', callback),
  onMcpEvent: (callback) => subscribe('mcp:event', callback),
  onBotsEvent: (callback) => subscribe('bots:event', callback),
});

contextBridge.exposeInMainWorld('chatApp', createChatApp({
  invoke,
  subscribe,
  reportRendererFatal,
  pathForFile: (file) => webUtils.getPathForFile(file),
}));
