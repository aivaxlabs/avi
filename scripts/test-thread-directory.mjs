import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const profile = mkdtempSync(join(tmpdir(), 'avi-thread-directory-'));
process.env.USERPROFILE = profile;
process.env.HOME = profile;
let database;

async function waitFor(predicate, stage) {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${stage}.`);
    await delay(10);
  }
}

function checkDelivery(request, from, to, text) {
  assert.equal(request.directory, to);
  const warning = `Warning: thread directory changed from ${from} to ${to}.`;
  const messages = [...request.messages, ...request.toolHistory.flatMap((round) => round.messages ?? [])];
  const contents = messages.map((message) => message.content).join('\n');
  assert.ok(contents.includes(warning), `Missing ${warning}`);
  assert.ok(contents.includes(text));
}

try {
  assert.equal(homedir(), profile);
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const { createConversation, getConversation, getMessage } = database;
  const original = mkdtempSync(join(profile, 'original-'));
  const steered = mkdtempSync(join(profile, 'steer target-'));
  const queued = mkdtempSync(join(profile, 'queue target-'));
  const model = {
    id: 'test:local',
    modelId: 'local',
    providerName: 'Test',
    interface: 'responses',
    reasoning: [],
    context: { input: 100_000, output: 10_000 },
  };
  const { id: conversationId } = createConversation({ model: model.id, projectPath: original });
  const directory = () => getConversation(conversationId).projectPath;
  const requests = [];
  const firstResponse = Promise.withResolvers();
  const secondResponse = Promise.withResolvers();
  const listThreads = (callId) => ({
    assistantContent: '',
    toolCalls: [{
      callId,
      name: 'chat_list_threads',
      argumentsText: JSON.stringify({ invocation_goal: 'List threads', requires_human_approval: false }),
    }],
  });
  const provider = {
    getContributions: () => ({ tools: [] }),
    async stream({ messages, toolHistory, tools, invocationContext }) {
      assert.equal(invocationContext.workspacePath, directory());
      requests.push({
        directory: invocationContext.workspacePath,
        tools: tools.map((tool) => tool.name),
        ...structuredClone({ messages, toolHistory }),
      });
      if (requests.length === 1) return firstResponse.promise;
      if (requests.length === 2) return secondResponse.promise;
      return { assistantContent: 'Done.', toolCalls: [] };
    },
  };
  const runner = new ChatRunner({
    registry: {
      resolve: (id) => id === model.id ? { model, provider } : null,
      listModels: () => [model],
    },
    mcpManager: null,
    getPreferences: () => ({
      tuning: { asyncMemoryHintsEnabled: false, continuationRepliesEnabled: false },
    }),
    sendEvent: () => {},
  });
  const options = { conversationId, model: model.id, userInitiated: true, permissionMode: 'full_access' };
  const initial = await runner.send({ ...options, text: 'List threads' });
  await waitFor(() => requests.length === 1, 'initial stream');
  const queue = await runner.send({
    ...options,
    text: 'Queued follow-up',
    changeDirectory: true,
    project: { path: queued },
  });
  assert.equal(getMessage(queue.message.id).status, 'queued');
  assert.equal(directory(), original);

  const moved = mkdtempSync(join(profile, 'move target-'));
  await runner.setDirectory(conversationId, moved);
  assert.equal(directory(), moved);
  firstResponse.resolve(listThreads('after-move'));
  await waitFor(() => requests.length === 2, 'Move delivery');
  checkDelivery(requests[1], original, moved, 'List threads');
  assert.equal(getMessage(queue.message.id).status, 'queued');

  const steer = await runner.send({
    ...options,
    text: 'Steered follow-up',
    steer: true,
    changeDirectory: true,
    project: { path: steered },
  });
  assert.equal(getMessage(steer.message.id).status, 'steered');
  assert.equal(directory(), moved);
  secondResponse.resolve(listThreads('before-steer'));
  await waitFor(() => !runner.runs.has(conversationId), 'queued delivery');
  assert.equal(requests.length, 4);
  assert.ok(requests[0].tools.includes('set_directory'));
  assert.equal(requests[0].directory, original);
  assert.ok(requests[2].toolHistory.some((round) => round.results.length > 0));
  checkDelivery(requests[2], moved, steered, 'Steered follow-up');
  checkDelivery(requests[3], steered, queued, 'Queued follow-up');
  assert.equal(directory(), queued);
  const { projectMessageForClient } = await import('../src/main/client-message-projection.js');
  const calls = database.getMessages(conversationId)
    .flatMap((message) => projectMessageForClient(message).segments)
    .filter((segment) => segment.type === 'tool-call');
  assert.deepEqual(calls.map((call) => call.workspacePath), [original, moved]);
  assert.equal(getMessage(initial.message.id).content, 'List threads');
  assert.equal(getMessage(steer.message.id).content, 'Steered follow-up');
  assert.equal(getMessage(queue.message.id).content, 'Queued follow-up');
  const unfinished = database.insertMessage({
    conversationId,
    role: 'assistant',
    status: 'aborted',
    segments: [{ type: 'tool-call', callId: 'old-call', name: 'read_file', argumentsText: '{}' }],
  });
  const immediate = await runner.send({
    ...options,
    text: 'Continue in the original folder',
    changeDirectory: true,
    project: { path: original },
  });
  await waitFor(() => !runner.runs.has(conversationId), 'immediate delivery');
  assert.equal(immediate.conversation.projectPath, original);
  assert.match(getMessage(unfinished.id).segments[0].resultText, /Cancelled/);
  checkDelivery(requests.at(-1), queued, original, immediate.message.content);
  assert.equal(requests.at(-1).messages.at(-1).content,
    `Warning: thread directory changed from ${queued} to ${original}.\n\n${immediate.message.content}`);
  console.log('Thread directory tests passed.');
} finally {
  database?.closeDatabase();
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(0);
