import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const profile = resolve(mkdtempSync(join(tmpdir(), 'avi-queue-model-test-')));
assert.ok(profile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = profile;
let database;

try {
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const { createConversation, getMessage } = database;
  const models = ['a', 'b'].map((name) => ({
    id: `test:${name}`,
    modelId: name,
    providerName: 'Test',
    interface: 'responses',
    reasoning: [],
    context: { input: 100_000, output: 10_000 },
  }));

  async function waitFor(predicate) {
    const deadline = Date.now() + 5_000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Timed out waiting for the queue.');
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
  }

  async function runScenario(action) {
    const promote = action === 'promote';
    const calls = [];
    const starts = [];
    let finishFirst;
    const provider = {
      getContributions: () => ({ tools: [] }),
      stream: ({ model }) => {
        calls.push(model.id);
        if (calls.length === 1) {
          return new Promise((resolveStream) => {
            finishFirst = () => resolveStream({ assistantContent: 'First response', toolCalls: [] });
          });
        }
        return Promise.resolve({ assistantContent: 'Response', toolCalls: [] });
      },
    };
    const runner = new ChatRunner({
      registry: {
        resolve: (id) => {
          const model = models.find((candidate) => candidate.id === id);
          return model ? { model, provider } : null;
        },
        listModels: () => models,
      },
      mcpManager: null,
      getPreferences: () => ({ tuning: { asyncMemoryHintsEnabled: false, continuationRepliesEnabled: false } }),
      sendEvent: () => {},
    });
    const start = runner.start.bind(runner);
    runner.start = (options) => {
      starts.push({
        model: options.model,
        permissionMode: options.permissionMode,
        userMessageIds: options.userMessageIds ?? [options.userMessageId],
      });
      return start(options);
    };

    const conversation = createConversation({ model: models[0].id, projectPath: process.cwd() });
    await runner.send({ conversationId: conversation.id, model: models[0].id, text: 'Initial' });
    await waitFor(() => Boolean(finishFirst));
    const first = await runner.send({
      conversationId: conversation.id,
      model: models[0].id,
      text: 'First queued item',
      permissionMode: 'read_only',
    });
    const second = await runner.send({
      conversationId: conversation.id,
      model: models[0].id,
      text: 'Second queued item',
      permissionMode: 'full_access',
    });
    const steer = await runner.send({
      conversationId: conversation.id,
      model: models[1].id,
      text: 'Switch model',
      permissionMode: 'approve_for_me',
      steer: action === 'steer',
    });
    if (promote) {
      const reordered = runner.reorderQueuedMessages({
        conversationId: conversation.id,
        queueType: 'queue',
        messageIds: [second.message.id, first.message.id, steer.message.id],
        steerMessageId: steer.message.id,
      });
      assert.equal(reordered.steered, true);
    } else if (action === 'reorder') {
      const reordered = runner.reorderQueuedMessages({
        conversationId: conversation.id,
        messageIds: [steer.message.id, first.message.id, second.message.id],
      });
      assert.equal(reordered.reordered, true);
      assert.equal(reordered.steered, false);
    }

    assert.deepEqual(runner.getQueuedItems(conversation.id).map((item) => item.model), [
      'test:b', 'test:b', 'test:b',
    ]);
    finishFirst();
    await waitFor(() => !runner.runs.has(conversation.id));
    const queued = promote ? [second, first] : [first, second];
    return {
      calls,
      starts: starts.slice(1).map(({ model, permissionMode, userMessageIds }) => ({
        model,
        permissionMode,
        message: userMessageIds[0] === steer.message.id
          ? 'steer'
          : userMessageIds[0] === first.message.id ? 'first' : 'second',
      })),
      stored: queued.map(({ message }) => ({
        model: getMessage(message.id).model,
        permissionMode: getMessage(message.id).permissionMode,
        status: getMessage(message.id).status,
      })),
    };
  }

  async function testStoppedDispatchNext() {
    const requests = [];
    const starts = [];
    let finishFirst;
    const provider = {
      getContributions: () => ({ tools: [] }),
      stream: ({ model, messages }) => {
        requests.push({ model: model.id, messages });
        if (requests.length === 1) {
          return new Promise((resolveStream) => {
            finishFirst = () => resolveStream({ assistantContent: 'Response', toolCalls: [] });
          });
        }
        return Promise.resolve({ assistantContent: 'Response', toolCalls: [] });
      },
    };
    const runner = new ChatRunner({
      registry: {
        resolve: (id) => {
          const model = models.find((candidate) => candidate.id === id);
          return model ? { model, provider } : null;
        },
        listModels: () => models,
      },
      mcpManager: null,
      getPreferences: () => ({ tuning: { asyncMemoryHintsEnabled: false, continuationRepliesEnabled: false } }),
      sendEvent: () => {},
    });
    const start = runner.start.bind(runner);
    runner.start = (options) => {
      starts.push(options.userMessageIds ?? [options.userMessageId]);
      return start(options);
    };

    const conversation = createConversation({ model: models[0].id, projectPath: process.cwd() });
    const steers = ['First steer', 'Second steer', 'Third steer'].map((content, index) => database.insertMessage({
      conversationId: conversation.id,
      role: 'user',
      status: 'steered',
      permissionMode: index === 0 ? 'read_only' : 'full_access',
      model: models[0].id,
      content,
      queuePosition: index,
      createdAt: `2026-01-01T00:00:0${index}.000Z`,
    }));
    const queued = database.insertMessage({
      conversationId: conversation.id,
      role: 'user',
      status: 'queued',
      model: models[0].id,
      content: 'Queued item',
      queuePosition: 3,
      createdAt: '2026-01-01T00:00:03.000Z',
    });
    const orderedSteers = [steers[2], steers[0], steers[1]];
    const result = runner.reorderQueuedMessages({
      conversationId: conversation.id,
      queueType: 'steer',
      messageIds: orderedSteers.map((message) => message.id),
      dispatchNext: true,
    });
    await waitFor(() => Boolean(finishFirst));
    const firstRequest = requests[0];
    assert.equal(runner.runs.get(conversation.id).permissionMode, 'read_only');
    const pendingIds = runner.getQueuedItems(conversation.id).map((item) => item.userMessageId);
    finishFirst();
    await waitFor(() => !runner.runs.has(conversation.id));

    assert.equal(result.reordered, true);
    assert.deepEqual(starts, [orderedSteers.map((message) => message.id), [queued.id]]);
    assert.deepEqual(result.queueOrder, [queued.id]);
    assert.deepEqual(pendingIds, [queued.id]);
    assert.equal(firstRequest.model, models[0].id);
    assert.deepEqual(
      firstRequest.messages.filter((message) => message.role === 'user').map((message) => message.content),
      orderedSteers.map((message) => message.content),
    );
  }

  async function testSendQueuedImmediately(active) {
    const requests = [];
    const starts = [];
    let finishSelected;
    let firstSignal;
    const provider = {
      getContributions: () => ({ tools: [] }),
      stream: ({ messages, signal }) => {
        requests.push(messages);
        if (active && requests.length === 1) {
          firstSignal = signal;
          return new Promise((resolveStream, rejectStream) => {
            signal.addEventListener('abort', () => rejectStream(new DOMException('Aborted', 'AbortError')), { once: true });
          });
        }
        return new Promise((resolveStream) => {
          finishSelected = () => resolveStream({ assistantContent: 'Response', toolCalls: [] });
        });
      },
    };
    const runner = new ChatRunner({
      registry: {
        resolve: (id) => {
          const model = models.find((candidate) => candidate.id === id);
          return model ? { model, provider } : null;
        },
        listModels: () => models,
      },
      mcpManager: null,
      getPreferences: () => ({ tuning: { asyncMemoryHintsEnabled: false, continuationRepliesEnabled: false } }),
      sendEvent: () => {},
    });
    const start = runner.start.bind(runner);
    runner.start = (options) => {
      starts.push(options.userMessageIds ?? [options.userMessageId]);
      return start(options);
    };
    const conversation = createConversation({ model: models[0].id, projectPath: process.cwd() });
    if (active) {
      await runner.send({ conversationId: conversation.id, model: models[0].id, text: 'Active turn' });
      await waitFor(() => Boolean(firstSignal));
    }

    const pending = [
      { content: 'First steer', status: 'steered' },
      { content: 'Second steer', status: 'steered' },
      { content: 'First queue', status: 'queued' },
      { content: 'Second queue', status: 'queued' },
    ].map((item, index) => database.insertMessage({
      conversationId: conversation.id,
      role: 'user',
      model: models[0].id,
      queuePosition: index,
      ...item,
    }));
    if (active) runner.runs.get(conversation.id).queue = runner.getQueuedItems(conversation.id);

    const before = pending.map((message) => message.id);
    if (active) {
      await assert.rejects(runner.sendQueuedImmediately({ conversationId: conversation.id, messageId: 'invalid-id' }));
      assert.equal(firstSignal.aborted, false);
      assert.deepEqual(runner.getQueuedItems(conversation.id).map((item) => item.userMessageId), before);
      assert.equal(requests.length, 1);
    }

    const selected = active ? pending[3] : pending[1];
    const remaining = pending.filter((message) => message.id !== selected.id);
    const result = await runner.sendQueuedImmediately({ conversationId: conversation.id, messageId: selected.id });
    await waitFor(() => Boolean(finishSelected));
    assert.equal(result.message.id, selected.id);
    assert.deepEqual(result.steerMessageIds, remaining.filter((item) => item.status === 'steered').map((item) => item.id));
    assert.deepEqual(result.queuedMessageIds, remaining.filter((item) => item.status === 'queued').map((item) => item.id));
    assert.deepEqual(result.messageIds, remaining.map((item) => item.id));
    assert.deepEqual(result.queueOrder, remaining.map((item) => item.id));
    if (active) assert.equal(firstSignal.aborted, true);
    assert.deepEqual(starts.at(-1), [selected.id]);
    const userContents = requests.at(-1).filter((message) => message.role === 'user').map((message) => message.content);
    assert.ok(userContents.includes(selected.content));
    for (const item of remaining) assert.ok(!userContents.includes(item.content));
    assert.equal(getMessage(selected.id).status, 'sent');
    assert.deepEqual(runner.getQueuedItems(conversation.id).map((item) => item.userMessageId), remaining.map((item) => item.id));

    finishSelected();
    await waitFor(() => !runner.runs.has(conversation.id));
    assert.equal(requests.length, active ? 2 : 1);
    assert.deepEqual(runner.getQueuedItems(conversation.id).map((item) => item.userMessageId), remaining.map((item) => item.id));
    assert.deepEqual(remaining.map((item) => getMessage(item.id).status), remaining.map((item) => item.status));
  }

  await testSendQueuedImmediately(true);
  await testSendQueuedImmediately(false);
  await testStoppedDispatchNext();
  const direct = await runScenario('steer');
  const promoted = await runScenario('promote');
  assert.deepEqual(await runScenario('reorder'), direct);
  assert.deepEqual({ direct, promoted }, {
    direct: {
      calls: ['test:a', 'test:b', 'test:b', 'test:b'],
      starts: [
        { model: 'test:b', permissionMode: 'approve_for_me', message: 'steer' },
        { model: 'test:b', permissionMode: 'read_only', message: 'first' },
        { model: 'test:b', permissionMode: 'full_access', message: 'second' },
      ],
      stored: [
        { model: 'test:b', permissionMode: 'read_only', status: 'sent' },
        { model: 'test:b', permissionMode: 'full_access', status: 'sent' },
      ],
    },
    promoted: {
      calls: ['test:a', 'test:b', 'test:b', 'test:b'],
      starts: [
        { model: 'test:b', permissionMode: 'approve_for_me', message: 'steer' },
        { model: 'test:b', permissionMode: 'full_access', message: 'second' },
        { model: 'test:b', permissionMode: 'read_only', message: 'first' },
      ],
      stored: [
        { model: 'test:b', permissionMode: 'full_access', status: 'sent' },
        { model: 'test:b', permissionMode: 'read_only', status: 'sent' },
      ],
    },
  });
  console.log('Queue model regression tests passed.');
} finally {
  database?.closeDatabase();
  rmSync(profile, { recursive: true, force: true });
}
process.exit(0);
