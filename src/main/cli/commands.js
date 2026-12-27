const groups = {
  profiles: ['list', 'create NAME', 'update ID --data', 'delete ID --yes'],
  threads: ['list', 'create [TITLE]', 'messages ID', 'update ID --data', 'search QUERY', 'context ID', 'send ID TEXT', 'stop ID', 'archive ID', 'delete ID --yes'],
  quickchat: ['PROMPT'],
  job: ['list', 'show ID', 'schedule --data', 'cancel ID', 'delete ID --yes', 'recurring', 'show-recurring ID', 'create-recurring --data', 'update-recurring ID --data', 'delete-recurring ID --yes'],
  context: ['list', 'folders', 'diagnose', 'commands', 'create KIND NAME', 'read PATH', 'write PATH --data', 'delete PATH --yes', 'visibility PATH MODE', 'refresh', 'mcp', 'mcp-inspect KEY', 'mcp-save --data', 'mcp-remove NAME --yes', 'mcp-restart KEY', 'mcp-enable KEY', 'mcp-disable KEY'],
  maintenance: ['archived', 'restore ID', 'purge ID --yes', 'cleanup --yes', 'semaphores', 'reset NAME --yes', 'logs', 'database', 'optimize --yes', 'storage', 'clear-storage --yes'],
  providers: ['list', 'types', 'models ID', 'save --data', 'remove ID --yes'],
  models: ['list', 'defaults', 'chat MODEL', 'set --data', 'rules --data', 'slider --data', 'subagents --data', 'favorite MODEL', 'unfavorite MODEL'],
  plugins: ['list', 'install PATH --yes', 'enable ID', 'disable ID', 'remove ID --yes'],
  personalization: ['get', 'set --data'],
  settings: ['get [SECTION]', 'set SECTION --data'],
  routers: ['list', 'save --data', 'remove ID --yes'],
  bots: ['list', 'create --data', 'update ID --data', 'activate ID', 'delete ID --yes', 'settings', 'configure --data', 'statistics'],
  vault: ['list', 'save --data', 'delete NAME --yes'],
  remote: ['status', 'enable', 'disable', 'port PORT', 'keys', 'create-key LABEL', 'rotate-key ID --yes', 'copy-key ID', 'remove-key ID --yes', 'pair-browser [ORIGIN]', 'revoke-browsers --yes', 'pair-app ID', 'pair-opencode'],
  info: [''],
};

export function commandHelp(group) {
  if (group && !Object.hasOwn(groups, group)) throw new Error('Unknown group. See avi --help.');
  const usage = group ? groups[group].map((entry) => `  avi ${group} ${entry}`).join('\n') : `avi [launch options] | avi [--profile NAME] GROUP ACTION [arguments]

  --[no-]remote-control       MCP, RPC and HTTP APIs for this launch only
  --remote-control-port PORT  1–65535, loopback only
  --[no-]remote-opencode      OpenCode routes (requires Remote Control)
  --[no-]remote-browser       Browser UI (requires Remote Control)
  --browser-dangerous-full-access  Give paired browsers administrator access, including credentials
  --headless                  Run without native windows
  --profile NAME              Select or create a profile (existing IDs also work)
  --version                   Print Avi version

Groups: ${Object.keys(groups).join(', ')}
Run avi GROUP --help for actions.`;
  return `${usage}

  --data JSON|@FILE|-   JSON object, file or stdin (use stdin for sensitive values)
  --project PATH        Project directory; --global selects the global context
  --yes                 Confirm destructive operations or trusted plugin installation
  --json                Compact JSON, including Quick Chat replies`;
}

export function validateCommand({ group, words, yes, data, privateInput }) {
  if (!Object.hasOwn(groups, group)) throw new Error('Unknown group. See avi --help.');
  const freeText = group === 'quickchat';
  const usage = freeText ? groups.quickchat[0] : groups[group].find((item) => item.split(' ')[0] === (words[0] ?? ''));
  if (usage == null) throw new Error(`Unknown action. See avi ${group} --help.`);
  const acceptsTrailingText = freeText || (group === 'threads' && words[0] === 'send');
  const args = usage.split(' ').filter((part) => part && !part.startsWith('--'));
  if (words.length < args.filter((part) => !part.startsWith('[')).length || (!acceptsTrailingText && words.length > args.length)) {
    throw new Error(`Usage: avi ${group} ${usage}`);
  }
  if (usage.includes('--yes') && !yes) throw new Error('This action requires --yes.');
  if (usage.includes('--data') && !data) throw new Error('This action requires --data.');
  if (!privateInput && data && (group === 'vault' || group === 'providers' || usage.startsWith('mcp-save'))) {
    throw new Error('Use --data - or --data @FILE to keep credentials out of command history.');
  }
}
