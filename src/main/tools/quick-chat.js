import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { changeThreadDirectory, getConversation } from '../database.js';

export function canChangeDirectory(conversation) {
  return conversation?.conversationType === 'thread' || conversation?.isQuickChat;
}

export async function validateDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new Error('Directory path must be absolute.');
  }
  const directory = resolve(path);
  const info = await stat(directory).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Directory does not exist: ${directory}`);
  return directory;
}

export async function validateThreadDirectory(conversationId, path) {
  if (!conversationId || !canChangeDirectory(getConversation(conversationId))) {
    throw new Error('Choose a thread or Quick chat.');
  }
  return validateDirectory(path);
}

export async function setDirectory(conversationId, path, expectedPath, signal) {
  const directory = await validateThreadDirectory(conversationId, path);
  signal?.throwIfAborted();
  const conversation = getConversation(conversationId);
  if (!canChangeDirectory(conversation)) throw new Error('Choose a thread or Quick chat.');
  if (conversation.projectPath === directory) return conversation;
  if (expectedPath && conversation.projectPath !== expectedPath) {
    throw new Error('The thread directory changed during this step. Check the new context first.');
  }
  const run = this.runs.get(conversationId);
  const updated = changeThreadDirectory(conversation, directory, run?.assistantMessageId, run?.assistantMessageId);
  if (run) run.directoryChangedFrom ??= conversation.projectPath;
  this.emitConversation(conversationId);
  return updated;
}

export const setDirectoryTool = {
  name: 'set_directory',
  description: 'Change this thread’s working directory. If a request clearly belongs to a different project or folder and you are confident which one, switch directly before starting work. If unsure, suggest the likely folder and ask the user to confirm before switching or starting the task. Follow the Quick Chat exception when starting in $HOME. Call this tool alone: the new workspace, instructions, skills, workflows and MCP servers apply on the next step; sibling calls still use the previous folder.',
  canEditFile: false,
  canPerformDestructiveActions: false,
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: 'Absolute path of an existing directory.',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
  execute: async ({ path }, { conversationId, chatRunner, workspacePath, signal }) => {
    const updated = await chatRunner.setDirectory(conversationId, path, workspacePath, signal);
    const label = updated.isQuickChat ? 'Quick chat' : 'Thread';
    return {
      output: `${label} directory is now ${updated.projectDisplayPath} (${updated.projectPath}). Instructions, skills, workflows, and MCP servers for this directory apply on the next step.`,
    };
  },
};
