import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const profile = resolve(mkdtempSync(join(tmpdir(), 'avi-goal-budget-')));
assert.ok(profile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = profile;

const timeout = setTimeout(() => {
  console.error('Goal budget test timed out.');
  process.exit(1);
}, 30_000);

let database;
try {
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const { createConversation, getGoalForConversation } = database;
  const model = {
    id: 'test:model',
    modelId: 'test-model',
    providerName: 'Test',
    interface: 'responses',
    reasoning: ['high'],
    context: { input: 100_000, output: 10_000 },
  };
  const preferences = database.getPreferences();
  preferences.tuning.asyncMemoryHintsEnabled = false;

  function buildRunner(stream) {
    const provider = { getContributions: () => ({ tools: [] }), stream };
    return new ChatRunner({
      getPreferences: () => preferences,
      registry: {
        resolve: () => ({ model, provider }),
        listModels: () => [model],
      },
      sendEvent: () => {},
    });
  }

  async function waitFor(predicate) {
    const deadline = Date.now() + 5_000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Timed out waiting for Goal budget state.');
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
  }

  function conversation() {
    return createConversation({ model: model.id, projectPath: process.cwd() });
  }

  async function start(runner, chat, budget = {}) {
    return runner.startGoal({
      conversationId: chat.id,
      model: model.id,
      specification: 'Complete and verify the requested work.',
      sendInitialPrompt: false,
      ...budget,
    });
  }

  async function run(runner, chat, goal) {
    await runner.send({
      conversationId: chat.id,
      model: model.id,
      text: 'Begin the work.',
      workMode: 'goal',
      goalId: goal.id,
      permissionMode: 'full_access',
    });
  }

  const idleRunner = buildRunner(async () => {
    throw new Error('Unexpected provider call.');
  });
  const defaultsChat = conversation();
  const defaults = await start(idleRunner, defaultsChat);
  assert.equal(defaults.goal.tokenLimit, null);
  assert.equal(defaults.goal.timeLimitMs, null);
  assert.equal(getGoalForConversation(defaultsChat.id).tokenLimit, null);
  assert.equal(getGoalForConversation(defaultsChat.id).timeLimitMs, null);

  for (const field of ['tokenLimit', 'timeLimitMs']) {
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '10', true]) {
      const chat = conversation();
      await assert.rejects(start(idleRunner, chat, { [field]: value }));
      assert.equal(getGoalForConversation(chat.id), null);
      await assert.rejects(idleRunner.changeGoal({
        conversationId: defaultsChat.id,
        action: 'budget',
        [field]: value,
      }));
      assert.equal(getGoalForConversation(defaultsChat.id)[field], null);
    }
  }

  const budgetChat = conversation();
  const initial = await start(idleRunner, budgetChat, { tokenLimit: 100, timeLimitMs: 20_000 });
  assert.equal(initial.goal.tokenLimit, 100);
  assert.equal(initial.goal.timeLimitMs, 20_000);
  assert.equal(getGoalForConversation(budgetChat.id).tokenLimit, 100);
  assert.equal(getGoalForConversation(budgetChat.id).timeLimitMs, 20_000);
  await idleRunner.changeGoal({ conversationId: budgetChat.id, action: 'budget', tokenLimit: 200 });
  assert.equal(getGoalForConversation(budgetChat.id).tokenLimit, 200);
  assert.equal(getGoalForConversation(budgetChat.id).timeLimitMs, 20_000);
  await idleRunner.changeGoal({ conversationId: budgetChat.id, action: 'budget', timeLimitMs: null });
  assert.equal(getGoalForConversation(budgetChat.id).tokenLimit, 200);
  assert.equal(getGoalForConversation(budgetChat.id).timeLimitMs, null);
  await idleRunner.changeGoal({ conversationId: budgetChat.id, action: 'budget', tokenLimit: null });
  assert.equal(getGoalForConversation(budgetChat.id).tokenLimit, null);

  const { CLIENT_TOOLS } = await import('../src/main/client-tools.js');
  const startTool = CLIENT_TOOLS.find((tool) => tool.name === 'start_goal');
  const budgetTool = CLIENT_TOOLS.find((tool) => tool.name === 'set_goal_budget');
  const statusTool = CLIENT_TOOLS.find((tool) => tool.name === 'get_goal_status');
  const agentChat = conversation();
  const context = { conversationId: agentChat.id, chatRunner: idleRunner, model: model.id };
  await startTool.execute({
    specification: 'Review the report in under two minutes and 5000 tokens.',
    token_limit: 5000,
    time_limit_seconds: 120,
  }, context);
  assert.equal(getGoalForConversation(agentChat.id).timeLimitMs, 120_000);
  await budgetTool.execute({ time_limit_seconds: 180 }, context);
  assert.equal(getGoalForConversation(agentChat.id).timeLimitMs, 180_000);
  assert.equal(getGoalForConversation(agentChat.id).tokenLimit, 5000);
  await assert.rejects(budgetTool.execute({}, context));
  await assert.rejects(budgetTool.execute({ time_limit_seconds: '10' }, context));

  const defaultStatus = JSON.parse(await statusTool.execute({}, {
    chatRunner: idleRunner,
    conversationId: defaultsChat.id,
  }));
  assert.deepEqual(defaultStatus, {
    goal_id: defaults.goal.id,
    status: 'active',
    active_time_ms: defaultStatus.active_time_ms,
    tokens_transacted: 0,
    assistant_messages: 0,
    token_limit: null,
    token_percent_used: null,
    time_limit_ms: null,
    time_percent_used: null,
  });
  assert.ok(Number.isSafeInteger(defaultStatus.active_time_ms));

  const statusChat = conversation();
  const statusGoal = await start(idleRunner, statusChat, { tokenLimit: 40, timeLimitMs: 8_000 });
  database.updateGoal({
    ...getGoalForConversation(statusChat.id),
    status: 'paused',
    activeElapsedMs: 4_321,
    resumedAt: null,
  });
  for (const message of [
    { role: 'assistant', goalId: statusGoal.goal.id, usage: { inputTokens: 3, outputTokens: 2 } },
    { role: 'assistant', goalId: 'another-goal', usage: { inputTokens: 100, outputTokens: 100 } },
    { role: 'user', goalId: statusGoal.goal.id, usage: { inputTokens: 100, outputTokens: 100 } },
    { role: 'assistant', usage: { inputTokens: 100, outputTokens: 100 } },
    { role: 'assistant', goalId: statusGoal.goal.id, usage: { inputTokens: 4, outputTokens: 1 } },
  ]) {
    database.insertMessage({ conversationId: statusChat.id, ...message });
  }

  const statusContext = { chatRunner: idleRunner, conversationId: statusChat.id };
  const pausedStatus = JSON.parse(await statusTool.execute({}, statusContext));
  assert.deepEqual(pausedStatus, {
    goal_id: statusGoal.goal.id,
    status: 'paused',
    active_time_ms: 4_321,
    tokens_transacted: 10,
    assistant_messages: 2,
    token_limit: 40,
    token_percent_used: 25,
    time_limit_ms: 8_000,
    time_percent_used: 54.01,
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  assert.equal(JSON.parse(await statusTool.execute({}, statusContext)).active_time_ms, 4_321);

  database.updateGoal({
    ...getGoalForConversation(statusChat.id),
    status: 'completed',
    endedAt: new Date().toISOString(),
  });
  await assert.rejects(statusTool.execute({}, statusContext));
  await assert.rejects(statusTool.execute({}, {
    chatRunner: idleRunner,
    conversationId: conversation().id,
  }));

  let tokenCalls = 0;
  const tokenRunner = buildRunner(async (request) => {
    tokenCalls += 1;
    if (tokenCalls === 1) {
      request.onEvent({ type: 'usage', usage: { inputTokens: 6, outputTokens: 4 } });
      return {
        assistantContent: '',
        toolCalls: [{
          callId: 'should-not-execute',
          name: 'update_goal_status',
          argumentsText: JSON.stringify({
            status: 'completed',
            summary: 'This tool must not execute after the ceiling.',
            __requires_human_approval: false,
            __invocation_goal: 'Complete the Goal.',
          }),
        }],
      };
    }
    return new Promise((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(new Error('Aborted.')), { once: true });
    });
  });
  const tokenChat = conversation();
  const tokenGoal = await start(tokenRunner, tokenChat, { tokenLimit: 10 });
  await run(tokenRunner, tokenChat, tokenGoal.goal);
  await waitFor(() => !tokenRunner.runs.has(tokenChat.id));
  assert.equal(getGoalForConversation(tokenChat.id).status, 'paused');
  assert.equal(tokenCalls, 1);
  await assert.rejects(tokenRunner.changeGoal({ conversationId: tokenChat.id, action: 'resume' }));
  assert.equal(getGoalForConversation(tokenChat.id).status, 'paused');
  await tokenRunner.changeGoal({ conversationId: tokenChat.id, action: 'budget', tokenLimit: 20 });
  await tokenRunner.changeGoal({ conversationId: tokenChat.id, action: 'resume' });
  await waitFor(() => tokenCalls === 2);
  await tokenRunner.changeGoal({ conversationId: tokenChat.id, action: 'stop' });
  await waitFor(() => !tokenRunner.runs.has(tokenChat.id));

  let continuationCalls = 0;
  const continuationRunner = buildRunner(async (request) => {
    continuationCalls += 1;
    request.onEvent({
      type: 'usage',
      usage: continuationCalls === 1
        ? { inputTokens: 3, outputTokens: 2 }
        : { inputTokens: 4, outputTokens: 1 },
    });
    return { assistantContent: 'Work remains.', toolCalls: [] };
  });
  const continuationChat = conversation();
  const continuationGoal = await start(continuationRunner, continuationChat, { tokenLimit: 10 });
  await run(continuationRunner, continuationChat, continuationGoal.goal);
  await waitFor(() => !continuationRunner.runs.has(continuationChat.id));
  assert.equal(continuationCalls, 2);
  assert.equal(getGoalForConversation(continuationChat.id).status, 'paused');
  await assert.rejects(continuationRunner.changeGoal({ conversationId: continuationChat.id, action: 'resume' }));
  await continuationRunner.changeGoal({ conversationId: continuationChat.id, action: 'budget', tokenLimit: null });
  assert.equal(getGoalForConversation(continuationChat.id).tokenLimit, null);

  let timeSignal;
  let timeCalls = 0;
  const timeRunner = buildRunner(({ signal }) => new Promise((_resolve, reject) => {
    timeCalls += 1;
    timeSignal = signal;
    signal.addEventListener('abort', () => reject(new Error('Aborted.')), { once: true });
  }));
  const timeChat = conversation();
  const timeGoal = await start(timeRunner, timeChat, { timeLimitMs: 250 });
  await run(timeRunner, timeChat, timeGoal.goal);
  await waitFor(() => Boolean(timeSignal));
  await waitFor(() => timeSignal.aborted && !timeRunner.runs.has(timeChat.id));
  assert.equal(getGoalForConversation(timeChat.id).status, 'paused');
  await assert.rejects(timeRunner.changeGoal({ conversationId: timeChat.id, action: 'resume' }));
  await timeRunner.changeGoal({ conversationId: timeChat.id, action: 'budget', timeLimitMs: null });
  await timeRunner.changeGoal({ conversationId: timeChat.id, action: 'resume' });
  await waitFor(() => timeCalls === 2);
  await timeRunner.changeGoal({ conversationId: timeChat.id, action: 'stop' });
  await waitFor(() => !timeRunner.runs.has(timeChat.id));

  console.log('Goal budget tests passed.');
} finally {
  clearTimeout(timeout);
  database?.closeDatabase();
  rmSync(profile, { recursive: true, force: true });
}
process.exit(0);
