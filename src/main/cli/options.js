import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const switches = ['remote-control', 'remote-opencode', 'remote-browser'];
const options = {
  // 2026-12-27: Electron and the launcher share argv with Avi. Keep their switches explicit.
  'user-data-dir': { type: 'string' },
  'no-sandbox': { type: 'boolean' },
  'disable-gpu': { type: 'boolean' },
  'skip-single-instance': { type: 'boolean' },
  'inactive-bots': { type: 'boolean' },
  'memory-trace': { type: 'boolean' },
  hidden: { type: 'boolean' },
  updated: { type: 'boolean' },
  profile: { type: 'string' },
  'remote-control-port': { type: 'string' },
  'browser-dangerous-full-access': { type: 'boolean' },
  headless: { type: 'boolean' },
  project: { type: 'string' },
  global: { type: 'boolean' },
  data: { type: 'string' },
  yes: { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};
for (const name of switches) {
  options[name] = { type: 'boolean' };
  options[`no-${name}`] = { type: 'boolean' };
}

export const startup = { browser: true, openCode: true, headless: false, fullAccess: false };

export function parseOptions(args, devAppPath) {
  const { values, positionals, tokens } = parseArgs({ args, options, strict: false, allowPositionals: true, tokens: true });
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (!Object.hasOwn(options, token.name)) throw new Error(`Unknown option: ${token.rawName}`);
    const definition = options[token.name];
    if (typeof values[token.name] !== definition.type
      || (definition.type === 'boolean' && token.value !== undefined)
      || (definition.type === 'string' && (!token.value?.trim() || token.value.startsWith('--')))) {
      throw new Error(`Invalid or missing value for ${token.rawName}.`);
    }
  }
  const toggle = (name) => {
    if (values[name] && values[`no-${name}`]) throw new Error(`Conflicting options for --${name}.`);
    return values[`no-${name}`] ? false : values[name];
  };
  const port = values['remote-control-port'];
  if (port && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) throw new Error('Port must be between 1 and 65535.');
  if (values.project && values.global) throw new Error('Choose either --project or --global.');
  // 2026-12-27: The development entry is a positional, never a switch value like --user-data-dir PATH.
  if (devAppPath && positionals.length && (positionals[0] === '.' || resolve(positionals[0]) === devAppPath)) {
    positionals.shift();
  }
  const [group, ...words] = positionals;
  const command = group && group !== 'help' ? {
    group,
    words,
    yes: values.yes === true,
    cwd: process.cwd(),
    project: values.project && resolve(values.project),
  } : null;
  if (command && values.data && !values.help) {
    const source = values.data;
    command.privateInput = source === '-' || source.startsWith('@');
    const text = command.privateInput ? readFileSync(source === '-' ? 0 : resolve(source.slice(1)), 'utf8') : source;
    if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error('Command input exceeds 4 MiB.');
    try { command.data = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('Expected a JSON object for --data.'); }
    if (!command.data || typeof command.data !== 'object' || Array.isArray(command.data)) throw new Error('Expected a JSON object for --data.');
  }
  const enabled = toggle('remote-control');
  const browser = toggle('remote-browser');
  const openCode = toggle('remote-opencode');
  const fullAccess = values['browser-dangerous-full-access'] === true;
  if (enabled === false && (browser || openCode || fullAccess)) throw new Error('Remote services require --remote-control.');
  if (fullAccess && browser === false) throw new Error('Full browser access requires --remote-browser.');
  const serviceOptions = Boolean(enabled != null || browser != null || openCode != null || fullAccess || port || values.headless);
  if (command && serviceOptions) {
    throw new Error('Start Avi with service flags first. Run management commands separately.');
  }
  return {
    command,
    profile: values.profile?.trim(),
    headless: Boolean(command || values.headless),
    fullAccess,
    serviceOptions,
    requestsListener: Boolean(browser || openCode || fullAccess || port),
    enabled,
    browser: browser ?? true,
    openCode: openCode ?? true,
    port: port ? Number(port) : undefined,
    json: values.json,
    help: values.help || group === 'help',
    helpGroup: group === 'help' ? words[0] : group,
    version: values.version,
  };
}
