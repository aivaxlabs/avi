import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Message } from '../src/renderer/components/Message.jsx';
import { StreamAccumulator } from '../src/main/streaming.js';
import { answerTextFromTextualBlocks } from '../src/shared/textual-blocks.js';

const renderMessage = (
  reasoning = [],
  {
    status = 'streaming',
    runActive = true,
    canRetry = false,
    canResume = false,
    showContinuations = false,
  } = {},
) => {
  const segments = reasoning.map((entry, index) => ({
    id: `reasoning-${index}`,
    sequence: index + 1,
    status: 'streaming',
    ...(typeof entry === 'string' ? { type: 'reasoning', text: entry } : entry),
  }));
  const reasoningTexts = segments
    .filter((segment) => segment.type === 'reasoning')
    .map((segment) => segment.text);
  return renderToStaticMarkup(createElement(Message, {
    message: {
      id: 'assistant-message',
      role: 'assistant',
      status,
      content: reasoningTexts.length > 0
        ? `<think>${reasoningTexts.join('\n')}</think>`
        : '',
      segments,
      attachments: [],
      edits: [],
      continuations: [],
      usage: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:01.000Z',
    },
    modelName: 'Test model',
    workedMessages: [],
    runActive,
    questionPending: false,
    showContinuations,
    canRetry,
    canResume,
  }));
};

const renderContent = (
  content,
  segments = [],
  {
    createdAt = '2026-01-01T00:00:00.000Z',
    updatedAt = '2026-01-01T00:00:01.000Z',
    status = 'completed',
    runActive = false,
  } = {},
) => renderToStaticMarkup(createElement(Message, {
  message: {
    id: 'assistant-message',
    role: 'assistant',
    status,
    content,
    segments,
    attachments: [],
    edits: [],
    continuations: [],
    usage: {},
    createdAt,
    updatedAt,
  },
  modelName: 'Test model',
  workedMessages: [],
  runActive,
  questionPending: false,
  showContinuations: false,
  canRetry: false,
  canResume: false,
}));

for (const [initial, correction] of [['1', '2'], ['Não', 'Sim']]) {
  const stream = new StreamAccumulator();
  stream.apply({ type: 'reasoning', text: 'First' });
  stream.apply({ type: 'content', text: initial });
  stream.apply({ type: 'reasoning', text: 'Next' });
  stream.apply({ type: 'content', text: correction });
  stream.finish();
  assert.equal(stream.content, `<think>First</think>${initial}\n<think>Next</think>${correction}`);
  assert.equal(answerTextFromTextualBlocks(stream.content), correction);
  assert.ok(!renderContent(stream.content, stream.segments).includes(`>${initial}${correction}<`));
}

const statusOnly = renderMessage(['**Inspecting the renderer flow**']);
assert.match(statusOnly, /Inspecting the renderer flow/);
assert.doesNotMatch(statusOnly, /class="reasoning-text"/);
assert.doesNotMatch(statusOnly, />Thinking</);

const multiline = renderMessage(['**Inspecting the renderer flow**\nNext step']);
assert.match(multiline, /class="reasoning-text"/);
assert.match(multiline, /Next step/);
assert.match(multiline, />Thinking</);

const surroundingWhitespace = renderMessage([' **Inspecting the renderer flow** ']);
assert.match(surroundingWhitespace, /class="reasoning-text"/);
assert.match(surroundingWhitespace, />Thinking</);

const partiallyBold = renderMessage(['**First status** plain text **Second status**']);
assert.match(partiallyBold, /class="reasoning-text"/);
assert.match(partiallyBold, /plain text/);
assert.match(partiallyBold, />Thinking</);

const mixedReasoning = renderMessage([
  '**Inspecting the renderer flow**',
  'The regular reasoning remains visible.',
]);
assert.match(mixedReasoning, /Inspecting the renderer flow/);
assert.match(mixedReasoning, /The regular reasoning remains visible\./);
assert.equal((mixedReasoning.match(/class="reasoning-text"/g) ?? []).length, 1);

const batchedStatuses = renderMessage([
  '**Defining constructor logic****Refining option count rounding****Confirming implementation approach**',
]);
assert.match(batchedStatuses, /Confirming implementation approach/);
assert.doesNotMatch(batchedStatuses, /Defining constructor logic/);
assert.doesNotMatch(batchedStatuses, /Refining option count rounding/);
assert.doesNotMatch(batchedStatuses, /class="reasoning-text"/);

const statusSequenceWithReasoning = renderMessage([
  '**Defining constructor logic****Refining option count rounding**\nKeep this reasoning visible.',
]);
assert.match(statusSequenceWithReasoning, /Defining constructor logic/);
assert.match(statusSequenceWithReasoning, /Keep this reasoning visible\./);
assert.match(statusSequenceWithReasoning, /class="reasoning-text"/);

const leadingWhitespace = renderContent(' \n\t<think>Private reasoning</think>Final answer');
assert.match(leadingWhitespace, /class="worked-block"/);
assert.match(leadingWhitespace, /Final answer/);
assert.equal(answerTextFromTextualBlocks(' \n\t<think>Private reasoning</think>Final answer'), 'Final answer');

const inlineThink = renderContent('Initial answer <think>Private reasoning</think>Final answer');
assert.doesNotMatch(inlineThink, /class="worked-block"/);
assert.match(inlineThink, /Initial answer/);
assert.match(inlineThink, /Final answer/);

const lineStartThink = renderContent('Initial answer\n<think>Private reasoning</think>Final answer');
assert.match(lineStartThink, /class="worked-block"/);
assert.doesNotMatch(lineStartThink, /Private reasoning/);
assert.match(lineStartThink, /Final answer/);

const adjacentThink = renderContent('<think>First reasoning</think><think>Second reasoning</think>Final answer');
assert.equal((adjacentThink.match(/class="worked-block"/g) ?? []).length, 1);
assert.match(adjacentThink, /Final answer/);
assert.equal(
  answerTextFromTextualBlocks('<think>First reasoning</think><think>Second reasoning</think>Final answer'),
  'Final answer',
);

const longRunningThink = renderContent('<think>Long reasoning</think>Final answer', [], {
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-08T10:26:32.000Z',
});
assert.match(longRunningThink, />Worked for 7d 10h 26m 32s</);

const toolGroup = (names, segments = []) => renderContent(
  `<thinking-group>${names.map((name) => (
    `<tool><toolname>${name}</toolname><toolreason>Testing</toolreason></tool>`
  )).join('')}</thinking-group>`,
  segments,
);

const threeTools = toolGroup(['foo_bar', 'daz_kaz', 'tool_name']);
assert.match(threeTools, /class="thinking-swap">Called Foo bar, Daz kaz, Tool name</);

const friendlyToolLabels = Object.entries({
  write_in_terminal: 'Write in terminal',
  'update-memory': 'Update memory',
  internal_mcp_run_operation: 'Internal mcp run operation',
  inspect_thread: 'Inspect thread',
  'update-system': 'Update system',
  write_file: 'Write file',
  'esse:formato_aqui': 'Esse formato aqui',
  'plugin-server:read-file_v2': 'Plugin server read file v2',
  'Already readable': 'Already readable',
  invoke_specialized_agent: 'Specialized Agent',
});
for (const [name, label] of friendlyToolLabels) {
  const summary = toolGroup([name]);
  assert.ok(
    summary.includes(`<span class="thinking-swap">Called ${label}</span>`),
    `${name} should have its friendly summary label`,
  );

  const markup = renderContent(
    `<thinking-group><tool><toolname>${name}</toolname></tool></thinking-group>`,
    [{ id: 'friendly-tool', type: 'tool-call', name, status: 'completed' }],
    { status: 'streaming', runActive: true },
  );
  assert.ok(markup.includes(`<strong>${label}</strong>`), `${name} should have its friendly chat label`);
  if (name !== label) {
    assert.ok(!markup.includes(`<strong>${name}</strong>`), `${name} should not be displayed as the chat label`);
  }
}

const frequentTools = toolGroup([
  'rare_one',
  'foo_bar',
  'daz_kaz',
  'foo_bar',
  'other_two',
  'daz_kaz',
  'other_three',
  'foo_bar',
  'other_four',
]);
assert.match(frequentTools, /class="thinking-swap">Called Foo bar, Daz kaz, 4 other tools</);

const mcpTools = [
  'mcp_foobar_search',
  'mcp_foobar_anything',
  'mcp_foobar_something',
];
const consolidatedMcpTools = toolGroup(mcpTools, mcpTools.map((name, index) => ({
  id: `tool-call-${index}`,
  type: 'tool-call',
  name,
  mcpServerName: 'Foobar',
})));
assert.match(consolidatedMcpTools, /class="thinking-swap">Called Foobar MCP</);

const afterCompression = renderContent('Answer\n<think>Private reasoning</think>Final answer', [{
  id: 'compression',
  type: 'context-compression',
  contentOffset: 7,
  status: 'completed',
  inputTokens: 100,
  outputTokens: 50,
}]);
assert.match(afterCompression, /class="worked-block"/);
assert.match(afterCompression, /Final answer/);

const nextResponse = renderMessage();
assert.match(nextResponse, />Thinking</);
assert.doesNotMatch(nextResponse, /Inspecting the renderer flow/);

const toolCall = (invocationGoal) => ({
  type: 'tool-call',
  name: 'run_in_terminal',
  invocationGoal,
  status: 'running',
});

const toolLabel = renderMessage([toolCall('Read the config'), toolCall('Run the test suite')]);
assert.match(toolLabel, /class="assistant-placeholder-label">Run the test suite</);
assert.doesNotMatch(toolLabel, />Thinking</);
assert.doesNotMatch(toolLabel, /Read the config/);

const toolAfterStatus = renderMessage(['**Reviewing the output**', toolCall('Run the test suite')]);
assert.match(toolAfterStatus, /class="assistant-placeholder-label">Run the test suite</);

const statusAfterTool = renderMessage([toolCall('Run the test suite'), '**Reviewing the output**']);
assert.match(statusAfterTool, /class="assistant-placeholder-label">Reviewing the output</);
assert.doesNotMatch(statusAfterTool, /Run the test suite/);

const toolWithoutGoal = renderMessage([toolCall('')]);
assert.match(toolWithoutGoal, />Thinking</);

const retryableResponse = renderMessage([], {
  status: 'completed',
  runActive: false,
  canRetry: true,
});
assert.match(retryableResponse, /aria-label="Retry response"/);

const responseWithoutRetry = renderMessage([], {
  status: 'completed',
  runActive: false,
  showContinuations: true,
});
assert.doesNotMatch(responseWithoutRetry, /aria-label="Retry response"/);

const retryableFailure = renderMessage([], {
  status: 'error',
  runActive: false,
  canResume: true,
});
assert.match(retryableFailure, />Try again</);

const historicalFailure = renderMessage([], {
  status: 'error',
  runActive: false,
});
assert.doesNotMatch(historicalFailure, />Try again</);

console.log('Reasoning status tests passed.');
