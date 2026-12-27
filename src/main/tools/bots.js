import { isAbsolute } from 'node:path';
import { listAllConversations } from '../database.js';

const BOT_CONFIG_PROPERTIES = Object.freeze({
  name: { type: 'string', minLength: 1, description: 'Bot display name and thread title.' },
  description: { type: 'string', maxLength: 160, description: 'Optional profile summary, up to two lines. Use an empty string to clear it.' },
  iconSeed: { type: 'string', minLength: 1, description: 'Optional stable seed for the bot avatar.' },
  personality: { type: 'string', description: 'Optional personality ID, or an empty string to inherit the global personality.' },
  workingFolder: { type: 'string', description: 'Absolute working folder, or an empty string to use the bot\'s dedicated default folder.' },
  model: { type: 'string', minLength: 1, description: 'Configured model ID used for every activation.' },
  reasoningEffort: { type: 'string', description: 'Reasoning effort supported by the selected model, or an empty string for its default.' },
  contextSize: { type: 'integer', minimum: 0, description: 'Optional model context-window override, or 0 to use the model default.' },
  executionMode: { type: 'string', enum: ['inherit', 'direct', 'orchestrator'], description: 'Use inherit for the global execution mode.' },
  activationWindow: {
    type: 'object',
    description: 'Optional local-time schedule window. Empty days means every day.',
    properties: {
      days: {
        type: 'array',
        items: { type: 'integer', minimum: 0, maximum: 6 },
        description: 'Allowed weekdays, where 0 is Sunday and 6 is Saturday.',
      },
      startMinute: { type: 'integer', minimum: 0, maximum: 1439, description: 'Omit for no start bound.' },
      endMinute: { type: 'integer', minimum: 0, maximum: 1439, description: 'Omit for no end bound.' },
    },
    additionalProperties: false,
  },
  priorityAutoContinue: { type: 'boolean', description: 'When true (default), the bot consumes waiting priority-queue items right after each finished run. When false, priority items run only at scheduled activations.' },
  enabled: { type: 'boolean', description: 'Whether automatic scheduling may activate the bot.' },
});

const BOT_UPDATE_PROPERTIES = BOT_CONFIG_PROPERTIES;

const BOT_CREATE_FILE_PROPERTIES = Object.freeze({
  instructions: { type: 'string', description: 'Optional Markdown written to the new bot\'s BOT.md. Omit to keep the default template.' },
  memory: { type: 'string', description: 'Optional Markdown written to the new bot\'s MEMORY.md. Omit to keep the default or inherited project memory.' },
  routines: {
    type: 'array',
    description: 'Optional routines written to the new bot\'s routines.json. Omit for an empty routine list.',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Unique routine identifier using letters, digits, hyphens, and underscores.' },
        name: { type: 'string', minLength: 1, description: 'Short routine name.' },
        cron: { type: 'string', minLength: 1, description: 'Five-field cron expression in local time.' },
        prompt: { type: 'string', minLength: 1, description: 'Work prompt for each scheduled occurrence.' },
        enabled: { type: 'boolean', description: 'Whether the routine is enabled. Defaults to true.' },
      },
      required: ['id', 'name', 'cron', 'prompt'],
      additionalProperties: false,
    },
  },
});

function normalizeBotConfigInput(input) {
  if (Object.prototype.hasOwnProperty.call(input, 'permissionMode')) {
    throw new Error('Bot permission mode cannot be changed through agent tools. Use Bot settings.');
  }
  const normalized = { ...input };
  for (const key of ['personality', 'workingFolder', 'reasoningEffort']) {
    if (normalized[key] === '') normalized[key] = null;
  }
  if (normalized.contextSize === 0) normalized.contextSize = null;
  if (normalized.executionMode === 'inherit') normalized.executionMode = null;
  return normalized;
}

export const botTools = [
  {
    name: 'bots_list',
    description: 'List configured bots and their directly associated work threads, including runtime and schedule state.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    execute: async (_input, { botManager, chatRunner }) => {
      if (!botManager) throw new Error('Bot management is not available.');
      return {
        bots: botManager.describeBots().map((bot) => ({
          id: bot.id,
          name: bot.name,
          description: bot.description,
          conversationId: bot.conversationId,
          workingFolder: bot.resolvedWorkingFolder,
          dataFolder: bot.resolvedDataFolder,
          model: bot.model,
          reasoningEffort: bot.reasoningEffort,
          contextSize: bot.contextSize,
          personality: bot.personality,
          instructions: bot.instructions,
          priorityQueue: bot.priorityQueue,
          priorityAutoContinue: bot.priorityAutoContinue,
          enabled: bot.enabled,
          running: bot.running,
          scheduleState: bot.scheduleState,
          queued: bot.queued,
          executionMode: bot.executionMode,
          permissionMode: bot.permissionMode,
          effectiveExecutionMode: bot.effectiveExecutionMode,
          activationWindow: bot.activationWindow,
          activationWindowDescription: bot.activationWindowDescription,
          routines: bot.routines,
          routinesErrors: bot.routinesErrors,
          instructionsError: bot.instructionsError,
          thread: bot.conversation,
          workThreads: listAllConversations()
            .filter((thread) => thread.parentConversationId === bot.conversationId)
            .map((thread) => ({
              ...thread,
              running: Boolean(chatRunner?.runs?.has(thread.id)),
            })),
        })),
      };
    },
  },
  {
    name: 'bots_create',
    description: 'Create a persistent autonomous bot and its main thread. Use /create-bot guidance when requirements are incomplete.',
    canEditFile: true,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: { ...BOT_CONFIG_PROPERTIES, ...BOT_CREATE_FILE_PROPERTIES },
      required: ['name', 'model'],
      additionalProperties: false,
    },
    execute: async (rawInput, { botManager, models }) => {
      if (!botManager) throw new Error('Bot management is not available.');
      const { instructions, memory, routines, ...input } = normalizeBotConfigInput(rawInput);
      if (!models.some((model) => model.id === input.model)) {
        throw new Error(`Model "${input.model}" is not configured.`);
      }
      if (input.workingFolder && !isAbsolute(input.workingFolder)) {
        throw new Error('workingFolder must be absolute.');
      }
      const bot = await botManager.createBotFromConfig(input, { instructions, memory, routines });
      return { bot };
    },
  },
  {
    name: 'bots_update',
    description: 'Update selected configuration fields of an existing bot.',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Bot ID returned by bots_list or bots_create.' },
        changes: {
          type: 'object',
          properties: BOT_UPDATE_PROPERTIES,
          description: 'At least one field to change.',
          additionalProperties: false,
        },
      },
      required: ['id', 'changes'],
      additionalProperties: false,
    },
    execute: async ({ id, changes: rawChanges }, { botManager, models }) => {
      if (!botManager) throw new Error('Bot management is not available.');
      if (!rawChanges || Object.keys(rawChanges).length === 0) throw new Error('changes must contain at least one field.');
      const changes = normalizeBotConfigInput(rawChanges);
      if (changes.model && !models.some((model) => model.id === changes.model)) {
        throw new Error(`Model "${changes.model}" is not configured.`);
      }
      if (changes.workingFolder && !isAbsolute(changes.workingFolder)) {
        throw new Error('workingFolder must be absolute.');
      }
      const bot = await botManager.updateBotConfig(id, changes);
      return { bot };
    },
  },
  {
    name: 'bots_delete',
    description: 'Delete a bot and its main conversation. Bot data files and work threads remain available.',
    forceApproval: true,
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Bot ID returned by bots_list or bots_create.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    execute: async ({ id }, { botManager }) => {
      if (!botManager) throw new Error('Bot management is not available.');
      await botManager.deleteBotById(id);
      return { deleted: true, id };
    },
  },
  {
    name: 'bots_read_activity',
    description: 'Read a bot’s activity diary entries.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Bot ID.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    execute: async ({ id }, { botManager }) => {
      if (!botManager) throw new Error('Bot management is not available.');
      const data = (await botManager.listBotDataByBot(id))[id];
      return { id, ...data };
    },
  },
  {
    name: 'bots_activate',
    description: 'Activate a bot explicitly. The activation starts immediately when the bot is free, or right after its current run otherwise, and runs before any scheduled routine on the next tick. Explicit activation ignores every automatic scheduling rule: enabled state, individual and global activation hours, Snoozes, and FIFO capacity. A waiting priority item runs first; otherwise the bot reviews its full scope.',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Bot ID returned by bots_list or bots_create.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    execute: async ({ id }, { botManager }) => {
      if (!botManager) throw new Error('Bot management is not available.');
      const activated = await botManager.activateBot(id, { trigger: 'agent', force: true });
      return {
        id,
        activated: activated === true,
        status: activated === true ? 'started' : activated?.queued ? 'queued_next' : 'start_failed',
      };
    },
  },
];
