import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { OrpcPeer, utf8Text, ORPC_PROTOCOL, ORPC_LIMITS } from '../shared/orpc.js';
import { clearBotImportantUnread, getConversation, markConversationAttentionSeen, remoteOperationStatements } from './database.js';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { Readable } from 'node:stream';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  LATEST_PROTOCOL_VERSION,
  ListToolsRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/sdk/types.js';
import WebSocket, { WebSocketServer } from 'ws';
import { answerTextFromTextualBlocks } from '../shared/textual-blocks.js';
import { CLIENT_TOOLS } from './client-tools.js';
import { applySubagentModelSchema } from './default-models.js';
import { activeProfile } from './profiles.js';
import { closeAtExpiry, WebDesktop } from './web-desktop.js';
import { startup } from './cli/options.js';
import { isOpenCodePath, OpenCodeTransport } from './remote-opencode.js';
import packageMetadata from '../../package.json' with { type: 'json' };

const REMOTE_TOOL_NAMES = new Set([
  'bots_list',
  'bots_read_activity',
  'chat_overview',
  'bots_create',
  'bots_update',
  'bots_delete',
  'bots_activate',
  'chat_list_folders',
  'chat_list_threads',
  'chat_create_thread',
  'chat_send_prompt',
  'chat_interrupt_thread',
  'chat_inspect_thread',
  'chat_export_thread',
  'task_scheduler_schedule_task',
  'task_scheduler_cancel_task',
  'task_scheduler_list_tasks',
  'task_scheduler_view_task',
  'task_scheduler_create_recurring_job',
  'task_scheduler_delete_recurring_job',
  'task_scheduler_list_recurring_jobs',
  'task_scheduler_view_recurring_job',
]);
const GLOBAL_RPC_METHODS = new Set([
  'rpc:discover',
  'shortcuts:list',
  'shortcuts:save',
  'remote:state',
  'app:update-state',
  'app:check-for-updates',
  'app:install-update',
  'models:list',
  'server:info',
  'bots:list',
  'bots:reorder',
  'bots:settings',
  'bots:save-settings',
  'bots:statistics',
  'bots:snooze',
  'bots:snooze-one',
  'bots:create',
  'bots:update',
  'bots:save-routines',
  'bots:save-instructions',
  'bots:delete',
  'bots:clear-thread',
  'bots:full-reset',
  'bots:activate',
  'conversations:list',
  'conversations:create',
  'conversations:update',
  'conversations:archive',
  'conversations:delete',
  'conversations:fork',
  'conversations:search',
  'conversations:set-tags',
  'composer-draft:get',
  'composer-draft:save',
  'folders:list',
  'folders:threads',
  'folders:save-color',
  'workspaces:get',
  'workspaces:save',
  'side-chats:list',
  'side-chats:create',
  'side-chats:close',
  'subagents:list',
  'rubber-ducks:list',
  'sidebar:status',
  'sidebar:mark-seen',
  'tags:list',
  'tags:save',
  'task-scheduler:list-tasks',
  'task-scheduler:view-task',
  'task-scheduler:schedule-task',
  'task-scheduler:cancel-task',
  'task-scheduler:delete-task',
  'task-scheduler:list-recurring-jobs',
  'task-scheduler:view-recurring-job',
  'task-scheduler:create-recurring-job',
  'task-scheduler:update-recurring-job',
  'task-scheduler:delete-recurring-job',
]);
const CONVERSATION_RPC_METHODS = new Set([
  'rpc:discover',
  'composer-state:get',
  'composer-state:save',
  'conversations:update',
  'conversations:messages',
  'conversations:tool-call-details',
  'conversations:context',
  'mentions:list',
  'context:commands',
  'files:diff',
  'attachments:read',
  'side-chats:list',
  'side-chats:create',
  'subagents:list',
  'rubber-ducks:list',
  'chat:send',
  'chat:replace-user-message',
  'chat:react',
  'chat:retry',
  'chat:expand-prompt',
  'chat:translate-prompt',
  'chat:resolve-approval',
  'chat:answer-question',
  'chat:question-activity',
  'chat:context-usage',
  'chat:statistics',
  'chat:compress-quick',
  'chat:compress',
  'chat:cancel-queued',
  'chat:snooze-delayed',
  'chat:send-queued-immediately',
  'chat:reorder-queued',
  'chat:run-semaphore-now',
  'chat:cancel-semaphore',
  'chat:stop',
  'tasks:list',
  'goals:start',
  'goals:change',
]);
const CONVERSATION_SCALAR_METHODS = new Set([
  'composer-state:get',
  'side-chats:list',
  'subagents:list',
  'rubber-ducks:list',
  'chat:run-semaphore-now',
  'chat:cancel-semaphore',
  'chat:stop',
  'tasks:list',
]);
const quickChatInvokeTool = {
  name: 'quick_chat_invoke',
  description: 'Run one Quick chat turn with the Quick chat tools and return its final answer. No session or thread is kept: the turn runs to completion and is discarded.',
  canEditFile: true,
  canPerformDestructiveActions: true,
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', minLength: 1, description: 'Message sent to Quick chat.' },
      model_name: { type: 'string', minLength: 1, description: 'Optional configured model ID. Defaults to the Quick chat model from Settings.' },
      reasoning_effort: { type: 'string', description: 'Optional reasoning effort supported by the model. Defaults to the Quick chat reasoning effort.' },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
  execute: async ({ prompt, model_name, reasoning_effort }, { quickChatRunner }) => {
    if (!quickChatRunner) throw new Error('Quick chat is not available.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is required.');
    const message = await quickChatRunner.invoke({
      text: prompt,
      model: model_name,
      reasoningEffort: reasoning_effort,
    });
    const error = message.segments.findLast((segment) => segment.type === 'error');
    if (message.status !== 'completed') throw new Error(error?.message ?? `Quick chat ended with status ${message.status}.`);
    return {
      text: answerTextFromTextualBlocks(message.content),
      model: message.model,
      toolCalls: message.segments
        .filter((segment) => segment.type === 'tool-call')
        .map((segment) => ({ name: segment.name, status: segment.status ?? 'completed' })),
      attachments: message.attachments.map(({ dataUrl, base64, text, ...metadata }) => metadata),
      usage: message.usage,
    };
  },
};
const remoteTools = [
  ...CLIENT_TOOLS.filter((tool) => REMOTE_TOOL_NAMES.has(tool.name)),
  quickChatInvokeTool,
];

function hasWaveAudio(buffer) {
  if (
    buffer.length < 44
    || buffer.toString('latin1', 0, 4) !== 'RIFF'
    || buffer.readUInt32LE(4) !== buffer.length - 8
    || buffer.toString('latin1', 8, 12) !== 'WAVE'
  ) return false;

  let hasFormat = false;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const tag = buffer.toString('latin1', offset, offset + 4);
    const length = buffer.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > buffer.length) return false;
    if (tag === 'fmt ') hasFormat = length >= 16;
    if (tag === 'data') return hasFormat && length > 0;
    offset += length + (length % 2);
  }
  return false;
}

function assertRemoteUploadSizes(attachments) {
  if (!Array.isArray(attachments)) return;
  for (const attachment of attachments) {
    let bytes = 0;
    if (attachment?.kind === 'input_audio') {
      const audio = typeof attachment.base64 === 'string' ? Buffer.from(attachment.base64, 'base64') : null;
      if (!audio?.length || attachment.dataUrl != null || attachment.text != null) {
        throw new Error('Audio attachments require base64 file content.');
      }
      bytes = audio.length;
      const wave = audio.toString('latin1', 0, 4) === 'RIFF';
      if (wave || attachment.format === 'wav' || attachment.mime === 'audio/wav') {
        if (
          attachment.format !== 'wav'
          || attachment.mime !== 'audio/wav'
          || attachment.size !== bytes
          || !hasWaveAudio(audio)
          || audio.toString('base64') !== attachment.base64
        ) {
          throw new Error('Invalid WAV attachment. Send a complete base64 WAV file with matching format, MIME and size.');
        }
      }
    } else if (typeof attachment?.text === 'string') bytes = Buffer.byteLength(attachment.text, 'utf8');
    else if (typeof attachment?.base64 === 'string') bytes = Buffer.from(attachment.base64, 'base64').length;
    else if (typeof attachment?.dataUrl === 'string') {
      const comma = attachment.dataUrl.indexOf(',');
      if (comma >= 0) bytes = attachment.dataUrl.slice(0, comma).endsWith(';base64')
        ? Buffer.from(attachment.dataUrl.slice(comma + 1), 'base64').length
        : Buffer.byteLength(decodeURIComponent(attachment.dataUrl.slice(comma + 1)), 'utf8');
    }
    if (bytes > 10 * 1024 * 1024) throw new Error('Each uploaded file must be 10 MB or smaller.');
  }
}
const REMOTE_MCP_INSTRUCTIONS = readFileSync(new URL('../prompts/mgmt-instructions.md', import.meta.url), 'utf8');
const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const MAX_OPENCODE_REQUEST_BODY_BYTES = 10 * 1024 * 1024;
const MAX_WEBSOCKET_PAYLOAD_BYTES = 1024 * 1024;
const SAFE_TUNNEL_HOST_PATTERN = /^[A-Za-z0-9._:\[\]-]{1,255}$/;
const RPC_PROTOCOL = ORPC_PROTOCOL;
const RPC_API_KEY_PROTOCOL_PREFIX = 'avi-api-key.';
const RPC_API_VERSION = 1;

const rpcError = (id, code, message, data) => ({
  error: { code, message, ...(data === undefined ? {} : { data }) },
});
const socketSend = (socket, value) => {
  const content = JSON.stringify({ eventId: crypto.randomUUID(), expiresAt: Date.now() + 180_000, params: value.params });
  socket.orpc.call(value.method.replace(':', '.'), new TextEncoder().encode(content)).catch((error) => {
    if (error?.code !== 'CANCELLED') socket.close?.(1013, 'Event delivery incomplete');
  });
};

function projectRemoteMessage(message) {
  if (!Array.isArray(message?.attachments)) return message;
  return {
    ...message,
    attachments: message.attachments.map(({ dataUrl, base64, text, ...metadata }) => metadata),
  };
}

const AVI_PAIRING_TTL_MS = 5 * 60_000;
const AVI_SESSION_TTL_MS = 30 * 86_400_000;

export class RemoteMcpServer {
  constructor({
    chatRunner,
    botManager,
    quickChatRunner = null,
    providerRegistry,
    getPreferences,
    getApiKeys,
    saveAviAppSession,
    pushStore,
    invokeApplicationRequest,
    getServerContextRoots,
    subscribeChatEvents,
    onSeen = () => {},
    resolveConversationProjectPath,
  }) {
    this.chatRunner = chatRunner;
    this.botManager = botManager;
    this.quickChatRunner = quickChatRunner;
    this.providerRegistry = providerRegistry;
    this.getPreferences = getPreferences;
    this.getApiKeys = getApiKeys;
    this.saveAviAppSession = saveAviAppSession;
    this.aviPairing = null;
    this.invokeApplicationRequest = invokeApplicationRequest;
    this.getServerContextRoots = getServerContextRoots;
    this.subscribeChatEvents = subscribeChatEvents;
    this.onSeen = onSeen;
    this.resolveConversationProjectPath = resolveConversationProjectPath;
    this.server = null;
    this.webSocketServer = null;
    this.port = null;
    this.completedUnseenConversationIds = new Set();
    this.rpcOperations = new Map();
    this.webDesktop = new WebDesktop({
      getPort: () => this.port,
      invoke: invokeApplicationRequest,
      validateUploads: assertRemoteUploadSizes,
    });
    this.openCode = new OpenCodeTransport({
      chatRunner,
      providerRegistry,
      getPreferences,
      getApiKeys,
      pushStore,
      pushEnabled: () => startup.openCode && this.running,
      isAuthorized: (authorization, pathApiKey) => this.isAuthorized(authorization, pathApiKey),
      invokeApplicationRequest,
      subscribeChatEvents,
      onSeen: (conversationId, idle) => {
        this.markSeen(conversationId, idle);
      },
      resolveConversationProjectPath,
      getPort: () => this.port,
      appVersion: packageMetadata.version,
    });
    this.subscribeChatEvents((event) => {
      if (event?.type !== 'run-state' || !event.conversationId) return;
      if (event.running || event.stoppedByUser) {
        this.completedUnseenConversationIds.delete(event.conversationId);
      } else if (!event.sleeping) {
        this.completedUnseenConversationIds.add(event.conversationId);
      }
    });
  }

  get running() {
    return Boolean(this.server);
  }

  async start(port) {
    if (this.server && this.port === port) return;
    const previousPort = this.port;
    if (this.server) await this.close();
    try {
      await this.listen(port);
    } catch (error) {
      if (previousPort !== null) await this.listen(previousPort);
      throw error;
    }
  }

  async listen(port) {
    const server = createServer(async (request, response) => {
      try {
        const requestUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
        const pathParts = requestUrl.pathname.split('/').filter(Boolean);
        const isOpenCode = isOpenCodePath(requestUrl.pathname);
        const hostAllowed = isOpenCode
          ? (this.isAllowedHost(request.headers.host) || SAFE_TUNNEL_HOST_PATTERN.test(String(request.headers.host ?? '')))
          : this.isAllowedHost(request.headers.host);
        if (!hostAllowed) {
          response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('Invalid Host header.');
          return;
        }
        if (pathParts[0] === 'mcp' && pathParts.length <= 2 && !this.isAuthorized(request.headers.authorization, pathParts[1])) {
          response.writeHead(401, {
            'content-type': 'text/plain; charset=utf-8',
            'www-authenticate': 'Bearer',
          });
          response.end('Unauthorized');
          return;
        }
        const maxBodyBytes = isOpenCode ? MAX_OPENCODE_REQUEST_BODY_BYTES : MAX_REQUEST_BODY_BYTES;
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > maxBodyBytes) {
            const error = new Error(`Request body exceeds ${Math.round(maxBodyBytes / (1024 * 1024))} MiB.`);
            error.status = 413;
            throw error;
          }
          chunks.push(chunk);
        }
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const abortController = new AbortController();
        const abortRequest = () => abortController.abort();
        response.once('close', abortRequest);
        const webRequest = new Request(requestUrl, {
          method: request.method,
          headers: request.headers,
          body,
          duplex: body ? 'half' : undefined,
          signal: abortController.signal,
        });
        const webResponse = await this.handleRequest(webRequest);
        if (response.destroyed || response.writableEnded) return;
        response.writeHead(webResponse.status, Object.fromEntries(webResponse.headers));
        if (!webResponse.body) {
          response.off('close', abortRequest);
          response.end();
          return;
        }
        response.flushHeaders?.();
        const readable = Readable.fromWeb(webResponse.body);
        await new Promise((resolveStream, rejectStream) => {
          const cleanup = () => {
            response.off('close', abortRequest);
            readable.off('error', onError);
            response.off('finish', onDone);
            response.off('close', onClose);
          };
          const onDone = () => {
            cleanup();
            resolveStream();
          };
          const onClose = () => {
            cleanup();
            readable.destroy();
            resolveStream();
          };
          const onError = (streamError) => {
            cleanup();
            if (abortController.signal.aborted || response.destroyed) {
              resolveStream();
              return;
            }
            rejectStream(streamError);
          };
          readable.once('error', onError);
          response.once('finish', onDone);
          response.once('close', onClose);
          readable.pipe(response);
        });
      } catch (error) {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        response.writeHead(error?.status ?? 500, { 'content-type': 'text/plain; charset=utf-8' });
        response.end(error instanceof Error ? error.message : String(error));
      }
    });
    const webSocketServer = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_WEBSOCKET_PAYLOAD_BYTES,
      handleProtocols: (protocols) => protocols.has(RPC_PROTOCOL) ? RPC_PROTOCOL : false,
    });
    server.on('upgrade', (request, socket, head) => {
      const url = URL.parse(request.url ?? '/', 'http://127.0.0.1');
      const route = url && this.resolveWebSocketRoute(url.pathname);
      const desktop = startup.browser && request.url === '/desktop/bridge';
      if (!this.isAllowedHost(request.headers.host) || (!route && !desktop)) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const offeredProtocols = String(request.headers['sec-websocket-protocol'] ?? '')
        .split(',')
        .map((protocol) => protocol.trim())
        .filter(Boolean);
      if (desktop) {
        this.webDesktop.upgrade(webSocketServer, request, socket, head, offeredProtocols);
        return;
      }
      const protocolApiKeys = offeredProtocols
        .filter((protocol) => protocol.startsWith(RPC_API_KEY_PROTOCOL_PREFIX))
        .map((protocol) => this.decodeProtocolApiKey(protocol))
        .filter((apiKey) => apiKey !== null);
      const authorization = request.headers.authorization;
      if (authorization?.startsWith('Bearer ')) protocolApiKeys.push(authorization.slice(7));
      const identity = this.authenticateRpc(protocolApiKeys);
      if (!identity || !offeredProtocols.includes(RPC_PROTOCOL)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        client.rpcIdentity = identity.digest;
        if (identity.aviKeyId) {
          client.aviKeyId = identity.aviKeyId;
          closeAtExpiry(client, identity.expiresAt, () => client.terminate());
        }
        if (route.type === 'global') this.attachGlobalSocket(client);
        else this.attachConversationSocket(client, route.conversationId);
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    this.server = server;
    this.webSocketServer = webSocketServer;
    this.port = server.address().port;
  }

  async close() {
    this.aviPairing = null;
    this.webDesktop.close();
    this.openCode?.closeStreams();
    const server = this.server;
    const webSocketServer = this.webSocketServer;
    this.server = null;
    this.webSocketServer = null;
    this.port = null;
    if (!server) return;
    for (const client of webSocketServer?.clients ?? []) client.terminate();
    webSocketServer?.close();
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections?.();
    });
  }

  async handleRequest(request) {
    const url = new URL(request.url);
    const pathParts = url.pathname.split('/').filter(Boolean);
    if (pathParts[0] === 'mcp' && pathParts.length <= 2) {
      if (!this.isAuthorized(request.headers.get('authorization'), pathParts[1])) return this.unauthorized();
      return this.handleMcpRequest(request);
    }
    if (pathParts[0] === 'desktop' && startup.browser) return this.webDesktop.handleRequest(request);
    if (url.pathname === '/rpc/pair') return this.exchangeAviAppCode(request);
    if (startup.openCode && isOpenCodePath(url.pathname)) {
      return this.handleOpenCodeRequest(request);
    }
    if (pathParts[0] === 'commands' && pathParts.length === 2) {
      if (!this.isAuthorized(request.headers.get('authorization'))) return this.unauthorized();
      return this.handleCommandRequest(request, url, decodeURIComponent(pathParts[1]));
    }
    if (this.resolveWebSocketRoute(url.pathname)) {
      return new Response('Upgrade Required', {
        status: 426,
        headers: { Upgrade: 'websocket' },
      });
    }
    return new Response('Not found', { status: 404 });
  }

  async handleCommandRequest(request, url, toolName) {
    if (request.method !== 'GET' && request.method !== 'POST') {
      return Response.json({ error: 'Method not allowed.' }, { status: 405, headers: { Allow: 'GET, POST' } });
    }

    const tool = remoteTools.find((item) => item.name === toolName);
    if (!tool) return Response.json({ error: `Unknown command: ${toolName}` }, { status: 404 });

    let args;
    if (request.method === 'POST') {
      const text = await request.text();
      try {
        args = text.trim() ? JSON.parse(text) : {};
      } catch {
        return Response.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        return Response.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
      }
    } else {
      const properties = tool.inputSchema?.properties ?? {};
      const jsonTypes = ['integer', 'number', 'boolean', 'object', 'array'];
      try {
        args = Object.fromEntries([...url.searchParams].map(([key, value]) => [
          key,
          jsonTypes.includes(properties[key]?.type) ? JSON.parse(value) : value,
        ]));
      } catch {
        return Response.json({ error: 'Query parameters of non-string types must be valid JSON values.' }, { status: 400 });
      }
    }

    try {
      const result = await tool.execute(args, this.toolContext());
      return Response.json(typeof result === 'string' ? { text: result } : result);
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
    }
  }

  toolContext() {
    return {
      chatRunner: this.chatRunner,
      botManager: this.botManager,
      quickChatRunner: this.quickChatRunner,
      conversationId: null,
      model: this.getPreferences().lastModel,
      models: this.providerRegistry.listModels(),
      defaultModels: this.getPreferences().defaultModels,
      workspacePath: homedir(),
    };
  }

  unauthorized() {
    return new Response('Unauthorized', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer' },
    });
  }

  resolveWebSocketRoute(pathname) {
    if (pathname === '/rpc') return { type: 'global' };
    const match = /^\/rpc\/conversations\/streams\/([^/]+)$/.exec(pathname);
    return match ? { type: 'conversation', conversationId: decodeURIComponent(match[1]) } : null;
  }

  attachGlobalSocket(socket) {
    this.attachRpcSocket(socket, {
      scope: 'global',
      methods: GLOBAL_RPC_METHODS,
      preparePayload: (method, payload) => {
        if (method === 'composer-draft:save') assertRemoteUploadSizes(payload?.attachments);
        return payload;
      },
    });
  }

  attachConversationSocket(socket, conversationId) {
    this.attachRpcSocket(socket, {
      scope: 'conversation',
      resource: conversationId,
      methods: CONVERSATION_RPC_METHODS,
      preparePayload: (method, payload) => this.prepareConversationPayload(method, payload, conversationId),
    });
    let sequence = 0;
    const unsubscribe = this.subscribeChatEvents((event) => {
      if (event?.conversationId !== conversationId) return;
      sequence += 1;
      socketSend(socket, {
        method: 'conversation:event',
        params: {
          sequence,
          conversationId,
          event: event.type === 'message' && event.message
            ? { ...event, message: projectRemoteMessage(event.message) }
            : event,
        },
      });
    });
    socket.once('close', unsubscribe);
    socket.once('error', unsubscribe);
    socketSend(socket, {
      method: 'conversation:ready',
      params: { sequence, conversationId, recoveryMethod: 'conversations:context' },
    });
  }

  attachRpcSocket(socket, { scope, resource = '', methods, preparePayload }) {
    const peer = new OrpcPeer({
      integrity: true,
      send: (frame) => socket.send(Buffer.from(frame)),
      isOpen: () => socket.readyState === WebSocket.OPEN,
      bufferedAmount: () => socket.bufferedAmount ?? 0,
      onError: (error) => socket.close?.(error.code === 'LIMIT' ? 1009 : 1002, error.code ?? 'PROTOCOL'),
      onClose: () => socket.close?.(1000, 'ORPC shutdown'),
      onRequest: async (wireMethod, bytes) => {
        let content;
        let request;
        try { content = utf8Text(bytes); request = JSON.parse(content); }
        catch { return JSON.stringify(rpcError(null, -32700, 'Invalid application JSON')); }
        if (!request || !/^[A-Za-z0-9_-]{16,64}$/.test(request.operationId)
          || !Number.isSafeInteger(request.expiresAt) || request.expiresAt < Date.now() || request.expiresAt > Date.now() + 240_000) {
          return JSON.stringify(rpcError(null, -32600, 'Invalid or expired operation token'));
        }
        const method = wireMethod.replace('.', ':');
        const id = createHash('sha256').update(JSON.stringify([socket.rpcIdentity, scope, resource, request.operationId])).digest('hex');
        const fingerprint = createHash('sha256').update(wireMethod).update('\n').update(content).digest('hex');
        remoteOperationStatements.prune.run(Date.now());
        const previous = remoteOperationStatements.find.get(id);
        if (previous) {
          if (previous.fingerprint !== fingerprint) return JSON.stringify(rpcError(null, -32600, 'Operation token conflict'));
          return this.rpcOperations.get(id) ?? previous.response ?? JSON.stringify(rpcError(null, 'OUTCOME_UNKNOWN', 'Operation was reserved but its outcome is unavailable; inspect application state before issuing a new operation.'));
        }
        const usage = remoteOperationStatements.usage.get();
        if (usage.count >= 4096 || usage.bytes >= ORPC_LIMITS.aggregateBytes || this.rpcOperations.size >= ORPC_LIMITS.concurrent) {
          return JSON.stringify(rpcError(null, 'LIMIT', 'Operation journal limit exceeded'));
        }
        remoteOperationStatements.reserve.run(id, fingerprint, request.expiresAt);
        const operation = this.executeRpcRequest({ method, params: request.params }, scope, methods, preparePayload)
          .then((response) => {
            let result = JSON.stringify(response);
            const bytes = Buffer.byteLength(result);
            if (bytes > ORPC_LIMITS.responseBytes || remoteOperationStatements.usage.get().bytes + bytes > ORPC_LIMITS.aggregateBytes) {
              result = JSON.stringify(rpcError(null, 'LIMIT', 'Operation completed but its result exceeds the journal limit; inspect application state.'));
            }
            remoteOperationStatements.complete.run(result, id);
            return result;
          }).finally(() => this.rpcOperations.delete(id));
        this.rpcOperations.set(id, operation);
        return operation;
      },
    });
    const dispatch = peer.onRequest;
    peer.onRequest = async (...args) => new TextEncoder().encode(await dispatch(...args));
    socket.orpc = peer;
    socket.on('message', (data, isBinary) => {
      if (!isBinary) { socket.close?.(1002, 'ORPC requires binary messages'); return; }
      peer.receive(data);
    });
    socket.once('close', () => peer.terminate());
    socket.once('error', () => peer.channelFailed());
  }

  async executeRpcRequest(request, scope, methods, preparePayload) {
    const validObject = request && typeof request === 'object' && !Array.isArray(request);
    if (
      !validObject
      || typeof request.method !== 'string'
      || (request.params !== undefined && (request.params === null || typeof request.params !== 'object'))
    ) return rpcError(request?.id, -32600, 'Invalid Request');
    if (!methods.has(request.method)) {
      return rpcError(request.id, -32601, 'Method not found');
    }
    if (request.method === 'rpc:discover') {
      return {
        result: this.rpcDiscovery(scope, methods),
      };
    }
    if (request.method === 'server:info') {
      try {
        return { result: await this.serverInfo() };
      } catch {
        return rpcError(request.id, -32603, 'Server information unavailable');
      }
    }
    if (request.method === 'models:list') {
      const preferences = this.getPreferences();
      return {
        result: {
          models: this.providerRegistry.listModels(),
          lastModel: preferences.lastModel ?? null,
          defaultModels: preferences.defaultModels ?? null,
          messageDeliveryMode: preferences.tuning?.messageDeliveryMode === 'steer' ? 'steer' : 'queue',
        },
      };
    }
    const rawPayload = request.params && !Array.isArray(request.params) && Object.hasOwn(request.params, 'payload')
      ? request.params.payload
      : request.params;
    try {
      if (request.method === 'sidebar:status') {
        return { result: this.sidebarStatus() };
      }
      if (request.method === 'sidebar:mark-seen') {
        const conversationId = rawPayload?.conversationId;
        if (typeof conversationId !== 'string' || !conversationId) {
          throw new Error('sidebar:mark-seen requires a conversationId string.');
        }
        this.markSeen(conversationId);
        this.onSeen(conversationId);
        return {
          result: { completedUnseenConversationIds: [...this.completedUnseenConversationIds] },
        };
      }
      const payload = preparePayload(request.method, rawPayload);
      let result = await this.invokeApplicationRequest(request.method, payload);
      if (request.method === 'context:commands') {
        result = result.filter((command) => command.type !== 'interceptor');
      }
      if (['conversations:messages', 'conversations:context'].includes(request.method)) {
        result = {
          ...result,
          ...(Array.isArray(result.messages) ? { messages: result.messages.map(projectRemoteMessage) } : {}),
          ...(result.queue ? {
            queue: {
              ...result.queue,
              steer: result.queue.steer.map(projectRemoteMessage),
              queued: result.queue.queued.map(projectRemoteMessage),
              delayed: result.queue.delayed?.map(projectRemoteMessage) ?? [],
            },
          } : {}),
        };
      }
      return { result };
    } catch (error) {
      return rpcError(request.id, -32603, 'Application request failed', {
        name: error?.name ?? 'Error',
        message: error instanceof Error ? error.message : String(error),
        ...(error?.code === undefined ? {} : { code: error.code }),
        ...(error?.status === undefined ? {} : { status: error.status }),
      });
    }
  }

  markSeen(conversationId, observedIdle = null) {
    const conversation = getConversation(conversationId);
    const idle = Date.parse(conversation?.lastMessageUpdatedAt);
    const viewed = Date.parse(conversation?.lastSeenAt);
    if (observedIdle !== null && (idle !== observedIdle || viewed >= observedIdle)) return;

    this.completedUnseenConversationIds.delete(conversationId);
    const seenAt = observedIdle === null ? undefined : new Date(observedIdle).toISOString();
    const advanced = markConversationAttentionSeen(conversationId, seenAt);
    clearBotImportantUnread(conversationId);

    if (advanced && Number.isFinite(idle) && !(viewed >= idle)) {
      this.openCode.publishSessionViewed(conversationId, idle);
    }
    if (observedIdle !== null) this.onSeen(conversationId);
  }

  async serverInfo() {
    const { activeId, profiles } = await this.invokeApplicationRequest('profiles:list');
    const { servers } = await this.invokeApplicationRequest('mcp:state');
    const skills = await Promise.all(this.getServerContextRoots().map(async ({ path, scope }) => {
      const { groups } = await this.invokeApplicationRequest('context:folder', path);
      const group = groups.find(({ id }) => id === 'skill');
      return group.items
        .filter(({ visibility }) => visibility === 'default')
        .map(({ title, userInvocable }) => ({ name: title, scope, userInvocable }));
    }));

    return {
      activeProfileId: activeId,
      profiles: profiles.map(({ id, name, color, running }) => ({ id, name, color, running })),
      mcpServers: servers
        .filter(({ scope }) => scope === 'global')
        .map(({ name, enabled, status, toolCount }) => ({ name, enabled, status, toolCount })),
      skills: skills.flat(),
    };
  }

  sidebarStatus() {
    const chatState = this.chatRunner.reloadSnapshot();
    return {
      runningConversationIds: [...new Set(chatState.conversationIds)],
      approvalPendingConversationIds: [...new Set(chatState.approvals.map((item) => item.conversationId))],
      inputPendingConversationIds: [...new Set(chatState.questions.map((item) => item.conversationId))],
      semaphoreWaitingConversationIds: [...new Set(chatState.semaphoreWaits.map((item) => item.conversationId))],
      completedUnseenConversationIds: [...this.completedUnseenConversationIds],
    };
  }

  rpcDiscovery(scope, methods) {
    return {
      appVersion: packageMetadata.version,
      profile: { id: activeProfile.id, name: activeProfile.name, color: activeProfile.color },
      webDesktop: startup.browser ? { path: '/desktop/', pairing: 'desktop-only', version: 1 } : null,
      versions: {
        core: 2,
        rpc: RPC_API_VERSION,
        mcp: {
          latest: LATEST_PROTOCOL_VERSION,
          supported: [...SUPPORTED_PROTOCOL_VERSIONS],
        },
      },
      scope,
      transport: { protocol: ORPC_PROTOCOL, framing: 'complete-frame', limits: ORPC_LIMITS },
      methods: [...methods].sort(),
      capabilities: scope === 'global'
        ? ['acknowledged-events', 'models', 'folders', 'conversations', 'bots', 'sidebar-status', 'tags', 'app-updates']
        : [
            'acknowledged-events',
            'conversation-events',
            'message-pagination',
            'tool-call-details',
            'mentions',
            'context-commands',
            'file-diffs',
            'attachment-chunks',
          ],
    };
  }

  prepareConversationPayload(method, payload, conversationId) {
    if (CONVERSATION_SCALAR_METHODS.has(method)) {
      if (payload !== undefined && payload !== conversationId) {
        throw new Error('The payload conversationId does not match the WebSocket conversation.');
      }
      return conversationId;
    }
    const next = payload === undefined ? {} : payload;
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      throw new Error('Conversation RPC params must be an object.');
    }
    for (const field of ['conversationId', 'parentConversationId']) {
      if (next[field] !== undefined && next[field] !== conversationId) {
        throw new Error(`The ${field} does not match the WebSocket conversation.`);
      }
    }
    const projectPath = this.resolveConversationProjectPath(conversationId);
    if (['mentions:list', 'context:commands', 'files:diff'].includes(method) && !projectPath) {
      throw new Error('Conversation not found.');
    }
    if (method === 'mentions:list') return { query: next.query, folderPath: projectPath };
    if (method === 'context:commands') return projectPath;
    if (method === 'files:diff') return { filePath: next.filePath, folderPath: projectPath };
    if (['conversations:messages', 'conversations:context'].includes(method)) {
      const invalidField = Object.keys(next).find((field) => !['limit', 'cursor', 'conversationId'].includes(field));
      if (invalidField) throw new Error(`Unsupported pagination parameter: ${invalidField}.`);
      return { limit: next.limit, cursor: next.cursor, conversationId };
    }
    if (method === 'conversations:tool-call-details') {
      const invalidField = Object.keys(next).find((field) => (
        !['messageId', 'segmentId', 'conversationId'].includes(field)
      ));
      if (invalidField) throw new Error(`Unsupported tool-call-details parameter: ${invalidField}.`);
      return {
        messageId: next.messageId,
        segmentId: next.segmentId,
        conversationId,
      };
    }
    if (method === 'attachments:read') {
      const invalidField = Object.keys(next).find((field) => (
        !['messageId', 'attachmentId', 'offset', 'limit', 'conversationId'].includes(field)
      ));
      if (invalidField) throw new Error(`Unsupported attachments:read parameter: ${invalidField}.`);
      return {
        messageId: next.messageId,
        attachmentId: next.attachmentId,
        offset: next.offset,
        limit: next.limit,
        conversationId,
      };
    }
    if (method === 'conversations:update') {
      if (next.id !== undefined && next.id !== conversationId) {
        throw new Error('The conversation id does not match the WebSocket conversation.');
      }
      return { ...next, id: conversationId };
    }
    if (['chat:send', 'goals:start', 'composer-state:save'].includes(method)) {
      assertRemoteUploadSizes(next.attachments);
    }
    if (method === 'side-chats:create') return { ...next, parentConversationId: conversationId };
    if (
      (['chat:send', 'goals:start'].includes(method) && next.changeDirectory === true)
      || (method === 'composer-state:save' && next.destinationPath !== undefined)
    ) {
      throw new Error('Use Avi Desktop to move a thread.');
    }
    if (method === 'chat:send' && next.goalId !== undefined && next.goalId !== null) {
      throw new Error('Set workMode to goal or use goals:start instead of supplying goalId.');
    }
    return { ...next, conversationId };
  }

  handleOpenCodeRequest(request, options = {}) {
    return this.openCode.handleRequest(request, options);
  }

  createAviAppPairingCode(keyId) {
    const key = this.getApiKeys().find((entry) => entry.id === keyId);
    const now = Date.now();
    const keyExpiry = key?.expiresAt ? Date.parse(key.expiresAt) : Infinity;
    if (!this.running || !key?.id || !(keyExpiry > now)) {
      throw new Error('Start Local Remote Control and select an active API key.');
    }
    const code = randomBytes(24).toString('base64url');
    const expiresAt = Math.min(now + AVI_PAIRING_TTL_MS, keyExpiry);
    this.aviPairing = { keyId, code, expiresAt };
    return { code, expiresAt };
  }

  async exchangeAviAppCode(request) {
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    }
    const mediaType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') return new Response(null, { status: 415 });
    const payload = await request.json().catch(() => null);
    const code = payload?.code;
    const pairing = this.aviPairing;
    const now = Date.now();
    if (!pairing || pairing.expiresAt <= now || typeof code !== 'string'
      || !/^[A-Za-z0-9_-]{32}$/.test(code)
      || !timingSafeEqual(Buffer.from(code), Buffer.from(pairing.code))) {
      return this.unauthorized();
    }

    this.aviPairing = null;
    const key = this.getApiKeys().find((entry) => entry.id === pairing.keyId);
    const keyExpiry = key?.expiresAt ? Date.parse(key.expiresAt) : Infinity;
    if (!key || !(keyExpiry > now)) return this.unauthorized();
    const expiresAt = Math.min(now + AVI_SESSION_TTL_MS, keyExpiry);
    const token = `avi_app_${randomBytes(32).toString('base64url')}`;
    const digest = createHash('sha256').update(token).digest('hex');
    try {
      this.saveAviAppSession(key.id, { digest, expiresAt });
    } catch {
      return new Response('Session storage unavailable.', { status: 503 });
    }
    return Response.json({ token, expiresAt }, { headers: { 'cache-control': 'no-store' } });
  }

  authenticateRpc(credentials) {
    const now = Date.now();
    for (const credential of credentials) {
      const digest = createHash('sha256').update(credential).digest('hex');
      if (this.isAuthorized(undefined, credential)) return { digest };
      if (!credential.startsWith('avi_app_')) continue;
      for (const key of this.getApiKeys()) {
        if (key.expiresAt && !(Date.parse(key.expiresAt) > now)) continue;
        const session = key.aviAppSessions?.find((entry) => entry.digest === digest && entry.expiresAt > now);
        if (session) return { digest, aviKeyId: key.id, expiresAt: session.expiresAt };
      }
    }
    return null;
  }

  disconnectAviApp(keyId) {
    if (this.aviPairing?.keyId === keyId) this.aviPairing = null;
    for (const client of this.webSocketServer?.clients ?? []) {
      if (client.aviKeyId === keyId) client.terminate();
    }
  }

  createOpenCodePairingCode(options) {
    if (!startup.openCode) throw new Error('OpenCode is disabled by --no-remote-opencode.');
    return this.openCode.createPairingCode(options);
  }

  async handleMcpRequest(request) {
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      allowedHosts: [
        '127.0.0.1',
        'localhost',
        `127.0.0.1:${this.port}`,
        `localhost:${this.port}`,
      ],
      enableDnsRebindingProtection: true,
    });
    const mcpServer = new Server(
      { name: 'avi-remote', version: '1.0.0' },
      { capabilities: { tools: {} }, instructions: REMOTE_MCP_INSTRUCTIONS },
    );
    mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this.listTools() }));
    mcpServer.setRequestHandler(CallToolRequestSchema, async (requestInfo) => {
      const tool = remoteTools.find((item) => item.name === requestInfo.params.name);
      if (!tool) throw new Error(`Unknown tool: ${requestInfo.params.name}`);
      try {
        const result = await tool.execute(requestInfo.params.arguments ?? {}, this.toolContext());
        return typeof result === 'string'
          ? { content: [{ type: 'text', text: result }] }
          : { content: [], structuredContent: result };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        };
      }
    });
    await mcpServer.connect(transport);
    try {
      const transportRequest = request.method === 'POST'
        ? new Request(request, {
          headers: new Headers([...request.headers, ['accept', 'application/json, text/event-stream']]),
        })
        : request;
      return await transport.handleRequest(transportRequest);
    } finally {
      await mcpServer.close();
    }
  }

  listTools() {
    const models = this.providerRegistry.listModels();
    return remoteTools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: applySubagentModelSchema(tool, models, this.getPreferences().defaultModels),
      annotations: {
        readOnlyHint: !tool.canPerformDestructiveActions,
        destructiveHint: Boolean(tool.canPerformDestructiveActions),
      },
    }));
  }

  isAllowedHost(host) {
    return [
      '127.0.0.1',
      'localhost',
      `127.0.0.1:${this.port}`,
      `localhost:${this.port}`,
    ].includes(host);
  }

  decodeProtocolApiKey(protocol) {
    const encoded = protocol.slice(RPC_API_KEY_PROTOCOL_PREFIX.length);
    if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    try {
      const decoded = Buffer.from(encoded, 'base64url');
      if (decoded.toString('base64url') !== encoded) return null;
      return new TextDecoder('utf-8', { fatal: true }).decode(decoded);
    } catch {
      return null;
    }
  }

  isAuthorized(authorization, pathApiKey) {
    const candidate = typeof pathApiKey === 'string'
      ? pathApiKey
      : typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice(7)
        : null;
    if (candidate === null) return false;
    const supplied = Buffer.from(candidate);
    const now = Date.now();
    return this.getApiKeys().some((apiKey) => {
      if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() <= now) return false;
      const expected = Buffer.from(apiKey.value);
      return supplied.length === expected.length && timingSafeEqual(supplied, expected);
    });
  }
}
