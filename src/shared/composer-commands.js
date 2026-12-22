export const snoozeMinutes = [3, 5, 10];
export const delayOptions = [...snoozeMinutes, 30, 60, 120, 240, 360, 720].map((minutes) => ({
  id: `delay-${minutes}`,
  value: minutes,
  label: minutes < 60 ? `${minutes} minutes` : minutes === 60 ? '1 hour' : `${minutes / 60} hours`,
}));

export const composerCommands = [
  {
    id: 'ultra',
    name: 'ultra',
    description: 'Lead a proactive team of sub-agents for maximum quality',
    availableInBot: false,
  },
  {
    id: 'plan',
    name: 'plan',
    description: 'Create a detailed execution plan without changing anything',
    availableInBot: false,
  },
  {
    id: 'goal',
    name: 'goal',
    description: 'Work persistently until a defined objective is completed or blocked',
    availableInBot: false,
  },
  {
    id: 'pursuit',
    name: 'pursuit',
    description: 'Combine Goal and Ultra to pursue an objective with a team of agents',
    availableInBot: false,
  },
  {
    id: 'delay',
    name: 'delay',
    description: 'Send this prompt after a delay',
  },
  {
    id: 'efforts',
    name: 'effort',
    description: 'Set the reasoning effort for the selected model',
    availableInBot: false,
  },
  {
    id: 'models',
    name: 'model',
    description: 'Switch the active model',
    availableInBot: false,
  },
  {
    id: 'compress',
    name: 'compress',
    description: 'Create a detailed checkpoint and compress the conversation context',
  },
  {
    id: 'quick-compress',
    name: 'quick-compress',
    description: 'Remove tool results before the latest four turns without calling a model',
  },
  {
    id: 'optimize-prompt',
    name: 'optimize-prompt',
    description: 'Expand and optimize the current prompt using the auxiliary model',
  },
  {
    id: 'translate-prompt',
    name: 'translate-prompt',
    description: 'Translate the current prompt to English using AIVAX or the auxiliary model',
  },
  {
    id: 'side',
    name: 'side',
    description: 'Fork this chat into a temporary side panel',
  },
  {
    id: 'mcp',
    name: 'mcp',
    description: 'Show MCP servers available in this conversation',
  },
  {
    id: 'reset-context',
    name: 'reset-context',
    description: 'Reread MCP configuration, restart MCP servers, and reload instructions, skills, and workflows',
  },
  {
    id: 'usage',
    name: 'usage',
    description: 'Show provider account limits and counters',
  },
].map((command) => ({ ...command, type: 'interceptor' }));
