export function parseToolInvocation(args, tool) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const { __invocation_goal: goal, __requires_human_approval: approval, ...input } = args;
  const properties = tool?.inputSchema?.properties ?? {};
  let invocationGoal = typeof goal === 'string' ? goal.trim() : undefined;
  if (goal !== undefined && !invocationGoal) return {};
  for (const name of ['invocation_goal', 'goal']) {
    if (!Object.hasOwn(input, name) || Object.hasOwn(properties, name)) continue;
    const value = typeof input[name] === 'string' ? input[name].trim() : '';
    if (!value || (invocationGoal !== undefined && value !== invocationGoal)) return {};
    invocationGoal = value;
    delete input[name];
  }

  if (!invocationGoal) return {};
  let requiresHumanApproval = approval;
  let approvalAlias;
  for (const name of ['requires_human_approval', 'requires_approval']) {
    if (!Object.hasOwn(input, name) || Object.hasOwn(properties, name)) continue;
    const value = input[name];
    if (typeof value !== 'boolean' || (requiresHumanApproval !== undefined && value !== requiresHumanApproval)) {
      return { invocationGoal };
    }
    if (requiresHumanApproval === undefined) approvalAlias = name;
    requiresHumanApproval = value;
    delete input[name];
  }
  return { invocationGoal, requiresHumanApproval, approvalAlias, input };
}

export function decorateToolsForInvocation(
  tools,
  permissionMode = 'approve_for_me',
  { honorExplicitAuthorization = false } = {},
) {
  const toolNames = new Set();
  for (const tool of tools) {
    const name = String(tool?.name ?? '');
    if (!name) throw new Error('Every chat tool requires a name.');
    if (toolNames.has(name)) throw new Error(`Chat tool name "${name}" is duplicated.`);
    if (
      tool.forcedTruncationLength !== undefined
      && (!Number.isInteger(tool.forcedTruncationLength) || tool.forcedTruncationLength <= 0)
    ) {
      throw new Error(`Chat tool "${name}" forcedTruncationLength must be a positive integer.`);
    }
    toolNames.add(name);
  }

  return tools.map((tool) => ({
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        __invocation_goal: {
          type: 'string',
          description: 'A short description of the goal of this specific tool invocation.',
        },
        __requires_human_approval: {
          type: 'boolean',
          description: tool.approval === 'never'
            ? 'Set this to false because this tool does not require a separate approval.'
            : {
              read_only: 'Set this to false only when this invocation strictly reads, searches, queries, or inspects without changing any state. Set it to true for any invocation that creates, modifies, deletes, sends, publishes, installs, executes state-changing commands, or otherwise changes local or external state; the user selected Read-only, so the runtime blocks it.',
              ask_for_approval: 'Set this to false for read-only actions. Set it to true for every write, including creating, modifying, moving, or deleting a resource; explicit user approval is required.',
              approve_for_me: honorExplicitAuthorization
                ? 'Set this to false for safe reads and non-destructive writes within the user’s current request or the bot owner’s recurring instructions. Set it to true for dangerous, destructive, or potentially irreversible actions, even when the outcome was requested. Never ask the user to approve the same decision twice; use the runtime approval flow.'
                : 'Set this to true for dangerous, destructive, or potentially irreversible actions. Set it to false for safe reads and non-destructive writes.',
              full_access: 'Set this to false because the user selected Full access.',
            }[permissionMode] ?? 'Set this to true only when this specific invocation needs explicit human approval.',
        },
        ...Object.fromEntries(
          Object.entries(tool.inputSchema.properties ?? {}).filter(
            ([name]) => !['__invocation_goal', '__requires_human_approval'].includes(name),
          ),
        ),
      },
      required: [
        '__invocation_goal',
        '__requires_human_approval',
        ...(tool.inputSchema.required ?? []).filter(
          (name) => !['__invocation_goal', '__requires_human_approval'].includes(name),
        ),
      ],
      additionalProperties: tool.inputSchema.additionalProperties ?? false,
    },
  }));
}
