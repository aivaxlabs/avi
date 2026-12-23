import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testProfile = mkdtempSync(join(tmpdir(), 'aivax-truncated-generation-test-'));
const resolvedTemp = resolve(tmpdir());
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolvedTemp));
process.env.USERPROFILE = resolvedProfile;

const nativeSetTimeout = globalThis.setTimeout;
const acceleratedDelays = new Set([1_000, 2_000, 4_000, 8_000, 10_000]);
globalThis.setTimeout = (callback, delay, ...args) => nativeSetTimeout(
  callback,
  acceleratedDelays.has(delay) ? 1 : delay,
  ...args,
);

try {
  const { ModelProvider } = await import('../src/main/model-provider.js');
  const { chatCompletionsApi } = await import('../src/providers/openai-compatible.js');

  const model = {
    id: 'test:model',
    modelId: 'test',
    providerName: 'Test',
    interface: 'chat-completions',
    reasoning: [],
    context: { input: 100_000, output: 10_000 },
  };

  const createProvider = (ssePayloads) => new ModelProvider(
    { id: 'test', enabled: true, models: [] },
    {
      createBody: async () => ({}),
      request: async () => new Response(
        ssePayloads.map((payload) => `data: ${JSON.stringify(payload)}`).join('\n\n')
          + '\n\ndata: [DONE]\n\n',
        { status: 200 },
      ),
      eventsFrom: chatCompletionsApi.eventsFrom,
    },
    {},
  );

  const stream = (provider, onEvent = () => {}) => provider.stream({
    model,
    messages: [],
    tools: [],
    toolHistory: [],
    invocationContext: {},
    signal: new AbortController().signal,
    onEvent,
  });

  // A reasoning-only stream is replayed with a fresh generation, not accepted as an answer.
  const truncatedEvents = [];
  await assert.rejects(
    stream(createProvider([
      { choices: [{ delta: { reasoning_content: 'thinking through the problem' } }] },
    ]), (event) => truncatedEvents.push(event)),
    (error) => error.code === 'provider_retry_exhausted'
      && /middle of reasoning/.test(error.message),
  );
  assert.equal(truncatedEvents.filter((event) => event.type === 'retry').length, 5);
  assert.ok(truncatedEvents.filter((event) => event.type === 'retry')
    .every((event) => event.code === 'generation_truncated'));

  let recoveredAttempt = 0;
  const recovered = await stream(new ModelProvider(
    { id: 'test', enabled: true, models: [] },
    {
      createBody: async () => ({}),
      request: async () => {
        recoveredAttempt += 1;
        const payload = recoveredAttempt === 1
          ? { choices: [{ delta: { reasoning_content: 'thinking' } }] }
          : { choices: [{ delta: { content: 'Recovered answer' } }] };
        return new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, { status: 200 });
      },
      eventsFrom: chatCompletionsApi.eventsFrom,
    },
    {},
  ));
  assert.equal(recoveredAttempt, 2);
  assert.equal(recovered.assistantContent, 'Recovered answer');

  // Reasoning followed by a real answer is a normal completion.
  const answered = await stream(createProvider([
    { choices: [{ delta: { reasoning_content: 'thinking' } }] },
    { choices: [{ delta: { content: 'Answer' } }] },
  ]));
  assert.equal(answered.assistantContent, 'Answer');
  assert.equal(answered.toolCalls.length, 0);

  // A tool call whose arguments are cut off mid-JSON is retried, then surfaced as an incomplete tool call.
  const truncatedToolEvents = [];
  await assert.rejects(
    stream(createProvider([
      {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              function: { name: 'run_in_terminal', arguments: '{"command":' },
            }],
          },
        }],
      },
    ]), (event) => truncatedToolEvents.push(event)),
    (error) => error.code === 'provider_retry_exhausted'
      && /incomplete tool call \(run_in_terminal\)/.test(error.message),
  );
  const retries = truncatedToolEvents.filter((event) => event.type === 'retry');
  assert.equal(retries.length, 5, 'an incomplete tool call is retried before it fails');
  assert.ok(retries.every((event) => event.code === 'incomplete_tool_call'));
  assert.equal(
    truncatedToolEvents.findLast((event) => event.type === 'error')?.code,
    'incomplete_tool_call',
    'the surfaced error keeps the incomplete tool call code',
  );

  // A tool call with no name is incomplete even when its arguments parse.
  await assert.rejects(
    stream(createProvider([
      {
        choices: [{
          delta: {
            tool_calls: [{ index: 0, id: 'call_2', function: { arguments: '{}' } }],
          },
        }],
      },
    ])),
    (error) => error.code === 'provider_retry_exhausted',
  );

  // A complete tool call with valid JSON arguments is a normal completion.
  const toolTurn = await stream(createProvider([
    {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_3',
            function: { name: 'run_in_terminal', arguments: '{"command":"ls"}' },
          }],
        },
      }],
    },
  ]));
  assert.equal(toolTurn.toolCalls.length, 1);
  assert.equal(toolTurn.toolCalls[0].name, 'run_in_terminal');
  assert.deepEqual(JSON.parse(toolTurn.toolCalls[0].argumentsText), { command: 'ls' });

  console.log('Truncated generation tests passed.');
} finally {
  assert.ok(resolvedProfile.startsWith(resolvedTemp));
  rmSync(resolvedProfile, { recursive: true, force: true });
}
process.exit(0);
