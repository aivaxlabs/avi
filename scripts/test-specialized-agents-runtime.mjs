import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testProfile = resolve(mkdtempSync(join(tmpdir(), 'aivax-specialized-agents-test-')));
assert.ok(testProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = testProfile;
process.env.HOME = testProfile;

const workspace = join(testProfile, 'workspace');
mkdirSync(join(workspace, '.agents', 'agents'), { recursive: true });
writeFileSync(join(workspace, '.agents', 'agents', 'reviewer.md'), [
  '---',
  'name: Review Agent',
  'description: Reviews code',
  'model: reviewer-model',
  'reasoning-effort: xhigh',
  '---',
  'You are a review agent.',
].join('\n'));
writeFileSync(join(workspace, '.agents', 'agents', 'verifier.md'), [
  '---',
  'name: Verifier',
  'description: Verifies findings',
  '---',
  'You verify findings.',
].join('\n'));

const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}. ${JSON.stringify(diagnostics())}`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  }
};

let database;
let diagnostics = () => null;
try {
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const { resolveDynamicContext } = await import('../src/main/context-injection.js');
  const { createConversation, getConversation, getMessages, listSubagents } = database;

  const model = (id, reasoning) => ({
    id,
    modelId: id.split(':')[1],
    name: id,
    providerId: 'test',
    providerName: 'Test',
    interface: 'responses',
    reasoning,
    capabilities: {},
    context: { input: 100_000, output: 1_000 },
  });
  const models = [
    model('test:main-model', ['low']),
    model('test:reviewer-model', ['high', 'xhigh']),
    model('test:sidekick-model', ['low']),
  ];
  const requests = [];
  const invoked = new Set();
  const toolCall = (callId, name, input) => ({ callId, name, argumentsText: JSON.stringify({
    invocation_goal: 'Delegate to a specialized agent',
    requires_human_approval: false,
    ...input,
  }) });
  const stream = async ({ messages, tools, reasoningEffort, invocationContext }) => {
    const conversation = getConversation(invocationContext.conversationId);
    const system = [
      await resolveDynamicContext(invocationContext),
      ...messages.filter((message) => message.role === 'system').map((message) => message.content),
    ].join('\n');
    const toolNames = tools.map((tool) => tool.name);
    requests.push({ conversation, system, toolNames, reasoningEffort });
    const firstTurn = !invoked.has(conversation.id);
    invoked.add(conversation.id);
    if (conversation.conversationType === 'thread' && conversation.model === '@fusion-test' && firstTurn) {
      return {
        assistantContent: '',
        continuation: [],
        toolCalls: [
          toolCall('call-fusion-specialized', 'invoke_specialized_agent', { agent: 'Reviewer', prompt: 'Review the Fusion change.' }),
          toolCall('call-fusion-sidekick', 'dispatch_sidekick', { brief: 'Run the checks.' }),
        ],
      };
    }
    if (conversation.conversationType === 'thread' && firstTurn) {
      return {
        assistantContent: '',
        continuation: [],
        toolCalls: [toolCall('call-root', 'invoke_specialized_agent', { agent: 'Reviewer', prompt: 'Review the change.' })],
      };
    }
    if (conversation.specializedAgent?.id === 'reviewer' && firstTurn) {
      return {
        assistantContent: '',
        continuation: [],
        toolCalls: [toolCall('call-nested', 'invoke_specialized_agent', { agent: 'verifier', prompt: 'Verify it.' })],
      };
    }
    return { assistantContent: `Done by ${conversation.title}`, continuation: [], toolCalls: [] };
  };
  const routerService = {
    resolveFusion: (routerId) => routerId === '@fusion-test'
      ? {
          lead: { modelId: 'test:main-model', reasoningEffort: 'low' },
          sidekick: { modelId: 'test:sidekick-model', reasoningEffort: 'low' },
        }
      : null,
    resolve: (id) => registry.resolve(id),
  };
  const registry = {
    routerService,
    resolve: (id) => {
      const selected = id === '@fusion-test'
        ? { ...model('test:main-model', ['low']), id: '@fusion-test', modelId: '@fusion-test', routerMode: 'fusion', reasoning: [] }
        : models.find((item) => item.id === id);
      return selected ? { model: selected, provider: { getContributions: () => ({ tools: [] }), stream } } : null;
    },
    listModels: () => models,
  };
  const runner = new ChatRunner({
    registry,
    getPreferences: () => database.getPreferences(),
    sendEvent: () => {},
  });

  const root = createConversation({ model: 'test:main-model', projectPath: workspace });
  diagnostics = () => ({
    requests: requests.map((request) => ({ title: request.conversation.title, tools: request.toolNames.filter((name) => name.includes('agent')) })),
    messages: getMessages(root.id).map((message) => ({ role: message.role, status: message.status, content: message.content.slice(0, 200), segments: message.segments?.map((segment) => ({ type: segment.type, name: segment.name, result: segment.resultText?.slice(0, 300), message: segment.message })) })),
  });
  await runner.send({
    conversationId: root.id,
    model: 'test:main-model',
    reasoningEffort: 'low',
    permissionMode: 'full_access',
    text: 'Please review.',
  });

  await waitFor(() => listSubagents(root.id).length === 1, 'the specialized agent');
  const reviewer = listSubagents(root.id)[0];
  assert.deepEqual(reviewer.specializedAgent, { id: 'reviewer', name: 'Review Agent' });
  assert.equal(reviewer.model, 'test:reviewer-model');
  assert.ok(reviewer.title.startsWith('Review Agent · '));

  await waitFor(() => listSubagents(reviewer.id).length === 1, 'the nested specialized agent');
  const verifier = listSubagents(reviewer.id)[0];
  assert.equal(verifier.specializedAgent.id, 'verifier');
  assert.equal(verifier.model, 'test:reviewer-model');

  await waitFor(() => (
    getMessages(root.id).some((message) => message.content.includes(`thread_id="${reviewer.id}"`))
    && getMessages(reviewer.id).some((message) => message.content.includes(`thread_id="${verifier.id}"`))
  ), 'the reports');
  await waitFor(() => [root.id, reviewer.id, verifier.id].every((id) => !runner.runs.has(id)), 'idle runs');

  const report = getMessages(root.id).find((message) => message.content.includes(`thread_id="${reviewer.id}"`));
  assert.match(report.content, /specialized_agent="reviewer"/);
  assert.match(report.content, /This is a specialized agent report/);

  const rootRequest = requests.find((request) => request.conversation.id === root.id);
  assert.ok(rootRequest.toolNames.includes('invoke_specialized_agent'));
  assert.ok(rootRequest.system.includes('Specialized agents:'));
  assert.ok(!rootRequest.system.includes('You are a review agent.'));

  const reviewerRequest = requests.find((request) => request.conversation.id === reviewer.id);
  assert.equal(reviewerRequest.reasoningEffort, 'xhigh');
  assert.ok(reviewerRequest.system.includes('You are a review agent.'));
  assert.ok(reviewerRequest.toolNames.includes('chat_spawn_subagent'));
  assert.ok(reviewerRequest.toolNames.includes('invoke_specialized_agent'));

  const verifierRequest = requests.find((request) => request.conversation.id === verifier.id);
  assert.equal(verifierRequest.reasoningEffort, 'xhigh');
  assert.ok(verifierRequest.system.includes('You verify findings.'));

  const plain = database.forkConversation(root.id, { subagent: true, subagentPrompt: 'x' }).conversation;
  assert.equal(database.forkConversation(plain.id, { subagent: true, subagentPrompt: 'y' }), null);

  // A Fusion lead keeps invoke_specialized_agent alongside dispatch_sidekick, and the
  // specialized child it spawns is not treated as a sidekick.
  const fusionRoot = createConversation({ model: '@fusion-test', projectPath: workspace });
  await runner.send({
    conversationId: fusionRoot.id,
    model: '@fusion-test',
    permissionMode: 'full_access',
    text: 'Review with a specialized agent and run checks.',
  });
  await waitFor(() => listSubagents(fusionRoot.id).length === 2, 'the Fusion lead children');
  const fusionChildren = listSubagents(fusionRoot.id);
  const fusionReviewer = fusionChildren.find((child) => child.specializedAgent?.id === 'reviewer');
  const fusionSidekick = fusionChildren.find((child) => child.specializedAgent === null && child.model === 'test:sidekick-model');
  assert.ok(fusionReviewer, 'Fusion lead should spawn the specialized agent');
  assert.ok(fusionSidekick, 'Fusion lead should still dispatch its sidekick');
  await waitFor(() => [fusionRoot.id, fusionReviewer.id, fusionSidekick.id].every((id) => !runner.runs.has(id)), 'Fusion idle runs');

  const fusionLeadRequest = requests.find((request) => request.conversation.id === fusionRoot.id);
  assert.ok(fusionLeadRequest.toolNames.includes('invoke_specialized_agent'));
  assert.ok(fusionLeadRequest.toolNames.includes('dispatch_sidekick'));
  assert.ok(!fusionLeadRequest.toolNames.includes('chat_spawn_subagent'));
  assert.ok(fusionLeadRequest.system.includes('<fusion_mode role="lead">'));

  const fusionReviewerRequest = requests.find((request) => request.conversation.id === fusionReviewer.id);
  assert.ok(fusionReviewerRequest.system.includes('You are a review agent.'));
  assert.ok(!fusionReviewerRequest.system.includes('<fusion_mode role="sidekick">'));
  assert.ok(fusionReviewerRequest.toolNames.includes('invoke_specialized_agent'));

  const fusionReport = getMessages(fusionRoot.id).find((message) => message.content.includes(`thread_id="${fusionReviewer.id}"`));
  assert.ok(fusionReport, 'specialized report should reach the Fusion lead');
  assert.match(fusionReport.content, /specialized_agent="reviewer"/);

  console.log('Specialized agent runtime passed.');
} finally {
  database?.closeDatabase();
  // Workspace watchers can still hold the temp profile on Windows; leftover temp files are harmless.
  try {
    rmSync(testProfile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {}
}
process.exit(0);
