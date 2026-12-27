import assert from 'node:assert/strict';
import { once } from 'node:events';
import { parseOptions } from '../src/main/cli/options.js';
import { answerCommand, requestCommandLock } from '../src/main/cli/instance.js';

for (const typo of ['--profil', '--headles', '--remote-browsr', '--yess']) {
  assert.throws(() => parseOptions([typo, 'info']), /Unknown option/);
}
const args = ['--user-data-dir', 'test folder', '.', '--profile', 'Work', 'info'];
const options = parseOptions(args, process.cwd());
assert.equal(options.profile, 'Work');
assert.equal(options.command.group, 'info');
assert.deepEqual(parseOptions(['quickchat', '--', '--literal']).command.words, ['--literal']);
assert.equal(parseOptions(['--remote-browser']).enabled, undefined);
assert.equal(parseOptions(['--no-remote-control']).enabled, false);
assert.throws(() => parseOptions(['--headless=false']), /Invalid/);

// 2026-12-27: Exercise the real local pipe, without running an Electron profile or making model calls.
const cancelled = Promise.withResolvers();
const owner = {
  requestSingleInstanceLock({ cli }) {
    answerCommand(cli, async (command, signal) => {
      if (command.group === 'info') return 'ready';
      await once(signal, 'abort');
      cancelled.resolve();
    });
    return false;
  },
};
assert.deepEqual(await requestCommandLock(owner, { group: 'info' }), { value: 'ready' });
await assert.rejects(requestCommandLock(owner, { group: 'quickchat' }, 250), /timed out/);
const watchdog = setTimeout(() => cancelled.reject(new Error('The forwarded invocation did not stop.')), 5000);
await cancelled.promise.finally(() => clearTimeout(watchdog));
console.log('CLI options and cancellation tests passed.');
