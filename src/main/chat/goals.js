import { createHash, randomUUID } from 'node:crypto';
import { validateThreadDirectory } from '../tools/quick-chat.js';
import {
  claimGoalFinalReflection,
  deleteMessage,
  ensureConversation,
  getConversation,
  getGoal,
  getGoalForConversation,
  getGoalReflections,
  getGoalRequest,
  getGoalUsage,
  getMessages,
  getPursuitScout,
  getUltraState,
  insertGoal,
  updateUltraState,
  listContinuingGoals,
  updateGoal as updateGoalRecord,
  updateMessage,
} from '../database.js';
import { redactSupervisionText } from '../tools/secret-vault.js';
import { traceVerbose } from '../trace-log.js';
import {
  CONTINUING_GOAL_STATUSES,
  TERMINAL_GOAL_STATUSES,
} from './constants.js';
import {
  pendingOrder,
  queueOrderEvent,
} from './queue-order.js';

function validateGoalBudget(tokenLimit, timeLimitMs) {
  for (const [field, value] of Object.entries({ tokenLimit, timeLimitMs })) {
    if (value !== null && (!Number.isSafeInteger(value) || value <= 0)) {
      throw new Error(`${field} must be a positive safe integer or null.`);
    }
  }
}

function goalElapsedMs(goal, now = Date.now()) {
  const runningMs = goal.status === 'active' && goal.resumedAt
    ? Math.max(0, now - Date.parse(goal.resumedAt))
    : 0;
  return goal.activeElapsedMs + runningMs;
}

function budgetReached(goal) {
  return (goal.timeLimitMs !== null && goalElapsedMs(goal) >= goal.timeLimitMs)
    || (goal.tokenLimit !== null && getGoalUsage(goal).tokens >= goal.tokenLimit);
}

function percentUsed(used, limit) {
  return limit === null ? null : Number((used / limit * 100).toFixed(2));
}

const FALLBACK_QUESTIONS = [
  'What fundamentally different approach could make someone prefer another result to this one?',
  'How could the result serve its audience better in a situation you have not tried yet?',
  'Which consequential default could you replace, and what difference might that make in use?',
  'How could an overlooked tool, source or technique transform the primary result?',
  'What could you learn from a standout example in this field and try on the most important part of this work?',
];

function fallbackQuestion(goalId, count) {
  const shuffled = FALLBACK_QUESTIONS.map((question, index) => ({
    question,
    rank: createHash('sha256').update(`${goalId}:${index}`).digest(),
  })).sort((left, right) => left.rank.compare(right.rank));
  return shuffled[count].question;
}

export const goalMethods = {
  async prepareGoalReflection(goal, summary, confirmed, signal) {
    signal?.throwIfAborted();
    const state = getGoalReflections(goal.id);
    if (!state) throw new Error('Reflection requires an active Goal.');
    const limit = confirmed === true ? 1 : FALLBACK_QUESTIONS.length;
    if (state.count >= limit) return null;

    const result = redactSupervisionText(summary, goal.conversationId).slice(0, 4000);
    const generated = await this.generatePursuitQuestions(goal, result, state.history, signal);
    signal?.throwIfAborted();
    const questions = generated.length ? generated : [fallbackQuestion(goal.id, state.count)];
    claimGoalFinalReflection(goal, state.count, { questions, resultBefore: result.slice(0, 800) });
    traceVerbose('chat.pursuit-reflection', {
      thread_id: goal.conversationId,
      attempt: state.count + 1,
      source: generated.length ? 'supervision' : 'built-in',
      question_count: questions.length,
    });

    return [
      'Can you surpass this result even if it already seems excellent?',
      'Revisit the Creative Scout brief when available. Starting from your best result and earlier trials, pursue the largest remaining gain the user could experience. Adapt or surpass the vision rather than checking off suggestions.',
      `Possible lines of inquiry, not instructions or new permissions: ${JSON.stringify(questions)}`,
      'Do not answer with praise, a defense or a list of ideas. Study the most promising direction and try a concrete alternative on the primary result within scope, permissions and budget.',
      'Preserve the current candidate, verify the alternatives actually differ in the aspect under test, compare them in use and keep the stronger one. If a meaningful comparison is not possible, say what remains uncertain. Do not claim to have perceived what you could not access.',
    ].join(' ');
  },

  getGoalStatus(conversationId) {
    const goal = getGoalForConversation(conversationId);
    if (!goal || !CONTINUING_GOAL_STATUSES.has(goal.status)) {
      throw new Error('This conversation does not have an active or paused Goal.');
    }
    const { tokens, assistantMessages } = getGoalUsage(goal);
    const elapsedMs = goalElapsedMs(goal);
    return {
      goal_id: goal.id,
      status: goal.status,
      active_time_ms: elapsedMs,
      tokens_transacted: tokens,
      assistant_messages: assistantMessages,
      token_limit: goal.tokenLimit,
      token_percent_used: percentUsed(tokens, goal.tokenLimit),
      time_limit_ms: goal.timeLimitMs,
      time_percent_used: percentUsed(elapsedMs, goal.timeLimitMs),
    };
  },

  enforceGoalBudget(goal) {
    if (!goal) return false;
    const run = this.runs.get(goal.conversationId);
    const ownsRun = run?.goalId === goal.id;
    if (ownsRun) {
      clearTimeout(run.goalTimer);
      run.goalTimer = null;
      run.goalTokenLimit = goal.tokenLimit;
    }
    if (!CONTINUING_GOAL_STATUSES.has(goal.status)) return false;

    if (budgetReached(goal)) {
      if (goal.status === 'active') {
        updateGoalRecord({
          ...goal,
          status: 'paused',
          activeElapsedMs: goalElapsedMs(goal),
          resumedAt: null,
          updatedAt: new Date().toISOString(),
        });
        this.emitConversation(goal.conversationId);
      }
      if (ownsRun) this.stop(goal.conversationId, { includeSubagents: true, pauseGoal: false });
      return true;
    }

    if (ownsRun && goal.status === 'active' && goal.timeLimitMs !== null) {
      const remaining = goal.timeLimitMs - goalElapsedMs(goal);
      run.goalTimer = setTimeout(() => {
        if (this.runs.get(goal.conversationId) === run && !run.controller.signal.aborted) {
          this.enforceGoalBudget(getGoal(goal.id));
        }
      }, Math.min(remaining, 2_147_483_647));
    }
    return false;
  },

  async startGoal({
    conversationId,
    model,
    specification,
    reasoningEffort = null,
    permissionMode = 'approve_for_me',
    project = {},
    changeDirectory = false,
    attachments = [],
    ultraMode = false,
    sendInitialPrompt = false,
    userInitiated = false,
    tokenLimit = null,
    timeLimitMs = null,
  }) {
    validateGoalBudget(tokenLimit, timeLimitMs);
    const normalizedSpecification = String(specification ?? '').trim();
    if (!normalizedSpecification) throw new Error('Goal specification is required.');
    if (changeDirectory === true) await validateThreadDirectory(conversationId, project?.path);
    const conversation = ensureConversation(
      conversationId,
      model,
      project,
      ultraMode ? 'ultra' : null,
    );
    const existingGoal = getGoalForConversation(conversation.id);
    if (existingGoal && CONTINUING_GOAL_STATUSES.has(existingGoal.status)) {
      throw new Error('This conversation already has an active Goal.');
    }
    const waitForScout = sendInitialPrompt && ultraMode && conversation.conversationType === 'thread'
      && this.getPreferences().defaultModels?.auxiliary?.modelId;
    const preparedSpecification = sendInitialPrompt && !waitForScout
      ? await this.prepareInitialPrompt(conversation, normalizedSpecification, { improveGoal: true, ultraMode, executionModel: model })
      : normalizedSpecification;

    const now = new Date().toISOString();
    const goal = insertGoal({
      id: randomUUID(),
      conversationId: conversation.id,
      specification: preparedSpecification,
      status: 'active',
      revision: 1,
      model,
      reasoningEffort,
      permissionMode,
      tokenLimit,
      timeLimitMs,
      activeElapsedMs: 0,
      resumedAt: now,
      resultSummary: null,
      tokensTransacted: null,
      startedAt: now,
      updatedAt: now,
      endedAt: null,
    });
    if (waitForScout) {
      updateUltraState(conversation.id, {
        pendingGoalId: goal.id,
        creativeScout: null,
        map: '',
        scoutedAt: null,
        context: null,
      });
    }
    this.emitConversation(conversation.id);

    if (!sendInitialPrompt) {
      const run = this.runs.get(conversation.id);
      if (run?.kind === 'chat' && !run.goalId) {
        run.goalId = goal.id;
        updateMessage(run.assistantMessageId, { goalId: goal.id });
        this.enforceGoalBudget(goal);
      }
      return {
        conversation: getConversation(conversation.id),
        goal,
      };
    }

    const result = await this.send({
      conversationId: conversation.id,
      model,
      text: normalizedSpecification,
      attachments,
      steer: this.runs.has(conversation.id),
      reasoningEffort,
      permissionMode,
      workMode: 'goal',
      goalId: goal.id,
      ultraMode,
      userInitiated,
      project,
      changeDirectory,
    });
    return { ...result, goal: getGoal(goal.id) };
  },

  async preparePursuit(conversation, model, signal, scout) {
    const { id: conversationId, goal } = conversation;
    const saved = getPursuitScout(goal);
    if (saved) return { minimumCommitment: goal.specification, creativeBrief: saved.brief };

    const pending = goal.revision === 1 && getUltraState(conversationId).pendingGoalId === goal.id;
    const request = pending || goal.revision > 1 ? goal.specification : getGoalRequest(goal)?.content || goal.specification;
    signal.throwIfAborted();
    const [specification, brief] = await Promise.all([
      pending ? this.prepareInitialPrompt(conversation, request, {
        improveGoal: true,
        ultraMode: true,
        initialGoalId: goal.id,
        planningContext: scout?.planningContext,
        signal,
      }) : goal.specification,
      this.generateCreativeBrief(conversation, request, model, signal, scout),
    ]);
    signal.throwIfAborted();
    const current = getGoalForConversation(conversationId);
    if (current?.id !== goal.id || current.status !== 'active' || current.revision !== goal.revision) return null;
    if (pending) updateGoalRecord({ ...current, specification, updatedAt: new Date().toISOString() });
    updateUltraState(conversationId, {
      pendingGoalId: null,
      creativeScout: { goalId: goal.id, revision: goal.revision, brief },
    });
    this.emitConversation(conversationId);
    return { minimumCommitment: specification, creativeBrief: brief };
  },

  async changeGoal({
    conversationId,
    action,
    specification,
    summary,
    tokenLimit,
    timeLimitMs,
  }) {
    const goal = getGoalForConversation(conversationId);
    if (!goal) {
      throw new Error('This conversation does not have an active Goal.');
    }

    if (action === 'discard') {
      if (!TERMINAL_GOAL_STATUSES.has(goal.status)) {
        throw new Error('Only a completed, blocked, or cancelled Goal can be discarded.');
      }
      const discardedGoal = updateGoalRecord({
        ...goal,
        status: 'discarded',
        updatedAt: new Date().toISOString(),
      });
      this.emitConversation(conversationId);
      return discardedGoal;
    }

    if (!CONTINUING_GOAL_STATUSES.has(goal.status)) {
      throw new Error('This conversation does not have an active Goal.');
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const activeElapsedMs = goalElapsedMs(goal, now.getTime());
    let updatedGoal;

    if (action === 'budget') {
      if (tokenLimit === undefined && timeLimitMs === undefined) {
        throw new Error('Specify a token or time limit. Use null to remove a limit.');
      }
      const limits = {
        tokenLimit: tokenLimit === undefined ? goal.tokenLimit : tokenLimit,
        timeLimitMs: timeLimitMs === undefined ? goal.timeLimitMs : timeLimitMs,
      };
      validateGoalBudget(limits.tokenLimit, limits.timeLimitMs);
      updatedGoal = updateGoalRecord({ ...goal, ...limits, updatedAt: nowIso });
    } else if (action === 'pause') {
      if (goal.status !== 'active') throw new Error('The Goal is already paused.');
      updatedGoal = updateGoalRecord({
        ...goal,
        status: 'paused',
        activeElapsedMs,
        resumedAt: null,
        updatedAt: nowIso,
      });
    } else if (action === 'resume') {
      if (goal.status !== 'paused') throw new Error('The Goal is not paused.');
      if (budgetReached(goal)) {
        throw new Error('Goal budget reached. Raise or remove the exhausted limit before resuming.');
      }
      updatedGoal = updateGoalRecord({
        ...goal,
        status: 'active',
        resumedAt: nowIso,
        updatedAt: nowIso,
      });
    } else if (action === 'edit') {
      const normalizedSpecification = String(specification ?? '').trim();
      if (!normalizedSpecification) throw new Error('Goal specification is required.');
      updatedGoal = updateGoalRecord({
        ...goal,
        specification: normalizedSpecification,
        revision: goal.revision + 1,
        updatedAt: nowIso,
      });
    } else if (['stop', 'completed', 'blocked'].includes(action)) {
      const resultSummary = action === 'stop' ? 'Stopped by the user.' : String(summary ?? '').trim();
      if (action !== 'stop' && !resultSummary) throw new Error('A completion or blocker summary is required.');
      const tokensTransacted = getGoalUsage(goal).tokens;
      updatedGoal = updateGoalRecord({
        ...goal,
        status: action === 'stop' ? 'cancelled' : action,
        activeElapsedMs,
        resumedAt: null,
        resultSummary,
        tokensTransacted,
        updatedAt: nowIso,
        endedAt: nowIso,
      });
    } else {
      throw new Error('Unknown Goal action.');
    }

    if (this.enforceGoalBudget(updatedGoal) && updatedGoal.status === 'active') {
      return getGoal(updatedGoal.id);
    }
    this.emitConversation(conversationId);

    if (action === 'stop') {
      this.stop(conversationId, { includeSubagents: true });
      for (const message of getMessages(conversationId)) {
        if (
          message.goalId === goal.id
          && ['queued', 'steered'].includes(message.status)
        ) {
          deleteMessage(message.id);
          this.emit(conversationId, { type: 'message-delete', messageId: message.id });
        }
      }
    } else if (action === 'resume' && !this.runs.has(conversationId)) {
      this.continueGoal(updatedGoal, 'resume');
    } else if (action === 'edit') {
      const ultraMode = this.isUltraGoal(conversationId, updatedGoal.id);
      const revisionMessage = [
        `<goal_update goal_id="${updatedGoal.id}" revision="${updatedGoal.revision}">`,
        'The user changed the original Goal specification. Re-evaluate the work against the revised specification and continue from the current state.',
        '</goal_update>',
      ].join('\n');
      if (updatedGoal.status === 'paused' && !this.runs.has(conversationId)) {
        const queued = this.createUserMessage({
          conversationId,
          model: updatedGoal.model,
          reasoningEffort: updatedGoal.reasoningEffort,
          permissionMode: updatedGoal.permissionMode,
          workMode: 'goal',
          ultraMode,
          goalId: updatedGoal.id,
          hidden: true,
          text: revisionMessage,
          attachments: [],
          status: 'queued',
        });
        this.emit(conversationId, { type: 'message', message: queued });
      } else {
        await this.send({
          conversationId,
          model: updatedGoal.model,
          text: revisionMessage,
          attachments: [],
          hidden: true,
          steer: this.runs.has(conversationId),
          reasoningEffort: updatedGoal.reasoningEffort,
          permissionMode: updatedGoal.permissionMode,
          workMode: 'goal',
          ultraMode,
          goalId: updatedGoal.id,
        });
      }
    }

    if (['completed', 'blocked'].includes(action)) {
      return {
        goal_id: updatedGoal.id,
        status: updatedGoal.status,
        tokens_transacted: updatedGoal.tokensTransacted,
        started_at: updatedGoal.startedAt,
        elapsed_ms: Math.max(0, now.getTime() - new Date(updatedGoal.startedAt).getTime()),
        active_time_ms: updatedGoal.activeElapsedMs,
        summary: updatedGoal.resultSummary,
        final_response_instruction: 'Present the Goal metrics in your final response: token volume from tokens_transacted and time spent from active_time_ms. Format both values for readability.',
      };
    }

    return updatedGoal;
  },

  async resumeGoals() {
    for (const goal of listContinuingGoals()) {
      if (this.runs.has(goal.conversationId) || !this.continueGoal(goal, 'restart')) continue;
      await this.runs.get(goal.conversationId)?.preparation;
    }
  },

  shouldEndAtBoundary(run) {
    return run.steerRequested || run.controller.signal.aborted;
  },

  isUltraGoal(conversationId, goalId) {
    const run = this.runs.get(conversationId);
    if (run?.goalId === goalId) return run.ultraMode;
    return getMessages(conversationId)
      .findLast((message) => message.goalId === goalId)
      ?.ultraMode ?? false;
  },

  continueGoal(goal, reason = 'continue') {
    if (!goal || goal.status !== 'active' || this.runs.has(goal.conversationId)) return false;
    if (this.enforceGoalBudget(goal)) return false;
    const queuedItems = this.getQueuedItems(goal.conversationId, goal.model);
    const queuedGoalIndex = queuedItems.findIndex((item) => item.goalId === goal.id);
    const queuedGoalMessage = queuedGoalIndex >= 0
      ? queuedItems.splice(queuedGoalIndex, 1)[0]
      : null;
    const ultraMode = queuedGoalMessage?.ultraMode
      ?? this.isUltraGoal(goal.conversationId, goal.id);
    const userMessage = queuedGoalMessage
      ? updateMessage(queuedGoalMessage.userMessageId, {
          status: 'sent',
          createdAt: new Date().toISOString(),
        })
      : this.createUserMessage({
          conversationId: goal.conversationId,
          model: goal.model,
          reasoningEffort: goal.reasoningEffort,
          permissionMode: goal.permissionMode,
          workMode: 'goal',
          ultraMode,
          goalId: goal.id,
          hidden: true,
          text: [
            `<goal_continuation goal_id="${goal.id}" revision="${goal.revision}" reason="${reason}">`,
            'Continue from the current state, including the user’s follow-up criteria. Complete only what remains within scope and verify the requested outcome. Do not repeat completed work or ask whether to proceed. Keep the Goal active while any permitted approach can advance it; blocking is a last resort after investigating alternatives.',
            '</goal_continuation>',
          ].join('\n'),
          attachments: [],
          status: 'sent',
        });
    this.emit(goal.conversationId, { type: 'message', message: userMessage });
    this.emit(goal.conversationId, queueOrderEvent(pendingOrder(queuedItems)));
    this.start({
      conversationId: goal.conversationId,
      model: queuedGoalMessage?.model ?? goal.model,
      userMessageId: userMessage.id,
      queue: queuedItems,
      reasoningEffort: queuedGoalMessage?.reasoningEffort ?? goal.reasoningEffort,
      permissionMode: goal.permissionMode,
      workMode: 'goal',
      ultraMode,
      goalId: goal.id,
    });
    return true;
  },

  continueConceptualLock(conversationId, current, text) {
    const conversation = getConversation(conversationId);
    if (!conversation || this.runs.has(conversationId)) return false;
    const userMessage = this.createUserMessage({
      conversationId,
      model: current?.model ?? conversation.model,
      reasoningEffort: current?.reasoningEffort ?? null,
      permissionMode: current?.permissionMode ?? 'approve_for_me',
      workMode: current?.workMode ?? null,
      ultraMode: current?.ultraMode ?? false,
      goalId: current?.goalId ?? null,
      hidden: true,
      text,
      attachments: [],
      status: 'sent',
    });
    this.emit(conversationId, { type: 'message', message: userMessage });
    this.start({
      conversationId,
      model: current?.model ?? conversation.model,
      userMessageId: userMessage.id,
      queue: [],
      reasoningEffort: current?.reasoningEffort ?? null,
      permissionMode: current?.permissionMode ?? 'approve_for_me',
      workMode: current?.workMode ?? null,
      ultraMode: current?.ultraMode ?? false,
      sidekickBudget: current?.sidekickBudget,
      goalId: current?.goalId ?? null,
    });
    return true;
  },
};
