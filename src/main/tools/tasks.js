import { QUESTIONS_SCHEMA, formatQuestionAnswers, normalizeQuestions } from '../../shared/questions.js';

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
          description: 'Set true only after a previous completion attempt prompted exploration. Investigate the strongest in-scope opportunity and cite the observation that justified changing or keeping the result in summary. Leave unconfirmed to explore another direction.',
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
    execute: async ({ status, summary, confirmed }, { chatRunner, conversationId, goal, ultraMode, signal }) => {
      if (!['completed', 'blocked'].includes(status)) {
        throw new Error('status must be completed or blocked.');
      }
      const normalizedSummary = String(summary ?? '').trim();
      if (!normalizedSummary) throw new Error('summary is required.');

      if (status === 'completed' && ultraMode && goal) {
        const reflectionPrompt = await chatRunner.prepareGoalReflection(goal, normalizedSummary, confirmed, signal);
        if (reflectionPrompt) return { output: 'The Goal is still active.', reflectionPrompt };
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
