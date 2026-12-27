import { app } from 'electron';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { answerTextFromTextualBlocks } from '../../shared/textual-blocks.js';
import { checkProfileDatabase, getArchiveStats, getPreferences, getTokenTotals, setLastModel } from '../database.js';
import { activeProfile, deleteProfile, listProfiles, profilePaths } from '../profiles.js';
import { validateCommand } from './commands.js';

function patch(settings, changes) {
  for (const key of Object.keys(changes)) {
    if (!Object.hasOwn(settings, key)) throw new Error(`Unknown setting: ${key}`);
  }
  return { ...settings, ...changes };
}

async function logSummary() {
  const path = join(profilePaths().root, 'trace.log');
  const handle = await open(path, 'r').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!handle) return { path, size: 0, events: [] };
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, 64 * 1024));
    await handle.read(buffer, 0, buffer.length, size - buffer.length);
    const events = buffer.toString().split('\n')
      .map((line) => line.match(/^avi - \[[\d.:TZ-]+\] -- \w+ -- [\w.-]+/)?.[0])
      .filter(Boolean).slice(-50);
    return { path, size, events };
  } finally {
    await handle.close();
  }
}

async function contextCommand({ words: [action, arg, name], project, cwd, data }, invoke) {
  const workspace = project ?? homedir();
  const folderPath = join(workspace, '.agents');
  switch (action) {
    case 'folders': return invoke('context:folders');
    case 'list': return invoke('context:folder', folderPath);
    case 'commands': return invoke('context:commands', workspace);
    case 'create': return invoke('context:create', { folderPath, kind: arg, name });
    case 'read': return invoke('context:read', resolve(cwd, arg));
    case 'write': {
      if (typeof data.content !== 'string') throw new Error('Expected a content string.');
      return invoke('context:write', { path: resolve(cwd, arg), content: data.content });
    }
    case 'delete': return invoke('context:delete', resolve(cwd, arg));
    case 'visibility': return invoke('context:set-visibility', { path: resolve(cwd, arg), visibility: name });
    case 'refresh': return invoke('context:refresh');
    case 'mcp-save':
      await invoke('mcp:save', { ...data, folderPath: workspace });
      return { saved: true };
    case 'mcp-remove':
      await invoke('mcp:remove', { folderPath: workspace, name: arg });
      return { removed: true };
    case 'mcp-enable': case 'mcp-disable':
      await invoke('mcp:enabled', { serverKey: arg, enabled: action === 'mcp-enable' });
      return { enabled: action === 'mcp-enable' };
    case 'mcp-restart':
      await invoke('mcp:restart', arg);
      return { restarted: true };
    case 'mcp-inspect': {
      const { key, status, name, tools, toolCount } = await invoke('mcp:inspect', arg);
      return { key, name, status, toolCount, tools: tools?.map((tool) => tool.name) };
    }
    case 'diagnose': case 'mcp': {
      const servers = await invoke('mcp:workspace', workspace);
      const mcp = servers.map(({ name, key, status, enabled, scope, toolCount }) => ({ name, key, status, enabled, scope, toolCount }));
      if (action === 'mcp') return mcp;
      const { groups } = await invoke('context:folder', folderPath);
      return { folderPath, groups, mcp, commands: await invoke('context:commands', workspace) };
    }
  }
}

async function modelCommand({ words: [action, id], data }, invoke) {
  if (action === 'list') return invoke('models:list');
  if (action === 'favorite' || action === 'unfavorite') return invoke('models:favorite', { modelId: id, favorited: action === 'favorite' });
  if (action === 'chat') {
    const models = await invoke('models:list');
    if (!models.some((model) => model.id === id)) throw new Error('Choose a configured model ID from avi models list.');
    setLastModel(id);
    return { lastModel: id };
  }
  const status = await invoke('default-models:status');
  if (action === 'defaults') return { ...status, lastModel: getPreferences().lastModel };
  const { settings } = status;
  if (action === 'slider') return invoke('default-models:save', { ...settings, intelligence: patch(settings.intelligence, data) });
  if (action === 'subagents') return invoke('default-models:save', { ...settings, subagents: patch(settings.subagents, data) });
  if (action === 'rules' && !Array.isArray(data.rules)) throw new Error('Expected a rules array.');
  return invoke('default-models:save', patch(settings, data));
}

async function settingsCommand({ group, words: [action, section], data }, invoke) {
  const { tuning, desktop, archive } = getPreferences();
  if (group === 'personalization') {
    const keys = ['personality', 'userName', 'userLocation', 'userProfession', 'userPreferredLanguage'];
    const current = Object.fromEntries(keys.map((key) => [key, tuning[key]]));
    if (action === 'get') return current;
    const saved = await invoke('tuning:save', { ...tuning, ...patch(current, data) });
    return Object.fromEntries(keys.map((key) => [key, saved[key]]));
  }
  const sections = { tuning, desktop, archive };
  if (!section) return sections;
  if (!Object.hasOwn(sections, section)) throw new Error('Choose tuning, desktop or archive.');
  if (action === 'get') return sections[section];
  return invoke(`${section}:save`, patch(sections[section], data));
}

async function remoteCommand({ words: [action, id], data }, invoke) {
  switch (action) {
    case 'status': return invoke('remote:state');
    case 'enable': case 'disable': return invoke('remote:save', { enabled: action === 'enable' });
    case 'port': return invoke('remote:save', { port: Number(id) });
    case 'keys': return (await invoke('remote:state')).apiKeys;
    case 'create-key': return invoke('remote:create-key', { label: id, expiresAt: data?.expiresAt });
    case 'rotate-key': case 'copy-key': case 'remove-key': return invoke(`remote:${action}`, id);
    case 'pair-browser': {
      const state = await invoke('remote:state');
      const origin = id ?? `http://127.0.0.1:${state.port}`;
      const pairing = await invoke('remote:browser-pair', origin);
      return { url: `${origin}/desktop/`, fullAccess: state.browserFullAccess, ...pairing };
    }
    case 'revoke-browsers': return invoke('remote:browser-revoke');
    case 'pair-app': return invoke('remote:avi-app-pair', id);
    case 'pair-opencode': return invoke('remote:opencode-pair');
  }
}

export async function runCommand(command, { invoke, quickChatRunner, pluginManager, applyPluginChange, standalone, signal }) {
  validateCommand(command);
  const { group, words, data, cwd, project } = command;
  const [action, id] = words;
  if (standalone && (action === 'send' || action === 'activate' || action?.startsWith('pair-'))) {
    throw new Error('Start Avi first, optionally with --headless, then run this command again.');
  }
  switch (group) {
    case 'info': return {
      version: app.getVersion(),
      profile: activeProfile,
      conversations: getArchiveStats(),
      tokens: getTokenTotals(),
      models: (await invoke('models:list')).length,
    };
    case 'context': return contextCommand(command, invoke);
    case 'remote': return remoteCommand(command, invoke);
    case 'models': return modelCommand(command, invoke);
    case 'settings': case 'personalization': return settingsCommand(command, invoke);
    case 'quickchat': {
      const message = await quickChatRunner.invoke({
        signal,
        text: words.join(' '),
        model: data?.model,
        reasoningEffort: data?.reasoningEffort,
        readOnlyDirectory: project ?? cwd,
      });
      if (message.status !== 'completed') throw new Error(`Quick Chat ended with status ${message.status}.`);
      return answerTextFromTextualBlocks(message.content);
    }
    case 'profiles': {
      if (action === 'list') return invoke('profiles:list');
      if (action === 'create') return invoke('profiles:create', { name: id, color: data?.color ?? '#4b78cf' });
      const profile = listProfiles().find((item) => item.id === id);
      if (!profile) throw new Error('Profile not found.');
      if (action === 'delete') return deleteProfile(id);
      return invoke('profiles:update', { ...profile, ...data, id });
    }
    case 'threads': {
      if (action === 'list') return invoke('conversations:list');
      if (action === 'create') return invoke('conversations:create', { ...data, title: id ?? data?.title, projectPath: project ?? data?.projectPath });
      if (action === 'search') return invoke('conversations:search', { ...data, query: id, folderPath: project });
      if (action === 'update') return invoke('conversations:update', { ...data, id });
      if (action === 'messages' || action === 'context') return invoke(`conversations:${action}`, { ...data, conversationId: id });
      if (action === 'send') return invoke('chat:send', { ...data, conversationId: id, text: words.slice(2).join(' ') });
      if (action === 'stop') return invoke('chat:stop', id);
      return invoke(`conversations:${action}`, id);
    }
    case 'job': {
      const methods = {
        list: 'list-tasks', show: 'view-task', schedule: 'schedule-task', cancel: 'cancel-task', delete: 'delete-task',
        recurring: 'list-recurring-jobs', 'show-recurring': 'view-recurring-job', 'create-recurring': 'create-recurring-job',
        'update-recurring': 'update-recurring-job', 'delete-recurring': 'delete-recurring-job',
      };
      const payload = action === 'update-recurring' ? { id, changes: data } : id ?? data;
      return invoke(`task-scheduler:${methods[action]}`, payload);
    }
    case 'maintenance': {
      if (action === 'logs') return logSummary();
      if (action === 'database' || action === 'optimize') return checkProfileDatabase({ optimize: action === 'optimize' });
      const methods = {
        archived: 'archive:state', restore: 'archive:restore', purge: 'archive:delete', cleanup: 'archive:maintenance',
        semaphores: 'semaphores:state', reset: 'semaphores:reset', storage: 'archive:temporary-storage', 'clear-storage': 'archive:clear-temporary-storage',
      };
      return invoke(methods[action], id ?? data);
    }
    case 'providers': {
      if (action === 'types') return invoke('providers:types');
      if (action === 'models') return invoke('providers:available-models', id);
      if (action !== 'list') await invoke(`providers:${action}`, id ?? data);
      const providers = await invoke('providers:list');
      return providers.map(({ id, name, interface: type }) => ({ id, name, interface: type }));
    }
    case 'plugins': {
      if (action === 'list') return invoke('plugins:list');
      if (action === 'install') return applyPluginChange(await pluginManager.sideload(resolve(cwd, id), { createOnly: true }));
      if (action === 'remove') return applyPluginChange(await pluginManager.remove(id));
      return invoke('plugins:set-enabled', { id, enabled: action === 'enable' });
    }
    case 'routers': return invoke(`routers:${action}`, id ?? data);
    case 'bots': {
      if (action === 'update') return invoke('bots:update', { id, changes: data });
      if (action === 'configure') return invoke('bots:save-settings', patch(await invoke('bots:settings'), data));
      if (action === 'list') return invoke('bots:list', { includeData: false });
      return invoke(`bots:${action}`, id ?? data);
    }
    case 'vault': return invoke(`secret-vault:${action}`, id ?? data);
  }
}
