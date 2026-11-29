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
