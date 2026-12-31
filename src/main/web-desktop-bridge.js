import { OrpcPeer, ORPC_LIMITS, utf8Text } from '../shared/orpc.js';

// 2026-12-26: Pairing gives the owner control of this profile, not a general
// Electron IPC endpoint. New preload methods must be reviewed before inclusion.
const channels = new Set([
  'app:state', 'app:update-state', 'app:favicon', 'sidebar:mark-seen', 'shortcuts:list', 'shortcuts:save',
  'profiles:list', 'appearance:background', 'default-models:status', 'default-models:save',
  'tuning:shells', 'tuning:save', 'archive:state', 'archive:save', 'archive:restore', 'archive:delete',
  'archive:maintenance', 'archive:temporary-storage', 'archive:clear-temporary-storage',
  'semaphores:state', 'semaphores:reset', 'task-scheduler:list-tasks', 'task-scheduler:view-task',
  'task-scheduler:schedule-task', 'task-scheduler:cancel-task', 'task-scheduler:delete-task',
  'task-scheduler:list-recurring-jobs', 'task-scheduler:view-recurring-job', 'task-scheduler:create-recurring-job',
  'task-scheduler:update-recurring-job', 'task-scheduler:delete-recurring-job',
  'conversations:list', 'conversations:create', 'conversations:update', 'conversations:messages',
  'conversations:tool-call-details', 'conversations:context', 'conversations:archive', 'conversations:delete',
  'conversations:fork', 'conversations:set-project', 'conversations:search', 'conversations:set-tags',
  'tags:save', 'folders:list', 'folders:threads', 'folders:save-color', 'composer-state:get',
  'composer-state:save', 'composer-draft:get', 'composer-draft:save', 'orchestration:overview',
  'side-chats:list', 'side-chats:create', 'side-chats:close', 'subagents:list', 'rubber-ducks:list',
  'bots:settings', 'bots:save-settings', 'bots:statistics', 'bots:list', 'bots:reorder', 'bots:snooze',
  'bots:snooze-one', 'bots:create', 'bots:update', 'bots:save-routines', 'bots:save-instructions',
  'bots:delete', 'bots:clear-thread',
  'bots:full-reset', 'bots:activate', 'providers:list', 'providers:types', 'providers:usages',
  'providers:usage', 'providers:auxiliary-panels', 'providers:auxiliary-panel', 'providers:auxiliary-panel-action',
  'routers:list', 'models:list', 'models:metadata', 'models:favorites', 'models:favorite',
  'action-pages:list', 'action-pages:load', 'action-pages:action', 'mcp:state', 'mcp:workspace',
  'chat:state', 'chat:send', 'chat:replace-user-message', 'chat:react', 'chat:retry', 'chat:expand-prompt',
  'chat:translate-prompt', 'chat:resolve-approval', 'chat:question-activity', 'chat:answer-question',
  'chat:context-usage', 'chat:statistics', 'chat:compress-quick', 'chat:compress', 'chat:cancel-queued',
  'chat:snooze-delayed', 'chat:send-queued-immediately', 'chat:reorder-queued', 'chat:run-semaphore-now',
  'chat:cancel-semaphore', 'chat:stop', 'tasks:list', 'goals:start', 'goals:change', 'goals:resume',
  'files:workspace', 'files:relative-path', 'files:directory', 'files:read', 'files:diff', 'files:search',
  'git-review:repositories', 'git-review:index', 'git-review:file', 'git-review:mutate', 'git-review:state',
  'git-review:plan', 'git-review:commit', 'git-review:push', 'attachments:read', 'projects:inspect',
  'workspaces:get', 'workspaces:save', 'context:folders', 'context:folder', 'context:commands',
  'context:refresh', 'context:read', 'mentions:list',
]);
const privilegedChannels = new Set([
  'aivax:cancel-connect', 'aivax:collections', 'aivax:collections:create', 'aivax:connect', 'aivax:disconnect',
  'aivax:media-models', 'aivax:save', 'aivax:semantic-grep:recommendations', 'aivax:semantic-grep:status', 'aivax:state',
  'app:check-for-updates', 'app:install-update', 'appearance:create-theme', 'appearance:remove-background',
  'appearance:select-background', 'desktop:save', 'files:open', 'files:reveal',
  'context:open', 'context:reset', 'context:delete', 'context:create', 'context:write', 'context:refine',
  'context:set-visibility', 'routers:save', 'routers:remove',
  'mcp:authenticate', 'mcp:bot', 'mcp:enabled', 'mcp:folder', 'mcp:folders', 'mcp:inspect', 'mcp:remove', 'mcp:restart', 'mcp:save',
  'plugins:create', 'plugins:docs', 'plugins:install-chrome-extension', 'plugins:list', 'plugins:remove',
  'plugins:restart-avi', 'plugins:set-enabled', 'plugins:set-setting', 'plugins:settings', 'plugins:sideload',
  'profiles:create', 'profiles:delete', 'profiles:export', 'profiles:import', 'profiles:open', 'profiles:update',
  'providers:action', 'providers:available-models', 'providers:import-from-url', 'providers:normalize',
  'providers:remove', 'providers:save', 'providers:state', 'providers:usage-reset',
  'quick-chat:open', 'quick-question:open', 'quick-question:ask', 'quick-question:close', 'quick-question:fork',
  'remote:avi-app-pair', 'remote:browser-pair', 'remote:browser-revoke', 'remote:copy-key', 'remote:create-key',
  'remote:opencode-pair', 'remote:remove-key', 'remote:rotate-key', 'remote:save', 'remote:state',
  'secret-vault:delete', 'secret-vault:list', 'secret-vault:reveal', 'secret-vault:save', 'shell:open-terminal', 'shortcuts:execute',
]);
const events = new Set([
  'app:update', 'sidebar:seen', 'shortcuts:changed', 'task-scheduler:event', 'providers:changed',
  'action-pages:event', 'profiles:changed', 'chat:event', 'mcp:event', 'bots:event',
]);

function projectMessage(message, conversationId) {
  if (!message?.attachments?.length) return message;
  return {
    ...message,
    attachments: message.attachments.map(({ path, temporary, ...attachment }) => ({
      ...attachment,
      conversationId: message.conversationId ?? conversationId,
      messageId: message.id,
    })),
  };
}

function activeProfile({ activeId, profiles }) {
  return { activeId, profiles: profiles.filter((profile) => profile.id === activeId) };
}

export function projectEvent(channel, payload) {
  if (!events.has(channel)) return null;
  if (channel === 'profiles:changed') return { channel, payload: activeProfile(payload) };
  if (channel === 'chat:event' && payload?.type === 'message') {
    return { channel, payload: { ...payload, message: projectMessage(payload.message, payload.conversationId) } };
  }
  return { channel, payload };
}

function projectResponse(channel, value, payload, fullAccess) {
  if (fullAccess && (channel === 'providers:list' || channel === 'profiles:list')) return value;
  if (channel === 'profiles:list') return activeProfile(value);
  if (channel === 'providers:list') {
    return value.map(({ id, name, interface: type }) => ({ id, name, interface: type }));
  }
  if (channel === 'app:state') return { ...value, windowMaterial: null };
  if (channel === 'conversations:messages') {
    const id = typeof payload === 'string' ? payload : payload.conversationId;
    const project = (item) => projectMessage(item, id);
    if (Array.isArray(value)) return value.map(project);
    return { ...value, messages: value.messages.map(project) };
  }
  return value;
}

function encode(value) {
  return Buffer.from(JSON.stringify(value));
}

export function attachDesktopBridge(socket, { invoke, active, disconnect, validateUploads, draftScope, fullAccess = false, headless = false }) {
  const owner = { dispose: new Set(), active: () => active() && socket.readyState === 1 };
  socket.once('close', () => {
    for (const dispose of owner.dispose) dispose();
  });
  const peer = new OrpcPeer({
    limits: { retries: 0 },
    send: (frame) => socket.send(frame),
    bufferedAmount: () => socket.bufferedAmount,
    isOpen: () => socket.readyState === socket.OPEN && active(),
    onError: () => socket.close(1002, 'Invalid desktop frame'),
    onClose: () => socket.close(),
    onRequest: async (method, bytes) => {
      if (!active()) throw new Error('Browser session ended.');
      if (method === 'desktop.disconnect') return disconnect();
      if (method === 'desktop.capabilities') return encode({ fullAccess, headless, draftScope });
      const { channel, payload } = JSON.parse(utf8Text(bytes));
      const privileged = fullAccess && privilegedChannels.has(channel);
      const movesThread = channel === 'conversations:set-project'
        || (channel === 'composer-state:save' && payload?.destinationPath !== undefined)
        || (['chat:send', 'goals:start'].includes(channel) && payload?.changeDirectory === true);
      if (method !== 'desktop.invoke' || !(channels.has(channel) || privileged) || (movesThread && !fullAccess)) {
        return encode({ ok: false, error: { code: 'DESKTOP_ONLY', message: 'Use Avi Desktop for this action.' } });
      }
      try {
        if (payload?.attachments) {
          if (!Array.isArray(payload.attachments) || payload.attachments.some((file) => file?.path || file?.temporary)) {
            throw new Error('Upload attachments from this browser instead of sending local paths.');
          }
          validateUploads(payload.attachments);
        }
        const result = privileged ? await invoke(channel, payload, owner) : await invoke(channel, payload);
        const response = encode({ ok: true, value: projectResponse(channel, result, payload, fullAccess) });
        if (response.length > ORPC_LIMITS.responseBytes) throw new Error('Response too large for the browser.');
        return response;
      } catch (error) {
        return encode({
          ok: false,
          error: { name: error.name, message: error.message, code: error.code, status: error.status },
        });
      }
    },
  });
  socket.on('message', (data, binary) => {
    if (binary) peer.receive(data);
    else socket.close(1002, 'Binary frames required');
  });
  socket.once('error', () => peer.channelFailed());
  socket.once('close', () => peer.terminate());

  // 2026-12-26: Serialize acknowledged batches so multipart messages cannot
  // overtake an earlier delta. A lagging client must reload the snapshot.
  let queue = [];
  let flushing = false;
  owner.publish = async (event) => {
    if (queue.length >= 512) return socket.close(1013, 'Reload desktop state');
    queue.push(event);
    if (flushing) return;
    flushing = true;
    try {
      while (queue.length && peer.isOpen()) {
        const batch = queue;
        queue = [];
        await peer.call('desktop.events', encode(batch));
      }
    } catch {
      socket.close(1013, 'Reload desktop state');
    } finally {
      flushing = false;
    }
  };
  return owner.publish;
}
