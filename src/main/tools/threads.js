import {
  mkdir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  basename,
  extname,
  isAbsolute,
  resolve,
} from 'node:path';
import { answerTextFromTextualBlocks } from '../../shared/textual-blocks.js';
import {
  createConversation,
  forkConversation,
  getComposerState,
  getConversation,
  getLatestMessage,
  getMessage,
  getMessages,
  getMessagesFromRecentUserTurns,
  getPreferences,
  listAllConversations,
  listTasks,
  listSubagents,
  updateConversation,
  updateUltraState,
} from '../database.js';
import { resolveSpecializedAgent } from '../context-injection.js';
import { resolveSubagentModel } from '../default-models.js';
import { traceVerbose } from '../trace-log.js';
import { formatCrossMessage, isThreadWaitingForInput } from './shared.js';

const SIDEKICK_TIME_BUDGET = {
  type: 'integer',
  minimum: 1,
  maximum: 86_400,
  description: 'Wall-clock seconds for a new assignment, including waits (default 300). Only for your own idle Fusion sidekick.',
};

function sidekickBudgetSeconds(seconds = 300) {
  const { minimum, maximum } = SIDEKICK_TIME_BUDGET;
  if (!Number.isInteger(seconds) || seconds < minimum || seconds > maximum) {
    throw new Error(`time_budget_seconds must be an integer from ${minimum} to ${maximum}.`);
  }
  return seconds;
}

export function withFusionOptions(tool, sidekickModel) {
  if (tool.name === 'dispatch_sidekick') {
    const efforts = sidekickModel?.reasoning;
    if (!efforts?.length) return tool;
    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          ...tool.inputSchema.properties,
          reasoning_effort: {
            type: 'string',
            enum: [...efforts],
            description: 'Choose higher effort as complexity or risk increases, especially for difficult debugging and cross-module changes. Use lower effort for routine edits and lookups. Omit to use the router default.',
          },
        },
      },
    };
  }
  if (tool.name !== 'chat_send_prompt') return tool;
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        time_budget_seconds: SIDEKICK_TIME_BUDGET,
      },
    },
  };
}

const MAX_INSPECTED_TURNS = 4;
const MAX_SPECIALIZED_AGENT_DEPTH = 4;
const ULTRA_CONTEXT_REQUEST_LIMIT = 6;
const ULTRA_CONTEXT_REQUEST_CHARACTERS = 12_000;
const ULTRA_CONTEXT_REQUEST_BUDGET = 16_000;
const ULTRA_CONTEXT_FIELDS = [
  'objective',
  'motivation',
  'expectedOutcome',
  'constraints',
  'decisions',
  'outOfScope',
  'currentState',
  'changeNote',
];

async function startSubagent({
  chatRunner,
  parent,
  prompt,
  model,
  reasoningEffort,
  permissionMode,
  tuning,
  workMode,
  ultraMode,
  specializedAgent = null,
  budgetSeconds = null,
}) {
  const runningSubagents = listAllConversations()
    .filter((conversation) => conversation.isSubagent)
    .filter((subagent) => chatRunner.runs.has(subagent.id))
    .length;
  const limit = tuning?.maxConcurrentSubagents ?? 16;
  if (runningSubagents >= limit) {
    throw new Error(
      `The limit of ${limit} running sub-agents has been reached.`,
    );
  }

  const result = forkConversation(parent.id, {
    subagent: true,
    subagentPrompt: prompt,
    orchestrationMode: workMode === 'plan' ? 'plan' : ultraMode ? 'ultra' : null,
    autoForwardToParent: true,
    specializedAgent,
  });
  if (!result) throw new Error('The sub-agent thread could not be created.');
  const subagent = model.id === result.conversation.model
    ? result.conversation
    : updateConversation(result.conversation.id, { model: model.id });
  chatRunner.emit(parent.id, { type: 'subagent-created', subagent });
  traceVerbose('orchestration.subagent-spawned', {
    thread_id: subagent.id,
    parent_thread_id: parent.id,
    model: model.modelId,
    provider_id: model.providerId,
    concurrent_runs: runningSubagents + 1,
  });
  const sent = await chatRunner.send({
    conversationId: subagent.id,
    model: model.id,
    reasoningEffort,
    permissionMode,
    text: prompt,
    workMode,
    ultraMode,
    project: { path: parent.projectPath },
  }, { sidekickBudgetSeconds: budgetSeconds });
  return { subagent, status: sent.queued ? 'queued' : 'working' };
}

const MAX_ASSISTANT_MESSAGES_BEFORE_FINAL = 6;

const THREAD_EXPORT_DIRECTORY = resolve(tmpdir(), '.avi', 'thread-exports');

const EXPORT_MIME_EXTENSIONS = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/ogg': '.ogg',
  'application/pdf': '.pdf',
  'application/json': '.json',
  'text/plain': '.txt',
};

function safeFileSegment(value, fallback) {
  const normalized = basename(String(value ?? ''))
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .trim();
  return normalized || fallback;
}

export const threadListingTools = [
  {
    name: 'chat_overview',
    description: 'Overview of running or waiting threads and recently finished turns (completed, error, or aborted). Excludes hidden side chats unless called from one.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        recentMinutes: { type: 'integer', minimum: 1, maximum: 10080, default: 60 },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Maximum recent finished threads.' },
      },
      additionalProperties: false,
    },
    execute: async ({ recentMinutes = 60, limit = 20 }, { chatRunner, conversationId }) => {
      if (!Number.isInteger(recentMinutes) || recentMinutes < 1 || recentMinutes > 10080) throw new Error('Invalid recentMinutes.');
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid limit.');
      const source = conversationId ? getConversation(conversationId) : null;
      const running = [];
      const recentlyFinished = [];
      const cutoff = Date.now() - recentMinutes * 60_000;
      for (const thread of listAllConversations()) {
        if (thread.isSideChat && !source?.isSideChat) continue;
        const summary = {
          id: thread.id,
          title: thread.title,
          folderPath: thread.projectPath,
          type: thread.createdBy,
          threadType: thread.conversationType,
          parentThreadId: thread.parentConversationId,
        };
        const waiting = isThreadWaitingForInput(chatRunner, thread.id);
        const sleeping = chatRunner.semaphores.waitSnapshot(thread.id);
        if (waiting || sleeping || chatRunner.runs.has(thread.id)) {
          running.push({ ...summary, status: waiting ? 'waiting_for_input' : sleeping ? 'sleeping' : 'running' });
          continue;
        }
        if (thread.lastMessageRole === 'assistant' && ['completed', 'error', 'aborted'].includes(thread.lastMessageStatus) && Date.parse(thread.lastMessageUpdatedAt) >= cutoff) {
          recentlyFinished.push({ ...summary, status: thread.lastMessageStatus, finishedAt: thread.lastMessageUpdatedAt });
        }
      }
      recentlyFinished.sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
      return {
        running,
        recentlyFinished: recentlyFinished.slice(0, limit),
      };
    },
  },
  {
    name: 'chat_list_folders',
    description: 'List folders associated with chat threads.',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {},
    },
    execute: async (_input, { workspacePath }) => {
      const folders = new Map();
      const conversations = listAllConversations();
      for (const folderPath of [
        workspacePath,
        ...conversations.map((conversation) => conversation.projectPath),
      ].filter(Boolean)) {
        const path = resolve(folderPath);
        const key = process.platform === 'win32' ? path.toLowerCase() : path;
        if (!folders.has(key)) {
          folders.set(key, {
            path,
            name: basename(path) || path,
            threadCount: 0,
          });
        }
      }

      for (const conversation of conversations) {
        const path = resolve(conversation.projectPath);
        const key = process.platform === 'win32' ? path.toLowerCase() : path;
        const folder = folders.get(key);
        if (folder) folder.threadCount += 1;
      }

      const results = [...folders.values()];
      if (results.length === 0) return 'No folders found.';
      return [
        'Folders:',
        results.map((folder) => [
          `- ${folder.name}`,
          `  Path: ${folder.path}`,
          `  Threads: ${folder.threadCount}`,
        ].join('\n')).join('\n--------\n'),
      ].join('\n');
    },
  },
  {
    name: 'chat_list_threads',
    description: 'List chat threads filtered by folder, type (user or agent creator), and parent. Includes concrete thread type and root sub-thread counts.',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        folderPath: {
          type: 'string',
          description: 'Optional absolute folder path used to filter threads.',
        },
        type: { type: 'string', enum: ['all', 'user', 'agent'], default: 'all', description: 'Filter by the persisted creator of the thread.' },
        parentThreadId: { type: 'string', description: 'Exact parent ID, or an empty string for root threads. Omit for any parent.' },
      },
    },
    execute: async ({ folderPath, type = 'all', parentThreadId: rawParentThreadId }, { chatRunner, botManager, conversationId }) => {
      if (!['all', 'user', 'agent'].includes(type)) throw new Error('Invalid thread type.');
      const parentThreadId = rawParentThreadId === '' ? null : rawParentThreadId;
      if (folderPath && !isAbsolute(String(folderPath))) {
        throw new Error('folderPath must be absolute.');
      }
      const normalizedFolder = folderPath
        ? resolve(folderPath)
        : null;
      const folderKey = process.platform === 'win32'
        ? normalizedFolder?.toLowerCase()
        : normalizedFolder;
      const sourceConversation = conversationId ? getConversation(conversationId) : null;
      const botsByConversationId = new Map(
        (botManager?.describeBots() ?? []).map((bot) => [bot.conversationId, bot]),
      );
      const visibleThreads = listAllConversations()
        .filter((conversation) => sourceConversation?.isSideChat || !conversation.isSideChat);
      const childCounts = new Map();
      for (const thread of visibleThreads) {
        if (thread.parentConversationId) childCounts.set(thread.parentConversationId, (childCounts.get(thread.parentConversationId) ?? 0) + 1);
      }
      const threads = visibleThreads
        .filter((conversation) => type === 'all' || conversation.createdBy === type)
        .filter((conversation) => parentThreadId === undefined || (conversation.parentConversationId ?? null) === parentThreadId)
        .filter((conversation) => {
          if (!folderKey) return true;
          const conversationPath = resolve(conversation.projectPath);
          return (process.platform === 'win32' ? conversationPath.toLowerCase() : conversationPath)
            === folderKey;
        })
        .map((conversation) => {
          const bot = botsByConversationId.get(conversation.id);
          return {
            id: conversation.id,
            title: bot?.name ?? conversation.title,
            type: conversation.createdBy,
            threadType: conversation.conversationType,
            parentThreadId: conversation.parentConversationId ?? null,
            subThreadCount: childCounts.get(conversation.id) ?? 0,
            folderPath: conversation.projectPath,
            model: bot ? `~avi-bot/${bot.name}` : conversation.model,
            status: isThreadWaitingForInput(chatRunner, conversation.id)
              ? 'waiting_for_input'
              : chatRunner.semaphores.waitSnapshot(conversation.id)
                ? 'sleeping'
                : chatRunner.runs.has(conversation.id) ? 'running' : 'idle',
            semaphoreHoldings: chatRunner.semaphores.holdings(conversation.id),
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
          };
        });

      if (threads.length === 0) return 'No threads found.';
      return [
        'Threads:',
        threads.map((thread) => [
          `- ${thread.title}`,
          `  ID: ${thread.id}`,
          `  Type: ${thread.type} (${thread.threadType})`,
          ...(thread.parentThreadId ? [`  Parent thread: ${thread.parentThreadId}`] : [`  Sub-threads: ${thread.subThreadCount}`]),
          `  Folder: ${thread.folderPath}`,
          `  Model: ${thread.model}`,
          `  Status: ${thread.status}`,
          ...(thread.semaphoreHoldings.length > 0
            ? [`  Semaphore permits: ${thread.semaphoreHoldings
              .map((holding) => `${holding.name} (${holding.count})`)
              .join(', ')}`]
            : []),
          `  Created: ${thread.createdAt}`,
          `  Updated: ${thread.updatedAt}`,
        ].join('\n')).join('\n--------\n'),
      ].join('\n');
    },
  },
  {
    name: 'chat_list_thread_context',
    description: 'List the current thread context, including visible orchestrator and sub-agent threads with statuses and initial prompts.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    execute: async (_input, { chatRunner, conversationId, botRuntime }) => {
      const currentConversation = getConversation(conversationId);
      if (!currentConversation) throw new Error('The current thread was not found.');
      const teamRootId = currentConversation.isSubagent || currentConversation.isSideChat
        ? currentConversation.parentConversationId
        : currentConversation.isRubberDuck
          ? listAllConversations().find((conversation) => (
            conversation.id === currentConversation.parentConversationId
          ))?.parentConversationId ?? currentConversation.parentConversationId
          : currentConversation.id;
      const orchestrator = teamRootId ? getConversation(teamRootId) : null;
      const subagents = teamRootId ? listSubagents(teamRootId) : [];
      let visibleConversations = currentConversation.isSubagent
        ? [orchestrator, ...subagents.filter(({ id }) => id !== currentConversation.id)]
        : currentConversation.isSideChat
          ? [orchestrator, ...subagents]
          : subagents;
      if (currentConversation.isBot && botRuntime?.workingFolder) {
        const workingFolder = resolve(botRuntime.workingFolder);
        const workingFolderKey = process.platform === 'win32'
          ? workingFolder.toLowerCase()
          : workingFolder;
        visibleConversations = [...new Map([
          ...visibleConversations,
          ...listAllConversations().filter((conversation) => {
            if (conversation.id === currentConversation.id || conversation.isSideChat) return false;
            const conversationPath = resolve(conversation.projectPath);
            return (process.platform === 'win32'
              ? conversationPath.toLowerCase()
              : conversationPath) === workingFolderKey;
          }),
        ].filter(Boolean).map((conversation) => [conversation.id, conversation])).values()];
      }
      const threads = visibleConversations.filter(Boolean).map((conversation) => {
        const latestConversation = getConversation(conversation.id) ?? conversation;
        const completed = latestConversation.lastMessageRole === 'assistant'
          && latestConversation.lastMessageStatus === 'completed';
        const initialPrompt = String(
          conversation.initialPrompt ?? conversation.firstPrompt ?? '',
        ).replace(/\s+/g, ' ').trim();
        return {
          id: conversation.id,
          title: conversation.title,
          role: conversation.isSideChat ? 'side_chat' : conversation.isSubagent ? 'subagent' : 'orchestrator',
          parentId: conversation.parentConversationId,
          status: isThreadWaitingForInput(chatRunner, conversation.id)
            ? 'waiting_for_input'
            : chatRunner.semaphores.waitSnapshot(conversation.id)
            ? 'sleeping'
            : chatRunner.runs.has(conversation.id)
              ? 'in_progress'
              : completed
                ? 'completed'
                : conversation.isSubagent
                  ? 'failed'
                  : 'idle',
          semaphoreHoldings: chatRunner.semaphores.holdings(conversation.id),
          initialPrompt: initialPrompt.length > 256 ? `${initialPrompt.slice(0, 256)}...` : initialPrompt,
        };
      });
      return {
        currentThread: {
          id: currentConversation.id,
          role: currentConversation.isSideChat ? 'side_chat' : currentConversation.isSubagent ? 'subagent' : 'orchestrator',
          parentId: currentConversation.parentConversationId ?? null,
        },
        threads,
      };
    },
  },
];

function withMonitorDelivery(execute) {
  return (input, context) => {
    const scheduler = context.chatRunner?.taskScheduler;
    if (!scheduler) return execute(input, context);
    return scheduler.deliverMonitorPrompt(context.conversationId, input.threadId, () => execute(input, context));
  };
}

export const threadActionTools = [
  {
    name: 'chat_create_thread',
    description: 'Create an independent chat thread and optionally start it with a prompt. Its result is not reported back. Prefer chat_spawn_subagent for delegated work; use this tool only when the work needs another folder or must continue as a separate, user-visible thread.',
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Optional prompt to send immediately after creating the thread.',
        },
        folderPath: {
          type: 'string',
          description: 'Optional absolute folder path for the thread. Defaults to the current folder.',
        },
        model_name: {
          type: 'string',
          description: 'Optional configured model to invoke. Defaults to the last model used in the folder.',
        },
        model_level: {
          type: 'string',
          description: 'Select the smallest model level that can reliably complete the task. Use small for focused, routine, mechanical, lookup, or clearly specified work; medium for multi-step work that requires investigation or judgment; and large only for exceptionally complex, ambiguous, architecture-heavy, or high-risk reasoning that smaller levels are unlikely to handle. Do not choose large merely because it is available, because the task is long, or for extra confidence. When uncertain between two levels, choose the lower one.',
        },
        reasoning_effort: {
          type: 'string',
          description: 'Optional reasoning effort to invoke. Defaults to the last reasoning effort used in the folder.',
        },
        wait_for_response: {
          type: 'boolean',
          description: 'When true, waits for the prompted thread to finish and returns its final response.',
        },
      },
    },
    execute: async (
      {
        prompt,
        folderPath,
        model_name,
        model_level,
        reasoning_effort,
        wait_for_response,
      },
      {
        chatRunner,
        conversationId,
        model,
        models,
        reasoningEffort,
        permissionMode,
        workspacePath,
        defaultModels,
      },
    ) => {
      if (folderPath && !isAbsolute(String(folderPath))) {
        throw new Error('folderPath must be absolute.');
      }
      const projectPath = resolve(folderPath || workspacePath || process.cwd());
      const details = await stat(projectPath);
      if (!details.isDirectory()) {
        throw new Error('folderPath must point to a directory.');
      }
      const levelSelection = defaultModels?.subagents?.enabled
        ? resolveSubagentModel(model_level, defaultModels, models, {
          modelId: model,
          reasoningEffort,
        })
        : null;
      const projectKey = process.platform === 'win32'
        ? projectPath.toLowerCase()
        : projectPath;
      const folderConversations = listAllConversations({
        includeLatestReasoningEffort: !levelSelection && reasoning_effort === undefined,
      }).filter((item) => {
        const conversationPath = resolve(item.projectPath);
        return (process.platform === 'win32' ? conversationPath.toLowerCase() : conversationPath)
          === projectKey;
      });
      const selectedModelId = levelSelection?.modelId ?? (model_name === undefined
        ? folderConversations[0]?.model ?? model
        : String(model_name).trim());
      const selectedModel = models.find((item) => item.id === selectedModelId);
      if (!selectedModel) {
        throw new Error(
          selectedModelId
            ? `Model "${selectedModelId}" is not configured. Pass a valid model_name.`
            : 'No model has been used in this folder. Pass model_name.',
        );
      }
      const lastReasoningEffort = folderConversations
        .filter((item) => item.lastReasoningEffort)
        .sort((left, right) => String(right.lastReasoningAt ?? '')
          .localeCompare(String(left.lastReasoningAt ?? '')))[0]
        ?.lastReasoningEffort ?? null;
      const selectedReasoningEffort = levelSelection
        ? levelSelection.reasoningEffort
        : reasoning_effort === undefined
          ? lastReasoningEffort
          : String(reasoning_effort).trim();
      if (
        selectedReasoningEffort
        && !selectedModel.reasoning.includes(selectedReasoningEffort)
      ) {
        throw new Error(
          `Reasoning effort "${selectedReasoningEffort}" is not supported by ${selectedModel.name}.`,
        );
      }
      const normalizedPrompt = String(prompt ?? '').trim();
      const sourceConversation = getConversation(conversationId);
      const conversation = createConversation({
        model: selectedModel.id,
        projectPath,
        createdBy: 'agent',
        parentConversationId: sourceConversation?.isBot ? sourceConversation.id : null,
      });
      let message = null;
      let response = null;

      if (normalizedPrompt) {
        const result = await chatRunner.send({
          conversationId: conversation.id,
          model: selectedModel.id,
          reasoningEffort: selectedReasoningEffort,
          // Bot-delegated threads run unattended: permission requests would never be answered.
          // Other agent-created threads inherit the default thread permission; Read-only callers stay Read-only.
          permissionMode: permissionMode === 'read_only'
            ? 'read_only'
            : sourceConversation?.isBot
              ? 'full_access'
              : getPreferences().tuning.defaultPermissionMode,
          text: normalizedPrompt,
          fromAgent: true,
          project: { path: projectPath },
        });
        message = result.message;
        const run = chatRunner.runs.get(conversation.id);
        if (wait_for_response === true && run) {
          await run.completion;
          const responseMessage = getMessage(run.assistantMessageId);
          if (responseMessage) {
            response = {
              messageId: responseMessage.id,
              status: responseMessage.status,
              text: answerTextFromTextualBlocks(responseMessage.content),
            };
          }
        }
      }

      const thread = {
        id: conversation.id,
        title: getConversation(conversation.id).title,
        folderPath: projectPath,
        model: selectedModel.id,
        reasoningEffort: selectedReasoningEffort,
        status: message ? wait_for_response === true ? 'completed' : 'running' : 'idle',
      };
      return [
        `Thread created: ${thread.title}`,
        `ID: ${thread.id}`,
        `Folder: ${thread.folderPath}`,
        `Model: ${thread.model}`,
        `Reasoning effort: ${thread.reasoningEffort ?? 'default'}`,
        `Status: ${thread.status}`,
        ...(message ? [`Prompt message ID: ${message.id}`] : []),
        ...(response ? ['', `Response status: ${response.status}`, 'Response:', response.text] : []),
      ].join('\n');
    },
  },
  {
    name: 'invoke_rubber_duck',
    description: 'Fork the current thread into a read-only Rubber Duck review of a proposal, decision, or completed work. A supervision model interviews the subject agent about scope, proportionality, reuse, assumptions, and evidence. Present the findings and proposed next steps to the user; do not act on the report automatically.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        context: {
          type: 'string',
          description: 'Optional focus for the judgment. Use an empty string to let the supervisor decide what to scrutinize.',
        },
      },
      required: ['context'],
      additionalProperties: false,
    },
    execute: async ({ context }, {
      chatRunner,
      conversationId,
      permissionMode,
      signal,
    }) => {
      const result = await chatRunner.startRubberDuck({
        conversationId,
        context,
        permissionMode,
        signal,
      });
      return [
        `<rubber_duck_report thread_id="${result.rubberDuck.id}" action="present_only">`,
        'Do not implement, edit, retry, or otherwise act on this report automatically.',
        'Present the material findings and any next steps they justify, then wait for the user’s direction.',
        '',
        result.report,
        '</rubber_duck_report>',
      ].join('\n');
    },
  },
  {
    name: 'rubber_duck_ask_agent',
    description: 'Ask the subject agent one focused interview question. The subject agent answers in its own interview thread with its full context and tools, may inspect evidence, and is instructed not to change anything.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          minLength: 1,
          description: 'One focused question about the proposal or work under review, its rationale, or the evidence behind it.',
        },
      },
      required: ['question'],
      additionalProperties: false,
    },
    execute: ({ question }, {
      chatRunner,
      conversationId,
      permissionMode,
      signal,
    }) => (
      chatRunner.askRubberDuckSubject({
        conversationId,
        question,
        permissionMode,
        signal,
      })
    ),
  },
  {
    name: 'rubber_duck_submit_report',
    description: 'Submit the final Rubber Duck judgment report and end the session.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        report: {
          type: 'string',
          minLength: 1,
          description: 'Complete judgment with evidence, strengths, problems, uncertainty, verdict, and concrete recommended next steps.',
        },
      },
      required: ['report'],
      additionalProperties: false,
    },
    execute: ({ report }, { chatRunner, conversationId }) => (
      chatRunner.submitRubberDuckReport({ conversationId, report })
    ),
  },
  {
    name: 'chat_spawn_subagent',
    description: 'Start an asynchronous sub-agent for a focused task in the current workspace. Returns immediately with its thread_id. A Plan-mode sub-agent remains in Plan mode; its final response or terminal error is automatically steered to the orchestrator. Prefer this tool over chat_create_thread for delegated work.',
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        model_name: {
          type: 'string',
          description: 'Optional configured model. Defaults to the orchestrator model.',
        },
        model_level: {
          type: 'string',
          description: 'Select the smallest model level that can reliably complete the task. Use small for focused, routine, mechanical, lookup, or clearly specified work; medium for multi-step work that requires investigation or judgment; and large only for exceptionally complex, ambiguous, architecture-heavy, or high-risk reasoning that smaller levels are unlikely to handle. Do not choose large merely because it is available, because the task is long, or for extra confidence. When uncertain between two levels, choose the lower one.',
        },
        reasoning_effort: {
          type: 'string',
          description: 'Optional reasoning effort. Defaults to the orchestrator reasoning effort.',
        },
        prompt: {
          type: 'string',
          description: 'The focused task the sub-agent must complete.',
        },
      },
      required: ['prompt'],
    },
    execute: async (
      {
        model_name,
        model_level,
        reasoning_effort,
        prompt,
      },
      {
        chatRunner,
        conversationId,
        model,
        models,
        reasoningEffort,
        permissionMode,
        tuning,
        defaultModels,
        workMode,
        ultraMode,
      },
    ) => {
      const parent = getConversation(conversationId);
      if (!parent || parent.isSideChat || (parent.isSubagent && !parent.specializedAgent)) {
        throw new Error('Only an orchestrator thread or a specialized agent can spawn a sub-agent.');
      }
      const normalizedPrompt = String(prompt ?? '').trim();
      if (!normalizedPrompt) throw new Error('prompt is required.');
      if (ultraMode && !parent.ultraContext) {
        throw new Error('Record the shared Ultra team context with ultra_set_context before spawning a sub-agent. Tool calls in the same message run in parallel, so call ultra_set_context first and spawn sub-agents after it returns.');
      }

      const levelSelection = !ultraMode && defaultModels?.subagents?.enabled
        ? resolveSubagentModel(model_level, defaultModels, models, {
          modelId: model,
          reasoningEffort,
        })
        : null;
      const selectedModelId = levelSelection?.modelId
        ?? (ultraMode || model_name === undefined ? model : String(model_name).trim());
      const selectedModel = models.find((item) => item.id === selectedModelId);
      if (!selectedModel) {
        throw new Error(`Model "${selectedModelId}" is not configured.`);
      }
      const selectedReasoningEffort = levelSelection
        ? levelSelection.reasoningEffort
        : ultraMode || reasoning_effort === undefined
          ? reasoningEffort
          : String(reasoning_effort).trim();
      if (
        selectedReasoningEffort
        && !selectedModel.reasoning.includes(selectedReasoningEffort)
      ) {
        throw new Error(
          `Reasoning effort "${selectedReasoningEffort}" is not supported by ${selectedModel.name}.`,
        );
      }

      const { subagent, status } = await startSubagent({
        chatRunner,
        parent,
        prompt: normalizedPrompt,
        model: selectedModel,
        reasoningEffort: selectedReasoningEffort,
        // Bot-delegated sub-agents run unattended: permission requests would never be answered.
        permissionMode: parent.isBot && permissionMode !== 'read_only' ? 'full_access' : permissionMode,
        tuning,
        workMode,
        ultraMode,
      });

      return [
        'Sub-agent started.',
        `Thread ID: ${subagent.id}`,
        `Status: ${status}`,
      ].join('\n');
    },
  },
  {
    name: 'invoke_specialized_agent',
    description: 'Delegate a task to a specialized agent listed under "Specialized agents" in the available context. It runs asynchronously in an isolated thread with its own model and instructions, shares this workspace context, and reports its final response back to this thread automatically. Returns immediately with its thread_id.',
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        agent: {
          type: 'string',
          description: 'Id of the specialized agent to invoke, as listed in the available context.',
        },
        prompt: {
          type: 'string',
          description: 'Self-contained task for the specialized agent, including the scope, relevant context, and expected report.',
        },
      },
      required: ['agent', 'prompt'],
      additionalProperties: false,
    },
    execute: async (
      { agent, prompt },
      {
        chatRunner,
        conversationId,
        workspacePath,
        botRuntime,
        model,
        models,
        reasoningEffort,
        permissionMode,
        tuning,
        workMode,
      },
    ) => {
      const parent = getConversation(conversationId);
      if (!parent || parent.isSideChat || parent.isRubberDuck || (parent.isSubagent && !parent.specializedAgent)) {
        throw new Error('Only an orchestrator thread or another specialized agent can invoke a specialized agent.');
      }
      const normalizedPrompt = String(prompt ?? '').trim();
      if (!normalizedPrompt) throw new Error('prompt is required.');

      let depth = 0;
      for (let current = parent; current?.specializedAgent; current = getConversation(current.parentConversationId)) {
        depth += 1;
      }
      if (depth >= MAX_SPECIALIZED_AGENT_DEPTH) {
        throw new Error(`Specialized agents can be nested at most ${MAX_SPECIALIZED_AGENT_DEPTH} levels deep.`);
      }

      const definition = await resolveSpecializedAgent(agent, {
        workspacePath: parent.projectPath ?? workspacePath,
        ...chatRunner.getPluginContext({
          conversationId,
          workspacePath: parent.projectPath ?? workspacePath,
          botId: botRuntime?.bot.id ?? null,
        }),
      });

      const requestedModel = definition.model?.toLowerCase();
      const modelMatches = requestedModel
        ? [
          (item) => item.id.toLowerCase() === requestedModel,
          (item) => item.modelId?.toLowerCase() === requestedModel,
          (item) => item.name?.toLowerCase() === requestedModel,
        ].map((predicate) => models.filter(predicate)).find((matches) => matches.length > 0) ?? []
        : models.filter((item) => item.id === model);
      const selectedModel = modelMatches.find((item) => item.id === model) ?? modelMatches[0];
      if (!selectedModel) {
        throw new Error(`Model "${definition.model ?? model}" of specialized agent "${definition.id}" is not configured.`);
      }
      if (definition.reasoningEffort && !selectedModel.reasoning.includes(definition.reasoningEffort)) {
        throw new Error(
          `Reasoning effort "${definition.reasoningEffort}" of specialized agent "${definition.id}" is not supported by ${selectedModel.name}.`,
        );
      }
      const selectedReasoningEffort = definition.reasoningEffort
        ?? (selectedModel.reasoning.includes(reasoningEffort) ? reasoningEffort : null);

      const { subagent, status } = await startSubagent({
        chatRunner,
        parent,
        prompt: normalizedPrompt,
        model: selectedModel,
        reasoningEffort: selectedReasoningEffort,
        // Bot-delegated agents run unattended: permission requests would never be answered.
        permissionMode: parent.isBot && permissionMode !== 'read_only' ? 'full_access' : permissionMode,
        tuning,
        workMode,
        ultraMode: false,
        specializedAgent: {
          id: definition.id,
          name: definition.name,
          instructions: definition.instructions,
        },
      });

      return [
        `Specialized agent "${definition.name}" started.`,
        `Thread ID: ${subagent.id}`,
        `Model: ${selectedModel.name}${selectedReasoningEffort ? ` (${selectedReasoningEffort})` : ''}`,
        `Status: ${status}`,
      ].join('\n');
    },
  },
  {
    name: 'ultra_set_context',
    description: 'Ultra orchestrator only. Record or revise the shared team context that every Ultra sub-agent receives with its assignment. Avi attaches the user\'s literal request automatically. Required before the first chat_spawn_subagent call; revise it when a decision, constraint, or the state of the work changes materially. Running sub-agents receive the new revision on their next model request.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        objective: { type: 'string', minLength: 1, maxLength: 4000, description: 'What the team must achieve.' },
        motivation: { type: 'string', maxLength: 4000, description: 'Why the user wants it and what the result is for.' },
        expectedOutcome: { type: 'string', minLength: 1, maxLength: 4000, description: 'What an excellent result looks like and how it will be proven.' },
        constraints: { type: 'string', maxLength: 4000, description: 'Constraints, conventions, and permissions the team must respect.' },
        decisions: { type: 'string', maxLength: 4000, description: 'Decisions already made, with brief reasons.' },
        outOfScope: { type: 'string', maxLength: 4000, description: 'What the team must not do or change.' },
        currentState: { type: 'string', maxLength: 4000, description: 'Current state of the work and the latest validated evidence.' },
        changeNote: { type: 'string', maxLength: 2000, description: 'For a revision, what changed since the previous revision and why. Empty for the first revision.' },
      },
      required: ['objective', 'expectedOutcome'],
      additionalProperties: false,
    },
    execute: async (input, { chatRunner, conversationId, ultraMode, fusion }) => {
      const conversation = getConversation(conversationId);
      if (
        !ultraMode
        || fusion
        || conversation?.conversationType !== 'thread'
        || conversation.orchestrationMode !== 'ultra'
      ) {
        throw new Error('Only an Ultra orchestrator thread can record the Ultra team context.');
      }
      const fields = Object.fromEntries(ULTRA_CONTEXT_FIELDS.map((field) => [
        field,
        String(input[field] ?? '').trim(),
      ]));
      if (!fields.objective || !fields.expectedOutcome) {
        throw new Error('objective and expectedOutcome are required.');
      }
      const userRequests = getMessages(conversationId)
        .filter((message) => (
          message.role === 'user'
          && message.ultraMode
          && !message.hidden
          && !message.fromAgent
          && !['queued', 'aborted', 'error'].includes(message.status)
          && message.content.trim()
        ))
        .slice(-ULTRA_CONTEXT_REQUEST_LIMIT)
        .map((message) => message.content.trim().slice(0, ULTRA_CONTEXT_REQUEST_CHARACTERS))
        .reduceRight((kept, request) => {
          const used = kept.reduce((total, item) => total + item.length, 0);
          return used + request.length > ULTRA_CONTEXT_REQUEST_BUDGET ? kept : [request, ...kept];
        }, []);
      const revision = (conversation.ultraContext?.revision ?? 0) + 1;
      const updated = updateUltraState(conversationId, {
        context: {
          ...fields,
          userRequests,
          revision,
          updatedAt: new Date().toISOString(),
        },
      });
      chatRunner.emit(conversationId, { type: 'conversation', conversation: updated });
      chatRunner.requestMemoryHint(conversationId, 'ultra_context');
      const runningSubagents = listSubagents(conversationId)
        .filter((subagent) => subagent.orchestrationMode === 'ultra' && chatRunner.runs.has(subagent.id));
      return [
        `Ultra team context recorded (revision ${revision}).`,
        `User requests attached: ${userRequests.length}`,
        runningSubagents.length > 0
          ? `Running sub-agents that receive it on their next model request: ${runningSubagents.map((subagent) => subagent.title).join(', ')}`
          : 'No sub-agent is running; new sub-agents receive this revision.',
      ].join('\n');
    },
  },
  {
    name: 'dispatch_sidekick',
    description: 'Fusion lead only. Delegate a verifiable outcome. Returns the thread ID immediately; the sidekick validates and corrects independently. Results and budget expiry arrive automatically. Use chat_send_prompt for follow-ups on the same thread. Parallel scopes must be disjoint.',
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        brief: {
          type: 'string',
          minLength: 1,
          description: 'Self-contained objective, scope, decisions, constraints, acceptance checks and expected evidence. The sidekick cannot see this conversation.',
        },
        time_budget_seconds: SIDEKICK_TIME_BUDGET,
      },
      required: ['brief'],
      additionalProperties: false,
    },
    execute: async ({ brief, time_budget_seconds, reasoning_effort }, {
      chatRunner,
      conversationId,
      models,
      permissionMode,
      tuning,
      workMode,
      fusion,
    }) => {
      const parent = getConversation(conversationId);
      if (!parent || fusion?.role !== 'lead') {
        throw new Error('Only a Fusion lead thread can dispatch a sidekick.');
      }
      const budgetSeconds = sidekickBudgetSeconds(time_budget_seconds);
      const normalizedBrief = String(brief ?? '').trim();
      if (!normalizedBrief) throw new Error('brief is required.');
      const sidekickModel = models.find((item) => item.id === fusion.sidekick.modelId);
      if (!sidekickModel) {
        throw new Error(`Sidekick model "${fusion.sidekick.modelId}" is not configured.`);
      }

      if (reasoning_effort !== undefined && !sidekickModel.reasoning?.includes(reasoning_effort)) {
        throw new Error(`Unsupported reasoning_effort for sidekick model "${sidekickModel.id}".`);
      }
      const reasoningEffort = reasoning_effort ?? fusion.sidekick.reasoningEffort;
      const { subagent, status } = await startSubagent({
        chatRunner,
        parent,
        prompt: normalizedBrief,
        budgetSeconds,
        model: sidekickModel,
        reasoningEffort,
        permissionMode,
        tuning,
        workMode,
        ultraMode: false,
      });

      return [
        'Sidekick dispatched.',
        `Reasoning effort: ${reasoningEffort ?? 'default'}`,
        `Time budget: ${budgetSeconds}s`,
        `Thread ID: ${subagent.id}`,
        `Status: ${status}`,
      ].join('\n');
    },
  },
  {
    name: 'chat_send_prompt',
    description: 'Send a prompt to a chat thread. Messages are prioritized by default; set low_priority to queue behind active work. If the thread is waiting on ask_question, a prioritized message supersedes and cancels the pending question, while a low-priority message remains queued behind it. A prompt to a bot\'s main thread is added to that bot\'s priority queue and delivered in a later activation instead of interrupting it. In Plan mode, messages stay in Plan mode and are limited to the current orchestration team.',
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        threadId: {
          type: 'string',
          description: 'The target thread ID.',
        },
        prompt: {
          type: 'string',
          description: 'The prompt to send.',
        },
        low_priority: {
          type: 'boolean',
          description: 'When true, queue behind active work. Defaults to false, which prioritizes the message at the next safe inference or tool boundary.',
        },
      },
      required: ['threadId', 'prompt'],
    },
    execute: withMonitorDelivery(async ({ threadId, prompt, low_priority = false, time_budget_seconds }, {
      chatRunner,
      conversationId,
      permissionMode,
      workMode,
      fusion,
    }) => {
      const conversation = getConversation(String(threadId));
      if (!conversation) throw new Error('The thread was not found.');
      const normalizedPrompt = String(prompt ?? '').trim();
      if (!normalizedPrompt) throw new Error('prompt is required.');
      if (typeof low_priority !== 'boolean') {
        throw new Error('low_priority must be a boolean.');
      }
      const sourceConversation = getConversation(conversationId);
      if (conversation.isSideChat && !sourceConversation?.isSideChat) {
        throw new Error('Side chats are private to side-chat threads.');
      }
      const ownSidekick = fusion?.role === 'lead' && conversation.isSubagent
        && !conversation.specializedAgent
        && conversation.parentConversationId === sourceConversation?.id;
      if (time_budget_seconds !== undefined && !ownSidekick) {
        throw new Error('Only the Fusion lead can budget its own sidekick.');
      }
      const startingAssignment = ownSidekick && !chatRunner.runs.has(conversation.id);
      if (ownSidekick && !startingAssignment && (time_budget_seconds !== undefined || low_priority)) {
        throw new Error('Sidekick still running. Steer without a new budget or wait for its report.');
      }
      const budgetSeconds = startingAssignment ? sidekickBudgetSeconds(time_budget_seconds) : null;
      const planMode = workMode === 'plan' || sourceConversation?.orchestrationMode === 'plan';
      if (planMode) {
        const teamRootId = sourceConversation?.isSubagent
          ? sourceConversation.parentConversationId
          : sourceConversation?.id;
        if (
          !teamRootId
          || (conversation.id !== teamRootId && conversation.parentConversationId !== teamRootId)
        ) {
          throw new Error('Plan-mode prompts are limited to the current orchestration team.');
        }
      }
      const text = formatCrossMessage({
        from_thread_id: sourceConversation?.id ?? conversationId ?? 'external',
        from_role: sourceConversation?.conversationType ?? 'external_agent',
        ...(sourceConversation?.title ? { from_name: sourceConversation.title } : {}),
      }, [normalizedPrompt]);
      if (conversation.isBot && conversation.id !== sourceConversation?.id) {
        const item = chatRunner.getBotManager()?.enqueueThreadMessage(conversation.id, {
          sourceConversationId: sourceConversation?.id ?? conversationId ?? 'external',
          kind: 'thread',
          title: `Prompt from ${sourceConversation?.title || sourceConversation?.id || 'an external agent'}`,
          text,
        });
        if (!item) throw new Error('Bot management is not available.');
        return [
          'Prompt queued in the bot\'s priority queue.',
          `Thread ID: ${conversation.id}`,
          `Queue item ID: ${item.id}`,
          'Status: queued_for_bot',
        ].join('\n');
      }
      const result = await chatRunner.send({
        conversationId: conversation.id,
        model: conversation.model,
        text,
        ...(ownSidekick && {
          reasoningEffort: chatRunner.runs.get(conversation.id)?.reasoningEffort
            ?? getLatestMessage(conversation.id, { role: 'user' })?.reasoningEffort
            ?? fusion.sidekick.reasoningEffort,
        }),
        // Bot-delegated threads run unattended: permission requests would never be answered.
        // External MCP callers have no run permission, so they follow the target thread's selector.
        permissionMode: sourceConversation?.isBot && permissionMode !== 'read_only'
          ? 'full_access'
          : permissionMode ?? getComposerState(conversation.id)?.permissionMode,
        steer: !low_priority,
        fromAgent: true,
        workMode: planMode ? 'plan' : workMode,
        ultraMode: !(fusion?.role === 'lead' && conversation.isSubagent && !conversation.specializedAgent) && (
          sourceConversation?.orchestrationMode === 'ultra'
          || conversation.orchestrationMode === 'ultra'
        ),
        queuePriority: sourceConversation?.isSubagent === true,
        project: { path: conversation.projectPath },
      }, { sidekickBudgetSeconds: budgetSeconds });

      const pendingQuestion = chatRunner.getPendingQuestion?.(conversation.id);
      if (!low_priority && pendingQuestion) {
        chatRunner.answerQuestion({ questionId: pendingQuestion.questionId, cancelled: true });
      }
      const status = result.queued
        ? low_priority
          ? pendingQuestion ? 'queued_waiting_for_input' : 'queued'
          : 'steered'
        : 'running';
      return [
        'Prompt sent.',
        ...(budgetSeconds ? [`Time budget: ${budgetSeconds}s`] : []),
        `Thread ID: ${conversation.id}`,
        `Message ID: ${result.message.id}`,
        `Status: ${status}`,
      ].join('\n');
    }),
  },
  {
    name: 'chat_approve_tool_call',
    description: 'Approve one pending tool call in a direct sub-agent thread. Use the approval ID reported by chat_inspect_thread; the approval must still belong to the specified thread.',
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        threadId: {
          type: 'string',
          description: 'The target thread ID.',
        },
        approvalId: {
          type: 'string',
          description: 'The pending approval ID reported by chat_inspect_thread.',
        },
      },
      required: ['threadId', 'approvalId'],
      additionalProperties: false,
    },
    execute: async ({ threadId, approvalId }, { chatRunner, conversationId }) => {
      const conversation = getConversation(String(threadId));
      if (!conversation) throw new Error('The thread was not found.');
      const sourceConversation = getConversation(conversationId);
      if (
        !sourceConversation
        || sourceConversation.isSubagent
        || sourceConversation.isSideChat
        || sourceConversation.isBot
        || !conversation.isSubagent
        || conversation.isBot
        || conversation.parentConversationId !== sourceConversation.id
      ) {
        throw new Error('Tool calls can only be approved by the direct orchestrator of a sub-agent thread.');
      }
      const normalizedApprovalId = String(approvalId ?? '').trim();
      if (!normalizedApprovalId) throw new Error('approvalId is required.');
      const approval = chatRunner.getPendingApprovals?.(conversation.id)
        ?.find((item) => item.approvalId === normalizedApprovalId);
      if (!approval) {
        throw new Error('The approval was not found for the specified thread.');
      }
      if (!await chatRunner.resolveApproval({
        approvalId: normalizedApprovalId,
        decision: 'allow',
      })) {
        throw new Error('The approval is no longer pending.');
      }
      return [
        'Tool call approved.',
        `Thread ID: ${conversation.id}`,
        `Approval ID: ${normalizedApprovalId}`,
        `Tool: ${approval.toolName}`,
      ].join('\n');
    },
  },
  {
    name: 'chat_interrupt_thread',
    description: 'Interrupt the active run at its next safe boundary without stopping sub-agents, background processes, or queued prompts.',
    canEditFile: false,
    canPerformDestructiveActions: true,
    inputSchema: {
      type: 'object',
      properties: {
        threadId: {
          type: 'string',
          description: 'The thread ID to interrupt.',
        },
      },
      required: ['threadId'],
    },
    execute: async ({ threadId }, { chatRunner, conversationId }) => {
      const conversation = getConversation(String(threadId));
      if (!conversation) throw new Error('The thread was not found.');
      if (conversation.isSideChat && !getConversation(conversationId)?.isSideChat) {
        throw new Error('Side chats are private to side-chat threads.');
      }
      const interrupted = chatRunner.runs.has(conversation.id);
      chatRunner.requestSteer(conversation.id);
      return interrupted
        ? `Thread ${conversation.id} interrupted.`
        : `Thread ${conversation.id} was not running.`;
    },
  },
  {
    name: 'chat_inspect_thread',
    description: 'Inspect the latest four turns and whether the thread is waiting for user input. Returns only final assistant text, pending approval IDs, and status, without reasoning, tool calls, tool arguments, or tool results, and long output is truncated. This is a fast, low-cost in-context peek; when you need reasoning, tool calls, complete arguments and results, attachments, or the entire history, use chat_export_thread instead.',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        threadId: {
          type: 'string',
          description: 'The thread ID to inspect.',
        },
      },
      required: ['threadId'],
    },
    execute: async ({ threadId }, { chatRunner, conversationId }) => {
      const conversation = getConversation(String(threadId));
      if (!conversation) throw new Error('The thread was not found.');
      if (conversation.isSideChat && !getConversation(conversationId)?.isSideChat) {
        throw new Error('Side chats are private to side-chat threads.');
      }
      const messages = getMessagesFromRecentUserTurns(conversation.id, MAX_INSPECTED_TURNS);
      const turns = [];
      const mediaMarkers = (attachments) => attachments.flatMap((attachment) => {
        if (attachment.kind === 'image_url') return ['<<image_media>>'];
        if (attachment.kind === 'input_audio') return ['<<audio_media>>'];
        if (attachment.kind === 'video_url') return ['<<video_media>>'];
        if (['file', 'file_reference', 'text_inline'].includes(attachment.kind)) {
          return ['<<file_media>>'];
        }
        return [];
      });

      for (const message of messages) {
        if (message.role === 'user') {
          turns.push({ user: message, assistantMessages: [] });
        } else if (message.role === 'assistant' && turns.length > 0) {
          turns.at(-1).assistantMessages.push(message);
        }
      }

      const inspectedTurns = turns.slice(-MAX_INSPECTED_TURNS).map((turn) => {
        const assistantEvents = turn.assistantMessages.flatMap((message) => {
          const segments = message.segments?.length > 0
            ? message.segments
            : [{
              type: 'content',
              text: answerTextFromTextualBlocks(message.content),
            }];
          const events = segments.flatMap((segment) => {
            if (segment.type !== 'content' || !segment.text) return [];
            const text = answerTextFromTextualBlocks(segment.text);
            return text ? [{ type: 'message', text }] : [];
          });
          const markers = mediaMarkers(message.attachments);
          if (markers.length > 0) events.push({ type: 'message', text: markers.join('\n') });
          return events;
        });
        return {
          user: turn.user,
          assistant: assistantEvents.slice(-(MAX_ASSISTANT_MESSAGES_BEFORE_FINAL + 1)),
        };
      });

      const pendingApprovals = chatRunner.getPendingApprovals?.(conversation.id) ?? [];
      const status = isThreadWaitingForInput(chatRunner, conversation.id)
        ? 'waiting_for_input'
        : chatRunner.semaphores.waitSnapshot(conversation.id)
          ? 'sleeping'
          : chatRunner.runs.has(conversation.id) ? 'running' : 'idle';
      const renderedTurns = inspectedTurns.flatMap((turn) => {
        const userContent = [turn.user.content, ...mediaMarkers(turn.user.attachments)]
          .filter(Boolean)
          .join('\n');
        return [
          `<|user_start|>${userContent}<|user_end|>`,
          ...turn.assistant.map((event) => (
            `<|assistant_start|>${event.text}<|assistant_end|>`
          )),
        ];
      });
      const result = [
        `thread_id: ${conversation.id}`,
        `thread_type: ${conversation.conversationType}`,
        `status: ${status}`,
        `model: ${conversation.model}`,
        `title: ${conversation.title}`,
        ...(pendingApprovals.flatMap((approval) => [
          '<|pending_approval_start|>',
          `id: ${approval.approvalId}`,
          `name: ${approval.toolName}`,
          `goal: ${approval.invocationSummary}`,
          '<|pending_approval_end|>',
        ])),
        ...renderedTurns,
      ].join('\n');
      return result;
    },
  },
  {
    name: 'chat_export_thread',
    description: 'Export an entire thread to a temporary folder for deep inspection: metadata.json, a delimited transcript.md, a structured transcript.json, and an attachments/ folder. The transcript captures every message with reasoning, full content, tool calls including complete arguments and results, errors, and media, using explicit BEGIN/END delimiters per block, and nothing is truncated. Use this only when chat_inspect_thread cannot provide the needed detail; it writes files to disk instead of returning the transcript inline, so read the returned files with read_file.',
    approval: 'never',
    canEditFile: false,
    canPerformDestructiveActions: false,
    inputSchema: {
      type: 'object',
      properties: {
        threadId: {
          type: 'string',
          description: 'The thread ID to export.',
        },
      },
      required: ['threadId'],
      additionalProperties: false,
    },
    execute: async ({ threadId }, { chatRunner, conversationId }) => {
      const conversation = getConversation(String(threadId));
      if (!conversation) throw new Error('The thread was not found.');
      if (conversation.isSideChat && !getConversation(conversationId)?.isSideChat) {
        throw new Error('Side chats are private to side-chat threads.');
      }

      const messages = getMessages(conversation.id);
      const exportedAt = new Date().toISOString();
      const exportDirectory = resolve(
        THREAD_EXPORT_DIRECTORY,
        `${exportedAt.replace(/[:.]/g, '-')}-${safeFileSegment(conversation.id, 'thread')}`,
      );
      const attachmentsDirectory = resolve(exportDirectory, 'attachments');
      await mkdir(attachmentsDirectory, { recursive: true });

      const attachmentManifest = [];
      let storedCount = 0;
      const store = async ({ path, base64, dataUrl, text, mime, name, kind }, fallbackName) => {
        let buffer = null;
        if (typeof path === 'string' && isAbsolute(path)) {
          try {
            buffer = await readFile(path);
          } catch {
            buffer = null;
          }
        }
        if (!buffer) {
          if (typeof text === 'string') buffer = Buffer.from(text, 'utf8');
          else if (typeof base64 === 'string') buffer = Buffer.from(base64, 'base64');
          else if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
            const comma = dataUrl.indexOf(',');
            if (comma >= 0) {
              const encoded = dataUrl.slice(comma + 1);
              buffer = dataUrl.slice(0, comma).endsWith(';base64')
                ? Buffer.from(encoded, 'base64')
                : Buffer.from(decodeURIComponent(encoded), 'utf8');
            }
          }
        }
        if (!buffer) return null;
        const index = String(storedCount + 1).padStart(4, '0');
        const baseName = safeFileSegment(name || fallbackName || kind || 'attachment', 'attachment');
        const subtype = typeof mime === 'string'
          ? mime.split('/')[1]?.split(';')[0]?.replace(/[^a-zA-Z0-9.-]/g, '').toLowerCase()
          : '';
        const extension = EXPORT_MIME_EXTENSIONS[mime] ?? (subtype ? `.${subtype}` : '.bin');
        const fileName = extname(baseName)
          ? `${index}-${baseName}`
          : `${index}-${baseName}${extension}`;
        await writeFile(resolve(attachmentsDirectory, fileName), buffer);
        storedCount += 1;
        const ref = `attachments/${fileName}`;
        attachmentManifest.push({ ref, kind: kind ?? null, mime: mime ?? null });
        return ref;
      };

      const exportedMessages = [];
      for (const message of messages) {
        const attachments = [];
        for (const attachment of message.attachments ?? []) {
          if (attachment.kind === 'context_marker') {
            attachments.push({
              kind: 'context_marker',
              label: attachment.label ?? attachment.name ?? null,
              text: attachment.text ?? '',
              ref: null,
            });
            continue;
          }
          const ref = await store(
            {
              path: attachment.path,
              base64: attachment.base64,
              dataUrl: attachment.dataUrl,
              text: attachment.text,
              mime: attachment.mime,
              name: attachment.name,
              kind: attachment.kind,
            },
            attachment.name,
          );
          attachments.push({
            kind: attachment.kind ?? null,
            name: attachment.name ?? null,
            mime: attachment.mime ?? null,
            ref,
          });
        }

        const segments = [];
        for (const segment of message.segments ?? []) {
          if (segment.type === 'reasoning' || segment.type === 'content') {
            segments.push({ type: segment.type, status: segment.status ?? null, text: segment.text ?? '' });
          } else if (segment.type === 'tool-call') {
            const mediaContent = [];
            for (const media of segment.mediaContent ?? []) {
              const inner = media.image_url ?? media.video_url ?? media.input_audio ?? media.file ?? {};
              const mediaDataUrl = typeof inner.url === 'string'
                ? inner.url
                : typeof inner.file_data === 'string' ? inner.file_data : undefined;
              const mediaMime = inner.mime
                ?? (typeof mediaDataUrl === 'string' ? mediaDataUrl.match(/^data:([^;,]+)/)?.[1] : undefined)
                ?? (media.input_audio ? `audio/${inner.format ?? 'mp3'}` : undefined);
              const ref = await store(
                { path: inner.path, base64: inner.data, dataUrl: mediaDataUrl, mime: mediaMime, name: inner.filename, kind: media.type },
                segment.name,
              );
              if (ref) mediaContent.push({ type: media.type ?? null, mime: mediaMime ?? null, ref });
            }
            segments.push({
              type: 'tool-call',
              name: segment.name ?? null,
              callId: segment.callId ?? null,
              status: segment.status ?? null,
              invocationGoal: segment.invocationGoal ?? '',
              requiresHumanApproval: segment.requiresHumanApproval ?? false,
              isMcp: segment.isMcp ?? false,
              mcpServerName: segment.mcpServerName ?? null,
              argumentsText: segment.argumentsText ?? '',
              hasResult: Object.hasOwn(segment, 'resultText'),
              resultText: Object.hasOwn(segment, 'resultText') ? segment.resultText : null,
              mediaContent,
            });
          } else if (segment.type === 'error') {
            segments.push({ type: 'error', code: segment.code ?? null, message: segment.message ?? '' });
          } else if (segment.type === 'context-compression') {
            segments.push({
              type: 'context-compression',
              inputTokens: segment.inputTokens ?? null,
              outputTokens: segment.outputTokens ?? null,
            });
          } else if (segment.type === 'provider-continuation') {
            segments.push({
              type: 'provider-continuation',
              round: segment.round ?? null,
              model: segment.model ?? null,
              items: segment.items ?? [],
            });
          } else {
            segments.push({ type: segment.type ?? 'unknown', status: segment.status ?? null });
          }
        }

        exportedMessages.push({
          id: message.id,
          role: message.role,
          status: message.status,
          hidden: Boolean(message.hidden),
          fromAgent: Boolean(message.fromAgent),
          model: message.model ?? null,
          createdAt: message.createdAt ?? null,
          updatedAt: message.updatedAt ?? null,
          content: message.content ?? '',
          attachments,
          segments,
        });
      }

      const status = chatRunner
        ? isThreadWaitingForInput(chatRunner, conversation.id)
          ? 'waiting_for_input'
          : chatRunner.semaphores?.waitSnapshot?.(conversation.id)
            ? 'sleeping'
            : chatRunner.runs?.has?.(conversation.id) ? 'running' : 'idle'
        : 'unknown';
      const roleOf = conversation.isSideChat ? 'side_chat'
        : conversation.isSubagent ? 'subagent'
          : conversation.isRubberDuck ? 'rubber_duck'
            : conversation.isBot ? 'bot' : 'orchestrator';
      const assistantCount = exportedMessages.filter((message) => message.role === 'assistant').length;
      const userCount = exportedMessages.filter((message) => message.role === 'user').length;
      const systemCount = exportedMessages.filter((message) => message.role === 'system').length;

      const metadata = {
        exportedAt,
        thread: {
          id: conversation.id,
          title: conversation.title,
          model: conversation.model,
          conversationType: conversation.conversationType,
          role: roleOf,
          status,
          createdBy: conversation.createdBy,
          projectPath: conversation.projectPath,
          parentConversationId: conversation.parentConversationId,
          initialPrompt: conversation.initialPrompt,
          orchestrationMode: conversation.orchestrationMode,
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
          archivedAt: conversation.archivedAt,
          goal: conversation.goal
            ? {
              specification: conversation.goal.specification,
              status: conversation.goal.status,
              resultSummary: conversation.goal.resultSummary ?? null,
            }
            : null,
          tasks: listTasks(conversation.id),
        },
        counts: {
          messages: exportedMessages.length,
          assistant: assistantCount,
          user: userCount,
          system: systemCount,
          attachments: storedCount,
        },
        attachments: attachmentManifest,
        files: [
          'metadata.json',
          'transcript.md',
          'transcript.json',
          ...(storedCount > 0 ? ['attachments/'] : []),
        ],
      };

      const rule = '='.repeat(80);
      const transcriptLines = [
        `# Thread export \u2014 ${conversation.title ?? '(untitled)'}`,
        '',
        `thread_id: ${conversation.id}`,
        `type: ${conversation.conversationType} (role=${roleOf})`,
        `model: ${conversation.model ?? '(unknown)'}`,
        `status: ${status}`,
        `project: ${conversation.projectPath}`,
        `created: ${conversation.createdAt ?? '(unknown)'} | updated: ${conversation.updatedAt ?? '(unknown)'}`,
        `messages: ${exportedMessages.length} | attachments: ${storedCount}`,
        `exported: ${exportedAt}`,
      ];
      exportedMessages.forEach((message, index) => {
        const number = index + 1;
        transcriptLines.push(
          '',
          rule,
          `MESSAGE ${number}/${exportedMessages.length} \u2014 role=${message.role} status=${message.status}`
            + (message.hidden ? ' hidden=true' : '')
            + (message.fromAgent ? ' fromAgent=true' : ''),
          `id=${message.id}${message.model ? ` model=${message.model}` : ''} created=${message.createdAt ?? '(unknown)'}`,
          rule,
        );
        if (message.attachments.length > 0) {
          transcriptLines.push('----- BEGIN ATTACHMENTS -----');
          for (const attachment of message.attachments) {
            transcriptLines.push(attachment.kind === 'context_marker'
              ? `- [context_marker] ${attachment.label ?? ''}${attachment.text ? ` :: ${attachment.text}` : ''}`
              : `- [${attachment.kind ?? 'file'}] ${attachment.name ?? ''}${attachment.mime ? ` (${attachment.mime})` : ''} -> ${attachment.ref ?? '(not stored)'}`);
          }
          transcriptLines.push('----- END ATTACHMENTS -----', '');
        }
        if (message.segments.length === 0 && message.content) {
          transcriptLines.push('----- BEGIN CONTENT -----', message.content, '----- END CONTENT -----', '');
        }
        for (const segment of message.segments) {
          if (segment.type === 'reasoning') {
            transcriptLines.push('----- BEGIN REASONING -----', segment.text, '----- END REASONING -----', '');
          } else if (segment.type === 'content') {
            transcriptLines.push('----- BEGIN CONTENT -----', segment.text, '----- END CONTENT -----', '');
          } else if (segment.type === 'tool-call') {
            transcriptLines.push(
              `----- BEGIN TOOL CALL: ${segment.name ?? 'tool'} -----`,
              `callId=${segment.callId ?? ''} status=${segment.status ?? ''} approvalRequired=${segment.requiresHumanApproval ? 'true' : 'false'} mcp=${segment.isMcp ? 'true' : 'false'}${segment.mcpServerName ? ` server=${segment.mcpServerName}` : ''}`,
            );
            if (segment.invocationGoal) transcriptLines.push(`goal: ${segment.invocationGoal}`);
            transcriptLines.push(
              '[arguments]',
              segment.argumentsText ? segment.argumentsText : '(empty)',
              `[result${segment.hasResult ? `: status=${segment.status ?? 'completed'}` : ''}]`,
              segment.hasResult ? String(segment.resultText ?? '') : '(no result captured)',
            );
            if (segment.mediaContent.length > 0) {
              transcriptLines.push('[media]');
              for (const media of segment.mediaContent) {
                transcriptLines.push(`- ${media.ref}${media.mime ? ` (${media.mime})` : ''}`);
              }
            }
            transcriptLines.push(`----- END TOOL CALL: ${segment.name ?? 'tool'} -----`, '');
          } else if (segment.type === 'error') {
            transcriptLines.push('----- BEGIN ERROR -----', `code=${segment.code ?? ''}`, segment.message ?? '', '----- END ERROR -----', '');
          } else if (segment.type === 'context-compression') {
            transcriptLines.push(`----- CONTEXT COMPRESSION ----- (inputTokens=${segment.inputTokens ?? ''} outputTokens=${segment.outputTokens ?? ''})`, '');
          } else if (segment.type === 'provider-continuation') {
            transcriptLines.push(`----- PROVIDER CONTINUATION ----- (round=${segment.round ?? ''} model=${segment.model ?? ''})`, '');
          } else {
            transcriptLines.push(`----- SEGMENT: ${segment.type} -----`, '');
          }
        }
        transcriptLines.push(`(end of message ${number})`);
      });

      await writeFile(resolve(exportDirectory, 'metadata.json'), JSON.stringify(metadata, null, 2), 'utf8');
      await writeFile(
        resolve(exportDirectory, 'transcript.json'),
        JSON.stringify({ threadId: conversation.id, exportedAt, messages: exportedMessages }, null, 2),
        'utf8',
      );
      await writeFile(resolve(exportDirectory, 'transcript.md'), `${transcriptLines.join('\n')}\n`, 'utf8');

      return [
        `Exported thread ${conversation.id} to:`,
        exportDirectory,
        '',
        `Files: metadata.json, transcript.md, transcript.json${storedCount > 0 ? `, attachments/ (${storedCount} file${storedCount === 1 ? '' : 's'})` : ''}`,
        `Messages: ${exportedMessages.length} (assistant ${assistantCount}, user ${userCount}, system ${systemCount})`,
        'transcript.md uses BEGIN/END-delimited blocks for reasoning, content, tool calls (with full arguments and results), and errors; transcript.json has the same data structured. Read them with read_file.',
      ].join('\n');
    },
  },
];
