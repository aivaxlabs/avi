import {
  APPROVAL_PARAMETER_ALIASES,
  INVOCATION_GOAL_ALIASES,
  INVOCATION_GOAL_PARAMETER,
  LEGACY_INVOCATION_GOAL_PARAMETER,
  LEGACY_REQUIRES_HUMAN_APPROVAL_PARAMETER,
  REQUIRES_HUMAN_APPROVAL_PARAMETER,
  resolveToolInvocationMeta,
} from '../../shared/invocation-meta.js';

const approvalAliases = [
  REQUIRES_HUMAN_APPROVAL_PARAMETER,
  LEGACY_REQUIRES_HUMAN_APPROVAL_PARAMETER,
  ...APPROVAL_PARAMETER_ALIASES,
];
const goalAliases = [
  INVOCATION_GOAL_PARAMETER,
  LEGACY_INVOCATION_GOAL_PARAMETER,
  ...INVOCATION_GOAL_ALIASES,
];

export function declaredToolInputSchema(tool) {
  if (tool?.declaredInputSchema) return tool.declaredInputSchema;

  const schema = tool?.inputSchema;
  if (!schema || typeof schema !== 'object') return schema;

  const meta = tool?.invocationMeta;
  if (!meta?.invocationGoal && !meta?.requiresHumanApproval) return schema;

  const metaNames = new Set([meta.invocationGoal, meta.requiresHumanApproval].filter(Boolean));
  const declared = { ...schema };

  if (schema.properties && typeof schema.properties === 'object') {
    declared.properties = Object.fromEntries(
      Object.entries(schema.properties).filter(([name]) => !metaNames.has(name)),
    );
  }

  if (Array.isArray(schema.required)) {
    declared.required = schema.required.filter((name) => !metaNames.has(name));
  }

  return declared;
}

export function parseToolInvocation(args, tool) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const properties = declaredToolInputSchema(tool)?.properties ?? {};
  const { invocationGoal: goalName, requiresHumanApproval: approvalName } = resolveToolInvocationMeta(tool);

  const input = { ...args };
  const goal = input[goalName];
  delete input[goalName];
  let invocationGoal = typeof goal === 'string' ? goal.trim() : undefined;
  if (goal !== undefined && !invocationGoal) return {};

  for (const name of goalAliases) {
    if (name === goalName || !Object.hasOwn(input, name) || Object.hasOwn(properties, name)) continue;
    const value = typeof input[name] === 'string' ? input[name].trim() : '';
    if (!value || (invocationGoal !== undefined && value !== invocationGoal)) return {};
    invocationGoal = value;
    delete input[name];
  }
  if (!invocationGoal) return {};

  const approval = input[approvalName];
  delete input[approvalName];
  let requiresHumanApproval = approval;
  let approvalAlias;
  for (const name of approvalAliases) {
    if (name === approvalName || !Object.hasOwn(input, name) || Object.hasOwn(properties, name)) continue;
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
    if (
      tool.forcedTruncationLengthForInput !== undefined
      && typeof tool.forcedTruncationLengthForInput !== 'function'
    ) {
      throw new Error(`Chat tool "${name}" forcedTruncationLengthForInput must be a function.`);
    }
    toolNames.add(name);
  }

  return tools.map((tool) => {
    const baseInputSchema = declaredToolInputSchema(tool);
    const declaredInputSchema = {
      ...baseInputSchema,
      additionalProperties: baseInputSchema.additionalProperties ?? false,
    };
    const { invocationGoal, requiresHumanApproval } = resolveToolInvocationMeta({
      invocationMeta: tool.invocationMeta,
      declaredInputSchema,
      inputSchema: declaredInputSchema,
    });
    const metaNames = new Set([invocationGoal, requiresHumanApproval]);
    return {
      ...tool,
      invocationMeta: { invocationGoal, requiresHumanApproval },
      declaredInputSchema,
      inputSchema: {
        ...declaredInputSchema,
        properties: {
          [invocationGoal]: {
            type: 'string',
            description: 'A short description of the goal of this specific tool invocation.',
          },
          [requiresHumanApproval]: {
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
            Object.entries(declaredInputSchema.properties ?? {}).filter(
              ([name]) => !metaNames.has(name),
            ),
          ),
        },
        required: [
          invocationGoal,
          requiresHumanApproval,
          ...(declaredInputSchema.required ?? []).filter(
            (name) => !metaNames.has(name),
          ),
        ],
      },
    };
  });
}
