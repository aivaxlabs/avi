import { createHash } from 'node:crypto';
import { QUESTIONS_SCHEMA, formatQuestionAnswers, normalizeQuestions } from '../../shared/questions.js';

const MAX_FINAL_REFLECTIONS = 5;
const FINAL_REFLECTION_PROMPTS = [
  'Ignore the effort already spent. What would make someone choose a different result over this one? Try the strongest credible challenger if it could change your choice, then keep the better result.',
  'What would disappoint someone using the result, even though every check passed? Try it in that situation. Improve the result itself if it falls short, not the explanation around it.',
  'Which choice most shaped the result? If you accepted a default without testing a promising alternative, compare them now. What did you observe that justifies keeping or changing it?',
  'What could an overlooked tool, source or technique do for the result the user actually wants? Pursue a concrete gain within scope, not an extra deliverable. If none remains, finish.',
  'If the user saw only the result and none of the work behind it, what would still feel ordinary or incomplete? Address the biggest real gap and check the result again, or finish if the evidence supports it.',
];

function finalReflectionPrompt(goalId, count) {
  // 2026-12-15: The random Goal ID seeds a stable shuffle, so only the count needs storage.
  const shuffled = FINAL_REFLECTION_PROMPTS.map((prompt, index) => ({
    prompt,
    rank: createHash('sha256').update(`${goalId}:${index}`).digest(),
  })).sort((left, right) => left.rank.compare(right.rank));
  return shuffled[count - 1].prompt;
}

export { normalizeQuestions };

const goalBudgetProperties = {
  token_limit: {
    type: 'integer',
    minimum: 1,
    description: 'User-specified cumulative input and output token limit for this Goal.',
  },
  time_limit_seconds: {
    type: 'integer',
    minimum: 1,
    description: 'User-specified cumulative active execution time limit in whole seconds.',
  },
};

function goalBudgetFromInput({ token_limit: tokenLimit, time_limit_seconds: seconds }) {
  for (const value of [tokenLimit, seconds]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
      throw new Error('Goal limits must be positive whole numbers.');
    }
  }
  return { tokenLimit, timeLimitMs: seconds === undefined ? undefined : seconds * 1000 };
}

export const taskTools = [
  {
    name: 'update_tasks',
    description: 'Replace the current thread task list with the complete provided snapshot. Use optionally for substantial multi-step work, not trivial tasks. Send an empty list to clear it.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              description: { type: 'string', maxLength: 2000 },
              done: { type: 'boolean' },
              status: {
                type: 'string',
                enum: ['pending', 'completed', 'inconclusive'],
                description: 'Use inconclusive only when a concrete blocker prevents completion.',
              },
              result: { type: 'string', maxLength: 4000, description: 'Empty string when there is no result yet.' },
            },
            required: ['title', 'description', 'done', 'result'],
            additionalProperties: false,
          },
        },
      },
      required: ['tasks'],
      additionalProperties: false,
    },
    execute: async ({ tasks }, { chatRunner, conversationId, workMode }) => {
      if (workMode === 'plan') throw new Error('update_tasks is unavailable in Plan mode.');
      const persisted = chatRunner.replaceTasks(conversationId, tasks);
      return persisted.length === 0
        ? 'Task list cleared.'
        : `Task list updated: ${persisted.length} task(s).`;
    },
  },
  {
    name: 'start_goal',
    description: 'Start a Goal only when explicitly requested by the user or system/developer instructions; do not infer Goals from ordinary tasks. Fails if an unfinished Goal exists; use update_goal_status only for status. Omit budget limits unless explicitly specified by the user.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        ...goalBudgetProperties,
        specification: {
          type: 'string',
          minLength: 1,
          description: 'The complete objective, acceptance terms, constraints, and conditions for authentic completion.',
        },
      },
      required: ['specification'],
      additionalProperties: false,
    },
    execute: async (
      { specification, ...budget },
      {
        chatRunner,
        conversationId,
        model,
        reasoningEffort,
        permissionMode,
        ultraMode,
      },
    ) => {
      const normalizedSpecification = String(specification ?? '').trim();
      if (!normalizedSpecification) throw new Error('specification is required.');
      const result = await chatRunner.startGoal({
        conversationId,
        model,
        specification: normalizedSpecification,
        ...goalBudgetFromInput(budget),
        reasoningEffort,
        permissionMode,
        ultraMode,
      });
      return [
        'Goal started.',
        `ID: ${result.goal.id}`,
        `Status: ${result.goal.status}`,
        `Started: ${result.goal.startedAt}`,
        'Specification:',
        result.goal.specification,
      ].join('\n');
    },
  },
  {
    name: 'get_goal_status',
    description: 'Read the current Goal’s active time, reported input and output tokens, assistant message count (including the current message), limits and percentages used. Null limits mean unlimited. Usage is not task completion progress.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async (_, { chatRunner, conversationId }) => JSON.stringify(chatRunner.getGoalStatus(conversationId)),
  },
  {
    name: 'set_goal_budget',
    description: 'Set one or both cumulative limits on the current Goal only when explicitly specified by the user. Omitted limits stay unchanged. Never grant yourself extra time or tokens. Reaching either limit pauses the Goal.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: goalBudgetProperties,
      additionalProperties: false,
    },
    execute: async (input, { chatRunner, conversationId }) => {
      const goal = await chatRunner.changeGoal({
        conversationId,
        action: 'budget',
        ...goalBudgetFromInput(input),
      });
      return `Goal ${goal.status}. Token limit: ${goal.tokenLimit ?? 'unlimited'}. Active time limit: ${goal.timeLimitMs === null ? 'unlimited' : `${goal.timeLimitMs / 1000} seconds`}.`;
    },
  },
  {
    name: 'update_goal_status',
    description: 'Classify the active Goal as completed only after verifying every acceptance term, including follow-up criteria. Use blocked as a last resort only when no permitted approach can advance remaining work, after investigating alternatives and completing independent work. Otherwise keep executing the Goal.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['completed', 'blocked'],
        },
        confirmed: {
          type: 'boolean',
          description: 'Set true only after a previous completion attempt asked for self-critique. Verify that no material in-scope improvement remains and cite the observation supporting that judgment in summary.',
        },
        summary: {
          type: 'string',
          minLength: 1,
          description: 'For completed, concrete evidence that every acceptance term was met. For blocked, the exact blocker, approaches tried and their results, why remaining alternatives cannot work, and the minimum input, authority, capability, or external change needed to resume.',
        },
      },
      required: ['status', 'summary'],
      additionalProperties: false,
    },
    execute: async ({ status, summary, confirmed }, { chatRunner, conversationId, goal, ultraMode }) => {
      if (!['completed', 'blocked'].includes(status)) {
        throw new Error('status must be completed or blocked.');
      }
      const normalizedSummary = String(summary ?? '').trim();
      if (!normalizedSummary) throw new Error('summary is required.');

      if (status === 'completed' && ultraMode && goal) {
        const limit = confirmed === true ? 1 : MAX_FINAL_REFLECTIONS;
        const count = chatRunner.claimGoalFinalReflection(goal.id, limit);
        if (count !== null) {
          return {
            output: 'The Goal is still active.',
            reflectionPrompt: finalReflectionPrompt(goal.id, count),
          };
        }
      }

      const result = await chatRunner.changeGoal({
        conversationId,
        action: status,
        summary: normalizedSummary,
      });
      return [
        `Goal ${result.status}.`,
        `ID: ${result.goal_id}`,
        'Summary:',
        result.summary,
        `Tokens transacted: ${result.tokens_transacted}`,
        `Active time: ${result.active_time_ms} ms`,
        `Started: ${result.started_at}`,
      ].join('\n');
    },
  },
  {
    name: 'ask_question',
    description: 'Ask the user focused questions and wait for actual answers before continuing. Never infer or invent answers. single_choice shows radio buttons (one answer), multiple_choice shows checkboxes (any number of answers), and free_text shows a text box. Each option is a short label, optionally with a Markdown description that explains its consequence. The user can always type an "Other" answer for choice questions.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        questions: QUESTIONS_SCHEMA,
      },
      required: ['questions'],
      additionalProperties: false,
    },
    execute: async ({ questions }, { chatRunner, conversationId, signal, workMode }) => {
      const result = await chatRunner.askQuestion({
        conversationId,
        questions: normalizeQuestions(questions),
        signal,
        workMode: workMode ?? null,
      });
      if (result.cancelled) {
        if (result.afk) {
          return 'The user is away from keyboard (AFK) and did not answer before the inactivity timeout. No answers were collected. Decide whether to continue without the answers or stop.';
        }
        return 'Question cancelled; no answers were collected.';
      }
      return formatQuestionAnswers(result.answers);
    },
  },
];
