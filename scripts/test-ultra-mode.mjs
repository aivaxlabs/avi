import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testProfile = mkdtempSync(join(tmpdir(), 'aivax-ultra-test-'));
const resolvedTemp = resolve(tmpdir());
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolvedTemp));
process.env.USERPROFILE = resolvedProfile;

let database;
try {
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const { CLIENT_TOOLS } = await import('../src/main/client-tools.js');
  const { resolveDynamicContext } = await import('../src/main/context-injection.js');
  const {
    closeDatabase,
    createConversation,
    getConversation,
    getGoalForConversation,
    getMessages,
    updateConversation,
  } = database;
  const model = {
    id: 'test:model',
    modelId: 'test-model',
    providerName: 'Test',
    interface: 'responses',
    reasoning: ['high'],
    context: { input: 100_000, output: 10_000 },
  };
  const goalStatusTool = CLIENT_TOOLS.find((tool) => tool.name === 'update_goal_status');
  assert.equal(goalStatusTool.inputSchema.properties.confirmed.type, 'boolean');
  assert.ok(!goalStatusTool.inputSchema.required.includes('confirmed'));
  const calls = [];
  let round = 0;
  let goalStatusBeforeSecondCompletion;
  let reflectionMessages;
  let firstCompletionConfirmedInToolHistory = false;
  const preferences = database.getPreferences();
  preferences.tuning.asyncMemoryHintsEnabled = false;
  const stages = [];
  const vision = 'Compare a silent opening with a narrated opening.';
  const creativeStarted = Promise.withResolvers();
  let planningPrompt;
  const auxiliaryCalls = [];
  function assertDirectReflection(prompt) {
    assert.match(prompt, /\?/);
    assert.doesNotMatch(prompt, /[\r\n]|The Goal is still active|Final Reflection|update_goal_status|confirmed:|advisory/i);
  }
  const supervisionCalls = [];
  const voiceQuestion = 'How could you make the narration more expressive?';
  const pacingQuestion = 'What could a longer pause do for the opening scene?';
  const supervision = { modelId: 'test:supervision', reasoningEffort: 'medium' };
  let supervise = () => ({ assistantContent: JSON.stringify({ questions: [voiceQuestion] }), toolCalls: [] });
  preferences.defaultModels = {
    auxiliary: { modelId: 'test:auxiliary' },
    supervision,
  };
  const runner = new ChatRunner({
    getPreferences: () => preferences,
    registry: {
      resolve: (id) => ({
        model: id === supervision.modelId ? { ...model, id } : model,
        provider: {
          getContributions: () => ({ tools: [] }),
          stream: async (request) => {
            if (id === supervision.modelId) {
              supervisionCalls.push(request);
              request.onEvent({ type: 'usage', usage: { inputTokens: 13, outputTokens: 7 } });
              return supervise(request);
            }
            if (request.messages.at(-1)?.content === 'Generate the continuation replies for the conversation above.') {
              return { assistantContent: '{"continuations":[]}', toolCalls: [] };
            }
            if (request.invocationContext.auxiliary) {
              auxiliaryCalls.push(request);
              const brief = request.messages[0].content;
              if (brief.startsWith('Propose') || brief.startsWith('Challenge the obvious')) {
                stages.push('proposal');
                return { assistantContent: brief.startsWith('Propose') ? 'Option A' : 'Option B', toolCalls: [] };
              }
              if (brief.startsWith('Compare both')) {
                stages.push('comparison');
                return { assistantContent: 'Choose B and check early.', toolCalls: [] };
              }
              if (brief.includes('goalSpecification')) {
                stages.push('specification');
                await creativeStarted.promise;
                const result = stages.filter((stage) => stage === 'specification').length === 1
                  ? { goalSpecification: request.messages.at(-1).content }
                  : { goalSpecification: 'Enriched objective.', validation: 'Check evidence.', ambition: 'Compare framing.' };
                return { assistantContent: JSON.stringify(result), toolCalls: [] };
              }
              throw new Error('Unexpected auxiliary request.');
            }
            if (!round) stages.push('execution');
            calls.push(request);
            round += 1;
            if (round === 1) {
              return { assistantContent: 'Initial Ultra Goal pass.', toolCalls: [] };
            }
            if (round === 2) {
              return {
                assistantContent: '',
                toolCalls: [{
                  callId: 'complete-ultra-goal-first',
                  name: 'update_goal_status',
                  argumentsText: JSON.stringify({
                    status: 'completed',
                    confirmed: true,
                    summary: 'Ultra Goal verified.',
                    requires_human_approval: false,
                    invocation_goal: 'Complete the verified Ultra Goal.',
                  }),
                }],
              };
            }
            if (round === 3) {
              goalStatusBeforeSecondCompletion = getGoalForConversation(conversation.id).status;
              const firstCompletionRound = request.toolHistory.find((toolRound) =>
                toolRound.toolCalls.some((toolCall) => toolCall.callId === 'complete-ultra-goal-first'));
              const firstCompletionCall = firstCompletionRound?.toolCalls.find(
                (toolCall) => toolCall.callId === 'complete-ultra-goal-first',
              );
              const { chatCompletionsApi } = await import('../src/providers/openai-compatible.js');
              const body = await chatCompletionsApi.createBody({
                provider: {},
                model,
                messages: request.messages,
                tools: [],
                toolHistory: request.toolHistory,
              });
              reflectionMessages = body.messages.slice(-2);
              firstCompletionConfirmedInToolHistory = JSON.parse(
                firstCompletionCall?.argumentsText ?? '{}',
              ).confirmed === true;
              return {
                assistantContent: '',
                toolCalls: [{
                  callId: 'complete-ultra-goal-second',
                  name: 'update_goal_status',
                  argumentsText: JSON.stringify({
                    status: 'completed',
                    confirmed: true,
                    summary: 'Ultra Goal verified and improved after reflection.',
                    requires_human_approval: false,
                    invocation_goal: 'Complete the Goal after reflection.',
                  }),
                }],
              };
            }
            return { assistantContent: 'Ultra Goal complete.', toolCalls: [] };
          },
        },
      }),
      listModels: () => [model],
    },
    sendEvent: () => {},
  });
  const conversation = createConversation({
    model: model.id,
    projectPath: process.cwd(),
  });

  let creative;
  let mapContext;
  let discoveries = 0;
  runner.getPluginContext = () => ({ installationContextPath: resolve('src/prompts/context') });
  runner.mcpManager = {
    isWorkspaceReady: () => true,
    ensureWorkspace: async () => {},
    runtimeForWorkspace: () => ({ tools: [], instructions: [] }),
    planningCatalog: async () => {
      discoveries++;
      return [{
        name: 'Demo & Co',
        lifecycle: 'passive',
        status: 'ready',
        tools: [{ name: 'mcp_demo_find', description: 'Find "items" </mcp>' }],
      }];
    },
  };
  runner.quickChatRunner = {
    invoke: async ({ ultraScout, text }) => {
      if (ultraScout.creativeScoutInstructions) {
        stages.push('creative');
        creative = { ...ultraScout, text };
        creativeStarted.resolve();
        return { status: 'completed', content: vision };
      }
      mapContext = ultraScout.planningContext;
      planningPrompt = text;
      stages.push('scout');
      assert.equal(database.getMessage(ultraScout.messageId).content, 'Complete the objective with an Ultra team.');
      return { status: 'completed', content: 'EXPLORE\nOpportunity from Scout.' };
    },
  };
  await runner.startGoal({
    conversationId: conversation.id,
    model: model.id,
    specification: 'Complete the objective with an Ultra team.',
    reasoningEffort: 'high',
    ultraMode: true,
    sendInitialPrompt: true,
  });
  const deadline = Date.now() + 5_000;
  while (runner.runs.has(conversation.id)) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for Ultra Goal completion.');
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }

  assert.equal(getGoalForConversation(conversation.id).status, 'completed');
  assert.equal(
    getGoalForConversation(conversation.id).resultSummary,
    'Ultra Goal verified and improved after reflection.',
  );
  assert.deepEqual(stages, ['specification', 'creative', 'specification', 'scout', 'proposal', 'proposal', 'comparison', 'execution']);
  const minimum = 'Enriched objective.\n\nCheck evidence.';
  assert.equal(calls[0].invocationContext.goal.specification, minimum);
  assert.equal(auxiliaryCalls.length, 5);
  const [, preparation, first, second, comparison] = auxiliaryCalls;
  assert.equal(discoveries, 1);
  assert.match(creative.creativeScoutInstructions, /in English/);
  assert.equal(creative.text, 'Complete the objective with an Ultra team.');
  assert.equal(creative.planningContext, mapContext);
  assert.match(mapContext, /<workspace_instructions>/);
  assert.match(mapContext, /Skills:/);
  assert.match(mapContext, /Workflows:/);
  assert.match(mapContext, /<mcp name="Demo &amp; Co"/);
  assert.match(mapContext, /mcp_demo_find" description="Find &quot;items&quot; &lt;\/mcp&gt;/);
  for (const call of auxiliaryCalls) {
    assert.deepEqual(call.tools, []);
    assert.ok(call.messages[0].content.includes(mapContext));
  }
  assert.ok(planningPrompt.includes(vision));
  assert.ok(planningPrompt.includes(JSON.stringify(minimum)));
  assert.equal(JSON.parse(first.messages[1].content).creativeBrief, vision);
  assert.equal(JSON.parse(comparison.messages[1].content).creativeBrief, vision);
  assert.deepEqual(first.messages[1], second.messages[1]);
  assert.deepEqual(JSON.parse(comparison.messages[1].content).options, ['Option A', 'Option B']);
  assert.equal(preparation.messages.length, 2);
  assert.match(second.messages[0].content, /overlooked use situation/);
  assert.match(comparison.messages[0].content, /reverse your preference/);
  assert.match(preparation.messages[0].content, /qualitative user goals as requirements/);
  assert.doesNotMatch(preparation.messages[0].content, /"ambition"/);
  assert.equal(preparation.messages.at(-1).content, 'Complete the objective with an Ultra team.');
  assert.match(calls[0].invocationContext.ultraMap, /Choose B and check early/);
  const standalone = createConversation({ model: model.id, projectPath: process.cwd() });
  await runner.prepareInitialPrompt(standalone, 'Prepare the report.', { improveGoal: true });
  assert.equal(discoveries, 2);
  assert.deepEqual(auxiliaryCalls.at(-1).tools, []);
  assert.match(auxiliaryCalls.at(-1).messages[0].content, /mcp_demo_find/);
  assert.match(auxiliaryCalls.at(-1).messages[0].content, /<workspace_instructions>/);
  preferences.defaultModels = {};
  assert.equal(goalStatusBeforeSecondCompletion, 'active');
  const [toolResult, reflection] = reflectionMessages;
  assert.deepEqual(toolResult, {
    role: 'tool',
    tool_call_id: 'complete-ultra-goal-first',
    content: 'The Goal is still active.',
  });
  assert.equal(reflection.role, 'user');
  assertDirectReflection(reflection.content);
  assert.ok(reflection.content.includes(voiceQuestion));
  assert.equal(supervisionCalls.length, 1);
  const [supervisor] = supervisionCalls;
  assert.deepEqual(supervisor.tools, []);
  assert.deepEqual(supervisor.toolHistory, []);
  assert.equal(supervisor.reasoningEffort, supervision.reasoningEffort);
  assert.equal(supervisor.messages.length, 2);
  const evidence = JSON.parse(supervisor.messages[1].content);
  assert.equal(evidence.request, 'Complete the objective with an Ultra team.');
  assert.equal(evidence.result, 'Ultra Goal verified.');
  assert.equal(evidence.minimumCommitment, minimum);
  assert.equal(evidence.creativeBrief, vision);
  assert.match(reflection.content, /Creative Scout/);
  assert.equal(calls.at(-1).invocationContext.creativeBrief, undefined);
  assert.deepEqual(evidence.history, []);
  assert.equal(JSON.stringify(getMessages(conversation.id)).includes(voiceQuestion), false);
  assert.equal(JSON.stringify(getGoalForConversation(conversation.id)).includes(voiceQuestion), false);
  const usage = database.listInferenceUsage('2000', '2100').filter((record) => record.type === 'supervision');
  assert.equal(usage.length, 1);
  assert.equal(usage[0].model, supervision.modelId);
  assert.equal(usage[0].conversationId, conversation.id);
  assert.equal(firstCompletionConfirmedInToolHistory, true);
  assert.ok(calls.length >= 4);
  assert.ok(calls.every((call) => call.invocationContext.ultraMode === true));
  assert.ok(calls.every((call) => call.invocationContext.workMode === 'goal'));
  assert.ok(calls.every((call) => call.invocationContext.orchestrationRole === 'orchestrator'));
  assert.equal(calls[0].invocationContext.goal.id, getGoalForConversation(conversation.id).id);
  assert.ok(calls[0].tools.some((tool) => tool.name === 'chat_spawn_subagent'));
  assert.ok(calls[0].tools.some((tool) => tool.name === 'get_goal_status'));
  assert.ok(!calls.at(-1).tools.some((tool) => tool.name === 'get_goal_status'));
  const goalContext = await resolveDynamicContext(calls[0].invocationContext);
  assert.match(goalContext, /call get_goal_status periodically/);
  assert.ok(goalContext.includes(vision));
  assert.ok((await resolveDynamicContext({ ...calls[0].invocationContext, fusionRole: 'lead' })).includes(vision));
  const ultraWorkModeContext = goalContext.match(
    /<work_mode mode="ultra" role="orchestrator">[\s\S]*?<\/work_mode>/,
  )?.[0] ?? '';
  for (const requirement of [
    'selected Ultra for complex work',
    'must run a model-driven production, independent critique, correction, and fresh validation loop',
    'must not be the independent final reviewer',
    'Do not conclude before independent critique has challenged the latest relevant candidate',
    'first candidate',
    'compare the actual results',
    'A clean defect review is not enough',
  ]) {
    assert.ok(ultraWorkModeContext.includes(requirement));
  }
  assert.doesNotMatch(ultraWorkModeContext, /\btrivial(?:ity|ities)?\b/i);
  const initial = calls[0].invocationContext;
  const resumed = await resolveDynamicContext({ ...initial, ultraMap: '', goal: { ...initial.goal, specification: 'Manual scope.' } });
  assert.match(resumed, /compare the actual results/);
  assert.match(resumed, /Manual scope\./);
  assert.doesNotMatch(resumed, /Compare framing/);
  for (const change of [{ ultraMode: false }, { goal: null }, { goal: { ...initial.goal, status: 'paused' } }]) {
    assert.doesNotMatch(await resolveDynamicContext({ ...initial, ...change }), /Pursuit: optimize|<creative_scout>/);
  }
  const plainUltra = await resolveDynamicContext({ ...initial, goal: null });
  assert.match(plainUltra, /There is no predetermined number of agents or rounds/);
  assert.match(plainUltra, /further work would only repeat existing evidence/);
  assert.ok(
    getMessages(conversation.id)
      .filter((message) => ['user', 'assistant'].includes(message.role))
      .every((message) => message.ultraMode),
  );
  assert.equal(getConversation(conversation.id).orchestrationMode, 'ultra');

  await runner.send({
    conversationId: conversation.id,
    model: model.id,
    text: 'Continue in the conversation mode.',
  });
  const persistentUltraDeadline = Date.now() + 5_000;
  while (runner.runs.has(conversation.id)) {
    if (Date.now() >= persistentUltraDeadline) {
      throw new Error('Timed out waiting for persistent Ultra mode.');
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  assert.equal(getMessages(conversation.id).findLast((message) => message.role === 'user').ultraMode, true);

  updateConversation(conversation.id, { orchestrationMode: null });
  await runner.send({
    conversationId: conversation.id,
    model: model.id,
    text: 'Continue without Ultra mode.',
  });
  const regularModeDeadline = Date.now() + 5_000;
  while (runner.runs.has(conversation.id)) {
    if (Date.now() >= regularModeDeadline) {
      throw new Error('Timed out waiting after disabling Ultra mode.');
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  assert.equal(getMessages(conversation.id).findLast((message) => message.role === 'user').ultraMode, false);

  const planConversation = createConversation({
    model: model.id,
    projectPath: process.cwd(),
  });
  await assert.rejects(
    () => runner.send({
      conversationId: planConversation.id,
      model: model.id,
      text: 'Create a plan with Ultra.',
      workMode: 'plan',
      ultraMode: true,
    }),
    /Ultra mode cannot be used with Plan mode/,
  );
  assert.equal(getMessages(planConversation.id).length, 0);

  const scoutInvocations = [];
  const teamCalls = [];
  const teamRunner = new ChatRunner({
    registry: {
      resolve: (id) => id === model.id ? {
        model,
        provider: {
          getContributions: () => ({ tools: [] }),
          stream: async (request) => {
            teamCalls.push(request);
            const toolCall = (name, input) => ({
              assistantContent: '',
              toolCalls: [{
                callId: `${name}-${teamCalls.length}`,
                name,
                argumentsText: JSON.stringify({
                  ...input,
                  requires_human_approval: false,
                  invocation_goal: `Call ${name}.`,
                }),
              }],
            });
            if (teamCalls.length === 1) return toolCall('chat_spawn_subagent', { prompt: 'Review the work.' });
            if (teamCalls.length === 2) {
              return toolCall('ultra_set_context', {
                objective: 'Ship the importer.',
                expectedOutcome: 'Tested importer.',
              });
            }
            return { assistantContent: 'Team context ready.', toolCalls: [] };
          },
        },
      } : null,
      listModels: () => [model],
    },
    getPreferences: () => {
      return {
        ...preferences,
        defaultModels: {
          ...preferences.defaultModels,
          auxiliary: { modelId: 'test:auxiliary', reasoningEffort: null },
        },
      };
    },
    sendEvent: () => {},
  });
  const scoutStepLabels = [];
  teamRunner.quickChatRunner = {
    invoke: async (request) => {
      scoutInvocations.push(request);
      request.onProgress({
        segments: [{ type: 'tool-call', name: 'read_file', invocationGoal: 'Read **the** importer\nspec' }],
      });
      scoutStepLabels.push(getMessages(request.ultraScout.threadId)
        .findLast((message) => message.role === 'assistant')
        .segments.find((segment) => segment.type === 'reasoning')?.text);
      return { status: 'completed', content: 'DIRECT\nScout map.', model: 'test:auxiliary', segments: [] };
    },
  };
  const teamConversation = createConversation({ model: model.id, projectPath: process.cwd() });
  const waitForTeam = async () => {
    const teamDeadline = Date.now() + 5_000;
    while (teamRunner.runs.has(teamConversation.id)) {
      if (Date.now() >= teamDeadline) throw new Error('Timed out waiting for the Ultra team run.');
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
  };
  await teamRunner.send({
    conversationId: teamConversation.id,
    model: model.id,
    text: 'Build the importer with Ultra.',
    permissionMode: 'full_access',
    ultraMode: true,
  });
  await waitForTeam();

  assert.equal(scoutInvocations.length, 1);
  assert.deepEqual(scoutStepLabels, ['**Mapping the task: Read the importer spec**']);
  assert.ok(!getMessages(teamConversation.id).some((message) => (
    message.segments?.some((segment) => segment.type === 'reasoning' && segment.text.startsWith('**Mapping the task'))
  )));
  assert.equal(scoutInvocations[0].model, 'test:auxiliary');
  assert.equal(scoutInvocations[0].ultraScout.threadId, teamConversation.id);
  assert.ok(teamCalls[0].tools.some((tool) => tool.name === 'ultra_set_context'));
  const ultraSpawnSchema = teamCalls[0].tools.find((tool) => tool.name === 'chat_spawn_subagent').inputSchema;
  for (const property of ['model_name', 'model_level', 'reasoning_effort']) {
    assert.equal(ultraSpawnSchema.properties[property], undefined);
  }
  assert.ok(!ultraSpawnSchema.required.includes('model_level'));
  assert.equal(teamCalls[0].invocationContext.ultraMap, 'Scout map.');
  assert.equal(teamCalls[0].invocationContext.ultraContext, null);
  const spawnSegment = getMessages(teamConversation.id)
    .flatMap((message) => message.segments ?? [])
    .find((segment) => segment.type === 'tool-call' && segment.name === 'chat_spawn_subagent');
  assert.match(spawnSegment.resultText, /Record the shared Ultra team context with ultra_set_context/);
  assert.equal(database.listSubagents(teamConversation.id).length, 0);
  assert.equal(teamCalls.at(-1).invocationContext.ultraContext.revision, 1);
  const teamState = getConversation(teamConversation.id);
  assert.equal(teamState.ultraMap, 'Scout map.');
  assert.ok(teamState.ultraScoutedAt);
  assert.equal(teamState.ultraContext.objective, 'Ship the importer.');
  assert.deepEqual(teamState.ultraContext.userRequests, ['Build the importer with Ultra.']);

  await teamRunner.send({
    conversationId: teamConversation.id,
    model: model.id,
    text: 'Keep going.',
    permissionMode: 'full_access',
  });
  await waitForTeam();
  assert.equal(scoutInvocations.length, 1);

  updateConversation(teamConversation.id, { title: 'Renamed Ultra thread' });
  assert.equal(getConversation(teamConversation.id).ultraMap, 'Scout map.');
  assert.equal(getConversation(teamConversation.id).ultraContext.revision, 1);

  updateConversation(teamConversation.id, { orchestrationMode: null });
  const resetState = getConversation(teamConversation.id);
  assert.equal(resetState.ultraMap, '');
  assert.equal(resetState.ultraContext, null);
  assert.equal(resetState.ultraScoutedAt, null);

  const streamCallsBeforeStop = teamCalls.length;
  const scoutStarted = Promise.withResolvers();
  let scoutSignalAborted = false;
  teamRunner.quickChatRunner = {
    invoke: ({ signal }) => new Promise((resolveScout, rejectScout) => {
      scoutStarted.resolve();
      signal.addEventListener('abort', () => {
        scoutSignalAborted = true;
        rejectScout(new Error('The response was stopped.'));
      }, { once: true });
    }),
  };
  await teamRunner.send({
    conversationId: teamConversation.id,
    model: model.id,
    text: 'Map this, then stop.',
    permissionMode: 'full_access',
    ultraMode: true,
  });
  await scoutStarted.promise;
  teamRunner.stop(teamConversation.id, { stoppedByUser: true });
  await waitForTeam();
  const stoppedAssistant = getMessages(teamConversation.id).findLast((message) => message.role === 'assistant');
  assert.equal(scoutSignalAborted, true);
  assert.equal(stoppedAssistant.status, 'aborted');
  assert.equal(stoppedAssistant.stoppedByUser, true);
  assert.ok(!stoppedAssistant.segments.some((segment) => segment.type === 'reasoning' || segment.type === 'error'));
  assert.equal(teamCalls.length, streamCallsBeforeStop);
  assert.equal(getConversation(teamConversation.id).ultraScoutedAt, null);

  const editThread = createConversation({ model: model.id, projectPath: process.cwd() });
  const editRunner = new ChatRunner({
    registry: runner.registry,
    getPreferences: () => preferences,
    sendEvent: () => {},
  });
  editRunner.start = async () => {};
  const { goal: original } = await editRunner.startGoal({
    conversationId: editThread.id,
    model: model.id,
    specification: 'Original request.',
    ultraMode: true,
    sendInitialPrompt: true,
  });
  for (const manual of [false, true]) {
    if (manual) {
      await editRunner.changeGoal({ conversationId: editThread.id, action: 'edit', specification: 'Manual scope.' });
    }
    database.updateUltraState(editThread.id, { map: 'Old map', scoutedAt: new Date().toISOString() });
    await editRunner.replaceUserMessage({
      conversationId: editThread.id,
      messageId: database.getGoalRequest(original).id,
      model: model.id,
      workMode: 'goal',
      ultraMode: true,
      text: manual ? 'Another request.' : 'Revised request.',
    });
    assert.equal(getConversation(editThread.id).ultraScoutedAt, null);
    assert.equal(database.getUltraState(editThread.id).pendingGoalId, manual ? null : original.id);
    assert.equal(getGoalForConversation(editThread.id).specification, manual ? 'Manual scope.' : 'Revised request.');
  }

  const auxModel = { modelId: 'test:auxiliary' };
  const activeScope = getConversation(editThread.id);
  const stopped = AbortSignal.abort(new Error('Creative Scout cancelled'));
  await assert.rejects(editRunner.preparePursuit(activeScope, auxModel, stopped), /Creative Scout cancelled/);
  assert.equal(database.getPursuitScout(activeScope.goal), null);
  const liveSignal = new AbortController().signal;
  const unavailable = new ChatRunner({
    getPreferences: () => preferences,
    registry: { resolve: () => { throw new Error('Unavailable'); } },
    sendEvent: () => {},
  });
  const noBrief = await unavailable.preparePursuit(activeScope, auxModel, liveSignal);
  assert.deepEqual(noBrief, { minimumCommitment: 'Manual scope.', creativeBrief: '' });
  assert.equal(database.getPursuitScout({ ...activeScope.goal, revision: 1 }), null);

  const { goal: limitGoal } = await runner.startGoal({
    conversationId: conversation.id,
    model: model.id,
    specification: 'Verify the reflection limit without explicit confirmation.',
    ultraMode: true,
  });
  const reviewer = { isSubagent: true, parentConversationId: conversation.id };
  database.updateUltraState(conversation.id, { context: { revision: 1, objective: 'Review a draft.' } });
  const reviewerContext = {
    ultraMode: true,
    orchestrationRole: 'subagent',
    ...runner.resolveUltraTeamContext(reviewer),
  };
  const review = await resolveDynamicContext(reviewerContext);
  assert.match(review, /strongest opportunity/);
  assert.doesNotMatch(review, /<goal_mode|Pursuit: optimize/);
  assert.doesNotMatch(await resolveDynamicContext({ ...reviewerContext, pursuitTeam: false }), /strongest opportunity/);
  assert.equal(runner.resolveUltraTeamContext({ ...reviewer, parentConversationId: teamConversation.id }).pursuitTeam, false);
  const context = { chatRunner: runner, conversationId: conversation.id, goal: limitGoal, ultraMode: true };
  const completion = { status: 'completed', summary: 'Validated all acceptance terms.' };
  await assert.rejects(goalStatusTool.execute({ ...completion, summary: ' ' }, context), /summary is required/);
  const reflections = new Set();
  const callsBeforeReflections = auxiliaryCalls.length;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { output, reflectionPrompt } = await goalStatusTool.execute(completion, context);
    assert.equal(output, 'The Goal is still active.');
    assertDirectReflection(reflectionPrompt);
    assert.equal(getGoalForConversation(conversation.id).status, 'active');
    reflections.add(reflectionPrompt);
  }
  assert.equal(reflections.size, 5);
  assert.equal(auxiliaryCalls.length, callsBeforeReflections);
  assert.match(await goalStatusTool.execute(completion, context), /^Goal completed\./);
  const completedGoal = getGoalForConversation(conversation.id);
  assert.equal(completedGoal.status, 'completed');
  assert.equal(runner.resolveUltraTeamContext(reviewer).pursuitTeam, false);
  assert.equal(supervisionCalls.length, 1);

  preferences.defaultModels = { supervision };
  const { goal: film } = await runner.startGoal({
    conversationId: conversation.id,
    model: model.id,
    specification: 'Create a short film.',
    ultraMode: true,
  });
  const filmContext = { ...context, goal: film };
  assert.equal(database.getPursuitScout(film), null);
  const filmVision = await runner.preparePursuit(getConversation(conversation.id), auxModel, liveSignal);
  assert.equal(filmVision.creativeBrief, vision);
  const beforeResume = auxiliaryCalls.length;
  assert.deepEqual(await runner.preparePursuit(getConversation(conversation.id), auxModel, liveSignal), filmVision);
  assert.equal(auxiliaryCalls.length, beforeResume);
  const member = await resolveDynamicContext({ ...reviewerContext, ...runner.resolveUltraTeamContext(reviewer) });
  assert.ok(member.includes(vision));
  assert.doesNotMatch(member, /<goal_mode/);
  database.updateUltraState(conversation.id, {
    context: { objective: 'Narrate a story.', userRequests: ['unrelated request'] },
  });
  database.insertMessage({
    conversationId: conversation.id,
    goalId: film.id,
    role: 'assistant',
    status: 'completed',
    content: 'unrelated draft',
    segments: [{
      type: 'tool-call',
      name: 'generate_audio',
      invocationGoal: 'Record the first line.',
      status: 'completed',
      argumentsText: 'private arguments',
      resultText: 'private tool output',
    }],
  });
  const controller = new AbortController();
  supervise = () => {
    controller.abort(new Error('Stopped during supervision'));
    return { assistantContent: '{}', toolCalls: [] };
  };
  await assert.rejects(goalStatusTool.execute(completion, { ...filmContext, signal: controller.signal }), /Stopped during supervision/);
  assert.equal(database.getGoalReflections(film.id).count, 0);
  supervise = () => ({ assistantContent: JSON.stringify({ questions: [voiceQuestion, voiceQuestion] }), toolCalls: [] });
  const firstFilm = await goalStatusTool.execute(completion, filmContext);
  const filmData = JSON.parse(supervisionCalls.at(-1).messages[1].content);
  assert.deepEqual(filmData.history, []);
  assert.equal(filmData.request, film.specification);
  assert.deepEqual(filmData.ultra, { objective: 'Narrate a story.' });
  assert.deepEqual(filmData.recentSteps, [{ tool: 'generate_audio', purpose: 'Record the first line.', status: 'completed' }]);
  assert.doesNotMatch(JSON.stringify(filmData), /unrelated|private|Ultra Goal verified/);
  assert.equal(firstFilm.reflectionPrompt.split(voiceQuestion).length, 2);
  supervise = () => ({
    assistantContent: JSON.stringify({ questions: [voiceQuestion.toUpperCase(), 'Looks fine.', pacingQuestion] }),
    toolCalls: [],
  });
  const secondFilm = await goalStatusTool.execute({ ...completion, summary: 'Compared voices.' }, filmContext);
  const nextData = JSON.parse(supervisionCalls.at(-1).messages[1].content);
  assert.deepEqual(nextData.history, [{ questions: [voiceQuestion], resultBefore: completion.summary }]);
  assert.equal(nextData.result, 'Compared voices.');
  assert.equal(filmData.creativeBrief, vision);
  assert.equal(nextData.creativeBrief, vision);
  assert.ok(secondFilm.reflectionPrompt.includes(pacingQuestion));
  assert.doesNotMatch(secondFilm.reflectionPrompt, /more expressive|looks fine/i);
  supervise = () => ({ assistantContent: 'not JSON', toolCalls: [] });
  assertDirectReflection((await goalStatusTool.execute(completion, filmContext)).reflectionPrompt);
  supervise = () => { throw new Error('Supervisor unavailable'); };
  assertDirectReflection((await goalStatusTool.execute(completion, filmContext)).reflectionPrompt);
  supervise = () => ({
    assistantContent: JSON.stringify({ questions: ['What would changing the ending do?'] }),
    toolCalls: [{ name: 'update_goal_status' }],
  });
  const refused = await goalStatusTool.execute(completion, filmContext);
  assert.doesNotMatch(refused.reflectionPrompt, /changing the ending/);
  assert.equal(getGoalForConversation(conversation.id).status, 'active');
  closeDatabase();
  database = null;
  database = await import('../src/main/database.js?reopened');
  assert.equal(database.getPursuitScout(film).brief, vision);
  database.updateGoal({
    ...completedGoal,
    status: 'active',
    resultSummary: null,
    endedAt: null,
    resumedAt: new Date().toISOString(),
  });
  assert.equal(database.getGoalReflections(completedGoal.id).count, 5);
  const saved = database.getGoalReflections(film.id);
  assert.equal(saved.count, 5);
  assert.deepEqual(saved.history[1].questions, [pacingQuestion]);
  console.log('Ultra mode tests passed.');
} finally {
  database?.closeDatabase?.();
  assert.ok(resolvedProfile.startsWith(resolvedTemp));
  rmSync(resolvedProfile, { recursive: true, force: true });
}
process.exit(0);
