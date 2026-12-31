import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(tmpdir(), '.avi', 'visualizations', `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`, 'bot-delivery');
mkdirSync(root, { recursive: true });
process.env.USERPROFILE = mkdtempSync(join(root, 'profile-'));
const database = await import('../src/main/database.js');
const { BotManager, resolveBotDataFolder } = await import('../src/main/bot-manager.js');
const { ChatRunner } = await import('../src/main/chat-runner.js');
const { CLIENT_TOOLS } = await import('../src/main/client-tools.js');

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
    name: 'Receiving bot',
    model: 'test:model',
    permissionMode: 'read_only',
    workingFolder: join(process.env.USERPROFILE, 'work'),
  });
  const sender = await manager.createBotFromConfig({ name: 'Sender', model: 'test:sender' });
  const runner = new ChatRunner({
    registry: { resolve: (id) => ({ model: { id, capabilities: {} } }) },
    sendEvent() {},
  });
  const started = [];
  runner.start = (request) => {
    started.push(request);
    runner.runs.set(request.conversationId, { assistantMessageId: 'test-assistant', queue: [] });
  };
  const tool = CLIENT_TOOLS.find(({ name }) => name === 'chat_send_prompt');
  const send = (prompt, options) => tool.execute(
    { threadId: bot.conversationId, prompt, ...options },
    { conversationId: sender.conversationId, chatRunner: runner, permissionMode: 'full_access' },
  );
  assert.match(await send('Start now'), /Status: running$/);
  assert.equal(started[0].permissionMode, 'read_only');
  assert.equal(started[0].model, bot.model);
  const initial = database.getMessage(started[0].userMessageId);
  assert.ok(initial.content.includes(`from_thread_id="${sender.conversationId}"`));
  assert.equal(initial.fromAgent, true);
  assert.match(await send('First'), /Status: queued$/);
  let cancelled = false;
  runner.pendingQuestions.set('question', {
    conversationId: bot.conversationId,
    finish: (answer) => { cancelled = answer.cancelled; },
  });
  assert.match(await send('Second', { mode: 'queue' }), /Status: queued_waiting_for_input$/);
  assert.equal(cancelled, false);
  assert.match(await send('Correction', { mode: 'steer' }), /Status: steered$/);
  assert.equal(cancelled, true);
  const queue = runner.runs.get(bot.conversationId).queue;
  const messages = queue.map((item) => database.getMessage(item.userMessageId));
  assert.deepEqual(messages.map((message) => message.status), ['steered', 'queued', 'queued']);
  assert.ok(messages[0].content.includes('Correction'));
  assert.ok(messages[1].content.includes('First'));
  assert.ok(messages[2].content.includes('Second'));
  assert.ok(queue.every((item) => item.permissionMode === 'read_only'));
  await assert.rejects(send('Invalid', { mode: 'other' }), /mode must be/);
  await assert.rejects(send('Ambiguous', { mode: 'steer', low_priority: true }), /not both/);
  const mention = {
    conversationId: sender.conversationId,
    messageId: 'source-mention',
    content: `:mention{bot-id="${bot.id}"} Review this.`,
  };
  await runner.forwardMentions(mention);
  await runner.forwardMentions(mention);
  const pending = runner.runs.get(bot.conversationId).queue;
  assert.equal(pending.length, 4, 'repeated mentions are delivered only once');
  assert.equal(database.getMessage(pending.at(-1).userMessageId).status, 'queued');
  assert.equal(started.length, 1);
  assert.equal(manager.activationQueue.size, 0);
  runner.runs.clear();

  await manager.saveBotRoutines(bot.id, [
    { id: 'minute', name: 'Minute', cron: '* * * * *', prompt: 'Run the routine.' },
  ]);
  const makeDue = () => {
    database.updateBotScheduler(bot.id, { routineRuns: {} });
    database.setBotRoutineSchedule(bot.id, {
      observedAt: Date.now(),
      windowKey: JSON.stringify([database.getBotSettings().activationWindow, database.getBot(bot.id).activationWindow]),
      routines: { minute: { cron: '* * * * *', pending: Math.floor(Date.now() / 60_000) * 60_000 } },
    });
  };
  manager.setBotSnooze(bot.id, { durationMinutes: 60 });
  makeDue();
  await manager.tick();
  assert.equal(requests.length, 0, 'Snooze blocks due routines');
  assert.equal(await manager.activateBot(bot.id, { trigger: 'manual', force: true }), true);
  assert.match(requests[0].text, /kind="review"/);
  chatRunner.runs.delete(bot.conversationId);
  manager.setBotSnooze(bot.id, { reset: true });

  await manager.updateBotConfig(bot.id, { status: 'paused' });
  makeDue();
  await manager.tick();
  assert.equal(requests.length, 1, 'a paused bot does not run its routines');
  assert.equal(database.getBot(bot.id).status, 'paused');
  await manager.updateBotConfig(bot.id, { status: 'active' });

  broadcasts.length = 0;
  manager.noteRunStarted(bot.conversationId, 'started-run');
  assert.deepEqual(broadcasts, ['bots:updated'], 'a run start refreshes the bot state shown by the renderer');
  assert.equal(manager.describeBots()[0].scheduleState, 'working');
  database.updateBotScheduler(bot.id, { activeAssistantMessageId: null });

  await manager.fullResetBot(bot.id);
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
  database.setBotSettings({ catchUpMissedRoutines: false });
  seedDowntime();
  await recoveryManager.tick({ now, resumed: true });
  assert.equal(requests.length, 0, 'global recovery can be disabled');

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
  console.log('Bot delivery and routine recovery tests passed.');
} finally {
  database.closeDatabase();
}
process.exit(0);
