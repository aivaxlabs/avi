import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import { OrpcPeer, ORPC_PROTOCOL } from '../src/shared/orpc.js';

const timestamp = `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`;
const testRoot = join(tmpdir(), '.avi', 'visualizations', timestamp, 'bot-core-api');
mkdirSync(testRoot, { recursive: true });
const profile = mkdtempSync(join(testRoot, 'profile-'));
process.env.USERPROFILE = profile;

let database;
let runtime;
let server;
let socket;
try {
  database = await import('../src/main/database.js');
  database.setBotSettings({ chatMode: 'complete' });
  const { BotManager } = await import('../src/main/bot-manager.js');
  const { PluginRuntime } = await import('../src/main/plugin-runtime.js');
  const { createPluginDomainApi } = await import('../src/main/plugin-domain-api.js');
  const requests = [];
  const manager = new BotManager();
  manager.attachChatRunner({
    runs: new Map(),
    async send(request) {
      requests.push(request);
      return { message: { id: `reply-${requests.length}` }, queued: true };
    },
  });
  runtime = new PluginRuntime({
    pluginsDir: join(profile, 'plugins'),
    services: {
      botManager: manager,
      createDomainApi: createPluginDomainApi,
    },
  });
  const avi = await runtime.activate({
    id: 'bot-core-test',
    capabilities: ['bots.read', 'bots.manage', 'bots.readState'],
  });
  const handle = await avi.bots.create({
    name: 'Activity test',
    model: 'test:model',
    permissionMode: 'full_access',
    workingFolder: join(profile, 'workspace'),
    enabled: false,
  });
  const bot = await handle.getSnapshot();
  assert.equal(bot.permissionMode, 'full_access');
  assert.equal((await handle.update({ permissionMode: 'approve_for_me' })).permissionMode, 'approve_for_me');
  assert.equal((await handle.update({ permissionMode: 'full_access' })).permissionMode, 'full_access');
  assert.equal((await handle.getSnapshot()).permissionMode, 'full_access');
  assert.equal(handle.workState, undefined);
  assert.equal(handle.inbox, undefined);
  assert.equal(handle.approvals, undefined);
  assert.deepEqual(await handle.activity.list(), []);

  const { dynamicContextInjectors } = await import('../src/main/context-injection.js');
  const botContext = () => dynamicContextInjectors.get('bot')({ bot: manager.describeInvocationBot(bot.conversationId) });
  assert.doesNotMatch(botContext(), /## Other bots/);
  const reviewBot = await avi.bots.create({
    name: 'Reviewer',
    description: 'Checks <reports>\nand invoices.',
    instructions: 'Private reviewer instructions',
    workingFolder: join(profile, 'review'),
    model: 'test:model',
  });
  const reviewer = await reviewBot.getSnapshot();
  const context = botContext();
  assert.ok(context.includes(`- Reviewer [enabled]\n  Checks &lt;reports&gt; and invoices.\n  Thread id: ${reviewer.conversationId}`));
  assert.ok(!context.includes(bot.conversationId));
  assert.doesNotMatch(context, /Private reviewer instructions/);
  const collaboration = /proactively use chat_send_prompt/;
  assert.match(context, collaboration);
  database.setBotSettings({ botCollaboration: false });
  assert.doesNotMatch(botContext(), collaboration);
  assert.ok(botContext().includes(`Thread id: ${reviewer.conversationId}`));
  database.setBotSettings({ botCollaboration: true, proactiveActivations: 'disabled' });
  assert.match(botContext(), collaboration);
  await reviewBot.pause();
  assert.ok(botContext().includes('- Reviewer [sleeping]'));
  assert.doesNotMatch(botContext(), collaboration);
  await reviewBot.update({ enabled: false });
  const withoutReviewer = botContext();
  assert.doesNotMatch(withoutReviewer, /## Other bots|Reviewer|Checks &lt;reports&gt;/);
  assert.ok(!withoutReviewer.includes(reviewer.conversationId));
  await reviewBot.update({ enabled: true, description: '' });
  assert.ok(botContext().includes(`  Thread id: ${reviewer.conversationId}`));
  await reviewBot.delete();
  assert.doesNotMatch(botContext(), /## Other bots/);

  const tools = manager.getBotRuntimeContext(bot.conversationId).tools;
  const dataFolder = join(bot.workingFolder, '.avi-bots', bot.id);
  writeFileSync(join(dataFolder, 'activity.json'), '[{"legacy":true}]');
  assert.deepEqual((await manager.listBotDataByBot())[bot.id].errors, { activity: null });
  assert.equal(readFileSync(join(dataFolder, 'activity.json'), 'utf8'), '[{"legacy":true}]');
  writeFileSync(join(dataFolder, 'diary.json'), '{}');
  const partial = (await manager.listBotDataByBot())[bot.id];
  assert.deepEqual(partial.activity, []);
  assert.match(partial.errors.activity, /Invalid diary.json/);
  assert.match(partial.error, /^Activity: /);
  await assert.rejects(handle.activity.list(), (error) => error.code === 'CONFLICT');
  writeFileSync(join(dataFolder, 'diary.json'), '[]');

  await tools.find((tool) => tool.name === 'bot_activity_append').execute({
    title: 'I exported Acme invoices',
    description: 'I exported the approved invoices as CSV and verified their totals.',
    category: 'completed',
  });
  const activity = await handle.activity.list();
  assert.equal(activity.length, 1);
  assert.equal(activity[0].category, 'completed');
  activity[0].title = 'Mutated snapshot';
  assert.equal((await handle.activity.list())[0].title, 'I exported Acme invoices');

  const restrictedApi = await runtime.activate({
    id: 'bot-core-readonly',
    capabilities: ['bots.read', 'bots.readState'],
  });
  const restricted = await restrictedApi.bots.get(bot.id);
  assert.equal((await restricted.activity.list()).length, 1);
  const metadataApi = await runtime.activate({ id: 'bot-core-metadata', capabilities: ['bots.read'] });
  const metadata = await metadataApi.bots.get(bot.id);
  await assert.rejects(metadata.activity.list(), { code: 'CAPABILITY_REQUIRED' });

  const { RemoteMcpServer } = await import('../src/main/remote-mcp-server.js');
  server = new RemoteMcpServer({
    subscribeChatEvents: () => () => {},
    getApiKeys: () => [{ value: 'bot-activity-test-key', expiresAt: null }],
    invokeApplicationRequest: async (channel) => {
      throw new Error(`Unexpected test channel: ${channel}`);
    },
  });
  await server.start(0);
  socket = new WebSocket(`ws://127.0.0.1:${server.port}/rpc`, ORPC_PROTOCOL, { headers: { Authorization: 'Bearer bot-activity-test-key' } });
  await once(socket, 'open');
  const peer = new OrpcPeer({
    integrity: true,
    send: (frame) => socket.send(Buffer.from(frame)),
    isOpen: () => socket.readyState === WebSocket.OPEN,
    bufferedAmount: () => socket.bufferedAmount,
  });
  socket.on('message', (data, isBinary) => {
    if (isBinary) peer.receive(data);
  });
  socket.once('close', () => peer.terminate());
  const rpc = async (method, params) => JSON.parse(new TextDecoder().decode(await peer.call(
    method.replace(':', '.'),
    new TextEncoder().encode(JSON.stringify({
      operationId: randomUUID(),
      expiresAt: Date.now() + 60_000,
      params,
    })),
  )));
  const discovery = await rpc('rpc:discover');
  assert.ok(!discovery.result.methods.includes('bots:reply-pendency'));
  assert.ok(!discovery.result.methods.includes('bots:complete-pendency'));
  assert.ok(!discovery.result.methods.includes('bots:resolve-approval'));
  assert.ok(!discovery.result.methods.includes('bots:update-work-item'));
  assert.ok(!discovery.result.methods.includes('bots:remove-priority-item'));
  assert.ok(!discovery.result.methods.includes('bots:reorder-priority-queue'));
  assert.equal((await rpc('bots:reply-pendency', { botId: bot.id })).error.code, -32601);
  assert.equal((await rpc('bots:remove-priority-item', { botId: bot.id, itemId: 'missing' })).error.code, -32601);

  await handle.delete();
  await assert.rejects(handle.activity.list(), { code: 'NOT_FOUND' });
  console.log('Bot Core API tests passed.');
} finally {
  socket?.terminate();
  await server?.close();
  for (const id of ['bot-core-test', 'bot-core-readonly', 'bot-core-metadata']) {
    await runtime?.deactivate(id, 'test-complete');
  }
  database?.closeDatabase();
  rmSync(profile, { recursive: true, force: true });
}
process.exit(0);
