import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testProfile = mkdtempSync(join(tmpdir(), 'avi-bot-management-tools-test-'));
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = resolvedProfile;

let database;
try {
  database = await import('../src/main/database.js');
  database.setBotSettings({ chatMode: 'complete' });
  const { BotManager, resolveBotDataFolder } = await import('../src/main/bot-manager.js');
  const { CLIENT_TOOLS } = await import('../src/main/client-tools.js');
  const { appendBotPendencyMessage } = await import('../src/main/bot-work-state.js');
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
  const botManager = new BotManager();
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
    model: model.id,
    workingFolder: workspace,
    instructions: 'Coordinate release readiness.',
    activationMode: 'smart',
    activationPeriodMinutes: 15,
    workQueue: ['Review releases & risks', 'Triage failures'],
    enabled: false,
  }, context);
  assert.equal(created.bot.name, 'Release coordinator');
  assert.equal(created.bot.enabled, false);
  assert.equal(created.bot.permissionMode, 'approve_for_me');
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
  assert.deepEqual(created.bot.workQueue, ['Review releases & risks', 'Triage failures']);
  assert.equal(getConversation(created.bot.conversationId).conversationType, 'bot');

  const updated = await tool('bots_update').execute({
    id: created.bot.id,
    changes: {
      name: 'Release manager',
      maxActivations: 4,
      reasoningEffort: 'medium',
    },
  }, context);
  assert.equal(updated.bot.name, 'Release manager');
  assert.equal(updated.bot.maxActivations, 4);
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
    /<focus-task>Review releases &amp; risks<\/focus-task>/,
    'the activation prompt must include the current focus task safely',
  );
  assert.equal(getBot(created.bot.id).workQueueIndex, 1);
  assert.equal(getBot(created.bot.id).enabled, false, 'one-time activation must not enable the bot');

  await assert.rejects(
    () => tool('bots_update').execute({
      id: created.bot.id,
      changes: { workQueueIndex: 2 },
    }, context),
    /Work queue index is out of range/,
  );
  assert.equal(getBot(created.bot.id).workQueueIndex, 1, 'invalid queue selection must not mutate the bot');
  await tool('bots_update').execute({
    id: created.bot.id,
    changes: { workQueueIndex: 0 },
  }, context);
  assert.equal(getBot(created.bot.id).workQueueIndex, 0, 'queue selection must change the next task');
  const selectedActivation = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(selectedActivation.activated, true);
  assert.match(activationRequests[1].text, /<focus-task>Review releases &amp; risks<\/focus-task>/);
  assert.equal(getBot(created.bot.id).workQueueIndex, 1, 'selected task must advance normally after activation');

  failNextActivation = true;
  const failed = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(failed.activated, false);
  assert.equal(getBot(created.bot.id).workQueueIndex, 1, 'failed activation must not consume its task');

  const secondActivation = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(secondActivation.activated, true);
  assert.match(activationRequests[2].text, /<focus-task>Triage failures<\/focus-task>/);
  assert.equal(getBot(created.bot.id).workQueueIndex, 0, 'the queue must wrap after its final task');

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
  const botInstructions = (await Promise.all(['bot-instructions.md', 'bot-chat/complete.md'].map((file) => (
    readFile(new URL(`../src/prompts/${file}`, import.meta.url), 'utf8')
  )))).join('\n');
  for (const instruction of [
    'bot_pendencies_list',
    'bot_pendency_create',
    'bot_pendency_message',
    'bot_pendency_complete',
    'bot_activity_append',
    'queue_user_approval',
    'Never acquire semaphore permits for this bot',
  ]) assert.ok(botInstructions.includes(instruction), `Missing bot instruction: ${instruction}`);

  const activePendency = await botRuntime.tools
    .find((item) => item.name === 'bot_pendency_create')
    .execute({ title: 'Current release & follow-up', content: 'Finish the active release work.' });
  // An open pendency answered outside the queue no longer overrides the recurring focus.
  await appendBotPendencyMessage(resolveBotDataFolder(created.bot), {
    pendencyId: activePendency.id,
    role: 'user',
    content: 'Please proceed with the release work.',
  });
  chatRunner.runs.set(created.bot.conversationId, {});
  await botManager.replyToPendency(created.bot.id, activePendency.id, { content: 'Ship it.' });
  chatRunner.runs.delete(created.bot.conversationId);
  const flowchartBot = { ...getBot(created.bot.id), enabled: true };
  assert.equal(botManager.selectActivation({ ...flowchartBot, lastActivationKind: 'work' }).kind, 'priority');
  assert.equal(botManager.selectActivation({ ...flowchartBot, lastActivationKind: 'priority' }).kind, 'work');
  assert.equal(
    botManager.selectActivation({ ...flowchartBot, lastActivationKind: 'priority', status: 'paused' }).kind,
    'priority',
    'a paused Work queue still lets the priority queue run',
  );
  const explicitActivation = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(explicitActivation.activated, true);
  chatRunner.runs.clear();
  const priorityActivation = activationRequests[3];
  assert.match(
    priorityActivation.text,
    /kind="priority"/,
    'an unfocused explicit activation selects work like a scheduled activation',
  );
  assert.doesNotMatch(priorityActivation.text, /<focus-task>/);
  assert.match(priorityActivation.text, /<title>Current release &amp; follow-up<\/title>/);
  assert.match(priorityActivation.text, /Ship it\./);
  assert.equal(database.listBotPriorityItems(created.bot.id).length, 0, 'delivered items leave the queue');
  assert.equal(getBot(created.bot.id).lastActivationKind, 'priority');
  assert.equal(getBot(created.bot.id).workQueueIndex, 0, 'priority activations do not advance the Work queue');
  activationRequests.splice(4);
  await botRuntime.tools
    .find((item) => item.name === 'bot_pendency_complete')
    .execute({ id: activePendency.id });

  await tool('bots_update').execute({
    id: created.bot.id,
    changes: { workQueue: [] },
  }, context);
  const emptyQueue = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.deepEqual(emptyQueue, {
    id: created.bot.id,
    activated: true,
    status: 'started',
  });
  assert.equal(activationRequests.length, 5, 'an empty queue must allow forced activation');
  assert.doesNotMatch(
    activationRequests[4].text,
    /<focus-task>/,
    'an empty queue must activate without a specific focus task',
  );
  assert.equal(getBot(created.bot.id).workQueueIndex, 0, 'an empty queue must preserve its queue index');
  await tool('bots_update').execute({
    id: created.bot.id,
    changes: { workQueue: ['Resume protected work'] },
  }, context);

  chatRunner.runs.set(created.bot.conversationId, {});
  const duplicate = await tool('bots_activate').execute({ id: created.bot.id }, context);
  assert.equal(duplicate.activated, false);
  assert.equal(duplicate.status, 'queued_next');
  assert.equal(activationRequests.length, 5, 'explicit activation must not start duplicate runs');
  chatRunner.runs.clear();
  await botManager.continueQueues();
  assert.equal(activationRequests.length, 6, 'the queued explicit activation runs after the current run');
  assert.match(activationRequests.at(-1).text, /<focus-task>Resume protected work<\/focus-task>/);
  chatRunner.runs.clear();
  activationRequests.splice(5);
  const protectedPendency = await botRuntime.tools
    .find((item) => item.name === 'bot_pendency_create')
    .execute({ title: 'Protected work', content: 'Verify approval ownership.' });
  const approvalQueueMessage = await botManager.queueUserApproval(created.bot.conversationId, {
    title: 'Confirm the protected action',
    context: 'Confirm the protected action.',
    prompt: 'Continue the protected action.',
  });
  assert.match(approvalQueueMessage, /approval id: /);
  assert.match(approvalQueueMessage, /pendency id: /);
  const dataFolder = resolveBotDataFolder(created.bot);
  const inboxPath = join(dataFolder, 'inbox.json');
  const persistedItems = JSON.parse(await readFile(inboxPath, 'utf8'));
  const queuedApprovalPendency = persistedItems.find((item) => item.approval);
  assert.ok(queuedApprovalPendency, 'queue_user_approval must persist a protected pendency');
  assert.equal(queuedApprovalPendency.approval.kind, 'work');
  assert.equal(queuedApprovalPendency.approval.pendencyId, queuedApprovalPendency.id);
  assert.equal(queuedApprovalPendency.approval.status, 'pending');
  assert.notEqual(queuedApprovalPendency.id, protectedPendency.id);
  assert.equal(queuedApprovalPendency.messages[0].content, 'Confirm the protected action.');
  queuedApprovalPendency.approval.botId = 'different-bot';
  await writeFile(inboxPath, `${JSON.stringify(persistedItems, null, 2)}\n`, 'utf8');
  const reloadedManager = new BotManager();
  await reloadedManager.loadPersistedApprovals();
  assert.equal(
    reloadedManager.approvals.size,
    0,
    'persisted approvals must belong to the bot that owns the data folder',
  );

  // --- Pendency reply, delivery, completion, and approval resolution ---
  const requestsBeforeReply = activationRequests.length;
  chatRunner.runs.set(created.bot.conversationId, {});
  const replyResult = await botManager.replyToPendency(created.bot.id, protectedPendency.id, {
    content: 'Please proceed carefully.  ',
  });
  assert.equal(replyResult.queued, true);
  assert.ok(replyResult.queueItemId);
  assert.equal(activationRequests.length, requestsBeforeReply, 'Inbox replies to a working bot wait in the queue');
  chatRunner.runs.delete(created.bot.conversationId);
  assert.equal(replyResult.item.messages.at(-1).role, 'user');
  assert.equal(replyResult.item.messages.at(-1).content, 'Please proceed carefully.');
  assert.deepEqual(replyResult.item.messages.at(-1).attachments, []);

  failNextReplySends = 1;
  await assert.rejects(() => botManager.activateBot(created.bot.id, { chained: true, admitted: true, force: true }).then((result) => {
    if (result !== true) throw new Error('Delivery failed');
  }), /Delivery failed/);
  assert.equal(
    database.listBotPriorityItems(created.bot.id).filter((item) => !item.claimed).length,
    1,
    'a failed delivery returns its item to the queue',
  );
  let persistedInbox = JSON.parse(await readFile(inboxPath, 'utf8'));
  let persistedPendency = persistedInbox.find((item) => item.id === protectedPendency.id);
  assert.equal(persistedPendency.messages.at(-1).content, 'Please proceed carefully.');

  chatRunner.runs.set(created.bot.conversationId, {});
  const concurrentReplies = await Promise.all(['a', 'b', 'c'].map((suffix) => (
    botManager.replyToPendency(created.bot.id, protectedPendency.id, { content: `Concurrent ${suffix}.` })
  )));
  chatRunner.runs.delete(created.bot.conversationId);
  for (const result of concurrentReplies) {
    assert.equal(result.queueItemId, replyResult.queueItemId, 'replies to one pendency merge into one item');
  }
  const replyRequest = await deliverPriority(created.bot.id);
  assert.equal(replyRequest.permissionMode, 'full_access');
  assert.equal(replyRequest.fromAgent, true);
  assert.match(replyRequest.text, new RegExp(`<bot-pendency-update id="${protectedPendency.id}"`));
  assert.match(replyRequest.text, /<title>Protected work<\/title>/);
  assert.match(replyRequest.text, /Please proceed carefully\.[\s\S]*Concurrent/);
  assert.equal(replyRequest.text.match(/<bot-pendency-update /g).length, 4);
  persistedInbox = JSON.parse(await readFile(inboxPath, 'utf8'));
  persistedPendency = persistedInbox.find((item) => item.id === protectedPendency.id);
  assert.deepEqual(
    persistedPendency.messages.slice(-3).map((message) => message.content).sort(),
    ['Concurrent a.', 'Concurrent b.', 'Concurrent c.'],
    'concurrent replies must all be persisted exactly once',
  );
  assert.equal(
    new Set(persistedPendency.messages.map((message) => message.id)).size,
    persistedPendency.messages.length,
    'concurrent replies must not collide on message ids',
  );

  // Fresh approval: the earlier one was corrupted on purpose for the ownership check.
  await botManager.queueUserApproval(created.bot.conversationId, {
    title: 'Second protected action',
    context: 'Confirm the second protected action.',
    prompt: 'Continue the second protected action.',
  });
  persistedInbox = JSON.parse(await readFile(inboxPath, 'utf8'));
  const approvalPendency = persistedInbox.filter((item) => item.approval).at(-1);
  assert.ok(approvalPendency?.approval?.id);
  const approvalId = approvalPendency.approval.id;

  await assert.rejects(
    () => botManager.completePendency(created.bot.id, approvalPendency.id),
    /Resolve the pending approval/,
  );
  await assert.rejects(() => botManager.resolveApproval(approvalId, 'yes'), /explicit boolean/);
  await assert.rejects(() => botManager.resolveApproval(approvalId, 1), /explicit boolean/);
  await assert.rejects(() => botManager.resolveApproval(approvalId, null), /explicit boolean/);

  const resolved = await botManager.resolveApproval(approvalId, true);
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.queued, true);
  assert.equal(resolved.pendencyId, approvalPendency.id);
  assert.equal(botManager.approvals.has(approvalId), false);
  const resolveRequest = await deliverPriority(created.bot.id);
  assert.equal(resolveRequest.permissionMode, 'full_access');
  assert.match(
    resolveRequest.text,
    new RegExp(`<bot-approval-resolved pendency-id="${approvalPendency.id}" decision="approved">`),
  );
  assert.match(resolveRequest.text, /Continue the second protected action\./);
  persistedInbox = JSON.parse(await readFile(inboxPath, 'utf8'));
  persistedPendency = persistedInbox.find((item) => item.id === approvalPendency.id);
  assert.equal(persistedPendency.approval, null);
  assert.equal(persistedPendency.messages.at(-1).role, 'user');
  assert.match(persistedPendency.messages.at(-1).content, /approved this request/);

  const completedPendency = await botManager.completePendency(created.bot.id, approvalPendency.id);
  assert.equal(completedPendency.status, 'completed');
  assert.ok(completedPendency.completedAt);

  await botManager.queueUserApproval(created.bot.conversationId, {
    title: 'Denied action',
    context: 'Confirm the denied action.',
    prompt: 'Continue the denied action.',
  });
  persistedInbox = JSON.parse(await readFile(inboxPath, 'utf8'));
  const deniedPendency = persistedInbox.filter((item) => item.approval).at(-1);
  const denied = await botManager.resolveApproval(deniedPendency.approval.id, false);
  assert.equal(denied.queued, true);
  assert.match((await deliverPriority(created.bot.id)).text, /decision="denied"/);
  persistedInbox = JSON.parse(await readFile(inboxPath, 'utf8'));
  const deniedAfter = persistedInbox.find((item) => item.id === deniedPendency.id);
  assert.match(deniedAfter.messages.at(-1).content, /denied this request/);
  assert.equal(deniedAfter.status, 'open');

  await assert.rejects(
    () => botManager.completePendency(created.bot.id, 'missing-pendency'),
    /Pendency not found/,
  );

  // Attachment descriptors: bot tools persist full attachment objects.
  await writeFile(join(workspace, 'sample-attachment.txt'), 'attachment body\n', 'utf8');
  const contentOnlyPendency = await botRuntime.tools
    .find((item) => item.name === 'bot_pendency_create')
    .execute({ title: 'Content only', content: 'No attachments here.' });
  assert.deepEqual(contentOnlyPendency.messages[0].attachments, []);
  const attachmentPendency = await botRuntime.tools
    .find((item) => item.name === 'bot_pendency_create')
    .execute({
      title: 'With file',
      content: 'See attached.',
      attachmentPaths: [join(workspace, 'sample-attachment.txt')],
    });
  const storedAttachments = attachmentPendency.messages[0].attachments;
  assert.equal(storedAttachments.length, 1);
  assert.equal(storedAttachments[0].kind, 'text_inline');
  assert.equal(storedAttachments[0].name, 'sample-attachment.txt');
  assert.match(storedAttachments[0].text, /attachment body/);

  const workLog = await tool('bots_read_work_log').execute({ id: created.bot.id, workLogId: contentOnlyPendency.id }, context);
  assert.equal(workLog.inbox.length, 1);
  assert.ok(Array.isArray(workLog.activity));
  const requestsBeforeWorkLog = activationRequests.length;
  const sentWorkLog = await tool('bots_send_work_log_message').execute({ id: created.bot.id, workLogId: contentOnlyPendency.id, message: 'Continue this task.' }, context);
  assert.equal(sentWorkLog.queued, true);
  assert.equal(sentWorkLog.item.messages.at(-1).content, 'Continue this task.');
  await assert.rejects(() => tool('bots_read_work_log').execute({ id: 'missing' }, context), /Bot not found/);
  await assert.rejects(() => tool('bots_read_work_log').execute({ id: created.bot.id, workLogId: 'missing' }, context), /Work log not found/);
  assert.equal(activationRequests.length, requestsBeforeWorkLog + 1, 'a user reply activates a free bot');
  assert.match(activationRequests.at(-1).text, /<bot-pendency-update [^>]*from="user">/);
  assert.equal(sentWorkLog.item.messages.at(-1).role, 'user');

  const peer = await tool('bots_create').execute({
    name: 'Peer "auditor"',
    model: model.id,
    workingFolder: workspace,
    enabled: false,
  }, context);
  const peerContext = { ...context, botRuntime: botManager.getBotRuntimeContext(peer.bot.conversationId) };
  assert.equal(database.getBotSettings().crossBotInbox, false);
  for (const name of ['bots_list', 'bots_read_work_log', 'bots_send_work_log_message']) {
    await assert.rejects(
      () => tool(name).execute({ id: created.bot.id, workLogId: contentOnlyPendency.id, message: 'x' }, peerContext),
      /Cross-bot Inbox access is disabled/,
    );
  }
  database.setBotSettings({ crossBotInbox: true });
  assert.throws(() => database.setBotSettings({ crossBotInbox: 'yes' }), /boolean/);
  assert.equal((await tool('bots_read_work_log').execute({ id: created.bot.id }, peerContext)).id, created.bot.id);
  const crossReply = await tool('bots_send_work_log_message').execute({
    id: created.bot.id,
    workLogId: contentOnlyPendency.id,
    message: 'I can take the audit part.',
  }, peerContext);
  assert.equal(crossReply.queued, true);
  assert.deepEqual(crossReply.item.messages.at(-1).sender, { botId: peer.bot.id, name: 'Peer "auditor"' });
  assert.equal(crossReply.item.messages.at(-1).role, 'agent');
  const crossEnvelope = await deliverPriority(created.bot.id);
  assert.equal(crossEnvelope.conversationId, created.bot.conversationId);
  assert.match(crossEnvelope.text, new RegExp(`from="bot" from-bot-id="${peer.bot.id}" from-bot-name="Peer &quot;auditor&quot;"`));
  assert.match(crossEnvelope.text, /written by another bot, not by the user/);
  await assert.rejects(
    () => tool('bots_send_work_log_message').execute({ id: peer.bot.id, workLogId: 'any', message: 'Self.' }, peerContext),
    /own Inbox/,
  );
  await botManager.completePendency(created.bot.id, contentOnlyPendency.id);
  await assert.rejects(
    () => tool('bots_send_work_log_message').execute({ id: created.bot.id, workLogId: contentOnlyPendency.id, message: 'Late.' }, peerContext),
    /Pendency is completed/,
  );
  database.setBotSettings({ crossBotInbox: false });

  assert.throws(() => database.setBotSettings({ chatMode: 'quiet' }), /complete or focused/);
  database.setBotSettings({ chatMode: 'focused', crossBotInbox: true });
  const focusedToolNames = botManager.getBotRuntimeContext(created.bot.conversationId).tools.map((item) => item.name);
  for (const inboxTool of ['bot_pendencies_list', 'bot_pendency_create', 'bot_pendency_message', 'bot_pendency_complete', 'queue_user_approval']) {
    assert.ok(!focusedToolNames.includes(inboxTool), `Focused bots must not receive ${inboxTool}`);
  }
  assert.ok(focusedToolNames.includes('bot_activity_append'), 'Focused bots keep the Activity diary');
  await assert.rejects(
    () => tool('bots_read_work_log').execute({ id: created.bot.id }, { ...context, botRuntime: botManager.getBotRuntimeContext(peer.bot.conversationId) }),
    /Cross-bot Inbox access is disabled/,
  );
  database.setBotSettings({ crossBotInbox: false });
  const focusedTools = botManager.getBotRuntimeContext(created.bot.conversationId).tools;
  const sendUserMessage = focusedTools.find((item) => item.name === 'send_user_message');
  const sendUserPrompt = focusedTools.find((item) => item.name === 'send_user_prompt');
  assert.ok(sendUserMessage && sendUserPrompt, 'Focused bots receive the user chat tools');
  assert.deepEqual(sendUserPrompt.inputSchema, CLIENT_TOOLS.find((item) => item.name === 'ask_question').inputSchema);
  assert.equal(botManager.describeInvocationBot(created.bot.conversationId).chatMode, 'focused');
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
  database.setBotSettings({ chatMode: 'complete' });
  assert.ok(!botManager.getBotRuntimeContext(created.bot.conversationId).tools
    .some((item) => ['send_user_message', 'send_user_prompt', 'send_user_reaction'].includes(item.name)));
  database.setBotSettings({ chatMode: 'focused' });
  for (const [file, text] of [['complete.md', 'Everything you write in this thread is shown'], ['focused.md', 'send_user_message']]) {
    assert.ok((await readFile(new URL(`../src/prompts/bot-chat/${file}`, import.meta.url), 'utf8')).includes(text));
  }

  await tool('bots_delete').execute({ id: peer.bot.id }, context);
  await tool('bots_update').execute({ id: created.bot.id, changes: { workQueue: ['Explicit queue item', 'Other item'] } }, context);
  const cursorBefore = getBot(created.bot.id).workQueueIndex;
  await tool('bots_activate').execute({ id: created.bot.id, workQueueId: 1 }, context);
  assert.match(activationRequests.at(-1).text, /<focus-task>Other item<\/focus-task>/);
  assert.equal(getBot(created.bot.id).workQueueIndex, cursorBefore);
  await assert.rejects(() => tool('bots_activate').execute({ id: created.bot.id, workQueueId: 2 }, context), /workQueueId/);
  chatRunner.runs.set(externalHolder.id, {});
  database.insertMessage({ conversationId: workThreadId, role: 'assistant', status: 'completed', content: 'Done.' });
  const overview = await tool('chat_overview').execute({}, context);
  assert.ok(overview.running.some((thread) => thread.id === externalHolder.id));
  assert.ok(overview.botInbox.find((bot) => bot.id === created.bot.id).inbox.every((item) => item.status === 'open'));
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
  assert.deepEqual((await tool('bots_list').execute({}, context)).bots.find((bot) => bot.id === created.bot.id).workQueueItems, [{ id: 0, task: 'Explicit queue item' }, { id: 1, task: 'Other item' }]);

  assert.equal(tool('bots_delete').forceApproval, true);
  assert.equal(await tool('bots_delete').execute({ id: created.bot.id }, context).then((result) => result.deleted), true);
  assert.equal(getBot(created.bot.id), null);
  assert.equal(getConversation(created.bot.conversationId), null);
  assert.equal(
    listAllConversations().some((conversation) => conversation.id === workThreadId),
    true,
    'deleting a bot must preserve its work threads as history',
  );

  console.log('Bot management tool tests passed.');
} finally {
  database?.closeDatabase();
  rmSync(resolvedProfile, { recursive: true, force: true });
}
process.exit(0);
