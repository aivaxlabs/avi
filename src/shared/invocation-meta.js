export const INVOCATION_GOAL_PARAMETER = 'invocation_goal';
export const REQUIRES_HUMAN_APPROVAL_PARAMETER = 'requires_human_approval';

// A tool may legitimately declare a property with the canonical metadata name, so each tool
// resolves its own pair from these ordered pools: the first name not used by the tool wins.
// The legacy underscore names are accepted only when parsing, never assigned to a schema.
export const INVOCATION_GOAL_ALIASES = Object.freeze([
  'invocationGoal',
  'invoke_goal',
  'goal',
  'callGoal',
  'call_objective',
  'invocation_objective',
  'invocationObjective',
  'invocation_purpose',
  'invocationPurpose',
  'invocation_reason',
  'invocation_intent',
  'step_goal',
  'tool_goal',
]);

export const APPROVAL_PARAMETER_ALIASES = Object.freeze([
  'requires_approval',
  'requiresHumanApproval',
  'requires_user_approval',
  'needs_human_approval',
  'needs_approval',
  'human_approval_required',
  'humanApprovalRequired',
  'approval_required',
  'approvalRequired',
  'requires_approval_flag',
  'ask_human_approval',
  'human_approval',
  'approval_flag',
  'tool_requires_approval',
]);

export const LEGACY_INVOCATION_GOAL_PARAMETER = '__invocation_goal';
export const LEGACY_REQUIRES_HUMAN_APPROVAL_PARAMETER = '__requires_human_approval';

// Renderer display-only filter: names that are metadata rather than tool input. Generic names
// such as `goal` are excluded so real tool arguments are not hidden.
export const DISPLAY_META_PARAMETERS = Object.freeze([
  INVOCATION_GOAL_PARAMETER,
  REQUIRES_HUMAN_APPROVAL_PARAMETER,
  LEGACY_INVOCATION_GOAL_PARAMETER,
  LEGACY_REQUIRES_HUMAN_APPROVAL_PARAMETER,
  'invocationGoal',
  'requiresHumanApproval',
  'requires_approval',
]);

export function resolveInvocationMetaParameters(declaredProperties = {}) {
  const unavailable = new Set(Object.keys(declaredProperties));
  const invocationGoal = [INVOCATION_GOAL_PARAMETER, ...INVOCATION_GOAL_ALIASES]
    .find((name) => !unavailable.has(name));
  if (!invocationGoal) {
    throw new Error('Tool input schema leaves no available invocation goal parameter name.');
  }
  unavailable.add(invocationGoal);

  const requiresHumanApproval = [REQUIRES_HUMAN_APPROVAL_PARAMETER, ...APPROVAL_PARAMETER_ALIASES]
    .find((name) => !unavailable.has(name));
  if (!requiresHumanApproval) {
    throw new Error('Tool input schema leaves no available human approval parameter name.');
  }

  return { invocationGoal, requiresHumanApproval };
}

export function resolveToolInvocationMeta(tool) {
  const cached = tool?.invocationMeta;
  if (cached?.invocationGoal && cached?.requiresHumanApproval) return cached;
  return resolveInvocationMetaParameters(
    tool?.declaredInputSchema?.properties ?? tool?.inputSchema?.properties ?? {},
  );
}
