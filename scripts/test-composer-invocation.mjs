import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { composerCommands } from '../src/shared/composer-commands.js';
import { findComposerInvocation } from '../src/renderer/lib/composer-invocation.js';

const composerSource = readFileSync(
  new URL('../src/renderer/components/Composer.jsx', import.meta.url),
  'utf8',
);

const pursuit = composerCommands.find(({ name }) => name === findComposerInvocation('/pursuit', 8).query);
assert.equal(pursuit.type, 'interceptor');
assert.equal(pursuit.availableInBot, false);

const modeHandlers = composerSource.slice(
  composerSource.indexOf('  async function changeWorkMode('),
  composerSource.indexOf('  async function submit('),
);
const compose = new Function('activeGoal', 'accept', `
  let workMode = null;
  let ultraMode = false;
  const setWorkMode = (value) => { workMode = value; };
  const setUltraMode = (value) => { ultraMode = value; };
  const onWorkModeChange = () => accept;
  const onUltraModeChange = () => accept;
  ${modeHandlers}
  return {
    goal: () => changeWorkMode('goal'),
    ultra: () => changeUltraMode(true),
    plan: () => changeWorkMode('plan'),
    pursuit: changePursuitMode,
    state: () => [workMode === 'plan' ? 'plan' : activeGoal ? 'goal' : workMode, ultraMode],
  };
`);
for (const order of [['ultra', 'goal'], ['goal', 'ultra'], ['plan', 'pursuit']]) {
  const draft = compose(null, true);
  for (const mode of order) await draft[mode](true);
  assert.deepEqual(draft.state(), ['goal', true]);
  await draft.pursuit(false);
  assert.deepEqual(draft.state(), [null, false]);
}
const active = compose({ status: 'active' }, true);
await active.pursuit(true);
assert.deepEqual(active.state(), ['goal', true]);
await active.pursuit(false);
assert.deepEqual(active.state(), ['goal', false]);
const rejected = compose(null, false);
await rejected.pursuit(true);
assert.deepEqual(rejected.state(), [null, false]);

assert.deepEqual(findComposerInvocation('/comando blablabla', 8), {
  prefix: '/',
  query: 'comando',
  start: 0,
});
assert.deepEqual(findComposerInvocation('blabla /comando', 15), {
  prefix: '/',
  query: 'comando',
  start: 7,
});
assert.equal(findComposerInvocation('blablabla/comando', 17), null);
assert.deepEqual(findComposerInvocation('use @thread', 11), {
  prefix: '@',
  query: 'thread',
  start: 4,
});
assert.equal(findComposerInvocation('user@example.com', 16), null);
assert.deepEqual(findComposerInvocation('$skill', 6), {
  prefix: '$',
  query: 'skill',
  start: 0,
});
assert.match(
  composerSource,
  /window\.setTimeout\(\(\) => \{\s*setDebouncedCommand\(\{ mode: commandMode, query: commandQuery \}\);\s*\}, 100\)/,
);
assert.match(
  composerSource,
  /const normalized = debouncedCommandQuery\.trim\(\)\.toLowerCase\(\)/,
);
assert.match(
  composerSource,
  /mentions\.list\(\{ folderPath: project\.path, query: debouncedCommandQuery \}\)/,
);
assert.match(
  composerSource,
  /const commandResultLimit = 30;/,
);
assert.match(
  composerSource,
  /const visibleCommandOptions = commandOptions\.slice\(0, commandResultLimit\);/,
);
assert.match(
  composerSource,
  /const activeCommandOption = commandQueryReady[\s\S]*?visibleCommandOptions\[commandIndex\][\s\S]*?: null;/,
);
assert.match(
  composerSource,
  /visibleCommandOptions\.map\(\(option, index\) =>/,
);
assert.match(
  composerSource,
  /\(current \+ 1\) % visibleCommandOptions\.length/,
);

console.log('Composer invocation, debounce, and result-limit tests passed.');
