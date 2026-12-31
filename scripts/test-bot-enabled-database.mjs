import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const testProfile = mkdtempSync(join(tmpdir(), 'avi-bot-enabled-test-'));
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = resolvedProfile;

let database;
try {
  database = await import('../src/main/database.js');
  assert.equal(database.getBotSettings().catchUpMissedRoutines, true, 'new profiles enable missed routine recovery');
  assert.equal(database.getBotSettings().proactiveActivations, 'few', 'new profiles enable a few proactive activations');
  assert.equal(database.getBotSettings().botCollaboration, true);
  database.setBotSettings({ catchUpMissedRoutines: false, proactiveActivations: 'disabled', botCollaboration: false });
  const { BotManager, resolveBotDataFolder } = await import('../src/main/bot-manager.js');
  const {
    createBot,
    createConversation,
    getBot,
    getBotSchedulerSnoozeUntil,
    setBotSchedulerSnoozeUntil,
    updateBot,
    updateBotScheduler,
  } = database;
  const conversation = createConversation({ model: 'test/model', projectPath: resolvedProfile });
  const bot = createBot({
    conversationId: conversation.id,
    name: 'Enabled bot',
    iconSeed: 'enabled-bot',
    model: 'test/model',
  });
  assert.equal(database.getBotSettings().catchUpMissedRoutines, false, 'creating a bot preserves the global recovery opt-out');
  assert.equal(database.getBotSettings().proactiveActivations, 'disabled', 'creating a bot preserves the global proactive opt-out');
  const otherConversation = createConversation({ model: 'test/model', projectPath: resolvedProfile });
  const otherBot = createBot({
    conversationId: otherConversation.id,
    name: 'Other bot',
    iconSeed: 'other-bot',
    model: 'test/model',
  });

  const invalidModeBot = createBot({
    conversationId: createConversation({ model: 'test/model', projectPath: resolvedProfile }).id,
    name: 'Invalid mode bot',
    iconSeed: 'invalid-mode-bot',
    model: 'test/model',
    permissionMode: 'invalid',
    enabled: false,
  });
  const naturalBotIds = database.listBots().map((item) => item.id);
  assert.deepEqual(
    database.listBots({ displayOrder: true }).map((item) => item.id),
    naturalBotIds,
    'default display order matches the scheduler order',
  );

  const reorderedBotIds = [...naturalBotIds].reverse();
  assert.deepEqual(database.setBotOrder(reorderedBotIds), reorderedBotIds, 'saving returns the ordered IDs');
  assert.deepEqual(database.listBots({ displayOrder: true }).map((item) => item.id), reorderedBotIds);
  assert.deepEqual(database.listBots().map((item) => item.id), naturalBotIds, 'scheduler order is unchanged');

  for (const invalidIds of [
    [reorderedBotIds[0], reorderedBotIds[0], reorderedBotIds[2]],
    reorderedBotIds.slice(1),
    [...reorderedBotIds.slice(0, -1), 'unknown-bot-id'],
  ]) {
    assert.throws(() => database.setBotOrder(invalidIds), /botIds must list every bot exactly once\./);
    assert.deepEqual(
      database.listBots({ displayOrder: true }).map((item) => item.id),
      reorderedBotIds,
      'invalid orders do not change the saved order',
    );
  }

  const newBot = createBot({
    conversationId: createConversation({ model: 'test/model', projectPath: resolvedProfile }).id,
    name: 'New ordering bot',
    iconSeed: 'new-ordering-bot',
    model: 'test/model',
    enabled: false,
  });
  assert.deepEqual(
    database.listBots({ displayOrder: true }).map((item) => item.id),
    [...reorderedBotIds, newBot.id],
    'new bots follow the saved order',
  );
  assert.deepEqual(database.setBotOrder([newBot.id, ...reorderedBotIds]), [newBot.id, ...reorderedBotIds]);
  database.deleteBot(newBot.id);
  assert.deepEqual(
    database.listBots({ displayOrder: true }).map((item) => item.id),
    reorderedBotIds,
    'deleted bots are omitted from the saved order',
  );

  assert.equal(invalidModeBot.permissionMode, 'approve_for_me', 'invalid creation values use the safe default');
  assert.equal(bot.permissionMode, 'approve_for_me', 'new bots retain the existing approval mode');
  assert.equal(updateBot(bot.id, { permissionMode: 'full_access' }).permissionMode, 'full_access');
  assert.equal(getBot(bot.id).permissionMode, 'full_access', 'permission mode survives a fresh read');
  assert.equal(updateBot(bot.id, { name: bot.name }).permissionMode, 'full_access', 'unrelated changes preserve permission mode');
  assert.equal(updateBot(bot.id, { permissionMode: 'read_only' }).permissionMode, 'read_only');
  assert.equal(getBot(bot.id).permissionMode, 'read_only', 'read-only mode survives a fresh read');
  for (const permissionMode of ['invalid', 'ask_for_approval', null, 'approve_for_me']) {
    assert.equal(updateBot(bot.id, { permissionMode }).permissionMode, 'approve_for_me');
  }
  assert.equal(bot.enabled, true, 'new bots are enabled by default');
  assert.deepEqual(bot.routineRuns, {}, 'new bots have no routine run history');
  assert.equal(bot.legacy.instructions, '', 'legacy migration data is exposed separately');
  assert.equal(updateBot(bot.id, { enabled: false }).enabled, false, 'disabled state is persisted');
  assert.equal(getBot(bot.id).enabled, false, 'disabled state survives a fresh read');
  assert.equal(updateBot(bot.id, { enabled: true }).enabled, true, 'bots can be enabled again');

  const activationRequests = [];
  const manager = new BotManager();
  manager.attachChatRunner({
    runs: new Map(),
    send: async (request) => {
      activationRequests.push(request);
      return { message: { id: `message-${activationRequests.length}` } };
    },
  });
  // Seed a pending occurrence for both bots to exercise per-bot Snooze admission.
  const currentHour = new Date();
  currentHour.setMinutes(0, 0, 0);
  for (const target of [bot, otherBot]) {
    const dataFolder = join(resolveBotDataFolder(target));
    await mkdir(dataFolder, { recursive: true });
    await writeFile(join(dataFolder, 'routines.json'), JSON.stringify({
      version: 1,
      routines: [{ id: 'hourly', name: 'Hourly', cron: '0 * * * *', prompt: 'Run the hourly check.' }],
    }), 'utf8');
    database.setBotRoutineSchedule(target.id, {
      observedAt: Date.now(),
      windowKey: JSON.stringify([database.getBotSettings().activationWindow, getBot(target.id).activationWindow]),
      routines: { hourly: { cron: '0 * * * *', pending: currentHour.getTime() } },
    });
  }
  manager.botFiles.delete(bot.id);
  manager.botFiles.delete(otherBot.id);
  const timedBotSnooze = manager.setBotSnooze(bot.id, { durationMinutes: 60 });
  assert.equal(timedBotSnooze.active, true);
  assert.equal(timedBotSnooze.mode, 'until');
  assert.equal(getBot(bot.id).snoozeUntil, timedBotSnooze.until, 'timed bot Snooze is persisted');
  assert.equal(getBot(otherBot.id).snoozeUntil, null, 'bot Snooze is isolated to its target');
  assert.equal(
    new BotManager().getBotSnooze(bot.id).until,
    timedBotSnooze.until,
    'timed bot Snooze survives a new manager',
  );
  assert.equal(
    manager.describeBots().find((item) => item.id === bot.id)?.scheduleState,
    'sleep',
    'a snoozed bot is described as sleeping',
  );
  const cumulativeBotSnooze = manager.setBotSnooze(bot.id, { durationMinutes: 60 });
  assert.equal(
    new Date(cumulativeBotSnooze.until).getTime(),
    new Date(timedBotSnooze.until).getTime() + 3_600_000,
    'timed bot Snooze adds to its active deadline',
  );

  const botRunsBeforeSnooze = { ...getBot(bot.id).routineRuns };
  await manager.tick();
  assert.deepEqual(
    activationRequests.map((request) => request.conversationId),
    [otherBot.conversationId],
    'bot Snooze blocks only the target bot scheduled activation',
  );
  assert.deepEqual(
    getBot(bot.id).routineRuns,
    botRunsBeforeSnooze,
    'bot Snooze does not record a routine run for the target bot',
  );
  assert.equal(await manager.activateBot(bot.id, { trigger: 'manual', force: true }), true);
  assert.equal(
    activationRequests.at(-1)?.conversationId,
    bot.conversationId,
    'manual activation remains available during bot Snooze',
  );
  assert.deepEqual(
    manager.setBotSnooze(bot.id, { reset: true }),
    { active: false, mode: null, until: null },
    'Reset clears only the target bot Snooze',
  );
  assert.equal(getBot(otherBot.id).snoozeUntil, null);
  assert.deepEqual(
    manager.setBotSnooze(bot.id, { untilRestart: true }),
    { active: true, mode: 'until-restart', until: null },
  );
  assert.equal(getBot(bot.id).snoozeUntil, null, 'restart bot Snooze is not persisted');
  assert.equal(
    new BotManager().getBotSnooze(bot.id).active,
    false,
    'restart bot Snooze ends with the manager process',
  );
  manager.setBotSnooze(bot.id, { reset: true });
  assert.throws(
    () => manager.setBotSnooze(bot.id, { durationMinutes: 30 }),
    /must be 60, 360, or 1440 minutes/,
  );

  activationRequests.length = 0;
  const timedSnooze = manager.setSchedulerSnooze({ durationMinutes: 60 });
  assert.equal(timedSnooze.active, true);
  assert.equal(timedSnooze.mode, 'until');
  assert.equal(getBotSchedulerSnoozeUntil(), timedSnooze.until, 'timed Snooze is persisted');
  assert.equal(new BotManager().getSchedulerSnooze().until, timedSnooze.until, 'timed Snooze survives a new manager');
  const cumulativeSnooze = manager.setSchedulerSnooze({ durationMinutes: 60 });
  assert.equal(
    new Date(cumulativeSnooze.until).getTime(),
    new Date(timedSnooze.until).getTime() + 3_600_000,
    'timed Snooze adds to the active deadline',
  );

  const runsBeforeSnooze = { ...getBot(bot.id).routineRuns };
  await manager.tick();
  assert.equal(activationRequests.length, 0, 'Snooze blocks scheduled activations');
  assert.deepEqual(getBot(bot.id).routineRuns, runsBeforeSnooze, 'Snooze does not record routine runs');

  assert.equal(await manager.activateBot(bot.id, { trigger: 'manual', force: true }), true);
  assert.equal(activationRequests.length, 1, 'manual activation remains available during Snooze');
  assert.deepEqual(getBot(bot.id).routineRuns, runsBeforeSnooze, 'manual activation does not record routine runs');

  const resetTimedSnooze = manager.setSchedulerSnooze({ reset: true });
  assert.deepEqual(resetTimedSnooze, { active: false, mode: null, until: null });
  assert.equal(getBotSchedulerSnoozeUntil(), null, 'Reset clears a timed Snooze deadline');

  const restartSnooze = manager.setSchedulerSnooze({ untilRestart: true });
  assert.deepEqual(restartSnooze, { active: true, mode: 'until-restart', until: null });
  assert.equal(getBotSchedulerSnoozeUntil(), null, 'restart Snooze is not persisted');
  assert.equal(new BotManager().getSchedulerSnooze().active, false, 'restart Snooze ends with the manager process');
  assert.deepEqual(
    manager.setSchedulerSnooze({ reset: true }),
    { active: false, mode: null, until: null },
    'Reset clears a restart Snooze',
  );
  assert.throws(
    () => manager.setSchedulerSnooze({ durationMinutes: 30 }),
    /must be 60, 360, or 1440 minutes/,
  );
  setBotSchedulerSnoozeUntil(null);

  database.closeDatabase();
  const legacy = new DatabaseSync(join(resolvedProfile, '.aivax', 'aivax.sqlite'));
  legacy.prepare('UPDATE bots SET permission_mode = ? WHERE id = ?').run('invalid', bot.id);
  legacy.close();
  database = await import('../src/main/database.js?permission-normalization');
  assert.equal(database.getBotSettings().botCollaboration, false, 'collaboration opt-out survives reopening');
  assert.throws(() => database.setBotSettings({ botCollaboration: 'false' }), /true or false/);
  assert.equal(database.getBotSettings().catchUpMissedRoutines, false, 'stored recovery opt-out survives reopening');
  assert.equal(database.getBotSettings().proactiveActivations, 'disabled', 'stored proactive opt-out survives reopening');
  assert.equal(database.getBot(bot.id).permissionMode, 'approve_for_me', 'invalid stored modes use the safe default');
  database.closeDatabase();
  const legacySchema = new DatabaseSync(join(resolvedProfile, '.aivax', 'aivax.sqlite'));
  legacySchema.exec('ALTER TABLE bots DROP COLUMN permission_mode');
  legacySchema.exec('ALTER TABLE bots DROP COLUMN routine_runs');
  legacySchema.close();
  database = await import('../src/main/database.js?permission-migration');
  assert.equal(database.getBot(bot.id).permissionMode, 'approve_for_me', 'existing bots migrate to the safe default');
  assert.deepEqual(database.getBot(bot.id).routineRuns, {}, 'existing bots without routine_runs migrate cleanly');
  assert.equal(database.getBot(bot.id).name, bot.name, 'migration preserves existing configuration');
  database.updateBot(bot.id, { permissionMode: 'full_access' });
  assert.throws(() => database.setBotSettings({ catchUpMissedRoutines: 'false' }), /true or false/);
  database.setBotSettings({ catchUpMissedRoutines: true });
  database.closeDatabase();
  database = await import('../src/main/database.js?permission-reopen');
  assert.equal(database.getBot(bot.id).permissionMode, 'full_access', 'reopening preserves an explicit permission choice');
  assert.deepEqual(
    database.listBots({ displayOrder: true }).map((item) => item.id),
    reorderedBotIds,
    'display order survives closing and reopening the database',
  );
  assert.deepEqual(Object.keys(database.getBotSettings()).sort(), ['activationWindow', 'botCollaboration', 'catchUpMissedRoutines', 'executionMode', 'maxConcurrentBots', 'proactiveActivations']);
  assert.equal(database.getBotSettings().catchUpMissedRoutines, true);
  assert.equal(database.getBotSettings().proactiveActivations, 'disabled', 'stored proactive opt-out survives unrelated settings updates');
  assert.equal(database.setBotSettings({ catchUpMissedRoutines: false }).catchUpMissedRoutines, false);
  assert.equal(Object.hasOwn(database.getBot(bot.id), 'catchUpMissedRoutines'), false);

  assert.equal(database.setBotSettings({ proactiveActivations: 'few' }).proactiveActivations, 'few');
  database.closeDatabase();
  database = await import('../src/main/database.js?proactive-activations-reopen');
  assert.equal(database.getBotSettings().proactiveActivations, 'few', 'proactive activation setting survives reopening the database');
  assert.equal(database.setBotSettings({ proactiveActivations: 'more' }).proactiveActivations, 'more');
  assert.equal(
    database.setBotSettings({ catchUpMissedRoutines: true }).proactiveActivations,
    'more',
    'unrelated global settings patches preserve the proactive activation choice',
  );
  assert.throws(
    () => database.setBotSettings({ proactiveActivations: 'invalid' }),
    /Proactive activations/,
    'invalid proactive activation values are rejected',
  );
  assert.equal(database.getBotSettings().proactiveActivations, 'more', 'rejected values do not change the saved proactive activation setting');
  assert.equal(database.setBotSettings({ proactiveActivations: 'disabled' }).proactiveActivations, 'disabled');

  console.log('Bot enabled, Snooze, and permission migration database tests passed.');
} finally {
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
