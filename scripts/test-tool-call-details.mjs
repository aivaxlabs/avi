import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  projectChatEventForClient,
  projectMessageForClient,
} from '../src/main/client-message-projection.js';
import { StreamAccumulator } from '../src/main/streaming.js';

const message = {
  id: 'message-1',
  conversationId: 'conversation-1',
  role: 'assistant',
  segments: [{
    id: 'tool-call-1',
    type: 'tool-call',
    name: 'mcp_foobar_search',
    isMcp: true,
    mcpServerName: 'Foobar',
    status: 'completed',
    argumentsText: '{"path":"large.txt"}',
    resultText: 'large output',
    mediaContent: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,large' } }],
  }, {
    id: 'content-1',
    type: 'content',
    text: 'Done',
  }],
};

const projected = projectMessageForClient(message);
assert.notEqual(projected, message);
assert.equal(projected.segments[1], message.segments[1]);
assert.deepEqual(projected.segments[0], {
  id: 'tool-call-1',
  type: 'tool-call',
  name: 'mcp_foobar_search',
  isMcp: true,
  mcpServerName: 'Foobar',
  status: 'completed',
  conversationId: 'conversation-1',
  messageId: 'message-1',
  detailsAvailable: true,
  hasArguments: true,
  hasResult: true,
  hasMediaContent: true,
});
assert.equal(Object.hasOwn(projected.segments[0], 'argumentsText'), false);
assert.equal(Object.hasOwn(projected.segments[0], 'resultText'), false);
assert.equal(Object.hasOwn(projected.segments[0], 'mediaContent'), false);
assert.equal(message.segments[0].resultText, 'large output');

const accumulator = new StreamAccumulator();
accumulator.apply({
  type: 'tool-call',
  key: 'round:0:call-1',
  callId: 'call-1',
  name: 'mcp_foobar_search',
  isMcp: true,
  mcpServerName: 'Foobar',
});
assert.equal(accumulator.segments[0].mcpServerName, 'Foobar');
accumulator.apply({
  type: 'tool-call',
  key: 'round:0:send-1',
  callId: 'send-1',
  name: 'send_user_message',
});
accumulator.apply({
  type: 'tool-result',
  callId: 'send-1',
  output: 'Message delivered to the user.',
  sentAt: '2026-11-30T08:00:00.000Z',
});
assert.equal(accumulator.segments[1].sentAt, '2026-11-30T08:00:00.000Z');

const pending = projectMessageForClient({
  ...message,
  segments: [{
    id: 'tool-call-2',
    type: 'tool-call',
    name: 'sleep',
    status: 'running',
    argumentsText: '{}',
  }],
});
assert.equal(pending.segments[0].hasResult, false);
assert.equal(pending.segments[0].hasArguments, true);

const userMessage = projectMessageForClient({
  ...message,
  segments: [{
    id: 'tool-call-3',
    type: 'tool-call',
    name: 'send_user_message',
    status: 'completed',
    argumentsText: '{"content":[{"type":"text","text":"Oi"}]}',
    resultText: 'Message delivered to the user.',
    sentAt: '2026-11-30T08:00:00.000Z',
  }, {
    id: 'tool-call-4',
    type: 'tool-call',
    name: 'send_user_reaction',
    status: 'completed',
    argumentsText: '{"emoji":"👍"}',
    resultText: 'Reaction delivered to the user.',
  }],
});
assert.equal(userMessage.segments[0].argumentsText, '{"content":[{"type":"text","text":"Oi"}]}');
assert.equal(userMessage.segments[0].resultText, 'Message delivered to the user.');
assert.equal(userMessage.segments[0].sentAt, '2026-11-30T08:00:00.000Z');
assert.equal(userMessage.segments[1].argumentsText, '{"emoji":"👍"}');
assert.equal(userMessage.segments[1].resultText, 'Reaction delivered to the user.');

const event = { type: 'message', conversationId: message.conversationId, message };
const projectedEvent = projectChatEventForClient(event);
assert.notEqual(projectedEvent, event);
assert.equal(projectedEvent.message.segments[0].hasResult, true);
assert.equal(Object.hasOwn(projectedEvent.message.segments[0], 'resultText'), false);
const runEvent = { type: 'run-state', conversationId: message.conversationId, running: false };
assert.equal(projectChatEventForClient(runEvent), runEvent);

const runtimeSource = readFileSync(new URL('../src/main/runtime.js', import.meta.url), 'utf8');
assert.match(runtimeSource, /applicationIpc\.handle\('conversations:tool-call-details'/);
assert.match(runtimeSource, /message\.conversationId !== payload\.conversationId/);
assert.match(runtimeSource, /item\.type === 'tool-call' && item\.id === payload\.segmentId/);
assert.match(runtimeSource, /hydratedMessages\.map\(projectMessageForClient\)/);
assert.match(runtimeSource, /for \(const listener of remoteChatEventListeners\) listener\(clientEvent\)/);

const preloadSource = readFileSync(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
assert.match(preloadSource, /toolCallDetails: \(payload\) => invoke\('conversations:tool-call-details', payload\)/);

const messageSource = readFileSync(new URL('../src/renderer/components/Message.jsx', import.meta.url), 'utf8');
assert.match(messageSource, /window\.chatApp\.conversations\.toolCallDetails\(/);
assert.match(messageSource, /const hasResult = segment\.hasResult \?\? Object\.hasOwn\(segment, 'resultText'\)/);
assert.match(messageSource, /className=\{!hasResult \? 'tool-line-pending-text' : undefined\}/);
assert.doesNotMatch(messageSource, /segment\.resultText === undefined \? 'tool-line-pending-text'/);
assert.match(messageSource, /Loading tool details\.\.\./);
assert.match(messageSource, /Could not load tool details:/);

console.log('Tool-call detail projection and lazy hydration tests passed.');
