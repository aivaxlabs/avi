import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { effectiveMediaSizeLimit } from '../shared/attachments.js';
import { resolveToolInvocationMeta } from '../shared/invocation-meta.js';
import { SIDE_CHAT_QUICK_COMPRESSION_MARGIN } from './chat/constants.js';
import { compactOldToolResults, countMessageContext } from './context-usage.js';
import { formatCheckpoint } from './chat/compaction-snapshots.js';
import {
  createConversation,
  forkConversation,
  getCheckpointSnapshots,
  getConversation,
  getMessages,
  insertMessage,
  listSubagents,
  listTasks,
  messageToApiBlocks,
  updateConversation,
} from './database.js';
import { CLIENT_TOOLS, decorateToolsForInvocation, normalizeQuestions } from './client-tools.js';
import { configureGenerationTools } from './tools/media-models.js';
import { redactSecrets, redactSupervisionText, resolveSecretPlaceholders } from './tools/secret-vault.js';
import { formatQuestionAnswers } from '../shared/questions.js';
import { applySubagentModelSchema } from './default-models.js';
import { normalizeAttachmentsForModel } from './files.js';
import { StreamAccumulator } from './streaming.js';
import { composeToolsWithPlugins } from './tool-composition.js';
import { mapToolCalls } from './tool-concurrency.js';
import { parseToolInvocation } from './tools/invocation.js';
import {
  minifyToolOutputJson,
  toolOutputLimitForTool,
  truncateToolOutput,
} from './tool-output.js';
import { traceError, traceVerbose } from './trace-log.js';

const QUICK_QUESTION_TOOL_NAMES = new Set([
  'file_search',
  'read_file',
  'read_media_file',
  'read_url',
  'web_search',
  'memory_search',
  'chat_list_folders',
  'chat_list_threads',
  'chat_inspect_thread',
  'bots_read_activity',
]);
const QUICK_QUESTION_SOURCES = new Set(['chat', 'files', 'git-review', 'goal']);
const QUICK_QUESTION_MARKER_LIMIT = 60_000;
const QUICK_QUESTION_FILE_LIMIT = 40_000;
const QUICK_QUESTION_DIRECTORY_LIMIT = 200;

const escapeXml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

const truncateContext = (text, limit) => (text.length > limit
  ? `${text.slice(0, limit)}\n[... ${text.length - limit} chars omitted; read the source for the rest]`
  : text);

export class QuickChatRunner {
  constructor({
    registry,
    mcpManager,
    chatRunner,
    getPreferences,
    getPluginTools = () => [],
    getPluginContext = () => ({}),
    getBotManager = () => null,
    sendEvent,
    stopBackgroundTasks,
  }) {
    this.registry = registry;
    this.mcpManager = mcpManager;
    this.chatRunner = chatRunner;
    this.getPreferences = getPreferences;
    this.getPluginTools = getPluginTools;
    this.getPluginContext = getPluginContext;
    this.getBotManager = getBotManager;
    this.sendEvent = sendEvent;
    this.stopBackgroundTasks = stopBackgroundTasks;
    this.sessions = new Map();
    this.pendingQuestions = new Map();
  }

  createSession({ model = null } = {}) {
    const id = randomUUID();
    this.sessions.set(id, {
      id,
      messages: [],
      run: null,
      model: model ?? this.resolveInitialModel(),
      reasoningEffort: this.getPreferences().defaultModels?.quickChat?.reasoningEffort ?? null,
      tasks: [],
      goal: null,
    });
    return this.state(id);
  }

  async createQuestionSession({
    source,
    workspacePath,
    threadId,
    messageId,
    botId,
    attachments = [],
    model = null,
  } = {}, { ultraScout = false, creativeScoutInstructions, planningContext } = {}) {
    if (!ultraScout && !QUICK_QUESTION_SOURCES.has(source)) throw new Error('Unsupported Quick question source.');
    const workspaceStat = isAbsolute(String(workspacePath ?? ''))
      ? await stat(workspacePath).catch(() => null)
      : null;
    const workspace = workspaceStat?.isDirectory() ? workspacePath : homedir();
    const markers = await Promise.all(attachments
      .filter((attachment) => attachment?.kind === 'context_marker' && typeof attachment.text === 'string')
      .slice(0, 4)
      .map(async (attachment) => ({
        id: randomUUID(),
        kind: 'context_marker',
        markerType: String(attachment.markerType ?? 'citation'),
        name: String(attachment.name ?? 'Context'),
        size: 0,
        ...(typeof attachment.filepath === 'string' ? { filepath: attachment.filepath } : {}),
        text: truncateContext(
          `${attachment.text}${await this.previewQuestionTarget(attachment)}`,
          QUICK_QUESTION_MARKER_LIMIT,
        ),
      })));
    const sourceConversation = (ultraScout || ['chat', 'goal'].includes(source)) && typeof threadId === 'string' && threadId
      ? getConversation(threadId)
      : null;
    const sourceMessages = sourceConversation ? getMessages(sourceConversation.id) : [];
    const goal = source === 'goal' ? sourceConversation?.goal : null;
    if (source === 'goal') {
      if (!['active', 'paused'].includes(goal?.status)) throw new Error('This thread does not have an active Goal.');
      messageId = sourceMessages.findLast((message) => (
        !message.hidden
        && ['user', 'assistant'].includes(message.role)
        && !['queued', 'steered'].includes(message.status)
      ))?.id ?? null;
      const elapsedSeconds = Math.floor((goal.activeElapsedMs + (
        goal.status === 'active' && goal.resumedAt
          ? Math.max(0, Date.now() - new Date(goal.resumedAt).getTime())
          : 0
      )) / 1000);
      const tasks = listTasks(sourceConversation.id);
      const subagents = listSubagents(sourceConversation.id);
      markers.unshift({
        id: randomUUID(),
        kind: 'context_marker',
        markerType: 'goal_progress_context',
        name: 'Goal progress',
        size: 0,
        text: truncateContext([
          '<goal_progress_context>',
          `Specification: ${goal.specification}`,
          `Status: ${goal.status} (revision ${goal.revision})`,
          `Started at: ${goal.startedAt}; now: ${new Date().toISOString()}`,
          `Active time: ${Math.floor(elapsedSeconds / 3600)}h ${Math.floor((elapsedSeconds % 3600) / 60)}m ${elapsedSeconds % 60}s`,
          `Tokens transacted (assistant input + output): ${goal.tokensTransacted ?? 0}`,
          `Running now: ${this.chatRunner?.runs?.has(sourceConversation.id) ? 'yes' : 'no'}`,
          `Tasks (${tasks.filter((task) => task.done).length}/${tasks.length} done):`,
          ...tasks.map((task) => `- [${task.done ? 'x' : ' '}] ${task.title}${task.status && task.status !== 'pending' ? ` (${task.status})` : ''}${task.result ? ` — ${task.result}` : ''}`),
          `Sub-agents (${subagents.length}):`,
          ...subagents.map((subagent) => `- ${subagent.title}: ${this.chatRunner?.runs?.has(subagent.id) ? 'working' : 'not running'}`),
          '</goal_progress_context>',
          'This is a Goal progress check from the user. Do not call any tools and do not continue the Goal. Answer only from the thread history above and this context, in the language of the thread, with these sections:',
          '1. Progress: an estimated completion percentage.',
          '2. Estimated time to completion, extrapolated from active time, tokens, and work remaining.',
          '3. Currently doing.',
          '4. Done so far.',
          '5. Remaining.',
          '6. Difficulties or blockers.',
          'Keep each section short. When an estimate is uncertain, say so briefly.',
        ].join('\n'), QUICK_QUESTION_MARKER_LIMIT),
      });
    }
    const throughIndex = typeof messageId === 'string' && messageId
      ? sourceMessages.findIndex((message) => message.id === messageId)
      : -1;
    const checkpointIndex = sourceConversation?.checkpointMessageId
      ? sourceMessages.findIndex((message) => message.id === sourceConversation.checkpointMessageId)
      : -1;
    const checkpointBoundary = checkpointIndex >= 0 && checkpointIndex <= throughIndex;
    const sourceHistory = throughIndex < 0 ? [] : [
      ...(checkpointBoundary && sourceConversation.contextCheckpoint
        ? [{
          role: 'user',
          content: formatCheckpoint(sourceConversation.contextCheckpoint, getCheckpointSnapshots(sourceConversation.id)),
          attachments: [],
        }]
        : []),
      ...sourceMessages
        .slice(checkpointBoundary ? checkpointIndex + 1 : 0, throughIndex + 1)
        .filter((message) => !message.hidden && ['user', 'assistant'].includes(message.role))
        .filter((message) => (
          ['completed', 'sent', 'aborted'].includes(message.status) || message.id === messageId
        ))
        .map((message) => (
          message.status === 'streaming'
            ? {
                ...message,
                segments: (message.segments ?? []).filter((segment) => (
                  segment.type !== 'tool-call' || segment.resultText !== undefined
                )),
              }
            : message
        )),
    ];
    const state = this.createSession({ model });
    const sessionModel = this.registry.resolve(state.model)?.model;
    const contextLimit = sessionModel?.context?.input;
    const historyUsage = countMessageContext(sourceHistory.flatMap((message) => (
      messageToApiBlocks(message, sessionModel?.capabilities)
    )));
    const historyTokens = (
      historyUsage.messagesCharacters
      + historyUsage.toolResultCharacters
      + historyUsage.otherCharacters
    ) / 4;
    const compression = contextLimit && historyTokens / contextLimit
      > this.getPreferences().tuning.automaticCompactionThreshold - SIDE_CHAT_QUICK_COMPRESSION_MARGIN
      ? new Map(compactOldToolResults(sourceHistory).updates.map((update) => [update.id, update.segments]))
      : new Map();
    const history = sourceHistory.map((message) => (
      compression.has(message.id) ? { ...message, segments: compression.get(message.id) } : message
    ));
    const contextAttributes = Object.entries({
      'thread-id': threadId,
      'message-id': history.length > 0 ? messageId : null,
      'bot-id': botId,
    })
      .filter(([, value]) => typeof value === 'string' && value)
      .map(([name, value]) => ` ${name}="${escapeXml(value)}"`)
      .join('');
    this.sessions.get(state.id).question = {
      workspacePath: workspace,
      history,
      sourceThreadId: history.length > 0 ? sourceConversation.id : null,
      sourceMessageId: history.length > 0 ? messageId : null,
      toolsDisabled: source === 'goal',
      ultraScout,
      creativeScoutInstructions,
      planningContext,
      attachments: [{
        id: randomUUID(),
        kind: 'context_marker',
        markerType: ultraScout ? 'ultra_scout_context' : 'quick_question_context',
        name: ultraScout ? 'Ultra scout context' : 'Quick question context',
        size: 0,
        text: ultraScout
          ? [
            `<ultra_scout_context workspace="${escapeXml(workspace)}"${contextAttributes}>`,
            creativeScoutInstructions
              ? 'Explore read-only for the creative appendix. Use earlier messages only as context. Do not continue the task or repeat earlier tool calls.'
              : history.length > 0
                ? 'The messages before this one are the source thread history through the request that started Ultra mode. Explore read-only and produce the Ultra map for that request. Do not continue the source thread\'s task. Earlier tool calls belong to the source thread, not to this session.'
                : 'The source thread history is unavailable. Inspect the source thread with chat_inspect_thread, then explore read-only and produce the Ultra map for its latest request.',
            '</ultra_scout_context>',
          ].join('\n')
          : history.length > 0
          ? [
            `<quick_question_context source="${source}" workspace="${escapeXml(workspace)}"${contextAttributes}>`,
            source === 'goal'
              ? 'This is a Quick question about the source thread\'s Goal. The messages before this one are the source thread history through its latest message, which may still be in progress. Do not continue the source thread\'s task. Earlier tool calls belong to the source thread, not to this session.'
              : 'This is a Quick question. The messages before this one are the source thread history through the message where the user selected the text below. Answer the question about that selection using this history; do not continue the source thread\'s task. Earlier tool calls belong to the source thread, not to this session.',
            '</quick_question_context>',
          ].join('\n')
          : `<quick_question_context source="${source}" workspace="${escapeXml(workspace)}"${contextAttributes} />`,
      }, ...markers],
    };
    return state;
  }

  async previewQuestionTarget(attachment) {
    const path = attachment.filepath;
    if (!isAbsolute(String(path ?? ''))) return '';
    if (attachment.markerType === 'directory_reference') {
      const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
      if (!entries) return '';
      const names = entries
        .map((entry) => `${entry.name}${entry.isDirectory() ? '/' : ''}`)
        .sort((left, right) => left.localeCompare(right));
      return [
        `\n<directory-listing path="${escapeXml(path)}" entries="${names.length}">`,
        ...names.slice(0, QUICK_QUESTION_DIRECTORY_LIMIT),
        ...(names.length > QUICK_QUESTION_DIRECTORY_LIMIT ? ['[... more entries omitted]'] : []),
        '</directory-listing>',
      ].join('\n');
    }
    if (attachment.markerType !== 'file_reference') return '';
    const fileStat = await stat(path).catch(() => null);
    if (!fileStat?.isFile() || fileStat.size > 4 * QUICK_QUESTION_FILE_LIMIT) return '';
    const buffer = await readFile(path).catch(() => null);
    if (!buffer || buffer.subarray(0, 8192).includes(0)) return '';
    return `\n<file-content path="${escapeXml(path)}">\n${
      truncateContext(buffer.toString('utf8'), QUICK_QUESTION_FILE_LIMIT)
    }\n</file-content>`;
  }

  forkQuestion(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session?.question) throw new Error('Quick question session is no longer available.');
    if (session.run) throw new Error('Wait for the answer to finish before forking.');
    const firstQuestion = session.messages.find((message) => message.role === 'user')?.content ?? '';
    if (!firstQuestion) throw new Error('Ask a question before forking.');
    const title = firstQuestion.length > 80 ? `${firstQuestion.slice(0, 77)}...` : firstQuestion;
    const forked = session.question.sourceMessageId
      ? forkConversation(session.question.sourceThreadId, {
        throughMessageId: session.question.sourceMessageId,
      })?.conversation
      : null;
    const conversation = forked
      ? updateConversation(forked.id, { title, model: session.model, titleStatus: 'generated' })
      : createConversation({
        title,
        model: session.model,
        projectPath: session.question.workspacePath,
        titleStatus: 'generated',
      });
    const now = Math.max(
      Date.now(),
      ...getMessages(conversation.id).map((message) => Date.parse(message.createdAt) + 1),
    );
    session.messages.forEach((message, index) => insertMessage({
      ...message,
      id: randomUUID(),
      conversationId: conversation.id,
      reasoningEffort: session.reasoningEffort,
      createdAt: new Date(now + index).toISOString(),
    }));
    this.close(sessionId);
    return conversation;
  }

  state(id) {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Quick chat session is no longer available.');
    return {
      id,
      model: session.model,
      reasoningEffort: session.reasoningEffort,
      messages: session.messages,
      running: Boolean(session.run),
    };
  }

  async send({ sessionId, text = '', attachments = [], model, reasoningEffort }) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Quick chat session is no longer available.');
    if (session.run) throw new Error('Wait for the current response to finish.');

    const selection = this.registry.resolve(model || session.model);
    if (!selection) throw new Error('Choose an available model before sending a message.');
    const normalizedAttachments = await normalizeAttachmentsForModel(
      attachments,
      selection.model.capabilities,
      effectiveMediaSizeLimit(selection.model, this.getPreferences().tuning),
    );
    if (!text.trim() && normalizedAttachments.length === 0) {
      throw new Error('Write a message or attach a file.');
    }

    const modelChanged = session.model !== selection.model.id;
    session.model = selection.model.id;
    session.reasoningEffort = reasoningEffort === undefined
      ? modelChanged ? null : session.reasoningEffort
      : reasoningEffort;
    const questionContext = session.question && !session.messages.length
      ? session.question.attachments
      : [];
    const userMessage = this.createMessage({
      role: 'user',
      model: session.model,
      content: text.trim(),
      attachments: [...questionContext, ...normalizedAttachments],
      status: 'sent',
    });
    session.messages.push(userMessage);
    this.emit(sessionId, { type: 'message', message: userMessage });
    session.completion = this.run(session, selection);
    return { message: userMessage, model: session.model };
  }

  async invoke({ text, model, reasoningEffort, ultraScout = null, readOnlyDirectory = null, signal = null, onProgress = null }) {
    const { id } = ultraScout
      ? await this.createQuestionSession({ ...ultraScout, model }, {
          ultraScout: true,
          creativeScoutInstructions: ultraScout.creativeScoutInstructions,
          planningContext: ultraScout.planningContext,
        })
      : this.createSession({ model });
    const session = this.sessions.get(id);
    session.readOnlyDirectory = readOnlyDirectory;
    session.headless = true;
    session.onProgress = onProgress;
    const stop = () => this.stop(id);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      if (signal?.aborted) throw new Error('The response was stopped.');
      await this.send({ sessionId: id, text, model, reasoningEffort });
      if (signal?.aborted) stop();
      await session.completion;
      return session.messages.at(-1);
    } finally {
      signal?.removeEventListener('abort', stop);
      this.close(id);
    }
  }

  stop(sessionId) {
    const session = this.sessions.get(sessionId);
    session?.run?.controller.abort(new Error('The response was stopped.'));
    return { stopped: Boolean(session?.run) };
  }

  close(sessionId) {
    this.stop(sessionId);
    this.stopBackgroundTasks?.(sessionId);
    this.sessions.delete(sessionId);
    for (const [questionId, pending] of this.pendingQuestions) {
      if (pending.sessionId !== sessionId) continue;
      pending.reject(new Error('The Quick chat window was closed.'));
      this.pendingQuestions.delete(questionId);
    }
  }

  questionActivity({ sessionId, questionId }) {
    const pending = this.pendingQuestions.get(questionId);
    if (!pending || pending.sessionId !== sessionId) return false;
    pending.resetAfkTimer();
    return true;
  }

  answerQuestion({ sessionId, questionId, answers, cancelled = false }) {
    const pending = this.pendingQuestions.get(questionId);
    if (!pending || pending.sessionId !== sessionId) return false;
    this.pendingQuestions.delete(questionId);
    pending.resolve({ answers, cancelled });
    return true;
  }

  async run(session, selection) {
    const controller = new AbortController();
    const accumulator = new StreamAccumulator();
    const assistantMessage = this.createMessage({
      role: 'assistant',
      model: session.model,
      content: '',
      segments: [],
      status: 'streaming',
    });
    const run = { controller, accumulator, assistantMessage };
    session.run = run;
    session.messages.push(assistantMessage);
    this.emit(session.id, { type: 'message', message: assistantMessage });
    this.emit(session.id, { type: 'run-state', running: true });

    const requestStartedAt = Date.now();
    traceVerbose('quick-chat.request-start', {
      thread_id: session.id,
      model: selection.model.modelId,
      provider_id: selection.model.providerId,
      message_count: session.messages.length - 1,
    });

    try {
      const question = Boolean(session.question || session.readOnlyDirectory);
      const ultraScout = Boolean(session.question?.ultraScout);
      const permissionMode = question ? 'read_only' : 'full_access';
      const workspacePath = session.question?.workspacePath ?? session.readOnlyDirectory ?? homedir();
      const mcpRuntime = this.mcpManager && !question
        ? await this.mcpManager.ensureWorkspace(workspacePath, controller.signal)
        : { tools: [], instructions: [] };
      const models = this.registry.listModels();
      const preferences = this.getPreferences();
      const aivax = preferences.aivax;
      const pluginTools = this.getPluginTools();
      const providerContributionContext = {
        model: selection.model,
        conversation: null,
        workspacePath,
      };
      const selectedProviderTools = selection.provider
        .getContributions(providerContributionContext)
        .tools;
      const selectedProviderToolNames = new Set(selectedProviderTools.map((tool) => tool.name));
      const providerTools = [
        ...selectedProviderTools,
        ...(this.registry.listGlobalTools?.(providerContributionContext) ?? [])
          .filter((tool) => !selectedProviderToolNames.has(tool.name)),
      ];
      const coreTools = configureGenerationTools(CLIENT_TOOLS, aivax)
          .filter(() => !session.question?.toolsDisabled)
          .filter((tool) => !question || QUICK_QUESTION_TOOL_NAMES.has(tool.name))
          .filter((tool) => !session.headless || tool.name !== 'ask_question')
          .filter((tool) => ![
            'invoke_rubber_duck',
            'rubber_duck_ask_agent',
            'rubber_duck_submit_report',
            'dispatch_sidekick',
            'invoke_specialized_agent',
            'ultra_set_context',
            'get_goal_status',
            'notify_me',
            'set_goal_budget',
            'sleep_semaphore',
            'release_semaphore',
          ].includes(tool.name))
          .filter((tool) => (
            tool.name !== 'read_media_file'
            || selection.model.capabilities?.images
            || selection.model.capabilities?.video
            || selection.model.capabilities?.audio
            || selection.model.capabilities?.pdfFiles
            || (aivax?.connected && aivax.mediaDescriptionsEnabled)
          ))
          .filter((tool) => !['memory_search', 'memory_write', 'memory_delete'].includes(tool.name) || (
            aivax?.connected && aivax.memoryEnabled && aivax.memoryCollectionId
          ))
          .filter((tool) => tool.name !== 'web_search' || (
            aivax?.connected && aivax.webSearchEnabled
          ))
          .filter((tool) => tool.name !== 'file_search' || (
            aivax?.connected
            && aivax.semanticGrepCollectionId
            && aivax.semanticGrepDirectories?.length > 0
          ))
          .map((tool) => {
            if (tool.name === 'read_media_file') {
              const supportedMedia = [
                selection.model.capabilities?.images && 'images',
                selection.model.capabilities?.video && 'videos',
                selection.model.capabilities?.audio && 'MP3 audio',
                selection.model.capabilities?.pdfFiles && 'PDF files',
              ].filter(Boolean);
              const fallbackDescription = aivax?.connected && aivax.mediaDescriptionsEnabled
                ? ' AIVAX Media Descriptions converts unsupported images, videos, audio, and PDFs to text and can be selected explicitly with read_mode.'
                : '';
              return {
                ...tool,
                description: supportedMedia.length > 0
                  ? `Read local ${supportedMedia.join(', ')} using the selected model multimodally.${fallbackDescription} Text files are not supported. Media already attached to the conversation is delivered to you directly; never call this tool on attachments already in context.`
                  : `Read local images, videos, audio, and PDFs as text using AIVAX Media Descriptions. Text files are not supported. Media already attached to the conversation is delivered to you directly; never call this tool on attachments already in context.`,
              };
            }
            if (['chat_create_thread', 'chat_spawn_subagent'].includes(tool.name)) {
              return {
                ...tool,
                inputSchema: applySubagentModelSchema(
                  tool,
                  models,
                  this.getPreferences().defaultModels,
                ),
              };
            }
            return tool;
          });
      const availableTools = decorateToolsForInvocation(
        question
          ? coreTools
          : composeToolsWithPlugins(
            coreTools,
            pluginTools,
            [...providerTools, ...mcpRuntime.tools],
          ),
        permissionMode,
      );
      const blocks = [...(session.question?.history ?? []), ...session.messages]
        .filter((message) => message.id !== assistantMessage.id)
        .flatMap((message) => messageToApiBlocks(message, selection.model.capabilities));
      const messages = session.question?.creativeScoutInstructions && session.question.sourceThreadId
        ? JSON.parse(JSON.stringify(blocks, (_key, value) => (
          typeof value === 'string' ? redactSupervisionText(value, session.question.sourceThreadId) : value
        )))
        : blocks;
      const toolHistory = [];
      const turnStartedAt = Date.now();

      while (true) {
        const roundIndex = toolHistory.length;
        const roundSegmentStart = accumulator.segments.length;
        const turn = await selection.provider.stream({
          model: selection.model,
          messages,
          tools: availableTools,
          toolHistory,
          reasoningEffort: session.reasoningEffort,
          invocationContext: {
            conversationId: session.id,
            turnStartedAt,
            workspacePath,
            traceOperation: 'quick-chat',
            traceRound: roundIndex,
            mcpInstructions: mcpRuntime.instructions,
            ...this.getPluginContext(),
            permissionMode,
            orchestrationRole: 'orchestrator',
            quickChat: true,
            quickQuestion: question,
            ultraScout,
            creativeScoutInstructions: session.question?.creativeScoutInstructions,
            planningContext: session.question?.planningContext,
            tuning: preferences.tuning,
            aivax,
          },
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'request-connected') {
              accumulator.apply(event);
              return;
            }
            if (event.type === 'error') {
              traceError('quick-chat.stream-error', {
                thread_id: session.id,
                round: roundIndex,
                code: event.code,
                status: event.status,
                error: event.message,
              });
            }
            if (event.type === 'retry' && event.discardOutput) {
              accumulator.segments.splice(roundSegmentStart);
            }
            if (['content', 'reasoning', 'tool-call', 'item-complete', 'retry', 'retry-clear', 'error', 'usage'].includes(event.type)) {
              const eventTool = event.type === 'tool-call'
                ? availableTools.find((tool) => tool.name === event.name)
                : null;
              accumulator.apply(event.type === 'tool-call'
                ? {
                    ...event,
                    key: `round:${roundIndex}:${event.key ?? event.callId ?? 'tool'}`,
                    isMcp: Boolean(eventTool?.mcp),
                    mcpServerName: eventTool?.mcp?.serverName ?? null,
                  }
                : event);
              this.updateAssistant(session, assistantMessage, accumulator, 'streaming');
            }
          },
        });

        accumulator.apply({
          type: 'provider-continuation',
          round: roundIndex,
          model: selection.model.id,
          interface: selection.model.interface,
          items: turn.continuation,
        });
        this.updateAssistant(session, assistantMessage, accumulator, 'streaming');
        if (turn.toolCalls.length === 0) break;
        const results = await mapToolCalls(turn.toolCalls, async (toolCall) => {
          const tool = availableTools.find((item) => item.name === toolCall.name);
          let output;
          let mediaContent;
          let isError = false;
          let toolInput;
          try {
            const args = JSON.parse(toolCall.argumentsText || '{}');
            const { invocationGoal, requiresHumanApproval, approvalAlias, input } = parseToolInvocation(args, tool);
            toolInput = input;
            if (!tool) throw new Error(`Unknown tool: ${toolCall.name}.`);
            const metaNames = resolveToolInvocationMeta(tool);
            if (!invocationGoal) throw new Error(`Tool arguments must include ${metaNames.invocationGoal}.`);
            if (typeof requiresHumanApproval !== 'boolean') {
              throw new Error(`Tool arguments must include ${metaNames.requiresHumanApproval} as a boolean.`);
            }
            if (approvalAlias) {
              traceVerbose('tool.approval-normalized', {
                session_id: session.id,
                tool_name: tool.name,
                alias: approvalAlias,
              });
            }
            if (permissionMode === 'read_only' && requiresHumanApproval) {
              throw new Error('Read-only mode blocked this tool call because it requires approval.');
            }
            accumulator.apply({
              type: 'tool-call',
              key: `round:${roundIndex}:${toolCall.key ?? toolCall.callId}`,
              callId: toolCall.callId,
              name: toolCall.name,
              argumentsText: toolCall.argumentsText,
              replaceArguments: true,
              invocationGoal,
              requiresHumanApproval: false,
              isMcp: Boolean(tool.mcp),
              mcpServerName: tool.mcp?.serverName ?? null,
            });
            this.updateAssistant(session, assistantMessage, accumulator, 'streaming');
            const value = await this.executeTool(tool, resolveSecretPlaceholders(tool.name, input, session.id), {
              session,
              selection,
              models,
              workspacePath,
              permissionMode,
              signal: controller.signal,
            });
            if (Array.isArray(value?.attachments)) {
              for (const attachment of value.attachments) {
                if (!attachment || typeof attachment !== 'object') continue;
                const duplicate = assistantMessage.attachments.some((existing) => (
                  attachment.id && existing.id === attachment.id
                ) || (
                  attachment.path && existing.path === attachment.path
                ));
                if (!duplicate) assistantMessage.attachments.push(attachment);
              }
            }
            if (value && typeof value === 'object' && typeof value.output === 'string') {
              output = value.output;
              mediaContent = value.mediaContent;
            } else {
              output = typeof value === 'string' ? value : JSON.stringify(value);
            }
          } catch (error) {
            isError = true;
            output = `Error: ${error instanceof Error ? error.message : String(error)}`;
            traceError('quick-chat.tool-error', {
              thread_id: session.id,
              tool: toolCall.name,
              tool_type: tool?.mcp ? 'mcp' : 'application',
              round: roundIndex,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          output = redactSecrets(output, session.id);
          const outputLimit = toolOutputLimitForTool(
            tool,
            preferences.tuning.toolOutputLimit,
            toolInput,
          );
          output = truncateToolOutput(
            minifyToolOutputJson(output, outputLimit),
            outputLimit,
          );
          accumulator.apply({
            type: 'tool-result',
            callId: toolCall.callId,
            output,
            isError,
            mediaContent,
          });
          this.updateAssistant(session, assistantMessage, accumulator, 'streaming');
          return { callId: toolCall.callId, output, isError, mediaContent };
        });
        toolHistory.push({
          assistantContent: turn.assistantContent,
          reasoningContent: accumulator.segments
            .slice(roundSegmentStart)
            .filter((segment) => segment.type === 'reasoning')
            .map((segment) => segment.text ?? '')
            .join(''),
          continuation: turn.continuation,
          toolCalls: turn.toolCalls,
          results,
        });
      }

      this.updateAssistant(session, assistantMessage, accumulator, 'completed');
      traceVerbose('quick-chat.message-completed', {
        thread_id: session.id,
        model: selection.model.modelId,
        duration_ms: Date.now() - requestStartedAt,
        input_tokens: accumulator.usage?.inputTokens,
        output_tokens: accumulator.usage?.outputTokens,
        total_tokens: accumulator.usage?.totalTokens,
        cached_input_tokens: accumulator.usage?.cachedInputTokens,
        reasoning_tokens: accumulator.usage?.reasoningTokens,
        tokens_per_second: accumulator.usage?.tokensPerSecond,
      });
    } catch (error) {
      const stopped = controller.signal.aborted;
      if (!stopped) {
        traceError('quick-chat.run-error', {
          thread_id: session.id,
          duration_ms: Date.now() - requestStartedAt,
          code: error?.code,
          error: error instanceof Error ? error.message : String(error),
        });
        accumulator.apply({
          type: 'error',
          code: error?.code ?? 'quick_chat_error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      this.updateAssistant(session, assistantMessage, accumulator, stopped ? 'aborted' : 'error');
      if (!stopped) this.emit(session.id, {
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (session.run === run) session.run = null;
      this.emit(session.id, { type: 'run-state', running: false });
    }
  }

  async executeTool(tool, input, { session, selection, models, workspacePath, permissionMode, signal }) {
    if (tool.name === 'ask_question') {
      const result = await this.askQuestion(session.id, normalizeQuestions(input.questions), signal);
      if (result.cancelled) {
        if (result.afk) {
          return 'The user is away from keyboard (AFK) and did not answer before the inactivity timeout. No answers were collected. Decide whether to continue without the answers or stop.';
        }
        return 'Question cancelled; no answers were collected.';
      }
      return formatQuestionAnswers(result.answers);
    }
    if (tool.name === 'update_tasks') {
      session.tasks = input.tasks;
      return session.tasks.length === 0
        ? 'Task list cleared.'
        : `Task list updated: ${session.tasks.length} task(s).`;
    }
    if (tool.name === 'start_goal') {
      if (input.token_limit != null || input.time_limit_seconds != null) {
        throw new Error('Goal budgets require a persistent chat thread.');
      }
      if (session.goal && !['completed', 'blocked', 'cancelled'].includes(session.goal.status)) {
        throw new Error('An unfinished Quick chat Goal already exists.');
      }
      session.goal = {
        id: randomUUID(),
        specification: input.specification,
        status: 'active',
        startedAt: new Date().toISOString(),
      };
      return [
        'Goal started.',
        `ID: ${session.goal.id}`,
        `Status: ${session.goal.status}`,
        `Started: ${session.goal.startedAt}`,
        'Specification:',
        session.goal.specification,
      ].join('\n');
    }
    if (tool.name === 'update_goal_status') {
      if (!session.goal || session.goal.status !== 'active') {
        throw new Error('No active Quick chat Goal exists.');
      }
      session.goal = { ...session.goal, status: input.status, summary: input.summary };
      return [
        `Goal ${session.goal.status}.`,
        `ID: ${session.goal.id}`,
        'Summary:',
        session.goal.summary,
        `Started: ${session.goal.startedAt}`,
      ].join('\n');
    }
    if (tool.name === 'chat_spawn_subagent') {
      return this.spawnThread(input, session, models, workspacePath);
    }
    return tool.execute(input, {
      signal,
      workspacePath,
      chatRunner: this.chatRunner,
      botManager: this.getBotManager(),
      conversationId: session.id,
      model: selection.model.id,
      models,
      reasoningEffort: session.reasoningEffort,
      permissionMode,
      workMode: null,
      ultraMode: false,
      goal: null,
      tuning: this.getPreferences().tuning,
      aivax: this.getPreferences().aivax,
      defaultModels: this.getPreferences().defaultModels,
      capabilities: selection.model.capabilities,
      mediaSizeLimit: effectiveMediaSizeLimit(selection.model, this.getPreferences().tuning),
      userAttachments: session.messages
        .filter((message) => message.role === 'user')
        .flatMap((message) => message.attachments),
    });
  }

  async spawnThread(input, session, models, workspacePath) {
    const selectedModelId = input.model_name || session.model;
    if (!models.some((model) => model.id === selectedModelId)) {
      throw new Error(`Model "${selectedModelId}" is not configured.`);
    }
    const conversation = createConversation({
      title: 'Quick chat sub-agent',
      model: selectedModelId,
      projectPath: workspacePath,
      titleStatus: 'generated',
    });
    await this.chatRunner.send({
      conversationId: conversation.id,
      model: selectedModelId,
      text: String(input.prompt ?? '').trim(),
      attachments: [],
      reasoningEffort: input.reasoning_effort ?? session.reasoningEffort,
      permissionMode: 'approve_for_me',
    });
    return [
      'Sub-agent started.',
      `Thread ID: ${conversation.id}`,
      'Status: working',
    ].join('\n');
  }

  askQuestion(sessionId, questions, signal) {
    const timeoutSeconds = this.getPreferences().tuning.questionAfkTimeoutSeconds;
    const questionId = randomUUID();
    return new Promise((resolve, reject) => {
      let afkTimer = null;
      const clearAfkTimer = () => {
        if (afkTimer) {
          clearTimeout(afkTimer);
          afkTimer = null;
        }
      };
      const abort = () => {
        clearAfkTimer();
        this.pendingQuestions.delete(questionId);
        reject(signal.reason ?? new Error('Question was cancelled.'));
      };
      const finishAfk = () => {
        clearAfkTimer();
        this.pendingQuestions.delete(questionId);
        this.emit(sessionId, {
          type: 'question-cancelled',
          questionId,
          reason: 'afk',
        });
        resolve({ cancelled: true, afk: true, answers: [] });
      };
      const resetAfkTimer = () => {
        clearAfkTimer();
        if (timeoutSeconds === 0) return;
        afkTimer = setTimeout(finishAfk, timeoutSeconds * 1_000);
        if (typeof afkTimer.unref === 'function') afkTimer.unref();
      };
      signal.addEventListener('abort', abort, { once: true });
      this.pendingQuestions.set(questionId, {
        sessionId,
        resetAfkTimer,
        resolve: (value) => {
          clearAfkTimer();
          signal.removeEventListener('abort', abort);
          resolve(value);
        },
        reject,
      });
      resetAfkTimer();
      this.emit(sessionId, { type: 'question-request', questionId, questions });
    });
  }

  updateAssistant(session, message, accumulator, status) {
    Object.assign(message, {
      content: accumulator.content,
      segments: accumulator.segments,
      usage: accumulator.usage,
      status,
      updatedAt: new Date().toISOString(),
    });
    this.emit(session.id, { type: 'message', message: { ...message } });
    session.onProgress?.(message);
  }

  createMessage({ role, model, content, attachments = [], segments = [], status }) {
    const now = new Date().toISOString();
    return {
      id: randomUUID(),
      conversationId: null,
      role,
      model,
      content,
      attachments,
      segments,
      edits: [],
      status,
      hidden: false,
      createdAt: now,
      updatedAt: now,
      usage: null,
    };
  }

  resolveInitialSelection() {
    const models = this.registry.listModels();
    const configured = this.getPreferences().defaultModels?.quickChat;
    if (!configured?.modelId) {
      throw new Error('Choose a Quick chat model in Settings before opening a Quick chat.');
    }
    if (!models.some((model) => model.id === configured.modelId)) {
      throw new Error('The configured Quick chat model is unavailable. Choose another model in Settings.');
    }
    return {
      modelId: configured.modelId,
      reasoningEffort: configured.reasoningEffort ?? null,
    };
  }

  resolveInitialModel() {
    return this.resolveInitialSelection().modelId;
  }

  emit(sessionId, payload) {
    this.sendEvent(sessionId, { ...payload, sessionId });
  }
}
