import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testProfile = mkdtempSync(join(tmpdir(), 'avi-bot-management-tools-test-'));
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = resolvedProfile;

let database;
let botManager;
try {
  database = await import('../src/main/database.js');
  const { BotManager } = await import('../src/main/bot-manager.js');
  const { CLIENT_TOOLS } = await import('../src/main/client-tools.js');
  const {
    getBot,
    getConversation,
    listAllConversations,
  } = database;
  const workspace = join(resolvedProfile, 'workspace');
  await mkdir(workspace, { recursive: true });

  const model = {
    id: 'test/model',
    name: 'Test model',
    reasoning: ['medium'],
  };
  const activationRequests = [];
  const administrativeSemaphoreCalls = [];
  let failNextActivation = false;
  let failNextReplySends = 0;
  const externalHolder = database.createConversation({
    title: 'External holder',
    model: model.id,
    projectPath: workspace,
  });
  const externalWaiter = database.createConversation({
    title: 'External waiter',
    model: model.id,
    projectPath: workspace,
  });
  const chatRunner = {
    runs: new Map([[externalHolder.id, {}]]),
    semaphores: {
      holdings: () => [],
      waitSnapshot: () => null,
      globalSnapshot: () => [{
        name: 'release-coordination',
        maxCount: 1,
        waitingCount: 1,
        holders: [{ conversationId: externalHolder.id, count: 1 }],
        queue: [{ conversationId: externalWaiter.id, position: 1 }],
      }],
    },
    releaseSemaphoreHolder: async (request) => {
      administrativeSemaphoreCalls.push({ action: 'release', ...request });
      return { ...request, released: 1, activated: 1, resumed: true };
    },
    releaseAllSemaphoreHolders: (name) => {
      administrativeSemaphoreCalls.push({ action: 'release-all', name });
      return { name, stopped: [externalHolder.id, externalWaiter.id] };
    },
    send: async (request) => {
      if (failNextActivation) {
        failNextActivation = false;
        throw new Error('Activation failed');
      }
      if (failNextReplySends > 0) {
        failNextReplySends -= 1;
        throw new Error('Delivery failed');
      }
      activationRequests.push(request);
      return { message: { id: `message-${activationRequests.length}` } };
    },
  };
  const updates = new EventEmitter();
  botManager = new BotManager({
    sendEvent(channel, payload) {
      if (channel === 'bots:event' && payload.type === 'bots:updated' && payload.botId) {
        updates.emit(payload.botId);
      }
    },
  });
  botManager.attachChatRunner(chatRunner);
  const context = {
    botManager,
    chatRunner,
    models: [model],
  };
  // Delivers the next waiting priority item through a regular priority activation.
  const deliverPriority = async (botId) => {
    const before = activationRequests.length;
    assert.equal(await botManager.activateBot(botId, { chained: true, admitted: true, force: true }), true);
    assert.equal(activationRequests.length, before + 1);
    chatRunner.runs.clear();
    return activationRequests.at(-1);
  };
  const tool = (name) => {
    const result = CLIENT_TOOLS.find((item) => item.name === name);
    assert.ok(result, `${name} must be registered`);
    return result;
  };

  const created = await tool('bots_create').execute({
    name: 'Release coordinator',
    description: ' Tracks releases.\r\nChecks deployments. ',
    model: model.id,
    workingFolder: workspace,
    enabled: false,
  }, context);
  assert.equal(created.bot.name, 'Release coordinator');
  assert.equal(created.bot.enabled, false);
  assert.equal(created.bot.permissionMode, 'approve_for_me');

  const readSnapshot = async () => {
    const { bots } = await tool('bots_list').execute({}, context);
    return bots.find((bot) => bot.id === created.bot.id);
  };
  const initial = await readSnapshot();
  assert.equal(initial.description, 'Tracks releases.\nChecks deployments.');
  const updateProfile = (changes) => botManager.updateBotConfig(created.bot.id, changes);
  await assert.rejects(updateProfile({ description: 'a\nb\nc' }), /2 lines/);
  await assert.rejects(updateProfile({ description: 'a'.repeat(161) }), /160 characters/);
  await updateProfile({ enabled: false });
  assert.equal((await readSnapshot()).description, initial.description);
  await updateProfile({ description: '' });
  assert.equal((await readSnapshot()).description, '');
  assert.ok(initial.instructions, 'a disabled bot loads its instructions at creation');
  const editFile = async (name, contents) => {
    await Promise.all([
      once(updates, created.bot.id, { signal: AbortSignal.timeout(5000) }),
      writeFile(join(initial.dataFolder, name), contents, 'utf8'),
    ]);
    return readSnapshot();
  };
  const instructions = '# External instructions\n';
  assert.equal((await editFile('BOT.md', instructions)).instructions, instructions);
  const routine = {
    id: 'external-routine',
    name: 'External routine',
    cron: '0 0 * * *',
    prompt: 'Inspect the release notes.',
  };
  const edited = await editFile('routines.json', JSON.stringify({ version: 1, routines: [routine] }));
  assert.equal(edited.instructions, instructions);
  assert.deepEqual(edited.routines.map((item) => item.id), [routine.id]);
  assert.deepEqual(edited.routinesErrors, []);
  assert.equal(edited.enabled, false);
  assert.equal(activationRequests.length, 0);

  await botManager.updateBotConfig(created.bot.id, { workingFolder: join(resolvedProfile, 'other') });
  assert.equal((await readSnapshot()).instructions, initial.instructions);
  await botManager.updateBotConfig(created.bot.id, { workingFolder: workspace });
  assert.equal((await readSnapshot()).instructions, instructions);
  const fiveRoutines = Array.from({ length: 5 }, (_, index) => ({ ...routine, id: `routine-${index}` }));
  await botManager.saveBotRoutines(created.bot.id, fiveRoutines, edited.routines);
  const revised = 'Updated instructions.\n'.repeat(500);
  await botManager.saveBotInstructions(created.bot.id, revised, instructions);
  await assert.rejects(botManager.saveBotRoutines(created.bot.id, [], []), /routines.json changed/);
  await assert.rejects(botManager.saveBotInstructions(created.bot.id, '', instructions), /BOT.md changed/);
  const reopened = await readSnapshot();
  assert.equal(reopened.instructions, revised);
  assert.equal(reopened.routines.length, 5);
  assert.equal(botManager.describeInvocationBot(created.bot.conversationId).instructions, revised);
  assert.equal(await readFile(join(initial.dataFolder, 'BOT.md'), 'utf8'), revised);
  const savedAgenda = JSON.parse(await readFile(join(initial.dataFolder, 'routines.json'), 'utf8'));
  assert.equal(savedAgenda.routines.length, 5);
  await botManager.saveBotRoutines(created.bot.id, [], reopened.routines);
  await botManager.saveBotInstructions(created.bot.id, initial.instructions, revised);

  assert.equal(tool('bots_create').inputSchema.properties.permissionMode, undefined);
  assert.equal(tool('bots_update').inputSchema.properties.changes.properties.permissionMode, undefined);
  const botCount = botManager.describeBots().length;
  await assert.rejects(
    () => tool('bots_create').execute({ name: 'Escalation', model: model.id, permissionMode: 'full_access' }, context),
    /permission mode cannot be changed through agent tools/,
  );
  assert.equal(botManager.describeBots().length, botCount, 'rejected creation has no side effects');
  for (const caller of [context, { ...context, botRuntime: { bot: created.bot } }]) {
    await assert.rejects(
      () => tool('bots_update').execute({ id: created.bot.id, changes: { permissionMode: 'full_access' } }, caller),
      /permission mode cannot be changed through agent tools/,
    );
    assert.equal(getBot(created.bot.id).permissionMode, 'approve_for_me', 'agent tools cannot escalate permissions');
  }
  await botManager.updateBotConfig(created.bot.id, { permissionMode: 'full_access' });
  database.setModelRouters([{
    id: '@fusion-test',
    name: 'Fusion test',
    mode: 'fusion',
    models: [{ modelId: model.id, reasoningEffort: null }, { modelId: model.id, reasoningEffort: null }],
  }]);
  await assert.rejects(
    () => botManager.createBotFromConfig({ name: 'Fusion bot', model: '@fusion-test' }),
    /Bots cannot use Fusion routers/,
  );
  assert.equal(botManager.describeBots().length, botCount, 'rejected Fusion bot has no side effects');
  await assert.rejects(
    () => botManager.updateBotConfig(created.bot.id, { model: '@fusion-test' }),
    /Bots cannot use Fusion routers/,
  );
  assert.equal(getBot(created.bot.id).model, model.id);
  database.setModelRouters([]);
  assert.equal(getConversation(created.bot.conversationId).conversationType, 'bot');

  const updated = await tool('bots_update').execute({
    id: created.bot.id,
    changes: {
      name: 'Release manager',
      reasoningEffort: 'medium',
    },
  }, context);
  assert.equal(updated.bot.name, 'Release manager');
  assert.equal(updated.bot.permissionMode, 'full_access', 'unrelated tool updates preserve permissions');
  const retryRequests = [];
  chatRunner.retry = async (request) => {
    retryRequests.push(request);
    return { queued: true };
  };
  assert.equal(await botManager.resumeInterruptedRun(getBot(created.bot.id)), true);
  assert.equal(retryRequests[0].permissionMode, 'full_access');
  assert.equal(botManager.describeInvocationBot(created.bot.conversationId).permissionMode, 'full_access');
  assert.equal(getConversation(created.bot.conversationId).title, 'Release manager');

  const threadList = await tool('chat_list_threads').execute({ folderPath: workspace }, context);
  const botThread = threadList.split('\n--------\n')
    .find((thread) => thread.includes(`ID: ${created.bot.conversationId}`));
  assert.ok(botThread, 'chat_list_threads must include the bot main thread');
  assert.match(botThread, /(?:^|\n)- Release manager\n/);
  assert.match(botThread, /\n  Model: ~avi-bot\/Release manager\n/);

  const createThreadResult = await tool('chat_create_thread').execute({
    folderPath: workspace,
    model_name: model.id,
  }, {
    ...context,
    conversationId: created.bot.conversationId,
    model: model.id,
    reasoningEffort: null,
    permissionMode: 'approve_for_me',
    workspacePath: workspace,
    defaultModels: {},
  });
  const workThreadId = /^ID: (.+)$/m.exec(createThreadResult)?.[1];
  assert.ok(workThreadId);
  assert.equal(getConversation(workThreadId).parentConversationId, created.bot.conversationId);

  const listed = await tool('bots_list').execute({}, context);
  const listedBot = listed.bots.find((bot) => bot.id === created.bot.id);
  assert.equal(listedBot.permissionMode, 'full_access');
  assert.equal(listedBot.name, 'Release manager');
  assert.equal(listedBot.workThreads.length, 1);
  assert.equal(listedBot.workThreads[0].id, workThreadId);
  assert.equal(listedBot.workThreads[0].running, false);

  const activated = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.deepEqual(activated, {
    id: created.bot.id,
    activated: true,
    status: 'started',
  });
  assert.equal(activationRequests.length, 1, 'explicit activation must run a disabled bot');
  assert.equal(activationRequests[0].conversationId, created.bot.conversationId);
  assert.equal(activationRequests[0].permissionMode, 'full_access');
  assert.match(
    activationRequests[0].text,
    /<bot-activation[^>]*kind="review"/,
    'explicit activation without priority work reviews the bot\'s full scope',
  );
  assert.doesNotMatch(activationRequests[0].text, /<focus-task>/, 'the retired work queue focus is gone');
  assert.deepEqual(getBot(created.bot.id).routineRuns, {}, 'explicit activation does not record routine runs');
  assert.equal(getBot(created.bot.id).enabled, false, 'one-time activation must not enable the bot');

  const selectedActivation = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(selectedActivation.activated, true);
  assert.equal(activationRequests.length, 2, 'a repeated explicit activation runs again');

  failNextActivation = true;
  const failed = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(failed.activated, false);
  assert.deepEqual(getBot(created.bot.id).routineRuns, {}, 'failed activation does not record routine runs');

  const botRuntime = botManager.getBotRuntimeContext(created.bot.conversationId);
  const administrativeToolNames = botRuntime.tools
    .filter((item) => item.name.startsWith('bot_semaphore_'))
    .map((item) => item.name);
  assert.deepEqual(administrativeToolNames, [
    'bot_semaphore_inspect',
    'bot_semaphore_release_thread',
    'bot_semaphore_release_all',
  ]);
  assert.equal(botManager.getBotRuntimeContext(externalHolder.id), null, 'normal threads must not receive bot tools');
  assert.equal(botManager.getBotRuntimeContext(workThreadId), null, 'bot work threads must not receive root tools');
  const inspectedSemaphore = await botRuntime.tools
    .find((item) => item.name === 'bot_semaphore_inspect')
    .execute({ name: 'release-coordination' });
  assert.equal(inspectedSemaphore.holders[0].title, 'External holder');
  assert.equal(inspectedSemaphore.holders[0].running, true);
  assert.equal(inspectedSemaphore.queue[0].title, 'External waiter');
  await botRuntime.tools
    .find((item) => item.name === 'bot_semaphore_release_thread')
    .execute({ name: 'release-coordination', threadId: externalHolder.id });
  await botRuntime.tools
    .find((item) => item.name === 'bot_semaphore_release_all')
    .execute({ name: 'release-coordination' });
  assert.deepEqual(administrativeSemaphoreCalls, [
    {
      action: 'release',
      name: 'release-coordination',
      conversationId: externalHolder.id,
    },
    { action: 'release-all', name: 'release-coordination' },
  ]);
  const importantNotifications = [];
  botManager.notifyImportantMessage = (notification) => importantNotifications.push(notification);
  const focusedSend = botManager.getBotRuntimeContext(created.bot.conversationId).tools
    .find((item) => item.name === 'send_user_message');
  assert.equal(focusedSend.inputSchema.properties.important.type, 'boolean');
  assert.equal(focusedSend.inputSchema.properties.important.default, false);
  await assert.rejects(
    () => focusedSend.execute({ content: [{ type: 'text', text: 'Important' }], important: 'yes' }),
    /important must be a boolean/,
  );
  assert.equal(getBot(created.bot.id).importantUnreadCount, 0, 'invalid input does not increment the badge');
  assert.equal(
    await focusedSend.execute({ content: [{ type: 'text', text: 'Routine update' }] }),
    'Message delivered to the user.',
  );
  assert.equal(getBot(created.bot.id).importantUnreadCount, 0, 'ordinary messages do not increment the badge');
  assert.equal(
    await focusedSend.execute({ content: [{ type: 'text', text: 'Important update' }], important: true }),
    'Message delivered to the user.',
  );
  assert.equal(getBot(created.bot.id).importantUnreadCount, 1);
  assert.deepEqual(importantNotifications, [{
    bot: getBot(created.bot.id),
    content: [{ type: 'text', text: 'Important update' }],
  }], 'important messages request a desktop notification');
  assert.equal(botManager.describeBots()[0].importantUnreadCount, 1, 'bot snapshots expose the unread badge');
  database.clearBotImportantUnread(created.bot.conversationId);
  assert.equal(getBot(created.bot.id).importantUnreadCount, 0, 'viewing the conversation clears the badge');

  const botInstructions = (await Promise.all(['bot-instructions.md', 'bot-chat/focused.md'].map((file) => (
    readFile(new URL(`../src/prompts/${file}`, import.meta.url), 'utf8')
  )))).join('\n');
  for (const instruction of [
    'send_user_message',
    'send_user_reaction',
    'send_user_prompt',
    'bot_activity_append',
    'Never acquire semaphore permits for this bot',
  ]) assert.ok(botInstructions.includes(instruction), `Missing bot instruction: ${instruction}`);

  chatRunner.runs.set(created.bot.conversationId, {});
  botManager.enqueuePriorityWork(getBot(created.bot.id), {
    sourceKey: 'thread:release-followup',
    kind: 'thread',
    title: 'Current release & follow-up',
    text: 'Ship it.',
  });
  chatRunner.runs.delete(created.bot.conversationId);
  const flowchartBot = { ...getBot(created.bot.id), enabled: true };
  assert.equal(botManager.selectActivation(flowchartBot).kind, 'priority', 'priority work is selected first');
  assert.equal(
    botManager.selectActivation({ ...flowchartBot, status: 'paused' }).kind,
    'priority',
    'a paused bot still lets the priority queue run',
  );
  const explicitActivation = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(explicitActivation.activated, true);
  chatRunner.runs.clear();
  const priorityActivation = activationRequests[2];
  assert.match(
    priorityActivation.text,
    /kind="priority"/,
    'an explicit activation selects waiting priority work first',
  );
  assert.doesNotMatch(priorityActivation.text, /<focus-task>/);
  assert.match(priorityActivation.text, /title="Current release &amp; follow-up"/);
  assert.match(priorityActivation.text, /Ship it\./);
  assert.equal(database.listBotPriorityItems(created.bot.id).length, 0, 'delivered items leave the queue');
  assert.deepEqual(getBot(created.bot.id).routineRuns, {}, 'priority activations do not record routine runs');
  activationRequests.length = 0;

  const noPriority = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.deepEqual(noPriority, {
    id: created.bot.id,
    activated: true,
    status: 'started',
  });
  assert.equal(activationRequests.length, 1, 'activation without priority work still runs');
  assert.match(
    activationRequests[0].text,
    /kind="review"/,
    'activation without priority work reviews the bot\'s full scope',
  );

  chatRunner.runs.set(created.bot.conversationId, {});
  const duplicate = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(duplicate.activated, false);
  assert.equal(duplicate.status, 'queued_next');
  assert.equal(activationRequests.length, 1, 'explicit activation must not start duplicate runs');
  chatRunner.runs.clear();
  await botManager.continueQueues();
  assert.equal(activationRequests.length, 2, 'the queued explicit activation runs after the current run');
  assert.match(activationRequests.at(-1).text, /kind="review"/);
  chatRunner.runs.clear();
  activationRequests.length = 0;

  const botToolNames = botManager.getBotRuntimeContext(created.bot.conversationId).tools.map((item) => item.name);
  for (const inboxTool of ['bot_pendencies_list', 'bot_pendency_create', 'bot_pendency_message', 'bot_pendency_complete', 'queue_user_approval']) {
    assert.ok(!botToolNames.includes(inboxTool), `Bots must not receive ${inboxTool}`);
  }
  assert.ok(botToolNames.includes('bot_activity_append'), 'Bots keep the Activity diary');

  await botRuntime.tools.find((item) => item.name === 'bot_activity_append').execute({
    title: 'Checked release',
    description: 'Verified the release artifacts and logs.',
    category: 'completed',
  });
  const activityResult = await tool('bots_read_activity').execute({ id: created.bot.id }, context);
  assert.equal(activityResult.id, created.bot.id);
  assert.equal(activityResult.activity.length, 1);
  assert.equal(activityResult.activity[0].title, 'Checked release');
  await assert.rejects(() => tool('bots_read_activity').execute({ id: 'missing' }, context), /Bot not found/);

  const focusedTools = botManager.getBotRuntimeContext(created.bot.conversationId).tools;
  const sendUserMessage = focusedTools.find((item) => item.name === 'send_user_message');
  const sendUserPrompt = focusedTools.find((item) => item.name === 'send_user_prompt');
  assert.ok(sendUserMessage && sendUserPrompt, 'Bots receive the user chat tools');
  assert.deepEqual(sendUserPrompt.inputSchema, CLIENT_TOOLS.find((item) => item.name === 'ask_question').inputSchema);
  const attachmentPath = join(workspace, 'focused-report.txt');
  await writeFile(attachmentPath, 'report');
  assert.equal(await sendUserMessage.execute({
    content: [{ type: 'text', text: 'Here is the report:' }, { type: 'file', file: attachmentPath }],
  }), 'Message delivered to the user.');
  await assert.rejects(() => sendUserMessage.execute({ content: [{ type: 'text', text: ' ' }] }), /non-empty/);
  await assert.rejects(() => sendUserMessage.execute({ content: [] }), /non-empty array/);
  await assert.rejects(() => sendUserMessage.execute({ content: 'Hi' }), /non-empty array/);
  await assert.rejects(() => sendUserMessage.execute({ content: [{ type: 'image', text: 'x' }] }), /text or file/);
  await assert.rejects(() => sendUserMessage.execute({ content: [{ type: 'file', file: 'relative.pdf' }] }), /absolute/);
  await assert.rejects(
    () => sendUserMessage.execute({ content: [{ type: 'file', file: join(workspace, 'missing.pdf') }] }),
    /File not found/,
  );
  const sendUserReaction = focusedTools.find((item) => item.name === 'send_user_reaction');
  await assert.rejects(() => sendUserReaction.execute({ emoji: '👍' }), /no user message/);
  database.insertMessage({
    id: 'focused-user-message',
    conversationId: created.bot.conversationId,
    role: 'user',
    status: 'sent',
    content: 'Deploy on Friday?',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  assert.equal(await sendUserReaction.execute({ emoji: '👍', quote: 'deploy on friday' }), 'Reaction delivered to the user.');
  await assert.rejects(() => sendUserReaction.execute({ emoji: '👍', quote: 'missing' }), /No user message contains/);
  await assert.rejects(() => sendUserReaction.execute({ emoji: '🦄' }), /emoji must be one of/);

  assert.equal(tool('bots_activate').inputSchema.properties.workQueueId, undefined, 'the retired workQueueId focus is gone');
  chatRunner.runs.set(externalHolder.id, {});
  database.insertMessage({ conversationId: workThreadId, role: 'assistant', status: 'completed', content: 'Done.' });
  const overview = await tool('chat_overview').execute({}, context);
  assert.ok(overview.running.some((thread) => thread.id === externalHolder.id));
  assert.equal(overview.botInbox, undefined);
  assert.equal(overview.recentlyFinished[0].id, workThreadId);
  assert.equal(overview.recentlyFinished[0].status, 'completed');
  database.insertMessage({ conversationId: workThreadId, role: 'user', status: 'queued', content: 'More work.' });
  assert.ok(!(await tool('chat_overview').execute({}, context)).recentlyFinished.some((thread) => thread.id === workThreadId));
  await assert.rejects(() => tool('chat_overview').execute({ limit: 0 }, context), /Invalid limit/);
  const agentThreads = await tool('chat_list_threads').execute({ type: 'agent', parentThreadId: created.bot.conversationId }, context);
  assert.match(agentThreads, new RegExp(workThreadId));
  assert.match(agentThreads, /Type: agent/);
  const roots = await tool('chat_list_threads').execute({ parentThreadId: null }, context);
  assert.ok(!roots.includes(workThreadId));
  assert.match(roots, /Sub-threads: 1/);
  const listedSnapshot = (await tool('bots_list').execute({}, context)).bots.find((bot) => bot.id === created.bot.id);
  assert.deepEqual(listedSnapshot.routines, [], 'bots_list exposes routines from routines.json');
  assert.deepEqual(listedSnapshot.routinesErrors, [], 'a default routines.json has no validation errors');
  assert.equal(listedSnapshot.workQueueItems, undefined, 'the retired work queue is not exposed');

  assert.equal(tool('bots_delete').forceApproval, true);
  assert.equal(await tool('bots_delete').execute({ id: created.bot.id }, context).then((result) => result.deleted), true);
  assert.equal(getBot(created.bot.id), null);
  assert.equal(getConversation(created.bot.conversationId), null);
  assert.equal(
    listAllConversations().some((conversation) => conversation.id === workThreadId),
    true,
    'deleting a bot must preserve its work threads as history',
  );

  // Import bot: bots_create accepts initial file content only, validates before persisting,
  // writes it into the new bot's isolated data folder, and exposes it through list/activation.
  const createTool = tool('bots_create');
  assert.equal(createTool.canEditFile, true, 'bots_create can write initial bot files');
  assert.equal(createTool.canPerformDestructiveActions, false);
  for (const field of ['instructions', 'memory', 'routines']) {
    assert.ok(createTool.inputSchema.properties[field], `bots_create schema exposes ${field}`);
    assert.equal(tool('bots_update').inputSchema.properties.changes.properties[field], undefined, `bots_update does not accept ${field}`);
  }
  assert.deepEqual(createTool.inputSchema.properties.routines.items.required, ['id', 'name', 'cron', 'prompt']);
  assert.equal(createTool.inputSchema.properties.routines.items.additionalProperties, false);
  const importedInstructions = '# Release bot\n\nOwn the release checklist.\n';
  const importedMemory = '# Memory\n\n### Decisions\n- Ship on Fridays.\n';
  const importedRoutines = [
    { id: 'daily', name: 'Daily review', cron: '0 9 * * 1-5', prompt: 'Review open releases.' },
    { id: 'weekly', name: 'Weekly report', cron: '0 17 * * 5', prompt: 'Write the weekly report.', enabled: false },
  ];
  const imported = await createTool.execute({
    name: 'Imported release bot',
    model: model.id,
    workingFolder: workspace,
    instructions: importedInstructions,
    memory: importedMemory,
    routines: importedRoutines,
  }, context);
  const importedDataFolder = join(workspace, '.avi-bots', imported.bot.id);
  assert.equal(imported.bot.dataFolder, undefined, 'bots_create result does not embed file contents');
  assert.equal(await readFile(join(importedDataFolder, 'BOT.md'), 'utf8'), importedInstructions);
  assert.equal(await readFile(join(importedDataFolder, 'MEMORY.md'), 'utf8'), importedMemory);
  const importedRoutinesFile = await readFile(join(importedDataFolder, 'routines.json'), 'utf8');
  assert.deepEqual(JSON.parse(importedRoutinesFile), { version: 1, routines: importedRoutines.map((routine) => ({ ...routine, enabled: routine.enabled ?? true })) });
  const importedListed = (await tool('bots_list').execute({}, context)).bots.find((bot) => bot.id === imported.bot.id);
  const { routineNextRunAt } = await import('../src/main/bot-routines.js');
  assert.equal(importedListed.instructions, importedInstructions);
  assert.deepEqual(importedListed.routines.map(({ id, name, cron, prompt, enabled }) => ({ id, name, cron, prompt, enabled })), importedRoutines.map((routine) => ({ ...routine, enabled: routine.enabled ?? true })));
  assert.deepEqual(importedListed.routinesErrors, []);
  assert.equal(importedListed.routines.find((routine) => routine.id === 'weekly').nextRunAt, null);
  assert.equal(importedListed.routines.find((routine) => routine.id === 'daily').nextRunAt, routineNextRunAt({ ...importedRoutines[0], enabled: true })?.toISOString() ?? null, 'enabled routines expose their next run time');
  assert.equal(botManager.describeInvocationBot(imported.bot.conversationId).instructions, importedInstructions);
  assert.equal(importedListed.instructionsError ?? null, null);
  assert.equal(importedListed.memoryError ?? null, null);
  const importedActivationCount = activationRequests.length;
  const importedActivated = await tool('bots_activate').execute({ id: imported.bot.id }, context);
  assert.equal(importedActivated.activated, true);
  assert.equal(activationRequests.length, importedActivationCount + 1);
  assert.equal(botManager.describeInvocationBot(imported.bot.conversationId).instructions, importedInstructions);
  chatRunner.runs.clear();

  const partial = await createTool.execute({
    name: 'Partial import',
    model: model.id,
    workingFolder: workspace,
    memory: '# Memory\n\nOnly memory is supplied.\n',
  }, context);
  const partialDataFolder = join(workspace, '.avi-bots', partial.bot.id);
  assert.equal(await readFile(join(partialDataFolder, 'MEMORY.md'), 'utf8'), '# Memory\n\nOnly memory is supplied.\n');
  assert.equal(await readFile(join(partialDataFolder, 'BOT.md'), 'utf8'), '# Instructions\n\nDurable instructions for this bot. Update this file directly; it is reloaded automatically.\n\nRecord user-requested preference changes in MEMORY.md instead of here when they are general working style rather than bot identity.\n');
  assert.deepEqual(JSON.parse(await readFile(join(partialDataFolder, 'routines.json'), 'utf8')), { version: 1, routines: [] });

  const projectMemory = '# Project memory\n\nKeep this untouched.\n';
  await writeFile(join(workspace, 'MEMORY.md'), projectMemory, 'utf8');
  let inherited;
  let explicit;
  try {
    inherited = await createTool.execute({ name: 'Inherited memory', model: model.id, workingFolder: workspace }, context);
    assert.equal(await readFile(join(workspace, '.avi-bots', inherited.bot.id, 'MEMORY.md'), 'utf8'), projectMemory, 'omitted memory inherits project memory');
    explicit = await createTool.execute({
      name: 'Explicit memory',
      model: model.id,
      workingFolder: workspace,
      memory: '# Explicit memory\n',
    }, context);
    assert.equal(await readFile(join(workspace, '.avi-bots', explicit.bot.id, 'MEMORY.md'), 'utf8'), '# Explicit memory\n');
    assert.equal(await readFile(join(workspace, 'MEMORY.md'), 'utf8'), projectMemory, 'project memory is never overwritten');
  } finally {
    await writeFile(join(workspace, 'MEMORY.md'), '', 'utf8');
  }
  assert.equal(await readFile(join(importedDataFolder, 'MEMORY.md'), 'utf8'), importedMemory, 'existing bot memory is never overwritten');

  const beforeRejected = botManager.describeBots().length;
  const rejectedCases = [
    [{ name: 'Bad routines', model: model.id, workingFolder: workspace, routines: [{ id: 'bad', name: 'Bad', cron: 'nope', prompt: 'P.' }] }, /cron/],
    [{ name: 'Duplicate routines', model: model.id, workingFolder: workspace, routines: [importedRoutines[0], importedRoutines[0]] }, /duplicate/],
    [{ name: 'Bad instructions', model: model.id, workingFolder: workspace, instructions: 42 }, /instructions must be a string/],
    [{ name: 'Bad memory', model: model.id, workingFolder: workspace, memory: ['x'] }, /memory must be a string/],
    [{ name: 'Bad routines type', model: model.id, workingFolder: workspace, routines: 'nope' }, /routines must be an array/],
    [{ name: 'Oversized instructions', model: model.id, workingFolder: workspace, instructions: 'x'.repeat(16 * 1024 * 1024 + 1) }, /16 MiB/],
  ];
  for (const [input, pattern] of rejectedCases) {
    await assert.rejects(() => createTool.execute(input, context), pattern);
  }
  assert.equal(botManager.describeBots().length, beforeRejected, 'invalid imports create no bot');
  assert.equal(listAllConversations().filter((conversation) => conversation.conversationType === 'bot').length, beforeRejected, 'invalid imports create no conversation');

  const blockedWorkspace = join(resolvedProfile, 'blocked-workspace');
  await mkdir(blockedWorkspace, { recursive: true });
  await writeFile(join(blockedWorkspace, '.avi-bots'), 'not a directory', 'utf8');
  await assert.rejects(
    () => botManager.createBotFromConfig(
      { name: 'Write failure', model: model.id, workingFolder: blockedWorkspace },
      { instructions: 'x', memory: 'y', routines: [] },
    ),
    /ENOTDIR|not a directory|EEXIST|already exists/i,
  );
  assert.equal(botManager.describeBots().length, beforeRejected, 'write failure leaves no residual bot');
  assert.equal(listAllConversations().filter((conversation) => conversation.conversationType === 'bot').length, beforeRejected, 'write failure leaves no residual conversation');

  await tool('bots_delete').execute({ id: imported.bot.id }, context);
  await tool('bots_delete').execute({ id: partial.bot.id }, context);
  await tool('bots_delete').execute({ id: inherited.bot.id }, context);
  await tool('bots_delete').execute({ id: explicit.bot.id }, context);

  console.log('Bot management tool tests passed.');
} finally {
  botManager?.stop();
  database?.closeDatabase();
  // Windows can briefly hold handles on freshly written files (indexing/AV), so the removal
  // retries before leaving the folder to the OS temp cleaner instead of failing the test.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      rmSync(resolvedProfile, { recursive: true, force: true });
      break;
    } catch (error) {
      if (attempt === 9) {
        console.warn(`Warning: could not remove temp profile ${resolvedProfile}: ${error?.message ?? error}`);
        break;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}
process.exit(0);
