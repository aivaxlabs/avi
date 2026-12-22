import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testProfile = mkdtempSync(join(tmpdir(), 'aivax-chat-send-test-'));
const resolvedTemp = resolve(tmpdir());
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolvedTemp));
process.env.USERPROFILE = resolvedProfile;
let database;
try {
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const { closeDatabase, createConversation } = database;
  const model = {
    id: 'test:model',
    modelId: 'test-model',
    providerName: 'Test',
    interface: 'responses',
    reasoning: [],
    context: { input: 100_000, output: 10_000 },
  };

  function buildRunner(provider, events = []) {
    return new ChatRunner({
      registry: {
        resolve: () => ({ model, provider }),
        listModels: () => [model],
      },
      mcpManager: null,
      sendEvent: (event) => events.push(event),
    });
  }

  async function waitFor(predicate) {
    const deadline = Date.now() + 5_000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Timed out waiting for the test state.');
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
  }

  // An immediate send starts a run and returns its streaming assistant message so the
  // renderer can render the Thinking placeholder before the first token arrives.
  let resolveFirstStream;
  const immediateEvents = [];
  const immediateRunner = buildRunner({
    getContributions: () => ({ tools: [] }),
    stream: () => new Promise((resolveStream) => {
      resolveFirstStream = () => resolveStream({ assistantContent: 'Immediate reply', toolCalls: [] });
    }),
  }, immediateEvents);
  const immediateConversation = createConversation({
    model: model.id,
    projectPath: process.cwd(),
  });
  const immediateResult = await immediateRunner.send({
    conversationId: immediateConversation.id,
    model: model.id,
    text: 'Capture the assistant placeholder',
  });
  assert.equal(immediateResult.queued, false);
  assert.equal(immediateResult.assistantMessage?.role, 'assistant');
  assert.equal(immediateResult.assistantMessage.status, 'streaming');
  assert.equal(immediateResult.assistantMessage.content, '');
  assert.equal(immediateResult.assistantMessage.conversationId, immediateConversation.id);
  assert.notEqual(immediateResult.assistantMessage.id, immediateResult.message.id);
  const placeholderEvent = immediateEvents.find(
    (event) => event.type === 'message' && event.message.id === immediateResult.assistantMessage.id,
  );
  assert.ok(placeholderEvent);
  assert.equal(placeholderEvent.message.status, 'streaming');
  await waitFor(() => typeof resolveFirstStream === 'function');
  resolveFirstStream();
  await waitFor(() => !immediateRunner.runs.has(immediateConversation.id));

  // Queued and steered sends do not start a run and return no assistant message.
  const queuedRunner = buildRunner({
    getContributions: () => ({ tools: [] }),
    stream: () => new Promise(() => {}),
  });
  const queuedConversation = createConversation({
    model: model.id,
    projectPath: process.cwd(),
  });
  await queuedRunner.send({
    conversationId: queuedConversation.id,
    model: model.id,
    text: 'Active run',
  });
  const queuedResult = await queuedRunner.send({
    conversationId: queuedConversation.id,
    model: model.id,
    text: 'Queued behind the active run',
  });
  assert.equal(queuedResult.queued, true);
  assert.equal(queuedResult.assistantMessage ?? null, null);
  const steeredResult = await queuedRunner.send({
    conversationId: queuedConversation.id,
    model: model.id,
    text: 'Steered behind the active run',
    steer: true,
  });
  assert.equal(steeredResult.queued, true);
  assert.equal(steeredResult.assistantMessage ?? null, null);
  assert.equal(queuedRunner.runs.get(queuedConversation.id).controller.signal.aborted, false);

  // Delayed messages persist without entering the runnable queue before their deadline.
  const delayedPrompts = [];
  const delayedProvider = {
    getContributions: () => ({ tools: [] }),
    stream: ({ messages }) => {
      delayedPrompts.push(JSON.stringify(messages));
      return Promise.resolve({ assistantContent: 'Delivered', toolCalls: [] });
    },
  };
  const delayedEvents = [];
  const delayedRunner = buildRunner(delayedProvider, delayedEvents);
  const delayedConversation = createConversation({ model: model.id, projectPath: process.cwd() });
  const beforeSchedule = Date.now();
  const delayedResult = await delayedRunner.send({
    conversationId: delayedConversation.id,
    model: model.id,
    text: 'Deliver after restart',
    delayMinutes: 3,
  });
  let deadline = Date.parse(delayedResult.message.deliverAt);
  assert.equal(delayedResult.queued, true);
  assert.equal(delayedResult.message.status, 'queued');
  assert.equal(new Date(deadline).toISOString(), delayedResult.message.deliverAt);
  assert.ok(deadline >= beforeSchedule + 180_000 && deadline <= Date.now() + 180_000);
  assert.equal(delayedRunner.getQueuedItems(delayedConversation.id, model.id).length, 0);
  assert.equal(delayedRunner.runs.has(delayedConversation.id), false);

  const originalDeadline = deadline;
  for (const minutes of [3, 5, 10]) {
    const snoozeResult = delayedRunner.snoozeDelayed({
      conversationId: delayedConversation.id,
      messageId: delayedResult.message.id,
      minutes,
    });
    assert.equal(snoozeResult instanceof Promise, false);
    assert.equal(snoozeResult.messageId, delayedResult.message.id);
    assert.equal(Date.parse(snoozeResult.deliverAt), deadline + minutes * 60_000);
    deadline = Date.parse(snoozeResult.deliverAt);
  }

  for (const minutes of [0, 4, 11]) {
    assert.throws(() => delayedRunner.snoozeDelayed({
      conversationId: delayedConversation.id,
      messageId: delayedResult.message.id,
      minutes,
    }), /Snooze duration must be 3, 5 or 10 minutes/);
  }
  assert.throws(() => delayedRunner.snoozeDelayed({
    conversationId: 'different-conversation',
    messageId: delayedResult.message.id,
    minutes: 3,
  }), /no longer delayed in this conversation/);
  assert.equal(Date.parse(database.getMessage(delayedResult.message.id).deliverAt), deadline);

  const cancelledConversation = createConversation({ model: model.id, projectPath: process.cwd() });
  const cancelledResult = await delayedRunner.send({
    conversationId: cancelledConversation.id,
    model: model.id,
    text: 'Cancel this scheduled message',
    delayMinutes: 3,
  });
  assert.equal(delayedRunner.cancelQueuedMessage({
    conversationId: cancelledConversation.id,
    messageId: cancelledResult.message.id,
  }).cancelled, true);
  assert.equal(database.getMessage(cancelledResult.message.id), null);
  await assert.rejects(() => delayedRunner.send({
    conversationId: delayedConversation.id,
    model: model.id,
    text: 'Invalid delay',
    delayMinutes: -1,
  }));

  // A fresh runner discovers persisted deadlines; repeated scans must not deliver twice.
  const restartedEvents = [];
  const restartedRunner = buildRunner(delayedProvider, restartedEvents);
  restartedRunner.deliverDueMessages(originalDeadline);
  assert.equal(restartedRunner.runs.has(delayedConversation.id), false);
  assert.equal(database.getMessage(delayedResult.message.id).status, 'queued');
  assert.equal(delayedPrompts.some((prompt) => /Deliver after restart/.test(prompt)), false);
  restartedRunner.deliverDueMessages(deadline - 1);
  assert.equal(restartedRunner.runs.has(delayedConversation.id), false);
  assert.equal(database.getMessage(delayedResult.message.id).status, 'queued');
  restartedRunner.deliverDueMessages(deadline);
  assert.equal(database.getMessage(delayedResult.message.id).status, 'sent');
  restartedRunner.deliverDueMessages(deadline);
  await waitFor(() => !restartedRunner.runs.has(delayedConversation.id));
  assert.ok(delayedPrompts.some((prompt) => /Deliver after restart/.test(prompt)));
  restartedRunner.deliverDueMessages(deadline + 1);
  assert.equal(restartedEvents.filter((event) => event.type === 'run-state' && event.running).length, 1);
  assert.equal(database.getMessage(cancelledResult.message.id), null);

  const immediateDelayedConversation = createConversation({ model: model.id, projectPath: process.cwd() });
  const immediateDelayedResult = await delayedRunner.send({
    conversationId: immediateDelayedConversation.id,
    model: model.id,
    text: 'Send this delayed message immediately',
    delayMinutes: 3,
  });
  const immediateDelayedDeadline = Date.parse(immediateDelayedResult.message.deliverAt);
  const immediateRunStartsBefore = delayedEvents.filter((event) => event.type === 'run-state' && event.running).length;
  const immediateQueueResult = await delayedRunner.sendQueuedImmediately({
    conversationId: immediateDelayedConversation.id,
    messageId: immediateDelayedResult.message.id,
  });
  assert.equal(immediateQueueResult.message.id, immediateDelayedResult.message.id);
  await waitFor(() => !delayedRunner.runs.has(immediateDelayedConversation.id));
  assert.equal(database.getMessage(immediateDelayedResult.message.id).status, 'sent');
  delayedRunner.deliverDueMessages(immediateDelayedDeadline);
  assert.equal(
    delayedEvents.filter((event) => event.type === 'run-state' && event.running).length,
    immediateRunStartsBefore + 1,
  );
  assert.equal(database.getMessage(immediateDelayedResult.message.id).status, 'sent');

  // A due message joins an active run's normal queue even when steer was requested.
  let finishActiveStream;
  const activePrompts = [];
  const activeRunner = buildRunner({
    getContributions: () => ({ tools: [] }),
    stream: ({ messages }) => {
      activePrompts.push(JSON.stringify(messages));
      if (activePrompts.length > 1) return Promise.resolve({ assistantContent: 'Done', toolCalls: [] });
      return new Promise((resolveStream) => {
        finishActiveStream = () => resolveStream({ assistantContent: 'First done', toolCalls: [] });
      });
    },
  });
  const activeConversation = createConversation({ model: model.id, projectPath: process.cwd() });
  await activeRunner.send({ conversationId: activeConversation.id, model: model.id, text: 'Active work' });
  await waitFor(() => typeof finishActiveStream === 'function');
  const activeRun = activeRunner.runs.get(activeConversation.id);
  const activeDelayed = await activeRunner.send({
    conversationId: activeConversation.id,
    model: model.id,
    text: 'Queue after active work',
    delayMinutes: 3,
    steer: true,
  });
  assert.equal(activeDelayed.message.status, 'queued');
  assert.equal(activeRun.queue.some((item) => item.userMessageId === activeDelayed.message.id), false);
  activeRunner.deliverDueMessages(Date.parse(activeDelayed.message.deliverAt));
  assert.equal(activeRun.controller.signal.aborted, false);
  assert.equal(database.getMessage(activeDelayed.message.id).status, 'queued');
  assert.equal(activeRun.queue.filter((item) => item.userMessageId === activeDelayed.message.id).length, 1);
  finishActiveStream();
  await waitFor(() => !activeRunner.runs.has(activeConversation.id));
  assert.ok(activePrompts.some((prompt) => /Queue after active work/.test(prompt)));

  // Focused bot chats interrupt the active run at once and continue with the new message.
  database.setBotSettings({ chatMode: 'focused' });
  const focusedPrompts = [];
  const focusedRunner = buildRunner({
    getContributions: () => ({ tools: [] }),
    stream: ({ messages, signal }) => {
      focusedPrompts.push(JSON.stringify(messages));
      if (focusedPrompts.length > 1) return Promise.resolve({ assistantContent: 'Done', toolCalls: [] });
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    },
  });
  const focusedConversation = createConversation({
    model: model.id,
    projectPath: process.cwd(),
    conversationType: 'bot',
  });
  await focusedRunner.send({ conversationId: focusedConversation.id, model: model.id, text: 'Long work' });
  const focusedRun = focusedRunner.runs.get(focusedConversation.id);
  await waitFor(() => focusedPrompts.length === 1);
  await focusedRunner.send({ conversationId: focusedConversation.id, model: model.id, text: 'Stop and look at this', userInitiated: true });
  assert.equal(focusedRun.controller.signal.aborted, true);
  await waitFor(() => focusedPrompts.length === 2 && !focusedRunner.runs.has(focusedConversation.id));
  assert.match(focusedPrompts[1], /Stop and look at this/);

  // Reactions send a hidden <reaction> envelope with a truncated excerpt to bot chats.
  const reactBot = database.createBot({
    name: 'React Bot',
    iconSeed: 'react-bot',
    personality: 'default',
    model: model.id,
    conversationId: focusedConversation.id,
    workingFolder: process.cwd(),
  });
  database.insertMessage({
    id: 'bot-msg-1',
    conversationId: reactBot.conversationId,
    role: 'assistant',
    status: 'completed',
    content: '',
    segments: [{
      id: 'seg-1',
      type: 'tool-call',
      name: 'send_user_message',
      status: 'completed',
      argumentsText: JSON.stringify({ content: [{ type: 'text', text: 'A'.repeat(320) }] }),
      resultText: 'Message delivered to the user.',
    }],
  });
  const reactResult = await focusedRunner.react({
    conversationId: reactBot.conversationId,
    targetId: 'bot-msg-1:0:0',
    emoji: '❤️',
  });
  assert.equal(reactResult.message.hidden, true);
  assert.match(reactResult.message.content, /^<reaction message_id="bot-msg-1:0:0" emoji="❤️">/);
  assert.match(reactResult.message.content, /A{280}…/);
  await waitFor(() => !focusedRunner.runs.has(reactBot.conversationId));
  const removeResult = await focusedRunner.react({
    conversationId: reactBot.conversationId,
    targetId: 'bot-msg-1:0:0',
    emoji: null,
  });
  assert.match(removeResult.message.content, /^<reaction message_id="bot-msg-1:0:0" removed="true">/);
  await waitFor(() => !focusedRunner.runs.has(reactBot.conversationId));
  await assert.rejects(
    () => focusedRunner.react({ conversationId: reactBot.conversationId, targetId: 'bot-msg-1:0:0', emoji: '🦄' }),
    /emoji must be one of/,
  );
  await assert.rejects(
    () => focusedRunner.react({ conversationId: immediateConversation.id, targetId: 'bot-msg-1:0:0', emoji: '👍' }),
    /only available in bot chats/,
  );

  closeDatabase();
  database = null;
  console.log('Chat send result tests passed.');
} finally {
  database?.closeDatabase?.();
  assert.ok(resolvedProfile.startsWith(resolvedTemp));
  rmSync(resolvedProfile, { recursive: true, force: true });
}
process.exit(0);
