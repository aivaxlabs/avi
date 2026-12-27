import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import WebSocket from 'ws';
import { OrpcPeer, ORPC_LIMITS, ORPC_PROTOCOL } from '../src/shared/orpc.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const testProfile = mkdtempSync(join(tmpdir(), 'avi-remote-mcp-test-'));
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = resolvedProfile;

const database = await import('../src/main/database.js');
const { RemoteMcpServer } = await import('../src/main/remote-mcp-server.js');
const apiKey = 'remote-test-key';
const secondApiKey = 'remote-second-key';
const expiredApiKey = 'remote-expired-key';
const rpcOperations = [];
let failServerInfo = false;
const quickChatInvocations = [];
const chatEventListeners = new Set();
const preferences = {
  lastModel: 'test:model',
  defaultModels: { subagents: { enabled: false } },
  tuning: { messageDeliveryMode: 'steer' },
};
let remoteBots = [{
  id: 'remote-bot',
  name: 'Remote bot',
  conversationId: 'remote-bot-thread',
  resolvedWorkingFolder: 'C:\\remote-bot',
  resolvedDataFolder: 'C:\\remote-bot\\.avi-bots\\remote-bot',
  model: 'test:model',
  reasoningEffort: 'low',
  contextSize: null,
  personality: null,
  instructions: 'Test remote bot management.',
  routines: [],
  routinesErrors: [],
  enabled: false,
  running: false,
  scheduleState: 'disabled',
  activationWindow: null,
  activationWindowDescription: 'Any time',
  nextActivationAt: null,
  pendingApprovals: [],
  conversation: null,
}];
const botOperations = [];
const seenConversations = [];
const pairingKey = {
  id: 'pairing-test',
  value: crypto.randomUUID(),
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  aviAppSessions: [],
};
const server = new RemoteMcpServer({
  onSeen: (conversationId) => seenConversations.push(conversationId),
  chatRunner: {
    runs: new Map(),
    reloadSnapshot: () => ({
      conversationIds: ['rpc-thread'],
      runsStartedAt: {},
      approvals: [],
      questions: [],
      semaphoreWaits: [],
    }),
  },
  botManager: {
    describeBots: () => remoteBots,
    createBotFromConfig: async (config, initialFiles) => {
      const bot = {
        ...remoteBots[0],
        ...config,
        id: 'created-bot',
        conversationId: 'created-bot-thread',
      };
      remoteBots.push(bot);
      botOperations.push({ name: 'create', config, initialFiles });
      return bot;
    },
    updateBotConfig: async (id, changes) => {
      const bot = { ...remoteBots.find((item) => item.id === id), ...changes };
      remoteBots = remoteBots.map((item) => item.id === id ? bot : item);
      botOperations.push({ name: 'update', id, changes });
      return bot;
    },
    activateBot: async (id, options) => {
      botOperations.push({ name: 'activate', id, options });
      return true;
    },
    deleteBotById: async (id) => {
      remoteBots = remoteBots.filter((item) => item.id !== id);
      botOperations.push({ name: 'delete', id });
    },
  },
  quickChatRunner: {
    invoke: async ({ text, model }) => {
      quickChatInvocations.push({ text, model });
      if (text === 'fail') {
        return { status: 'error', model: 'test:model', content: '', segments: [{ type: 'error', message: 'Provider failed' }], attachments: [], usage: null };
      }
      return {
        status: 'completed',
        model: model ?? 'test:model',
        content: '<think>plan</think>Quick answer',
        segments: [{ type: 'tool-call', name: 'read_file', status: 'completed' }],
        attachments: [{ id: 'a1', kind: 'image_url', name: 'image.png', dataUrl: 'data:image/png;base64,AAAA' }],
        usage: { totalTokens: 12 },
      };
    },
  },
  providerRegistry: {
    listModels: () => [{
      id: 'test:model',
      name: 'Test model',
      reasoning: ['low', 'high'],
    }],
  },
  getPreferences: () => preferences,
  getApiKeys: () => [
    { value: apiKey, expiresAt: null },
    { value: secondApiKey, expiresAt: new Date(Date.now() + 60_000).toISOString() },
    { id: 'expired', value: expiredApiKey, expiresAt: new Date(Date.now() - 60_000).toISOString() },
    pairingKey,
  ],
  saveAviAppSession(keyId, session) {
    assert.equal(keyId, pairingKey.id);
    pairingKey.aviAppSessions.push(session);
  },
  getServerContextRoots: () => [{ path: '/private/catalog', scope: 'global' }],
  invokeApplicationRequest: async (channel, payload) => {
    rpcOperations.push({ channel, payload });
    if (channel === 'profiles:list') {
      return {
        activeId: 'default',
        profiles: [
          { id: 'default', name: 'Default', color: null, running: true, path: '/private' },
          { id: 'other', name: 'Work', color: '#009900', running: false },
        ],
      };
    }
    if (channel === 'mcp:state') {
      return {
        servers: [
          {
            scope: 'global',
            name: 'Search',
            enabled: true,
            status: 'ready',
            toolCount: 2,
            config: { headers: { authorization: 'sensitive' } },
            error: 'sensitive',
            rootPath: '/private',
          },
          { scope: 'folder', name: 'project' },
          { scope: 'bot', name: 'bot' },
        ],
      };
    }
    if (channel === 'context:folder') {
      assert.equal(payload, '/private/catalog');
      if (failServerInfo) throw new Error('Cannot read /private/catalog');
      return {
        groups: [
          { id: 'instruction', items: [{ title: 'hidden' }] },
          {
            id: 'skill',
            items: [
              { title: 'Review', visibility: 'default', userInvocable: false, description: 'sensitive', path: '/private' },
              { title: 'Hidden', visibility: 'private', userInvocable: true },
            ],
          },
        ],
      };
    }
    if (['app:update-state', 'app:check-for-updates', 'app:install-update'].includes(channel)) {
      return { status: channel === 'app:install-update' ? 'installing' : 'available', available: true };
    }
    if (channel === 'conversations:list') return [{ id: 'rpc-thread', needsAttention: true }];
    if (channel === 'conversations:messages') {
      const messages = [1, 2, 3].map((number) => ({ id: `message-${number}`, conversationId: 'rpc-thread' }));
      const end = payload.cursor
        ? messages.findIndex((message) => message.id === JSON.parse(Buffer.from(payload.cursor, 'base64url')).messageId)
        : messages.length;
      const start = Math.max(0, end - (payload.limit ?? 100));
      const page = messages.slice(start, end);
      return {
        messages: page,
        cursor: start > 0
          ? Buffer.from(JSON.stringify({ conversationId: payload.conversationId, messageId: page[0].id })).toString('base64url')
          : null,
        hasMore: start > 0,
      };
    }
    if (channel === 'conversations:tool-call-details') {
      return {
        conversationId: payload.conversationId,
        messageId: payload.messageId,
        segmentId: payload.segmentId,
        argumentsText: '{"path":"src/main.js"}',
        hasResult: true,
        resultText: 'file contents',
        mediaContent: [],
      };
    }
    if (channel === 'conversations:context') {
      return {
        conversation: { id: payload.conversationId },
        composer: {
          conversationId: payload.conversationId,
          permissionMode: 'approve_for_me',
          model: 'test:model',
          reasoningEffort: null,
          workMode: null,
          ultraMode: false,
          draftText: '',
          attachments: [],
        },
        contextUsage: { tokens: 1200, limit: 128000 },
      };
    }
    if (channel === 'mentions:list') return { paths: [], servers: [] };
    if (channel === 'context:commands') return [
      { id: 'workflow:side', type: 'interceptor', name: 'side' },
      { id: 'workflow:quick-compress', type: 'interceptor', name: 'quick-compress' },
      { id: 'workflow:optimize-prompt', type: 'interceptor', name: 'optimize-prompt' },
      { id: 'workflow:future-action', type: 'interceptor', name: 'future-action' },
      { id: 'workflow:review', type: 'workflow', name: 'review' },
      { id: 'skill:side', type: 'skill', name: 'side' },
    ];
    if (channel === 'files:diff') return { filePath: payload.filePath, diff: '' };
    if (channel === 'attachments:read') {
      return {
        messageId: payload.messageId,
        attachmentId: payload.attachmentId,
        conversationId: payload.conversationId,
        offset: payload.offset ?? 0,
        data: '',
        hasMore: false,
      };
    }
    if (channel === 'chat:send') return { conversation: { id: payload.conversationId }, queued: false };
    if (channel === 'chat:snooze-delayed') return { messageId: payload.messageId, deliverAt: '2026-12-19T17:00:00.000Z' };
    if (channel === 'chat:send-queued-immediately') return { message: { id: payload.messageId }, queueOrder: [] };
    if (channel === 'chat:stop') return true;
    if (channel === 'tags:list') return { tags: [{ id: 'review', name: 'Review', color: '#e3b341' }] };
    if (channel === 'tags:save') return { tags: payload.tags };
    throw new Error(`Test application error: ${channel}`);
  },
  resolveConversationProjectPath: (conversationId) => (
    conversationId === 'rpc-thread' ? 'C:\\rpc-project' : null
  ),
  subscribeChatEvents: (listener) => {
    chatEventListeners.add(listener);
    return () => chatEventListeners.delete(listener);
  },
});

await server.start(0);
const endpoint = `http://127.0.0.1:${server.port}/mcp`;
const pathEndpoint = `${endpoint}/${apiKey}`;
let failure = null;

try {
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
  assert.equal((await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: 'Bearer invalid' },
  })).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${server.port}/missing`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  })).status, 404);

  assert.equal((await fetch(`${endpoint}/invalid`, { method: 'POST' })).status, 401);
  assert.notEqual((await fetch(pathEndpoint, { method: 'POST' })).status, 401);
  assert.notEqual((await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secondApiKey}` },
  })).status, 401);
  assert.equal((await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${expiredApiKey}` },
  })).status, 401);
  const hostWithoutPort = await fetch(pathEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      Host: '127.0.0.1',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'host-header-test', version: '1.0.0' },
      },
    }),
  });
  assert.notEqual(await hostWithoutPort.text(), '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Invalid Host header: 127.0.0.1"},"id":null}');

  const jsonOnlyResponse = await fetch(pathEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'json-only-test', version: '1.0.0' },
      },
    }),
  });
  assert.equal(jsonOnlyResponse.status, 200);
  assert.match(jsonOnlyResponse.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal((await jsonOnlyResponse.json()).result.serverInfo.name, 'avi-remote');

  const client = new Client({ name: 'avi-remote-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(pathEndpoint));
  await client.connect(transport);

  const instructions = client.getInstructions();
  const mgmtInstructions = readFileSync(new URL('../src/prompts/mgmt-instructions.md', import.meta.url), 'utf8');
  assert.equal(instructions, mgmtInstructions);

  const listed = await client.listTools();
  assert.deepEqual(
    listed.tools.map((tool) => tool.name).sort(),
    [
      'bots_activate',
      'bots_create',
      'bots_delete',
      'bots_list',
      'bots_read_activity',
      'bots_update',
      'chat_create_thread',
      'chat_export_thread',
      'chat_inspect_thread',
      'chat_interrupt_thread',
      'chat_list_folders',
      'chat_list_threads',
      'chat_overview',
      'chat_send_prompt',
      'quick_chat_invoke',
      'task_scheduler_cancel_task',
      'task_scheduler_create_recurring_job',
      'task_scheduler_delete_recurring_job',
      'task_scheduler_list_recurring_jobs',
      'task_scheduler_list_tasks',
      'task_scheduler_schedule_task',
      'task_scheduler_view_recurring_job',
      'task_scheduler_view_task',
    ],
  );
  const createThread = listed.tools.find((tool) => tool.name === 'chat_create_thread');
  assert.deepEqual(createThread.inputSchema.properties.model_name.enum, ['test:model']);
  assert.deepEqual(createThread.inputSchema.properties.reasoning_effort.enum, ['low', 'high']);
  assert.equal(createThread.inputSchema.properties.wait_for_response.type, 'boolean');
  const listedBotsCreate = listed.tools.find((tool) => tool.name === 'bots_create');
  const listedBotsUpdate = listed.tools.find((tool) => tool.name === 'bots_update');
  for (const field of ['instructions', 'memory', 'routines']) {
    assert.ok(listedBotsCreate.inputSchema.properties[field], `bots_create schema exposes ${field}`);
    assert.equal(listedBotsUpdate.inputSchema.properties.changes.properties[field], undefined, `bots_update schema does not expose ${field}`);
  }
  assert.deepEqual(listedBotsCreate.inputSchema.properties.routines.items.required, ['id', 'name', 'cron', 'prompt']);

  preferences.defaultModels = {
    subagents: {
      enabled: true,
      small: { modelId: 'test:model', reasoningEffort: 'low' },
      medium: { modelId: 'test:model', reasoningEffort: 'low' },
      large: { modelId: 'test:model', reasoningEffort: 'high' },
    },
  };
  const levelTools = await client.listTools();
  const levelCreateThread = levelTools.tools.find((tool) => tool.name === 'chat_create_thread');
  assert.deepEqual(levelCreateThread.inputSchema.properties.model_level.enum, [
    'small',
    'medium',
    'large',
  ]);
  assert.ok(levelCreateThread.inputSchema.required.includes('model_level'));
  assert.equal(levelCreateThread.inputSchema.properties.model_name, undefined);
  assert.equal(levelCreateThread.inputSchema.properties.reasoning_effort, undefined);

  const result = await client.callTool({
    name: 'chat_list_threads',
    arguments: {},
  });
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /^(Threads:|No threads found\.)/);

  const botResult = await client.callTool({
    name: 'bots_list',
    arguments: {},
  });
  assert.equal(botResult.isError, undefined);
  assert.deepEqual(botResult.content, []);
  assert.equal(botResult.structuredContent.bots[0].id, 'remote-bot');
  assert.equal(botResult.structuredContent.bots[0].name, 'Remote bot');

  const createdBot = await client.callTool({
    name: 'bots_create',
    arguments: {
      name: 'Created remotely',
      model: 'test:model',
      enabled: false,
      instructions: '# Remote instructions\n',
      memory: '# Remote memory\n\nPrivate note.\n',
      routines: [{ id: 'daily', name: 'Daily', cron: '0 9 * * *', prompt: 'Check status.' }],
    },
  });
  assert.equal(createdBot.structuredContent.bot.id, 'created-bot');
  assert.equal(createdBot.structuredContent.bot.name, 'Created remotely');
  assert.equal(JSON.stringify(createdBot).includes('Remote memory'), false, 'bots_create result does not echo memory content');
  const createdOperation = botOperations.find((operation) => operation.name === 'create');
  assert.equal(createdOperation.config.instructions, undefined, 'file fields are not mixed into the bot config');
  assert.equal(createdOperation.config.memory, undefined, 'memory is not mixed into the bot config');
  assert.equal(createdOperation.config.routines, undefined, 'routines are not mixed into the bot config');
  assert.equal(createdOperation.initialFiles.instructions, '# Remote instructions\n');
  assert.equal(createdOperation.initialFiles.memory, '# Remote memory\n\nPrivate note.\n');
  assert.deepEqual(createdOperation.initialFiles.routines, [{ id: 'daily', name: 'Daily', cron: '0 9 * * *', prompt: 'Check status.' }]);

  const updatedBot = await client.callTool({
    name: 'bots_update',
    arguments: { id: 'created-bot', changes: { name: 'Updated remotely' } },
  });
  assert.equal(updatedBot.structuredContent.bot.name, 'Updated remotely');

  const activatedBot = await client.callTool({
    name: 'bots_activate',
    arguments: { id: 'created-bot' },
  });
  assert.deepEqual(activatedBot.structuredContent, {
    id: 'created-bot',
    activated: true,
    status: 'started',
  });

  const deletedBot = await client.callTool({
    name: 'bots_delete',
    arguments: { id: 'created-bot' },
  });
  assert.deepEqual(deletedBot.structuredContent, { deleted: true, id: 'created-bot' });
  assert.deepEqual(botOperations.map((operation) => operation.name), [
    'create',
    'update',
    'activate',
    'delete',
  ]);
  await client.close();

  const commandsEndpoint = `http://127.0.0.1:${server.port}/commands`;
  const commandHeaders = { Authorization: `Bearer ${apiKey}` };
  assert.equal((await fetch(`${commandsEndpoint}/bots_list`)).status, 401);
  assert.equal((await fetch(`${commandsEndpoint}/bots_list`, {
    headers: { Authorization: `Bearer ${expiredApiKey}` },
  })).status, 401);
  assert.equal((await fetch(`${commandsEndpoint}/missing_tool`, { headers: commandHeaders })).status, 404);
  assert.equal((await fetch(`${commandsEndpoint}/bots_list`, { method: 'PUT', headers: commandHeaders })).status, 405);

  const commandList = await fetch(`${commandsEndpoint}/bots_list`, { headers: commandHeaders });
  assert.equal(commandList.status, 200);
  assert.equal((await commandList.json()).bots[0].id, 'remote-bot');

  const commandActivate = await fetch(`${commandsEndpoint}/bots_activate`, {
    method: 'POST',
    headers: commandHeaders,
    body: JSON.stringify({ id: 'remote-bot' }),
  });
  assert.deepEqual(await commandActivate.json(), { id: 'remote-bot', activated: true, status: 'started' });

  // The retired workQueueId focus is ignored; activation no longer depends on it.
  const commandActivateByQuery = await fetch(`${commandsEndpoint}/bots_activate?id=remote-bot&workQueueId=1`, {
    headers: commandHeaders,
  });
  assert.equal(commandActivateByQuery.status, 200);
  assert.deepEqual(botOperations.slice(-2).map(({ id, options }) => [id, options?.workQueueId]), [
    ['remote-bot', undefined],
    ['remote-bot', undefined],
  ]);

  assert.equal((await fetch(`${commandsEndpoint}/bots_activate`, {
    method: 'POST',
    headers: commandHeaders,
    body: '[1]',
  })).status, 400);

  const quickInvoke = await fetch(`${commandsEndpoint}/quick_chat_invoke`, {
    method: 'POST',
    headers: commandHeaders,
    body: JSON.stringify({ prompt: 'Hello quick' }),
  });
  assert.equal(quickInvoke.status, 200);
  assert.deepEqual(await quickInvoke.json(), {
    text: 'Quick answer',
    model: 'test:model',
    toolCalls: [{ name: 'read_file', status: 'completed' }],
    attachments: [{ id: 'a1', kind: 'image_url', name: 'image.png' }],
    usage: { totalTokens: 12 },
  });
  const quickInvokeByQuery = await fetch(`${commandsEndpoint}/quick_chat_invoke?prompt=Hi&model_name=test:model`, {
    headers: commandHeaders,
  });
  assert.equal((await quickInvokeByQuery.json()).text, 'Quick answer');
  assert.deepEqual(quickChatInvocations, [
    { text: 'Hello quick', model: undefined },
    { text: 'Hi', model: 'test:model' },
  ]);
  const quickFailure = await fetch(`${commandsEndpoint}/quick_chat_invoke`, {
    method: 'POST',
    headers: commandHeaders,
    body: JSON.stringify({ prompt: 'fail' }),
  });
  assert.equal(quickFailure.status, 400);
  assert.deepEqual(await quickFailure.json(), { error: 'Provider failed' });
  assert.equal((await fetch(`${commandsEndpoint}/quick_chat_invoke`, {
    method: 'POST',
    headers: commandHeaders,
    body: '{}',
  })).status, 400);

  const rpcHttpEndpoint = `http://127.0.0.1:${server.port}/rpc`;
  assert.equal((await fetch(rpcHttpEndpoint, { method: 'POST' })).status, 426);
  const socketInboxes = new WeakMap();
  const openSocket = (path, key = apiKey, protocols = [ORPC_PROTOCOL]) => new Promise((resolveSocket, rejectSocket) => {
    const options = key === null ? {} : { headers: { Authorization: `Bearer ${key}` } };
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, protocols, options);
    const inbox = { events: [], waiters: [] };
    socketInboxes.set(socket, { peer: null, inbox });
    const peer = new OrpcPeer({
      send: (frame) => socket.send(Buffer.from(frame)),
      isOpen: () => socket.readyState === WebSocket.OPEN,
      bufferedAmount: () => socket.bufferedAmount,
      onRequest: (method, content) => {
        const event = { method: method.replace('.', ':'), ...JSON.parse(textDecoder.decode(content)) };
        const waiter = inbox.waiters.shift();
        if (waiter) waiter.resolve(event);
        else inbox.events.push(event);
        return textEncoder.encode('OK');
      },
    });
    socketInboxes.get(socket).peer = peer;
    socket.on('message', (data, isBinary) => {
      if (isBinary) peer.receive(new Uint8Array(data));
    });
    socket.once('open', () => resolveSocket(socket));
    socket.once('error', rejectSocket);
    // A socket may emit another error after its promise settled (for example 1009 during the
    // oversized-payload check); without a remaining listener that EventEmitter throw becomes a
    // silent uncaught exception under Electron and the run hangs without output.
    socket.on('error', () => {});
  });
  const closeSocket = (socket) => new Promise((resolveClose) => {
    socket.once('close', resolveClose);
    socket.close();
  });
  const callRpcRaw = (socket, method, contentBytes) => socketInboxes.get(socket).peer
    .call(method.replace(':', '.'), contentBytes)
    .then((bytes) => JSON.parse(textDecoder.decode(bytes)));
  const callRpc = (socket, method, params, { operationId = crypto.randomUUID(), expiresAt = Date.now() + 60_000 } = {}) => callRpcRaw(
    socket,
    method,
    textEncoder.encode(JSON.stringify({ operationId, expiresAt, params })),
  );
  const nextSocketEvent = (socket) => {
    const { inbox } = socketInboxes.get(socket);
    if (inbox.events.length > 0) return Promise.resolve(inbox.events.shift());
    return new Promise((resolveEvent) => inbox.waiters.push({ resolve: resolveEvent }));
  };
  const pairEndpoint = new URL('/rpc/pair', endpoint);
  const exchange = (code) => fetch(pairEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  assert.equal((await fetch(pairEndpoint)).status, 405);
  assert.throws(() => server.createAviAppPairingCode('expired'));
  const oldPair = server.createAviAppPairingCode(pairingKey.id);
  const pair = server.createAviAppPairingCode(pairingKey.id);
  assert.match(pair.code, /^[A-Za-z0-9_-]{32}$/);
  assert.equal((await exchange(oldPair.code)).status, 401);
  await assert.rejects(openSocket('/rpc', pair.code));
  const responses = await Promise.all([exchange(pair.code), exchange(pair.code)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 401]);
  const success = responses.find((response) => response.ok);
  assert.equal(success.headers.get('cache-control'), 'no-store');
  const session = await success.json();
  assert.equal(session.expiresAt, Date.parse(pairingKey.expiresAt));
  assert.equal(pairingKey.aviAppSessions.length, 1);
  assert.equal(pairingKey.aviAppSessions[0].digest, createHash('sha256').update(session.token).digest('hex'));
  const appHeaders = { Authorization: `Bearer ${session.token}` };
  for (const path of ['/mcp', '/commands/bots_list', '/api/info']) {
    assert.equal((await fetch(new URL(path, endpoint), { headers: appHeaders })).status, 401);
  }
  await assert.rejects(openSocket('/rpc', session.token, []));
  const appSocket = await openSocket('/rpc', session.token);
  assert.equal((await callRpc(appSocket, 'rpc:discover')).result.scope, 'global');
  const appStream = await openSocket('/rpc/conversations/streams/rpc-thread', null, [
    ORPC_PROTOCOL,
    `avi-api-key.${Buffer.from(session.token).toString('base64url')}`,
  ]);
  assert.equal((await callRpc(appStream, 'rpc:discover')).result.scope, 'conversation');
  await closeSocket(appStream);
  const disconnected = new Promise((resolveClose) => appSocket.once('close', resolveClose));
  pairingKey.aviAppSessions = [];
  server.disconnectAviApp(pairingKey.id);
  await disconnected;
  await assert.rejects(openSocket('/rpc', session.token));

  await assert.rejects(openSocket('/rpc', expiredApiKey));
  // The avi-orpc-draft2 subprotocol is mandatory even when the Authorization header carries the key.
  await assert.rejects(openSocket('/rpc', apiKey, []));
  const browserProtocols = [
    ORPC_PROTOCOL,
    `avi-api-key.${Buffer.from(apiKey).toString('base64url')}`,
  ];
  const browserSocket = await openSocket('/rpc', null, browserProtocols);
  assert.equal(browserSocket.protocol, ORPC_PROTOCOL);
  assert.equal(browserSocket.protocol.includes(Buffer.from(apiKey).toString('base64url')), false);
  await closeSocket(browserSocket);
  await assert.rejects(openSocket('/rpc', null, [
    ORPC_PROTOCOL,
    `avi-api-key.${Buffer.from('invalid').toString('base64url')}`,
  ]));
  await assert.rejects(openSocket('/rpc', null, [
    ORPC_PROTOCOL,
    `avi-api-key.${Buffer.from(expiredApiKey).toString('base64url')}`,
  ]));
  await assert.rejects(openSocket('/rpc', null, [
    `avi-api-key.${Buffer.from(apiKey).toString('base64url')}`,
  ]));

  const globalSocket = await openSocket('/rpc');
  const globalDiscovery = (await callRpc(globalSocket, 'rpc:discover')).result;
  assert.equal(globalDiscovery.appVersion, JSON.parse(readFileSync(resolve('package.json'), 'utf8')).version);
  assert.deepEqual(globalDiscovery.webDesktop, { path: '/desktop/', pairing: 'desktop-only', version: 1 });
  assert.deepEqual(globalDiscovery.profile, { id: 'default', name: 'Default', color: null });
  assert.deepEqual(globalDiscovery.versions, {
    core: 2,
    rpc: 1,
    mcp: {
      latest: '2025-11-25',
      supported: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'],
    },
  });
  assert.deepEqual(globalDiscovery.transport, {
    protocol: ORPC_PROTOCOL,
    framing: 'complete-frame',
    limits: ORPC_LIMITS,
  });
  assert.equal(globalDiscovery.scope, 'global');
  assert.deepEqual(globalDiscovery.capabilities, [
    'acknowledged-events', 'models', 'folders', 'conversations', 'bots', 'sidebar-status', 'tags', 'app-updates',
  ]);
  assert.deepEqual(globalDiscovery.methods, [
    'app:check-for-updates', 'app:install-update', 'app:update-state',
    'bots:activate', 'bots:clear-thread', 'bots:create', 'bots:delete', 'bots:full-reset',
    'bots:list', 'bots:remove-priority-item', 'bots:reorder', 'bots:reorder-priority-queue', 'bots:save-instructions', 'bots:save-routines', 'bots:save-settings', 'bots:settings',
    'bots:snooze', 'bots:snooze-one', 'bots:statistics', 'bots:update',
    'composer-draft:get', 'composer-draft:save',
    'conversations:archive', 'conversations:create', 'conversations:delete',
    'conversations:fork', 'conversations:list', 'conversations:search', 'conversations:set-tags',
    'conversations:update', 'folders:list', 'folders:save-color', 'folders:threads', 'models:list',
    'remote:state', 'rpc:discover', 'rubber-ducks:list', 'server:info', 'shortcuts:list', 'shortcuts:save',
    'side-chats:close', 'side-chats:create', 'side-chats:list',
    'sidebar:mark-seen', 'sidebar:status', 'subagents:list', 'tags:list', 'tags:save',
    'task-scheduler:cancel-task', 'task-scheduler:create-recurring-job', 'task-scheduler:delete-recurring-job',
    'task-scheduler:delete-task', 'task-scheduler:list-recurring-jobs', 'task-scheduler:list-tasks',
    'task-scheduler:schedule-task', 'task-scheduler:update-recurring-job', 'task-scheduler:view-recurring-job',
    'task-scheduler:view-task',
    'workspaces:get', 'workspaces:save',
  ]);
  assert.deepEqual((await callRpc(globalSocket, 'server:info', { path: '/untrusted' })).result, {
    activeProfileId: 'default',
    profiles: [
      { id: 'default', name: 'Default', color: null, running: true },
      { id: 'other', name: 'Work', color: '#009900', running: false },
    ],
    mcpServers: [{ name: 'Search', enabled: true, status: 'ready', toolCount: 2 }],
    skills: [{ name: 'Review', scope: 'global', userInvocable: false }],
  });
  failServerInfo = true;
  assert.deepEqual((await callRpc(globalSocket, 'server:info')).error, {
    code: -32603,
    message: 'Server information unavailable',
  });
  failServerInfo = false;
  assert.deepEqual((await callRpc(globalSocket, 'models:list')).result, {
    models: [{
      id: 'test:model',
      name: 'Test model',
      reasoning: ['low', 'high'],
    }],
    lastModel: 'test:model',
    defaultModels: preferences.defaultModels,
    messageDeliveryMode: 'steer',
  });
  assert.deepEqual((await callRpc(globalSocket, 'conversations:list')).result, [{ id: 'rpc-thread', needsAttention: true }]);
  assert.deepEqual((await callRpc(globalSocket, 'tags:list')).result, {
    tags: [{ id: 'review', name: 'Review', color: '#e3b341' }],
  });
  assert.deepEqual((await callRpc(globalSocket, 'tags:save', { tags: [{ id: 'kept', name: 'Kept', color: '#FFAA00' }] })).result, {
    tags: [{ id: 'kept', name: 'Kept', color: '#FFAA00' }],
  });
  assert.deepEqual((await callRpc(globalSocket, 'sidebar:status')).result, {
    runningConversationIds: ['rpc-thread'],
    approvalPendingConversationIds: [],
    inputPendingConversationIds: [],
    semaphoreWaitingConversationIds: [],
    completedUnseenConversationIds: [],
  });
  assert.deepEqual((await callRpc(globalSocket, 'sidebar:mark-seen', { conversationId: 'rpc-thread' })).result, {
    completedUnseenConversationIds: [],
  });
  assert.deepEqual(seenConversations, ['rpc-thread']);
  const importantBotConversation = database.createConversation({ conversationType: 'bot' });
  const importantBot = database.createBot({
    name: 'Important test bot',
    iconSeed: 'important-test-bot',
    model: 'test:model',
    activationWindow: {},
    conversationId: importantBotConversation.id,
  });
  database.incrementBotImportantUnread(importantBot.conversationId);
  assert.equal(database.getBot(importantBot.id).importantUnreadCount, 1);
  server.markSeen(importantBot.conversationId);
  assert.equal(database.getBot(importantBot.id).importantUnreadCount, 0, 'viewing the chat clears important unread messages');
  server.markSeen('rpc-thread');
  assert.deepEqual(seenConversations, ['rpc-thread'], 'desktop acknowledgements must not echo to the renderer');
  assert.deepEqual(server.sidebarStatus().completedUnseenConversationIds, []);
  assert.equal(typeof database.getConversation(importantBot.conversationId).lastSeenAt, 'string', 'view acknowledgements expose the unread-divider cursor');

  const failedThread = database.createConversation({ title: 'Failed thread' });
  const failedMessage = database.insertMessage({
    conversationId: failedThread.id,
    role: 'assistant',
    status: 'error',
  });
  assert.equal(database.getConversation(failedThread.id).needsAttention, true);
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  server.markSeen(failedThread.id);
  assert.equal(database.getConversation(failedThread.id).needsAttention, false, 'seen attention must persist');
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  database.updateMessage(failedMessage.id, { status: 'error' });
  assert.equal(database.getConversation(failedThread.id).needsAttention, true, 'newer failures must surface again');
  database.updateMessage(failedMessage.id, { status: 'aborted', stoppedByUser: true });
  assert.equal(database.getConversation(failedThread.id).needsAttention, false, 'manual stops must not need attention');

  const interruptedThread = database.createConversation({ title: 'Interrupted thread' });
  database.insertMessage({
    conversationId: interruptedThread.id,
    role: 'assistant',
    status: 'streaming',
  });
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  server.markSeen(interruptedThread.id);
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  database.abortInterruptedMessages();
  assert.equal(
    database.getConversation(interruptedThread.id).needsAttention,
    true,
    'runs interrupted by an app restart must need attention',
  );
  assert.match((await callRpc(globalSocket, 'sidebar:mark-seen', {})).error.data.message, /^sidebar:mark-seen requires/);
  for (const listener of chatEventListeners) {
    listener({ type: 'run-state', conversationId: 'tracker-thread', running: false });
  }
  assert.deepEqual(
    (await callRpc(globalSocket, 'sidebar:status')).result.completedUnseenConversationIds,
    ['tracker-thread'],
  );
  for (const listener of chatEventListeners) {
    listener({ type: 'run-state', conversationId: 'tracker-thread', running: true });
    listener({ type: 'run-state', conversationId: 'tracker-thread', running: false, sleeping: true });
  }
  assert.deepEqual((await callRpc(globalSocket, 'sidebar:status')).result.completedUnseenConversationIds, []);
  for (const listener of chatEventListeners) {
    listener({ type: 'run-state', conversationId: 'tracker-thread', running: false });
  }
  assert.deepEqual((await callRpc(globalSocket, 'sidebar:mark-seen', { conversationId: 'tracker-thread' })).result, {
    completedUnseenConversationIds: [],
  });
  assert.deepEqual(await callRpc(globalSocket, 'chat:stop'), {
    error: { code: -32601, message: 'Method not found' },
  });

  const textFrameSocket = await openSocket('/rpc');
  const textFrameClose = new Promise((resolveClose) => textFrameSocket.once('close', resolveClose));
  textFrameSocket.send('x');
  assert.equal(await textFrameClose, 1002, 'text frames must close the socket because ORPC requires binary messages');

  const oversizedSocket = await openSocket('/rpc');
  const oversizedClose = new Promise((resolveClose) => oversizedSocket.once('close', resolveClose));
  oversizedSocket.send(Buffer.alloc(1024 * 1024 + 1));
  assert.equal(await oversizedClose, 1009);

  const cancelledEventSocket = await openSocket('/rpc/conversations/streams/cancelled-event-thread');
  await nextSocketEvent(cancelledEventSocket);
  const eventRejected = new Promise((resolveRejected) => {
    socketInboxes.get(cancelledEventSocket).peer.onError = resolveRejected;
  });
  socketInboxes.get(cancelledEventSocket).peer.onRequest = () => {
    throw new Error('Event expired while the client was suspended.');
  };
  for (const listener of chatEventListeners) {
    listener({ type: 'message', conversationId: 'cancelled-event-thread', message: { id: 'expired' } });
  }
  assert.match((await eventRejected).message, /Event expired/);
  assert.ok((await callRpc(cancelledEventSocket, 'rpc:discover')).result);
  assert.equal(cancelledEventSocket.readyState, WebSocket.OPEN, 'a cancelled event must not close the channel');
  await closeSocket(cancelledEventSocket);

  const streamSocket = await openSocket('/rpc/conversations/streams/rpc-thread');
  const readyEvent = await nextSocketEvent(streamSocket);
  assert.ok(/^[A-Za-z0-9_-]{16,64}$/.test(readyEvent.eventId), 'server events must carry an event id');
  assert.ok(Number.isSafeInteger(readyEvent.expiresAt) && readyEvent.expiresAt > Date.now(), 'server events must carry a future deadline');
  assert.deepEqual(readyEvent.params, {
    sequence: 0,
    conversationId: 'rpc-thread',
    recoveryMethod: 'conversations:context',
  });
  const conversationDiscovery = (await callRpc(streamSocket, 'rpc:discover')).result;
  assert.equal(conversationDiscovery.scope, 'conversation');
  assert.ok(!conversationDiscovery.methods.includes('server:info'));
  assert.equal((await callRpc(streamSocket, 'server:info')).error.code, -32601);
  assert.ok(conversationDiscovery.methods.includes('chat:send-queued-immediately'));
  assert.ok(!globalDiscovery.methods.includes('chat:send-queued-immediately'));
  assert.ok(conversationDiscovery.methods.includes('conversations:tool-call-details'));
  assert.ok(conversationDiscovery.capabilities.includes('acknowledged-events'));
  assert.ok(conversationDiscovery.capabilities.includes('tool-call-details'));
  const firstMessagePage = (await callRpc(streamSocket, 'conversations:messages', { limit: 2 })).result;
  assert.deepEqual(firstMessagePage.messages.map((message) => message.id), ['message-2', 'message-3']);
  assert.equal(firstMessagePage.hasMore, true);
  assert.deepEqual((await callRpc(streamSocket, 'conversations:messages', { limit: 2, cursor: firstMessagePage.cursor })).result, {
    messages: [{ id: 'message-1', conversationId: 'rpc-thread' }],
    cursor: null,
    hasMore: false,
  });
  assert.deepEqual((await callRpc(streamSocket, 'conversations:context', { limit: 2 })).result, {
    conversation: { id: 'rpc-thread' },
    composer: {
      conversationId: 'rpc-thread',
      permissionMode: 'approve_for_me',
      model: 'test:model',
      reasoningEffort: null,
      workMode: null,
      ultraMode: false,
      draftText: '',
      attachments: [],
    },
    contextUsage: { tokens: 1200, limit: 128000 },
  });
  assert.match(
    (await callRpc(streamSocket, 'conversations:messages', { bogus: 1 })).error.data.message,
    /^Unsupported pagination parameter: bogus\.$/,
  );
  assert.deepEqual((await callRpc(streamSocket, 'conversations:tool-call-details', { messageId: 'message-3', segmentId: 'tool-call-1' })).result, {
    conversationId: 'rpc-thread',
    messageId: 'message-3',
    segmentId: 'tool-call-1',
    argumentsText: '{"path":"src/main.js"}',
    hasResult: true,
    resultText: 'file contents',
    mediaContent: [],
  });
  assert.match(
    (await callRpc(streamSocket, 'conversations:tool-call-details', { messageId: 'message-3', segmentId: 'tool-call-1', path: 'C:\\Windows\\win.ini' })).error.data.message,
    /^Unsupported tool-call-details parameter: path\.$/,
  );
  assert.deepEqual((await callRpc(streamSocket, 'mentions:list', { query: 'src', folderPath: 'C:\\foreign' })).result, { paths: [], servers: [] });
  assert.deepEqual((await callRpc(streamSocket, 'context:commands')).result, [
    { id: 'workflow:review', type: 'workflow', name: 'review' },
    { id: 'skill:side', type: 'skill', name: 'side' },
  ]);
  assert.deepEqual((await callRpc(streamSocket, 'files:diff', { filePath: 'src/main.js', folderPath: 'C:\\foreign' })).result, {
    filePath: 'src/main.js',
    diff: '',
  });
  assert.deepEqual((await callRpc(streamSocket, 'attachments:read', { messageId: 'message-3', attachmentId: 'attachment-1', offset: 4 })).result, {
    messageId: 'message-3',
    attachmentId: 'attachment-1',
    conversationId: 'rpc-thread',
    offset: 4,
    data: '',
    hasMore: false,
  });
  assert.match(
    (await callRpc(streamSocket, 'attachments:read', { messageId: 'message-3', attachmentId: 'attachment-1', path: 'C:\\Windows\\win.ini' })).error.data.message,
    /^Unsupported attachments:read parameter: path\.$/,
  );
  assert.deepEqual((await callRpc(streamSocket, 'chat:send', { model: 'test:model', text: 'Plan this', workMode: 'plan', delayMinutes: 10, attachments: [] })).result, {
    conversation: { id: 'rpc-thread' },
    queued: false,
  });
  assert.ok(conversationDiscovery.methods.includes('chat:snooze-delayed'));
  assert.ok(!globalDiscovery.methods.includes('chat:snooze-delayed'));
  const snoozed = await callRpc(streamSocket, 'chat:snooze-delayed', { messageId: 'pending-1', minutes: 5 });
  assert.equal(snoozed.result.deliverAt, '2026-12-19T17:00:00.000Z');
  const immediate = await callRpc(streamSocket, 'chat:send-queued-immediately', { messageId: 'pending-1' });
  assert.equal(immediate.result.message.id, 'pending-1');
  const foreign = await callRpc(streamSocket, 'chat:send-queued-immediately', {
    conversationId: 'other-thread',
    messageId: 'pending-1',
  });
  assert.equal(foreign.error.data.message, 'The conversationId does not match the WebSocket conversation.');
  assert.deepEqual(await callRpc(streamSocket, 'chat:stop'), { result: true });
  assert.equal(
    (await callRpc(streamSocket, 'chat:send', { conversationId: 'other-thread', model: 'test:model', text: 'Wrong thread' })).error.data.message,
    'The conversationId does not match the WebSocket conversation.',
  );
  assert.equal(
    (await callRpc(streamSocket, 'chat:send', { model: 'test:model', text: 'Wrong goal', goalId: 'foreign-goal' })).error.data.message,
    'Set workMode to goal or use goals:start instead of supplying goalId.',
  );
  for (const method of ['tags:list', 'tags:save', 'sidebar:status', 'sidebar:mark-seen']) {
    assert.deepEqual(await callRpc(streamSocket, method), {
      error: { code: -32601, message: 'Method not found' },
    });
  }

  const streamedEvent = nextSocketEvent(streamSocket);
  for (const listener of chatEventListeners) {
    listener({ type: 'message', conversationId: 'other-thread', message: { id: 'ignored' } });
    listener({ type: 'message', conversationId: 'rpc-thread', message: { id: 'streamed' } });
  }
  const streamed = await streamedEvent;
  assert.equal(streamed.method, 'conversation:event');
  assert.deepEqual(streamed.params, {
    sequence: 1,
    conversationId: 'rpc-thread',
    event: { type: 'message', conversationId: 'rpc-thread', message: { id: 'streamed' } },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  assert.equal(socketInboxes.get(globalSocket).inbox.events.length, 0, 'global sockets must not receive conversation events');
  const inventoryOperations = [
    { channel: 'profiles:list', payload: undefined },
    { channel: 'mcp:state', payload: undefined },
    { channel: 'context:folder', payload: '/private/catalog' },
  ];
  assert.deepEqual(rpcOperations, [
    ...inventoryOperations,
    ...inventoryOperations,
    { channel: 'conversations:list', payload: undefined },
    { channel: 'tags:list', payload: undefined },
    { channel: 'tags:save', payload: { tags: [{ id: 'kept', name: 'Kept', color: '#FFAA00' }] } },
    { channel: 'conversations:messages', payload: { limit: 2, cursor: undefined, conversationId: 'rpc-thread' } },
    {
      channel: 'conversations:messages',
      payload: { limit: 2, cursor: firstMessagePage.cursor, conversationId: 'rpc-thread' },
    },
    { channel: 'conversations:context', payload: { limit: 2, cursor: undefined, conversationId: 'rpc-thread' } },
    {
      channel: 'conversations:tool-call-details',
      payload: { messageId: 'message-3', segmentId: 'tool-call-1', conversationId: 'rpc-thread' },
    },
    { channel: 'mentions:list', payload: { query: 'src', folderPath: 'C:\\rpc-project' } },
    { channel: 'context:commands', payload: 'C:\\rpc-project' },
    { channel: 'files:diff', payload: { filePath: 'src/main.js', folderPath: 'C:\\rpc-project' } },
    {
      channel: 'attachments:read',
      payload: {
        messageId: 'message-3',
        attachmentId: 'attachment-1',
        offset: 4,
        limit: undefined,
        conversationId: 'rpc-thread',
      },
    },
    {
      channel: 'chat:send',
      payload: {
        model: 'test:model',
        text: 'Plan this',
        delayMinutes: 10,
        workMode: 'plan',
        attachments: [],
        conversationId: 'rpc-thread',
      },
    },
    {
      channel: 'chat:snooze-delayed',
      payload: { conversationId: 'rpc-thread', messageId: 'pending-1', minutes: 5 },
    },
    {
      channel: 'chat:send-queued-immediately',
      payload: { conversationId: 'rpc-thread', messageId: 'pending-1' },
    },
    { channel: 'chat:stop', payload: 'rpc-thread' },
  ]);
  for (const method of ['app:update-state', 'app:check-for-updates', 'app:install-update']) {
    assert.deepEqual((await callRpc(globalSocket, method)).result, {
      status: method === 'app:install-update' ? 'installing' : 'available', available: true,
    });
    assert.deepEqual(rpcOperations.at(-1), { channel: method, payload: undefined });
    assert.equal((await callRpc(streamSocket, method)).error.code, -32601);
  }

  assert.equal(
    (await callRpcRaw(globalSocket, 'rpc.discover', textEncoder.encode('{broken'))).error.code,
    -32700,
  );
  const wav = Buffer.from('524946462c00000057415645666d74201000000001000100803e0000007d00000200100064617461080000000000ff7f00800000', 'hex');
  const recording = {
    id: 'voice',
    name: 'voice.wav',
    kind: 'input_audio',
    mime: 'audio/wav',
    format: 'wav',
    size: wav.length,
    base64: wav.toString('base64'),
  };
  const sendRecording = (attachment) => callRpc(streamSocket, 'chat:send', {
    model: 'test:model', text: '', attachments: [attachment],
  });
  assert.equal((await sendRecording(recording)).result.queued, false);
  const { normalizeAttachmentsForModel } = await import('../src/main/files.js');
  const { aivaxProviderType } = await import('../src/providers/aivax.js');
  const capabilities = { audio: true };
  const { payload } = rpcOperations.at(-1);
  const attachments = await normalizeAttachmentsForModel(payload.attachments, capabilities);
  const message = database.messageToApiBlock({ role: 'user', content: payload.text, attachments }, capabilities);
  const body = await aivaxProviderType.createBody({
    provider: {},
    model: { id: payload.model, modelId: 'model', capabilities },
    messages: [message],
    tools: [],
    toolHistory: [],
  });
  assert.deepEqual(body.messages.find((item) => item.role === 'user').content, [{
    type: 'input_audio',
    input_audio: { data: recording.base64, format: 'wav' },
  }]);
  const beforeInvalidAudio = rpcOperations.length;
  for (const invalid of [
    { format: 'mp3', mime: 'audio/mpeg' },
    { base64: Buffer.alloc(wav.length).toString('base64') },
    { size: 1 },
    { base64: wav.subarray(0, 48).toString('base64'), size: 48 },
    { base64: `${recording.base64}!` },
  ]) {
    assert.match((await sendRecording({ ...recording, ...invalid })).error.data.message, /Invalid WAV/);
  }
  assert.equal(rpcOperations.length, beforeInvalidAudio);

  const dispatchBeforeTokens = rpcOperations.length;
  assert.equal(
    (await callRpcRaw(globalSocket, 'rpc.discover', textEncoder.encode(JSON.stringify({ operationId: 'short-token', expiresAt: Date.now() + 60_000 })))).error.message,
    'Invalid or expired operation token',
  );
  assert.equal(
    (await callRpcRaw(globalSocket, 'rpc.discover', textEncoder.encode(JSON.stringify({ operationId: crypto.randomUUID(), expiresAt: Date.now() - 1_000 })))).error.message,
    'Invalid or expired operation token',
  );
  assert.equal(
    (await callRpcRaw(globalSocket, 'rpc.discover', textEncoder.encode(JSON.stringify({ operationId: crypto.randomUUID(), expiresAt: Date.now() + 300_000 })))).error.message,
    'Invalid or expired operation token',
  );
  assert.equal(rpcOperations.length, dispatchBeforeTokens, 'requests rejected before the journal must not dispatch');

  const idempotentTags = [{ id: 'idempotent', name: 'Idempotent', color: '#101010' }];
  const idempotentOperation = crypto.randomUUID();
  const idempotentExpiresAt = Date.now() + 60_000;
  const dispatchBeforeIdempotency = rpcOperations.length;
  const firstAttempt = await callRpc(globalSocket, 'tags:save', { tags: idempotentTags }, { operationId: idempotentOperation, expiresAt: idempotentExpiresAt });
  const secondAttempt = await callRpc(globalSocket, 'tags:save', { tags: idempotentTags }, { operationId: idempotentOperation, expiresAt: idempotentExpiresAt });
  assert.deepEqual(firstAttempt.result, { tags: idempotentTags });
  assert.deepEqual(secondAttempt, firstAttempt);
  assert.equal(rpcOperations.length, dispatchBeforeIdempotency + 1, 'a repeated operation token must dispatch exactly once');

  const replaySocket = await openSocket('/rpc');
  const replayAttempt = await callRpc(replaySocket, 'tags:save', { tags: idempotentTags }, { operationId: idempotentOperation, expiresAt: idempotentExpiresAt });
  assert.deepEqual(replayAttempt, firstAttempt);
  assert.equal(rpcOperations.length, dispatchBeforeIdempotency + 1, 'the journal must replay across connections with the same identity');
  await closeSocket(replaySocket);

  assert.deepEqual(
    await callRpc(globalSocket, 'tags:save', { tags: [{ id: 'other' }] }, { operationId: idempotentOperation, expiresAt: idempotentExpiresAt }),
    { error: { code: -32600, message: 'Operation token conflict' } },
  );
  assert.deepEqual(
    await callRpc(globalSocket, 'tags:save', { tags: idempotentTags }, { operationId: crypto.randomUUID(), expiresAt: Date.now() - 1_000 }),
    { error: { code: -32600, message: 'Invalid or expired operation token' } },
  );

  // Mirrors the server journal key derivation to plant a reservation that never completed, as if
  // the process had restarted between reserve and complete.
  const strandedOperation = crypto.randomUUID();
  const strandedExpiresAt = Date.now() + 60_000;
  const socketIdentity = createHash('sha256').update(apiKey).digest('hex');
  const strandedId = createHash('sha256').update(JSON.stringify([socketIdentity, 'global', '', strandedOperation])).digest('hex');
  const strandedFingerprint = createHash('sha256')
    .update('tags.save')
    .update('\n')
    .update(JSON.stringify({ operationId: strandedOperation, expiresAt: strandedExpiresAt, params: undefined }))
    .digest('hex');
  database.remoteOperationStatements.reserve.run(strandedId, strandedFingerprint, strandedExpiresAt);
  const dispatchBeforeStranded = rpcOperations.length;
  const strandedAttempt = await callRpc(globalSocket, 'tags:save', undefined, { operationId: strandedOperation, expiresAt: strandedExpiresAt });
  assert.equal(strandedAttempt.error.code, 'OUTCOME_UNKNOWN');
  assert.equal(rpcOperations.length, dispatchBeforeStranded, 'a persisted reservation must not re-dispatch');

  const concurrentNames = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
  const dispatchBeforeConcurrent = rpcOperations.length;
  const concurrentResults = await Promise.all(concurrentNames.map((name) => callRpc(globalSocket, 'tags:save', {
    tags: [{ id: name, name: `Tag ${name}`, color: '#FFFFFF' }],
  })));
  for (const [index, name] of concurrentNames.entries()) {
    assert.deepEqual(
      concurrentResults[index].result,
      { tags: [{ id: name, name: `Tag ${name}`, color: '#FFFFFF' }] },
      `concurrent response ${index} must correlate with its own ORPC frame id`,
    );
  }
  assert.equal(rpcOperations.length, dispatchBeforeConcurrent + concurrentNames.length);

  await closeSocket(globalSocket);
  await closeSocket(streamSocket);

  const occupied = createServer((_request, response) => response.end('occupied'));
  await new Promise((resolveListen) => occupied.listen(0, '127.0.0.1', resolveListen));
  try {
    await assert.rejects(server.start(occupied.address().port));
    assert.equal(String(server.port), new URL(endpoint).port);
    const restoredStatus = await new Promise((resolveRequest, rejectRequest) => {
      const restoredRequest = request(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        agent: false,
      }, (response) => {
        response.resume();
        response.once('end', () => resolveRequest(response.statusCode));
      });
      restoredRequest.once('error', rejectRequest);
      restoredRequest.end();
    });
    assert.notEqual(restoredStatus, 401);
  } finally {
    await new Promise((resolveClose, rejectClose) => occupied.close((error) => (
      error ? rejectClose(error) : resolveClose()
    )));
  }

  console.log('Remote MCP tests passed.');
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await server.close();
  database.closeDatabase();
  rmSync(resolvedProfile, { recursive: true, force: true });
}
process.exit(failure ? 1 : 0);
