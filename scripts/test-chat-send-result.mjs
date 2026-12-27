import assert from 'node:assert/strict';
import {
  existsSync,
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
  const { CLIENT_TOOLS } = await import('../src/main/client-tools.js');
  const { closeDatabase, createConversation } = database;
  const model = {
    id: 'test:model',
    modelId: 'test-model',
    providerName: 'Test',
    interface: 'responses',
    reasoning: [],
    context: { input: 100_000, output: 10_000 },
  };

  function buildRunner(provider, events = [], { memoryHints = true, routerService = null } = {}) {
    return new ChatRunner({
      registry: {
        resolve: () => ({ model, provider }),
        listModels: () => [model],
        ...(routerService ? { routerService } : {}),
      },
      mcpManager: null,
      sendEvent: (event) => events.push(event),
      getPreferences: memoryHints ? undefined : () => ({
        tuning: {
          asyncMemoryHintsEnabled: false,
          continuationRepliesEnabled: false,
          questionAfkTimeoutSeconds: 0,
        },
      }),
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
    messageId: 'local-send',
  });
  assert.equal(immediateResult.message.id, 'local-send');
  const userEvent = immediateEvents.find((event) => event.type === 'message' && event.message.role === 'user');
  assert.equal(userEvent.message.id, immediateResult.message.id);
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

  // A user message supersedes a pending structured question and continues from the new prompt.
  const pendingQuestionEvents = [];
  const pendingQuestionRequests = [];
  const pendingQuestionRunner = buildRunner({
    getContributions: () => ({ tools: [] }),
    stream: (request) => {
      pendingQuestionRequests.push(request);
      if (pendingQuestionRequests.length === 1) {
        return Promise.resolve({
          assistantContent: '',
          toolCalls: [{
            callId: 'pending-question-call',
            name: 'ask_question',
            argumentsText: JSON.stringify({
              questions: [{ type: 'free_text', question: 'Which scope should be used?' }],
              invocation_goal: 'Ask for the scope before continuing.',
              requires_human_approval: false,
            }),
          }],
        });
      }
      return Promise.resolve({ assistantContent: 'Handled the new prompt.', toolCalls: [] });
    },
  }, pendingQuestionEvents, { memoryHints: false });
  const pendingQuestionConversation = createConversation({ model: model.id, projectPath: process.cwd() });
  await pendingQuestionRunner.send({
    conversationId: pendingQuestionConversation.id,
    model: model.id,
    text: 'Ask before proceeding.',
  });
  await waitFor(() => pendingQuestionEvents.some((event) => event.type === 'question-request'));
  assert.equal(pendingQuestionRunner.runs.get(pendingQuestionConversation.id).phase, 'question');
  const supersededQuestion = pendingQuestionEvents.find((event) => event.type === 'question-request');
  const questionSupersedeResult = await pendingQuestionRunner.send({
    conversationId: pendingQuestionConversation.id,
    model: model.id,
    text: 'Use the new scope instead.',
    userInitiated: true,
  });
  assert.equal(questionSupersedeResult.queued, true);
  assert.equal(questionSupersedeResult.message.status, 'steered');
  assert.equal(pendingQuestionRunner.getPendingQuestion(pendingQuestionConversation.id), null);
  assert.ok(pendingQuestionEvents.some((event) => (
    event.type === 'question-cancelled' && event.questionId === supersededQuestion.questionId
  )));
  await waitFor(() => !pendingQuestionRunner.runs.has(pendingQuestionConversation.id));
  assert.equal(pendingQuestionRequests.length, 2);
  assert.match(JSON.stringify(pendingQuestionRequests[1]), /Use the new scope instead\./);
  assert.equal(
    database.getMessages(pendingQuestionConversation.id)
      .filter((message) => message.role === 'assistant')
      .every((message) => message.status === 'completed'),
    true,
  );

  // A user message also cancels a pending tool approval instead of waiting for a decision.
  const pendingApprovalEvents = [];
  const pendingApprovalRequests = [];
  const blockedWritePath = join(resolvedProfile, 'superseded-write.txt');
  const pendingApprovalRunner = buildRunner({
    getContributions: () => ({ tools: [] }),
    stream: (request) => {
      pendingApprovalRequests.push(request);
      if (pendingApprovalRequests.length === 1) {
        return Promise.resolve({
          assistantContent: '',
          toolCalls: [{
            callId: 'pending-approval-call',
            name: 'write_file',
            argumentsText: JSON.stringify({
              filePath: blockedWritePath,
              content: 'must not be written',
              invocation_goal: 'Write the approval fixture.',
              requires_human_approval: true,
            }),
          }],
        });
      }
      return Promise.resolve({ assistantContent: 'Answered instead.', toolCalls: [] });
    },
  }, pendingApprovalEvents, { memoryHints: false });
  const pendingApprovalConversation = createConversation({ model: model.id, projectPath: process.cwd() });
  await pendingApprovalRunner.send({
    conversationId: pendingApprovalConversation.id,
    model: model.id,
    text: 'Write the guarded file.',
    permissionMode: 'approve_for_me',
  });
  await waitFor(() => pendingApprovalRunner.getPendingApprovals(pendingApprovalConversation.id).length === 1);
  assert.equal(pendingApprovalRunner.runs.get(pendingApprovalConversation.id).phase, 'approval');
  const supersededApproval = pendingApprovalRunner.getPendingApprovals(pendingApprovalConversation.id)[0];
  const approvalSupersedeResult = await pendingApprovalRunner.send({
    conversationId: pendingApprovalConversation.id,
    model: model.id,
    text: 'Never mind the write; do this instead.',
    userInitiated: true,
  });
  assert.equal(approvalSupersedeResult.queued, true);
  assert.equal(approvalSupersedeResult.message.status, 'steered');
  assert.equal(pendingApprovalRunner.getPendingApprovals(pendingApprovalConversation.id).length, 0);
  assert.ok(pendingApprovalEvents.some((event) => (
    event.type === 'permission-cancelled'
    && event.approvalId === supersededApproval.approvalId
  )));
  await waitFor(() => !pendingApprovalRunner.runs.has(pendingApprovalConversation.id));
  assert.equal(existsSync(blockedWritePath), false);
  assert.equal(pendingApprovalRequests.length, 2);
  assert.match(JSON.stringify(pendingApprovalRequests[1]), /Never mind the write; do this instead\./);

  // A Fusion sidekick that exhausts its time budget reports once, as time_budget_exhausted,
  // instead of claiming success, and the idle thread resumes with a fresh budget.
  const fusionId = '@test-fusion';
  model.reasoning = ['low', 'high'];
  const fusionLead = createConversation({ model: fusionId, projectPath: process.cwd() });
  const fusionRouterService = {
    resolveFusion: (routerId) => routerId === fusionId
      ? {
          lead: { modelId: model.id, reasoningEffort: 'high' },
          sidekick: { modelId: model.id, reasoningEffort: null },
        }
      : null,
  };
  const fusionEvents = [];
  const fusionRequests = [];
  const completingThreadIds = new Set();
  const fusionRunner = buildRunner({
    getContributions: () => ({ tools: [] }),
    stream: (request) => {
      fusionRequests.push(request);
      const requestConversationId = request.invocationContext.conversationId;
      if (requestConversationId === fusionLead.id || completingThreadIds.has(requestConversationId)) {
        return Promise.resolve({ assistantContent: 'Work finished.', toolCalls: [] });
      }
      // Only an abort ends a sidekick turn, so the time budget is what stops it.
      return new Promise((_, reject) => {
        request.signal.addEventListener('abort', () => {
          reject(request.signal.reason instanceof Error
            ? request.signal.reason
            : new Error(String(request.signal.reason)));
        }, { once: true });
      });
    },
  }, fusionEvents, { memoryHints: false, routerService: fusionRouterService });
  const sidekickContext = () => ({
    chatRunner: fusionRunner,
    conversationId: fusionLead.id,
    models: [model],
    permissionMode: 'approve_for_me',
    fusion: {
      role: 'lead',
      lead: { modelId: model.id },
      sidekick: { modelId: model.id, reasoningEffort: null },
    },
  });
  const dispatchSidekick = CLIENT_TOOLS.find((tool) => tool.name === 'dispatch_sidekick');
  const sendPromptTool = CLIENT_TOOLS.find((tool) => tool.name === 'chat_send_prompt');
  assert.ok(dispatchSidekick, 'dispatch_sidekick must be registered');
  assert.ok(sendPromptTool, 'chat_send_prompt must be registered');
  const reportMessages = () => database.getMessages(fusionLead.id)
    .filter((message) => message.content.includes('<subagent_report'));

  await assert.rejects(
    dispatchSidekick.execute({ brief: 'Check.', reasoning_effort: 'max' }, sidekickContext()),
    /Unsupported reasoning_effort/,
  );
  const dispatched = await dispatchSidekick.execute({
    brief: 'Produce the authorized milestone and report the evidence.',
    reasoning_effort: 'high',
    time_budget_seconds: 1,
  }, sidekickContext());
  assert.match(dispatched, /^Sidekick dispatched\./);
  assert.match(dispatched, /Time budget: 1s/);
  const sidekickId = /^Thread ID: (.+)$/m.exec(dispatched)?.[1];
  assert.ok(sidekickId, 'dispatch_sidekick must return the sidekick thread ID');
  const sidekickConversation = database.getConversation(sidekickId);
  assert.equal(sidekickConversation.isSubagent, true);
  assert.equal(sidekickConversation.parentConversationId, fusionLead.id);
  assert.equal(sidekickConversation.model, model.id);

  await waitFor(() => !fusionRunner.runs.has(sidekickId));
  await waitFor(() => !fusionRunner.runs.has(fusionLead.id));
  const sidekickMessages = () => database.getMessages(sidekickId);
  assert.equal(
    sidekickMessages().filter((message) => message.role === 'assistant').at(-1).status,
    'aborted',
  );
  assert.equal(
    sidekickMessages().find((message) => message.role === 'assistant').stoppedByUser,
    false,
  );
  assert.equal(sidekickMessages().find((message) => message.role === 'user').status, 'sent');
  assert.equal(
    fusionEvents.filter((event) => (
      event.type === 'run-state' && event.conversationId === sidekickId && event.running === false
    )).every((event) => Boolean(event.stoppedByUser) === false),
    true,
  );

  const leadRequest = fusionRequests.find((request) => request.invocationContext.conversationId === fusionLead.id);
  const dispatchSchema = leadRequest.tools.find((tool) => tool.name === 'dispatch_sidekick').inputSchema;
  assert.deepEqual(dispatchSchema.properties.reasoning_effort.enum, model.reasoning);
  assert.equal(dispatchSchema.required.includes('reasoning_effort'), false);
  const expiredReports = reportMessages();
  assert.equal(expiredReports.length, 1);
  assert.equal(expiredReports[0].fromAgent, true);
  assert.match(expiredReports[0].content, new RegExp(`thread_id="${sidekickId}"`));
  assert.match(expiredReports[0].content, /status="time_budget_exhausted"/);
  assert.match(expiredReports[0].content, /Sidekick interrupted after 1s\./);
  assert.equal(
    reportMessages().some((message) => /status="completed"/.test(message.content)),
    false,
  );

  completingThreadIds.add(sidekickId);
  const resumedPrompt = await sendPromptTool.execute({
    threadId: sidekickId,
    prompt: 'Continue the milestone from the partial work.',
    time_budget_seconds: 86_400,
  }, sidekickContext());
  assert.match(resumedPrompt, /^Prompt sent\./);
  assert.match(resumedPrompt, /Time budget: 86400s/);
  assert.match(resumedPrompt, /Status: running/);
  await waitFor(() => !fusionRunner.runs.has(sidekickId));
  await waitFor(() => !fusionRunner.runs.has(fusionLead.id));
  assert.equal(
    sidekickMessages().filter((message) => message.role === 'assistant').at(-1).status,
    'completed',
  );
  const sidekickRequests = fusionRequests.filter((request) => request.invocationContext.conversationId === sidekickId);
  assert.deepEqual(sidekickRequests.map((request) => request.reasoningEffort), ['high', 'high']);
  assert.ok(fusionRequests.some((request) => (
    request.invocationContext.conversationId === sidekickId
    && JSON.stringify(request.messages).includes('Continue the milestone from the partial work.')
  )));
  assert.equal(reportMessages().length, 2);
  assert.equal(
    reportMessages().filter((message) => /status="time_budget_exhausted"/.test(message.content)).length,
    1,
  );
  assert.equal(
    reportMessages().filter((message) => /status="completed"/.test(message.content)).length,
    1,
  );

  // A manual stop is not a budget expiry: the child stays stopped by the user with no report.
  const cancelledDispatch = await dispatchSidekick.execute({
    brief: 'Second milestone that the user cancels before its budget expires.',
    time_budget_seconds: 86_400,
  }, sidekickContext());
  const cancelledSidekickId = /^Thread ID: (.+)$/m.exec(cancelledDispatch)?.[1];
  assert.ok(cancelledSidekickId, 'dispatch_sidekick must return the sidekick thread ID');
  await waitFor(() => fusionRunner.runs.has(cancelledSidekickId));
  fusionRunner.stop(cancelledSidekickId, { stoppedByUser: true });
  await waitFor(() => !fusionRunner.runs.has(cancelledSidekickId));
  assert.equal(fusionRunner.runs.has(fusionLead.id), false);
  const cancelledAssistant = database.getMessages(cancelledSidekickId)
    .filter((message) => message.role === 'assistant').at(-1);
  assert.equal(cancelledAssistant.status, 'aborted');
  assert.equal(cancelledAssistant.stoppedByUser, true);
  assert.equal(reportMessages().length, 2);
  assert.equal(
    reportMessages().some((message) => message.content.includes(cancelledSidekickId)),
    false,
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
