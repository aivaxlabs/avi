import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const runtimeSource = readFileSync(new URL('../src/main/runtime.js', import.meta.url), 'utf8');
const handlerStart = runtimeSource.indexOf("  applicationIpc.handle('archive:maintenance',");
const handlerEnd = runtimeSource.indexOf("  applicationIpc.handle('archive:temporary-storage',", handlerStart);
assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
const handlers = new Map();
const maintenance = { archived: 1, deletedArchived: 2, deletedDisposable: 0, prunedBotMessages: 0 };
const archiveSnapshot = {
  settings: { archiveAfterDays: 7 },
  conversations: [],
  pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
  stats: { total: 0, active: 0, archived: 0, diskBytes: 0 },
};
let resolveArchiveState;
let rejectArchiveState;
let receivedOptions;
let cleanupCalls = 0;
new Function('applicationIpc', 'chatRunner', 'listForcedCleanupConversationIds', 'runArchiveMaintenance', 'archiveState', `
  let forcedCleanupRunning = false;
  ${runtimeSource.slice(handlerStart, handlerEnd)}
`)(
  { handle: (name, handler) => handlers.set(name, handler) },
  { runs: new Map(), removeConversationSemaphores() {}, semaphores: { cleanMissingConversations() {} } },
  () => [],
  () => { cleanupCalls += 1; return maintenance; },
  (options) => {
    receivedOptions = options;
    return new Promise((resolve, reject) => {
      resolveArchiveState = resolve;
      rejectArchiveState = reject;
    });
  },
);
const maintenanceHandler = handlers.get('archive:maintenance');
const archiveOptions = { query: 'archived', page: 2, pageSize: 20 };
const responsePromise = maintenanceHandler(null, archiveOptions);
await Promise.resolve();
resolveArchiveState(archiveSnapshot);
const response = await responsePromise;
assert.deepEqual(response, { ...archiveSnapshot, maintenance }, 'forced cleanup must return the resolved archive state');
assert.equal(receivedOptions, archiveOptions);
assert.equal(response.settings.archiveAfterDays, 7);
assert.equal(response.pagination.page, 1);

const failedRefresh = maintenanceHandler(null, archiveOptions);
await Promise.resolve();
await assert.rejects(maintenanceHandler(null, archiveOptions), /already running/);
rejectArchiveState(new Error('Archive refresh failed'));
await assert.rejects(failedRefresh, /Archive refresh failed/);
const retry = maintenanceHandler(null, archiveOptions);
await Promise.resolve();
resolveArchiveState(archiveSnapshot);
assert.deepEqual(await retry, { ...archiveSnapshot, maintenance });
assert.equal(cleanupCalls, 3, 'concurrent cleanup is rejected and the guard resets after refresh failure');
console.log('Archive maintenance async response contract passed.');

const testProfile = mkdtempSync(join(tmpdir(), 'avi-archive-test-'));
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = resolvedProfile;

let database;
try {
  mkdirSync(join(resolvedProfile, '.aivax'), { recursive: true });
  const legacy = new DatabaseSync(join(resolvedProfile, '.aivax', 'aivax.sqlite'));
  legacy.exec(`
    CREATE TABLE inference_usage (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, model TEXT NOT NULL,
      project_path TEXT, usage TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
    );
    INSERT INTO inference_usage VALUES ('old', 'auxiliary', 'test/model', NULL, '{}', '2025-01-01');
  `);
  legacy.close();
  database = await import('../src/main/database.js');
  assert.equal(database.listInferenceUsage('2025', '2026')[0].conversationId, null);
  const {
    archiveConversation,
    countArchivedConversations,
    createBot,
    createConversation,
    createScheduledTask,
    deleteConversation,
    forkConversation,
    getArchiveSettings,
    getArchiveStats,
    getAivaxSettings,
    getConversation,
    getMessages,
    getScheduledTask,
    getThreadSearchManifest,
    insertInferenceUsage,
    insertMessage,
    listArchivedConversations,
    listConversations,
    listForcedCleanupConversationIds,
    listInferenceUsage,
    listSideChats,
    listSubagents,
    restoreConversation,
    runArchiveMaintenance,
    searchChats,
    setAivaxSettings,
    setArchiveSettings,
    setThreadSearchManifest,
    updateConversation,
  } = database;

  assert.deepEqual(getArchiveSettings(), {
    archiveAfterDays: 30,
    deleteArchivedAfterDays: 120,
    deleteDisposableAfterDays: 7,
    botHistoryRetentionDays: 30,
  });
  assert.deepEqual(getAivaxSettings(), {
    memoryEnabled: false,
    memoryCollectionId: null,
    memoryCollectionName: null,
    advancedFetchEnabled: false,
    webSearchEnabled: false,
    mediaDescriptionsEnabled: false,
    imageGenerationEnabled: false,
    imageGenerationModels: [],
    audioGenerationEnabled: false,
    audioGenerationModels: [],
    threadSearchCollectionId: null,
    threadSearchCollectionName: null,
    semanticGrepCollectionId: null,
    semanticGrepCollectionName: null,
    semanticGrepReranker: 'rrf',
    semanticGrepDirectories: [],
    fastCompressEnabled: false,
    fastNameEnabled: false,
    smartApproveEnabled: false,
  });
  assert.deepEqual(setAivaxSettings({
    ...getAivaxSettings(),
    fastCompressEnabled: true,
    fastNameEnabled: true,
    smartApproveEnabled: true,
  }), {
    ...getAivaxSettings(),
    fastCompressEnabled: true,
    fastNameEnabled: true,
    smartApproveEnabled: true,
  });
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    smartApproveEnabled: 'yes',
  }), /AIVAX feature settings are invalid/);
  setAivaxSettings({
    ...getAivaxSettings(),
    fastCompressEnabled: false,
    fastNameEnabled: false,
    smartApproveEnabled: false,
  });
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationEnabled: true,
  }), /AIVAX feature settings are invalid/);
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    audioGenerationEnabled: true,
  }), /AIVAX feature settings are invalid/);
  assert.deepEqual(setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationEnabled: true,
    imageGenerationModels: ['gpt-image-2.5-flare', 'image-model-b'],
    audioGenerationEnabled: true,
    audioGenerationModels: ['GrokVoice'],
  }), {
    ...getAivaxSettings(),
    imageGenerationEnabled: true,
    imageGenerationModels: ['gpt-image-2.5-flare', 'image-model-b'],
    audioGenerationEnabled: true,
    audioGenerationModels: ['GrokVoice'],
  });
  const legacySettingsPath = join(resolvedProfile, '.aivax', 'aivax.sqlite');
  const writeLegacyAivaxSettings = (settings) => {
    const legacySettings = new DatabaseSync(legacySettingsPath);
    try {
      legacySettings.prepare(`
        INSERT INTO session_values (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run('aivaxSettings', JSON.stringify(settings), new Date().toISOString());
    } finally {
      legacySettings.close();
    }
  };
  writeLegacyAivaxSettings({
    imageGenerationEnabled: true,
    imageGenerationModel: ' legacy-image-model ',
    audioGenerationEnabled: true,
    audioGenerationModel: 'legacy-audio-model',
  });
  assert.deepEqual(
    [getAivaxSettings().imageGenerationModels, getAivaxSettings().audioGenerationModels],
    [['legacy-image-model'], ['legacy-audio-model']],
  );
  writeLegacyAivaxSettings({
    imageGenerationEnabled: true,
    imageGenerationModels: [],
    imageGenerationModel: 'legacy-image-model',
    audioGenerationEnabled: true,
    audioGenerationModels: [' audio-model-a ', 'audio-model-b', 'audio-model-a'],
    audioGenerationModel: 'legacy-audio-model',
  });
  assert.deepEqual(
    [getAivaxSettings().imageGenerationModels, getAivaxSettings().audioGenerationModels],
    [[], ['audio-model-a', 'audio-model-b']],
  );
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationModels: ['image-a', 'image-a'],
  }), /AIVAX feature settings are invalid/);
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationModels: [' image-a '],
  }), /AIVAX feature settings are invalid/);
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationModels: [''],
  }), /AIVAX feature settings are invalid/);
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationModels: [42],
  }), /AIVAX feature settings are invalid/);
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationModels: 'image-a',
  }), /AIVAX feature settings are invalid/);
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    audioGenerationEnabled: true,
    audioGenerationModels: [],
  }), /AIVAX feature settings are invalid/);
  assert.deepEqual(setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationEnabled: false,
    audioGenerationEnabled: false,
  }).imageGenerationModels, []);
  assert.deepEqual(setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationEnabled: false,
    audioGenerationEnabled: false,
    imageGenerationModels: ['image-a', 'image-b'],
    audioGenerationModels: ['audio-a'],
  }).imageGenerationModels, ['image-a', 'image-b']);
  writeLegacyAivaxSettings({
    imageGenerationEnabled: true,
    imageGenerationModels: ['image-a', 'image-b'],
    audioGenerationEnabled: true,
    audioGenerationModels: ['audio-a'],
  });
  assert.deepEqual(setAivaxSettings({
    ...getAivaxSettings(),
    imageGenerationEnabled: false,
    audioGenerationEnabled: false,
  }).audioGenerationModels, ['audio-a']);
  assert.deepEqual(setAivaxSettings({
    ...getAivaxSettings(),
    threadSearchCollectionId: 'search-collection',
    threadSearchCollectionName: 'Thread search',
  }), {
    ...getAivaxSettings(),
    threadSearchCollectionId: 'search-collection',
    threadSearchCollectionName: 'Thread search',
  });
  assert.throws(() => setAivaxSettings({
    ...getAivaxSettings(),
    memoryCollectionId: 'search-collection',
  }), /AIVAX feature settings are invalid/);
  assert.deepEqual(setThreadSearchManifest('search-collection', { document: 'hash' }), { document: 'hash' });
  assert.deepEqual(getThreadSearchManifest('search-collection'), { document: 'hash' });
  assert.throws(() => setArchiveSettings({
    archiveAfterDays: 8,
    deleteArchivedAfterDays: 30,
    deleteDisposableAfterDays: 1,
    botHistoryRetentionDays: 7,
  }), /Archive settings are invalid/);
  assert.throws(() => setArchiveSettings({
    archiveAfterDays: 7,
    deleteArchivedAfterDays: 30,
    deleteDisposableAfterDays: 1,
    botHistoryRetentionDays: null,
  }), /Archive settings are invalid/);
  const oneDaySettings = {
    archiveAfterDays: 1,
    deleteArchivedAfterDays: 1,
    deleteDisposableAfterDays: 1,
    botHistoryRetentionDays: 1,
  };
  setArchiveSettings(oneDaySettings);
  assert.deepEqual(getArchiveSettings(), oneDaySettings);

  for (const botHistoryRetentionDays of [3, 7, 30]) {
    assert.equal(setArchiveSettings({
      archiveAfterDays: 7,
      deleteArchivedAfterDays: 30,
      deleteDisposableAfterDays: 1,
      botHistoryRetentionDays,
    }).botHistoryRetentionDays, botHistoryRetentionDays);
  }

  const usageCreatedAt = '2026-08-04T10:00:00.000Z';
  const parent = createConversation({ model: 'test/model', projectPath: process.cwd() });
  insertInferenceUsage({
    type: 'auxiliary',
    model: 'test/auxiliary',
    projectPath: process.cwd(),
    conversationId: parent.id,
    usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
    createdAt: usageCreatedAt,
  });
  insertInferenceUsage({
    type: 'auxiliary',
    model: 'test/compactation',
    projectPath: process.cwd(),
    usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
    createdAt: '2026-08-04T10:00:01.000Z',
  });
  assert.deepEqual(
    listInferenceUsage('2026-08-04T09:00:00.000Z', '2026-08-04T11:00:00.000Z')
      .map(({ id, ...usage }) => usage),
    [{
      type: 'auxiliary',
      model: 'test/auxiliary',
      projectPath: resolve(process.cwd()),
      conversationId: parent.id,
      usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
      createdAt: usageCreatedAt,
    }, {
      type: 'auxiliary',
      model: 'test/compactation',
      projectPath: resolve(process.cwd()),
      conversationId: null,
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      createdAt: '2026-08-04T10:00:01.000Z',
    }],
  );
  assert.deepEqual(
    listInferenceUsage('2026-08-04T11:00:00.000Z', '2026-08-04T12:00:00.000Z'),
    [],
  );

  insertMessage({
    conversationId: parent.id,
    role: 'user',
    status: 'sent',
    content: 'Archive fixture searchable text',
  });
  const sideChat = forkConversation(parent.id, { sideChat: true }).conversation;
  const subagent = forkConversation(parent.id, {
    subagent: true,
    initialPrompt: 'Inspect the archive fixture.',
  }).conversation;

  assert.equal(archiveConversation(parent.id), true);
  assert.equal(archiveConversation(parent.id), false);
  assert.equal(getConversation(parent.id), null);
  assert.equal(listConversations().length, 0);
  assert.equal(listSideChats(parent.id).length, 0);
  assert.equal(listSubagents(parent.id).length, 0);
  assert.equal(searchChats('searchable text').length, 0);
  assert.equal(countArchivedConversations(), 1);
  assert.equal(countArchivedConversations('fixture'), 1);
  assert.equal(countArchivedConversations('missing'), 0);
  assert.deepEqual(listArchivedConversations('fixture', { limit: 1, offset: 0 }).map((item) => item.id), [parent.id]);
  assert.deepEqual(listArchivedConversations('fixture', { limit: 1, offset: 1 }), []);
  assert.equal(countArchivedConversations('', { folderPath: process.cwd() }), 1);
  assert.equal(countArchivedConversations('', { folderPath: tmpdir() }), 0);
  assert.deepEqual(listArchivedConversations('', { limit: 10, offset: 0, folderPath: process.cwd() }).map((item) => item.id), [parent.id]);
  assert.deepEqual(listArchivedConversations('', { limit: 10, offset: 0, folderPath: tmpdir() }), []);
  assert.deepEqual(listArchivedConversations('fixture', { limit: 1, offset: 1, folderPath: process.cwd() }), []);
  assert.deepEqual(getArchiveStats(), {
    total: 3,
    active: 0,
    archived: 3,
    diskBytes: getArchiveStats().diskBytes,
  });
  assert.ok(getArchiveStats().diskBytes > 0);

  assert.equal(restoreConversation(parent.id), true);
  assert.equal(restoreConversation(parent.id), false);
  assert.equal(getConversation(parent.id).id, parent.id);
  assert.equal(listSideChats(parent.id)[0].id, sideChat.id);
  assert.equal(listSubagents(parent.id)[0].id, subagent.id);
  assert.equal(searchChats('searchable text')[0].conversationId, parent.id);

  const sqlite = new DatabaseSync(join(resolvedProfile, '.aivax', 'aivax.sqlite'));
  const now = new Date('2026-08-04T12:00:00.000Z');
  sqlite.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
    .run(new Date(now.getTime() - 31 * 86_400_000).toISOString(), parent.id);
  setArchiveSettings({
    archiveAfterDays: 30,
    deleteArchivedAfterDays: 60,
    deleteDisposableAfterDays: null,
    botHistoryRetentionDays: 7,
  });
  assert.deepEqual(runArchiveMaintenance({ now }), {
    archived: 3,
    deletedArchived: 0,
    deletedDisposable: 0,
    prunedBotMessages: 0,
  });
  assert.equal(listArchivedConversations()[0].id, parent.id);

  sqlite.prepare('UPDATE conversations SET archived_at = ? WHERE id = ?')
    .run(new Date(now.getTime() - 61 * 86_400_000).toISOString(), parent.id);
  assert.deepEqual(runArchiveMaintenance({ now }), {
    archived: 0,
    deletedArchived: 1,
    deletedDisposable: 0,
    prunedBotMessages: 0,
  });
  assert.equal(listArchivedConversations().length, 0);

  const disposableParent = createConversation({ model: 'test/model', projectPath: process.cwd() });
  insertMessage({
    conversationId: disposableParent.id,
    role: 'user',
    status: 'sent',
    content: 'Disposable parent',
  });
  const disposableSide = forkConversation(disposableParent.id, { sideChat: true }).conversation;
  const disposableSubagent = forkConversation(disposableParent.id, {
    subagent: true,
    initialPrompt: 'Disposable sub-agent',
  }).conversation;
  sqlite.prepare(`
    UPDATE conversations SET updated_at = ? WHERE id IN (?, ?)
  `).run(
    new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    disposableSide.id,
    disposableSubagent.id,
  );
  setArchiveSettings({
    archiveAfterDays: null,
    deleteArchivedAfterDays: null,
    deleteDisposableAfterDays: 1,
    botHistoryRetentionDays: 7,
  });
  assert.deepEqual(runArchiveMaintenance({ now }), {
    archived: 0,
    deletedArchived: 0,
    deletedDisposable: 2,
    prunedBotMessages: 0,
  });
  assert.equal(getConversation(disposableParent.id).id, disposableParent.id);
  assert.equal(listSideChats(disposableParent.id).length, 0);
  assert.equal(listSubagents(disposableParent.id).length, 0);

  const oldFinishedAt = new Date(now.getTime() - 2 * 86_400_000).toISOString();
  const scheduledTasks = Object.fromEntries([
    ['completed', 'completed', oldFinishedAt],
    ['failed', 'failed', oldFinishedAt],
    ['cancelled', 'cancelled', oldFinishedAt],
    ['recent', 'completed', now.toISOString()],
    ['scheduled', 'scheduled', null],
  ].map(([key, status, finishedAt]) => [key, createScheduledTask({
    title: key,
    folderPath: process.cwd(),
    model: 'test/model',
    instruction: key,
    runAt: oldFinishedAt,
    status,
    finishedAt,
  }).id]));
  runArchiveMaintenance({ now });
  assert.equal(getScheduledTask(scheduledTasks.completed), null);
  assert.equal(getScheduledTask(scheduledTasks.failed), null);
  for (const key of ['cancelled', 'recent', 'scheduled']) {
    assert.equal(getScheduledTask(scheduledTasks[key]).id, scheduledTasks[key]);
  }

  const botConversation = createConversation({
    title: 'Retention bot',
    model: 'test/model',
    projectPath: process.cwd(),
    conversationType: 'bot',
    titleStatus: 'generated',
  });
  createBot({
    conversationId: botConversation.id,
    name: 'Retention bot',
    iconSeed: 'retention-bot',
    model: 'test/model',
  });
  const botMessages = [
    ['old-activation', true, '<bot-activation at="2026-07-01T12:00:00.000Z"></bot-activation>', '2026-07-01T12:00:00.000Z'],
    ['old-assistant', true, 'Old activation result', '2026-07-01T12:01:00.000Z'],
    ['recent-human', false, 'Recent human message', '2026-08-01T12:00:00.000Z'],
    ['recent-assistant', true, 'Recent human response', '2026-08-01T12:01:00.000Z'],
  ];
  for (const [id, fromAgent, content, createdAt] of botMessages) {
    insertMessage({
      id,
      conversationId: botConversation.id,
      role: id.includes('assistant') ? 'assistant' : 'user',
      status: 'completed',
      fromAgent,
      content,
      createdAt,
    });
    sqlite.prepare('UPDATE messages SET updated_at = ? WHERE id = ?').run(createdAt, id);
  }
  updateConversation(botConversation.id, {
    checkpointMessageId: 'recent-assistant',
    contextCheckpoint: '',
    contextTokens: 0,
  });
  setArchiveSettings({
    archiveAfterDays: null,
    deleteArchivedAfterDays: null,
    deleteDisposableAfterDays: null,
    botHistoryRetentionDays: 7,
  });
  assert.deepEqual(runArchiveMaintenance({ now }), {
    archived: 0,
    deletedArchived: 0,
    deletedDisposable: 0,
    prunedBotMessages: 2,
  });
  assert.deepEqual(getMessages(botConversation.id).map((message) => message.id), [
    'recent-human',
    'recent-assistant',
  ]);
  assert.equal(getConversation(botConversation.id).checkpointMessageId, 'recent-assistant');

  const boundaryConversation = createConversation({
    title: 'Boundary bot',
    model: 'test/model',
    projectPath: process.cwd(),
    conversationType: 'bot',
    titleStatus: 'generated',
  });
  createBot({
    conversationId: boundaryConversation.id,
    name: 'Boundary bot',
    iconSeed: 'boundary-bot',
    model: 'test/model',
  });
  for (const message of [
    {
      id: 'boundary-old-activation',
      role: 'user',
      fromAgent: true,
      content: '<bot-activation at="2026-07-01T12:00:00.000Z"></bot-activation>',
      createdAt: '2026-07-01T12:00:00.000Z',
    },
    {
      id: 'boundary-late-assistant',
      role: 'assistant',
      fromAgent: true,
      content: 'This old activation completed inside the retention window',
      createdAt: '2026-07-29T12:00:00.000Z',
    },
    {
      id: 'boundary-exact-human',
      role: 'user',
      fromAgent: false,
      content: 'Exactly at the seven-day cutoff',
      createdAt: '2026-07-28T12:00:00.000Z',
    },
    {
      id: 'boundary-exact-assistant',
      role: 'assistant',
      fromAgent: true,
      content: 'Boundary response',
      createdAt: '2026-07-28T12:01:00.000Z',
    },
  ]) {
    insertMessage({
      ...message,
      conversationId: boundaryConversation.id,
      status: 'completed',
    });
    sqlite.prepare('UPDATE messages SET updated_at = ? WHERE id = ?').run(
      message.createdAt,
      message.id,
    );
  }
  assert.deepEqual(runArchiveMaintenance({
    now,
    activeConversationIds: [boundaryConversation.id],
  }), {
    archived: 0,
    deletedArchived: 0,
    deletedDisposable: 0,
    prunedBotMessages: 0,
  });
  assert.equal(getMessages(boundaryConversation.id).length, 4);
  assert.deepEqual(runArchiveMaintenance({ now }), {
    archived: 0,
    deletedArchived: 0,
    deletedDisposable: 0,
    prunedBotMessages: 0,
  });
  assert.equal(getMessages(boundaryConversation.id).length, 4);

  const forcedRetentionConversation = createConversation({
    title: 'Forced retention bot',
    model: 'test/model',
    projectPath: process.cwd(),
    conversationType: 'bot',
    titleStatus: 'generated',
  });
  createBot({
    conversationId: forcedRetentionConversation.id,
    name: 'Forced retention bot',
    iconSeed: 'forced-retention-bot',
    model: 'test/model',
  });
  for (const message of [
    {
      id: 'forced-old-activation',
      role: 'user',
      fromAgent: true,
      content: '<bot-activation at="2026-07-01T12:00:00.000Z"></bot-activation>',
      createdAt: '2026-07-01T12:00:00.000Z',
    },
    {
      id: 'forced-old-assistant',
      role: 'assistant',
      fromAgent: true,
      content: 'Forced old activation result',
      createdAt: '2026-07-01T12:01:00.000Z',
    },
    {
      id: 'forced-recent-activation',
      role: 'user',
      fromAgent: true,
      content: '<bot-activation at="2026-08-01T12:00:00.000Z"></bot-activation>',
      createdAt: '2026-08-01T12:00:00.000Z',
    },
    {
      id: 'forced-recent-assistant',
      role: 'assistant',
      fromAgent: true,
      content: 'Forced recent activation result',
      createdAt: '2026-08-01T12:01:00.000Z',
    },
  ]) {
    insertMessage({
      ...message,
      conversationId: forcedRetentionConversation.id,
      status: 'completed',
    });
    sqlite.prepare('UPDATE messages SET updated_at = ? WHERE id = ?').run(
      message.createdAt,
      message.id,
    );
  }

  const forcedArchive = createConversation({ model: 'test/model', projectPath: process.cwd() });
  insertMessage({
    conversationId: forcedArchive.id,
    role: 'user',
    status: 'sent',
    content: 'Delete this newly archived thread',
  });
  const recentArchive = createConversation({ model: 'test/model', projectPath: process.cwd() });
  insertMessage({
    conversationId: recentArchive.id,
    role: 'user',
    status: 'sent',
    content: 'Delete this recent archive despite the automatic policy',
  });
  assert.equal(archiveConversation(recentArchive.id), true);
  const crossingCutoff = createConversation({ model: 'test/model', projectPath: process.cwd() });
  insertMessage({
    conversationId: crossingCutoff.id,
    role: 'user',
    status: 'sent',
    content: 'Preserve this thread for the fixed cleanup cutoff',
  });
  sqlite.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(
    new Date(now.getTime() - 30 * 86_400_000 + 60_000).toISOString(),
    crossingCutoff.id,
  );
  const activeSide = forkConversation(disposableParent.id, { sideChat: true }).conversation;
  const activeSubagent = forkConversation(disposableParent.id, {
    subagent: true,
    initialPrompt: 'Preserve this active sub-agent',
  }).conversation;
  const archivedSide = forkConversation(forcedArchive.id, { sideChat: true }).conversation;
  const archivedSubagent = forkConversation(forcedArchive.id, {
    subagent: true,
    initialPrompt: 'Delete this sub-agent with its archived parent',
  }).conversation;
  sqlite.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(
    new Date(now.getTime() - 31 * 86_400_000).toISOString(),
    forcedArchive.id,
  );
  setArchiveSettings({
    archiveAfterDays: 30,
    deleteArchivedAfterDays: null,
    deleteDisposableAfterDays: null,
    botHistoryRetentionDays: 7,
  });
  assert.deepEqual(new Set(listForcedCleanupConversationIds({ now })), new Set([
    forcedArchive.id,
    recentArchive.id,
    archivedSide.id,
    archivedSubagent.id,
  ]));
  assert.equal(listForcedCleanupConversationIds({
    now: new Date(now.getTime() + 2 * 60_000),
  }).includes(crossingCutoff.id), true);
  assert.deepEqual(runArchiveMaintenance({ now, forced: true }), {
    archived: 3,
    deletedArchived: 2,
    deletedDisposable: 2,
    prunedBotMessages: 2,
  });
  assert.deepEqual(getMessages(forcedRetentionConversation.id).map((message) => message.id), [
    'forced-recent-activation',
    'forced-recent-assistant',
  ]);
  assert.equal(getConversation(forcedArchive.id), null);
  assert.equal(getConversation(recentArchive.id), null);
  assert.equal(getConversation(archivedSide.id), null);
  assert.equal(getConversation(archivedSubagent.id), null);
  assert.equal(getConversation(activeSide.id).id, activeSide.id);
  assert.equal(getConversation(activeSubagent.id).id, activeSubagent.id);
  assert.equal(getConversation(crossingCutoff.id).id, crossingCutoff.id);
  assert.equal(getConversation(disposableParent.id).id, disposableParent.id);
  assert.equal(getConversation(botConversation.id).id, botConversation.id);

  deleteConversation(crossingCutoff.id, { hard: true });
  deleteConversation(disposableParent.id, { hard: true });
  assert.throws(() => deleteConversation(botConversation.id, { hard: true }), /belongs to a bot/);
  for (const conversation of [botConversation, boundaryConversation, forcedRetentionConversation]) {
    database.deleteBot(database.getBotByConversation(conversation.id).id);
    deleteConversation(conversation.id, { hard: true });
  }
  assert.equal(getArchiveStats().total, 0);
  sqlite.close();
  console.log('Conversation archive database flow passed.');
} finally {
  database?.closeDatabase();
  rmSync(resolvedProfile, { recursive: true, force: true });
}
process.exit(0);
