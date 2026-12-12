import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(tmpdir(), '.avi', 'visualizations', `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`, 'bot-priority-queue');
mkdirSync(root, { recursive: true });
process.env.USERPROFILE = mkdtempSync(join(root, 'profile-'));
const database = await import('../src/main/database.js');
const { BotManager, resolveBotDataFolder } = await import('../src/main/bot-manager.js');

try {
  const requests = [];
  const broadcasts = [];
  const manager = new BotManager({ sendEvent: (_channel, payload) => broadcasts.push(payload.type) });
  const chatRunner = {
    runs: new Map(),
    async send(request) {
      requests.push(request);
      this.runs.set(request.conversationId, {});
      return { message: { id: `message-${requests.length}` } };
    },
    stop() {},
  };
  manager.attachChatRunner(chatRunner);
  database.setBotSettings({ maxConcurrentBots: 4, activationWindow: null });
  const bot = await manager.createBotFromConfig({
    name: 'Queue bot',
    model: 'test:model',
    workingFolder: join(process.env.USERPROFILE, 'work'),
  });
  // Scheduled activations come only from routines; seed a pending occurrence for each priority test.
  writeFileSync(join(resolveBotDataFolder(bot), 'routines.json'), JSON.stringify({
    version: 1,
    routines: [{ id: 'minute', name: 'Minute', cron: '* * * * *', prompt: 'Run the routine.' }],
  }), 'utf8');
  const makeDue = () => {
    database.updateBotScheduler(bot.id, { routineRuns: {} });
    database.setBotRoutineSchedule(bot.id, {
      observedAt: Date.now(),
      windowKey: JSON.stringify([database.getBotSettings().activationWindow, database.getBot(bot.id).activationWindow]),
      routines: { minute: { cron: '* * * * *', pending: Math.floor(Date.now() / 60_000) * 60_000 } },
    });
  };
  const finishRun = (messageId = 'run') => {
    chatRunner.runs.delete(bot.conversationId);
    database.updateBotScheduler(bot.id, { activeAssistantMessageId: messageId });
    manager.noteRunFinished(bot.conversationId, messageId);
  };
  const enqueue = (sourceKey, text) => manager.enqueuePriorityWork(database.getBot(bot.id), {
    sourceKey,
    kind: 'inbox',
    title: sourceKey,
    text,
  });

  // A due routine without priority items activates as a routine run.
  makeDue();
  await manager.tick();
  assert.equal(requests.length, 1);
  assert.match(requests[0].text, /kind="routine"[\s\S]*<routine id="minute"[\s\S]*Run the routine\./);
  finishRun();
  await manager.drainActivationQueue();
  assert.equal(requests.length, 1, 'nothing is chained without priority items');

  // Priority items merge by source and outrank the due routine.
  const first = enqueue('pendency:one', 'first reply');
  assert.equal(enqueue('pendency:one', 'second reply').id, first.id);
  enqueue('pendency:two', 'other reply');
  assert.equal(manager.describePriorityQueue(bot.id)[0].messageCount, 2);
  makeDue();
  await manager.tick();
  assert.equal(requests.length, 2);
  assert.match(requests[1].text, /kind="priority"[\s\S]*first reply[\s\S]*second reply/);
  assert.doesNotMatch(requests[1].text, /<routine/);

  // A message from the source being processed creates a new item instead of joining the running one.
  const reopened = enqueue('pendency:one', 'late reply');
  assert.notEqual(reopened.id, first.id);

  // Auto-continue disabled: finishing does not chain the next priority item.
  await manager.updateBotConfig(bot.id, { priorityAutoContinue: false });
  finishRun();
  await manager.drainActivationQueue();
  assert.equal(requests.length, 2, 'disabled auto-continuation waits for the next activation');
  makeDue();
  await manager.tick();
  assert.match(requests[2].text, /kind="priority"[\s\S]*other reply/, 'the due routine still delivers priority work first');
  finishRun();

  // Auto-continue enabled: every finished run consumes the next priority item until empty.
  await manager.updateBotConfig(bot.id, { priorityAutoContinue: true });
  await manager.drainActivationQueue();
  assert.match(requests[3].text, /kind="priority"[\s\S]*late reply/);
  finishRun();
  await manager.drainActivationQueue();
  assert.equal(requests.length, 4, 'chaining stops when the priority queue is empty');
  assert.equal(manager.describePriorityQueue(bot.id).length, 0);
  makeDue();
  await manager.tick();
  assert.equal(requests.length, 5, 'a due routine runs once the priority queue is empty');
  assert.match(requests[4].text, /kind="routine"/);
  finishRun();
  await manager.drainActivationQueue();
  assert.equal(requests.length, 5, 'nothing is chained after a routine run');
  assert.equal(manager.describePriorityQueue(bot.id).length, 0);
  requests.length = 0;

  // A run stopped by the user does not chain.
  enqueue('thread:x', 'prompt');
  database.insertMessage({ id: 'stopped-run', conversationId: bot.conversationId, role: 'assistant', status: 'aborted', stoppedByUser: true });
  finishRun('stopped-run');
  await manager.drainActivationQueue();
  assert.equal(requests.length, 0, 'stopped runs do not consume the priority queue');
  assert.equal(manager.continueAfterRun.has(bot.id), false);
  database.clearBotPriorityQueue(bot.id);

  // Snooze blocks scheduled routine activations but not manual ones.
  manager.setBotSnooze(bot.id, { durationMinutes: 60 });
  makeDue();
  await manager.tick();
  assert.equal(requests.length, 0, 'Snooze blocks due routines');
  assert.equal(await manager.activateBot(bot.id, { trigger: 'manual', force: true }), true);
  assert.match(requests[0].text, /kind="review"/);
  finishRun();
  manager.setBotSnooze(bot.id, { reset: true });

  // Paused bots do not run scheduled routines.
  await manager.updateBotConfig(bot.id, { status: 'paused' });
  makeDue();
  await manager.tick();
  assert.equal(requests.length, 1, 'a paused bot does not run its routines');
  assert.equal(database.getBot(bot.id).status, 'paused');
  await manager.updateBotConfig(bot.id, { status: 'active' });

  // Explicit activation runs right after the current run and before priority items.
  enqueue('thread:z', 'queued prompt');
  chatRunner.runs.set(bot.conversationId, {});
  assert.deepEqual(await manager.activateBot(bot.id, { trigger: 'manual', force: true }), { queued: true, reason: 'working' });
  assert.equal(manager.describePriorityQueue(bot.id)[0].kind, 'activation');
  finishRun();
  await manager.drainActivationQueue();
  assert.match(requests[1].text, /kind="priority"[\s\S]*queued prompt/, 'priority work outranks the bare review');
  finishRun();
  await manager.drainActivationQueue();
  assert.equal(requests.length, 2, 'nothing else is queued after the priority item');

  // Anti-concurrency: one claim wins, removal and reorder skip claimed items.
  const contested = enqueue('pendency:race', 'race');
  const claims = ['a', 'b', 'c'].map((claimId) => database.claimBotPriorityItem(contested.id, claimId));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.throws(() => database.removeBotPriorityItem(bot.id, contested.id), /already running/);
  enqueue('pendency:race', 'arrived while claimed');
  database.releaseBotPriorityItem(contested.id);
  const merged = manager.describePriorityQueue(bot.id);
  assert.equal(merged.length, 1, 'released claims merge with new messages from the same source');
  assert.equal(database.getBotPriorityItem(merged[0].id).entries.map((entry) => entry.text).join(','), 'race,arrived while claimed');
  database.claimBotPriorityItem(merged[0].id, 'stale');
  database.releaseStaleBotPriorityClaims();
  assert.equal(manager.describePriorityQueue(bot.id)[0].claimed, false, 'startup releases interrupted claims');

  // Duplicate source messages (mentions) are delivered once.
  assert.ok(manager.enqueueThreadMessage(bot.conversationId, { sourceConversationId: 's', kind: 'mention', title: 'm', text: 'x', sourceMessageId: 'msg-1' }));
  assert.equal(manager.enqueueThreadMessage(bot.conversationId, { sourceConversationId: 's', kind: 'mention', title: 'm', text: 'x', sourceMessageId: 'msg-1' }), null);

  broadcasts.length = 0;
  manager.noteRunStarted(bot.conversationId, 'started-run');
  assert.deepEqual(broadcasts, ['bots:updated'], 'a run start refreshes the bot state shown by the renderer');
  assert.equal(manager.describeBots()[0].scheduleState, 'working');
  database.updateBotScheduler(bot.id, { activeAssistantMessageId: null });

  await manager.fullResetBot(bot.id);
  assert.equal(manager.describePriorityQueue(bot.id).length, 0, 'full reset clears the priority queue');
  assert.deepEqual(database.getBot(bot.id).routineRuns, {}, 'full reset does not resurrect routine run history');

  // 2026-12-11: A weekly occurrence yesterday keeps today's tick from
  // introducing a new occurrence while exercising the persisted observation across a restart.
  const restoredDataFolder = resolveBotDataFolder(database.getBot(bot.id));
  mkdirSync(restoredDataFolder, { recursive: true });
  const now = new Date();
  const missed = new Date(now);
  missed.setDate(missed.getDate() - 1);
  missed.setHours(12, 0, 0, 0);
  const cron = `0 12 * * ${missed.getDay()}`;
  writeFileSync(join(restoredDataFolder, 'routines.json'), JSON.stringify({
    version: 1,
    routines: [{ id: 'minute', name: 'Minute', cron, prompt: 'Run the routine.' }],
  }), 'utf8');
  database.clearBotPriorityQueue(bot.id);
  requests.length = 0;
  manager.stop();
  const recoveryManager = new BotManager();
  recoveryManager.attachChatRunner(chatRunner);
  const seedDowntime = () => {
    database.updateBotScheduler(bot.id, { routineRuns: {}, activeAssistantMessageId: null });
    database.setBotRoutineSchedule(bot.id, {
      observedAt: missed.getTime() - 60_000,
      windowKey: JSON.stringify([database.getBotSettings().activationWindow, database.getBot(bot.id).activationWindow]),
      routines: { minute: { cron, pending: null } },
    });
  };

  await recoveryManager.updateBotConfig(bot.id, { activationWindow: null });
  assert.equal(database.getBotSettings().catchUpMissedRoutines, false);
  seedDowntime();
  await recoveryManager.tick({ now, resumed: true });
  assert.equal(requests.length, 0, 'global recovery is disabled by default');

  database.setBotSettings({ catchUpMissedRoutines: true });
  const blocker = await recoveryManager.createBotFromConfig({ name: 'Busy bot', model: bot.model });
  database.setBotSettings({ maxConcurrentBots: 1 });
  chatRunner.runs.set(blocker.conversationId, {});
  seedDowntime();
  await recoveryManager.tick({ now, resumed: true });
  assert.equal(requests.length, 0, 'a recovered occurrence waits for capacity');
  assert.ok(recoveryManager.activationQueue.has(bot.id));
  const routinesPath = join(restoredDataFolder, 'routines.json');
  const validRoutines = JSON.stringify({
    version: 1,
    routines: [{ id: 'minute', name: 'Minute', cron, prompt: 'Run the routine.' }],
  });
  writeFileSync(routinesPath, '{', 'utf8');
  recoveryManager.botFiles.delete(bot.id);
  await recoveryManager.tick({ now });
  assert.equal(database.getBotRoutineSchedule(bot.id).routines.minute.pending, missed.getTime(),
    'an unreadable schedule does not discard a recovered occurrence');
  writeFileSync(routinesPath, validRoutines, 'utf8');
  recoveryManager.botFiles.delete(bot.id);
  chatRunner.runs.delete(blocker.conversationId);
  await recoveryManager.tick({ now });
  assert.equal(requests.length, 1, 'global recovery applies to existing bots without individual settings');
  assert.match(requests[0].text, /kind="routine"[\s\S]*<routine id="minute"/);
  assert.ok(requests[0].text.includes(missed.toISOString()), 'the recovered routine retains its scheduled time');
  chatRunner.runs.delete(bot.conversationId);
  database.updateBotScheduler(bot.id, { activeAssistantMessageId: 'recovered-run' });
  recoveryManager.noteRunFinished(bot.conversationId, 'recovered-run');
  await recoveryManager.tick({ now, resumed: true });
  assert.equal(requests.length, 1, 'repeated resume ticks do not deliver the occurrence twice');

  const todayOnly = { days: [now.getDay()] };
  for (const windowOwner of ['global', 'bot']) {
    database.setBotSettings({ activationWindow: windowOwner === 'global' ? todayOnly : null });
    await recoveryManager.updateBotConfig(bot.id, { activationWindow: windowOwner === 'bot' ? todayOnly : null });
    seedDowntime();
    await recoveryManager.tick({ now, resumed: true });
    assert.equal(requests.length, 1, `${windowOwner} window excludes the missed scheduled time`);
    assert.equal(database.getBotRoutineSchedule(bot.id).routines.minute.pending, null);
  }

  recoveryManager.stop();
  console.log('Bot priority queue tests passed.');
} finally {
  database.closeDatabase();
}
process.exit(0);
