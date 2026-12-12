export const PERSISTENT_DEADLINE = '24h';

// 2026-12-11: keep the original 'persistent' selection valid for saved 24h conversations.
export const persistentDeadlines = [30, 60, 120, 240, 480, 720, 1440].map((minutes) => {
  const label = minutes < 60 ? `${minutes}min` : `${minutes / 60}h`;
  return {
    effort: label === PERSISTENT_DEADLINE ? 'persistent' : `persistent-${label}`,
    label,
    durationMs: minutes * 60_000,
  };
});

export function persistentDeadlineFor(effort) {
  return persistentDeadlines.find((deadline) => deadline.effort === effort);
}

export const REASONING_ORDER = Object.freeze([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

const responsesEfforts = Object.freeze([...REASONING_ORDER, 'persistent']);

export function modelReasoningOptions(interfaceId) {
  return interfaceId === 'responses' ? responsesEfforts : REASONING_ORDER;
}

export function commitModelOptions(auxiliary, chatModel, supported) {
  if (auxiliary?.modelId) {
    return { model: auxiliary.modelId, reasoningEffort: auxiliary.reasoningEffort ?? null };
  }
  return {
    model: chatModel,
    reasoningEffort: REASONING_ORDER.find((level) => supported?.includes(level)) ?? null,
  };
}
