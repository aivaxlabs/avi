import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  describeActivationWindow,
  isWithinActivationWindow,
  nextWindowOpening,
} from '../src/main/bot-scheduling.js';

const base = new Date('2026-08-19T12:00:00'); // Wednesday (day 3)
const wednesday = base.getTime();

// isWithinActivationWindow
assert.equal(isWithinActivationWindow({}, base), true, 'empty window allows any time');
assert.equal(
  isWithinActivationWindow({ days: [3] }, base),
  true,
  'matching day allowed',
);
assert.equal(
  isWithinActivationWindow({ days: [0, 6] }, base),
  false,
  'non-matching day blocked',
);
assert.equal(
  isWithinActivationWindow({ startMinute: 9 * 60, endMinute: 18 * 60 }, base),
  true,
  '12:00 inside business hours',
);
assert.equal(
  isWithinActivationWindow({ startMinute: 13 * 60, endMinute: 18 * 60 }, base),
  false,
  '12:00 before afternoon window',
);
assert.equal(
  isWithinActivationWindow({ startMinute: 22 * 60, endMinute: 6 * 60 }, base),
  false,
  '12:00 outside overnight window',
);
assert.equal(
  isWithinActivationWindow({ startMinute: 22 * 60, endMinute: 6 * 60 }, new Date('2026-08-19T23:30:00')),
  true,
  '23:30 inside overnight window',
);
assert.equal(
  isWithinActivationWindow({ startMinute: 22 * 60, endMinute: 6 * 60 }, new Date('2026-08-19T05:00:00')),
  true,
  '05:00 inside overnight window tail',
);
assert.equal(
  isWithinActivationWindow({ startMinute: 9 * 60, endMinute: 18 * 60, days: [1, 3, 5] }, base),
  true,
  'day plus time range both applied',
);
assert.equal(
  isWithinActivationWindow({ endMinute: 0 }, base),
  false,
  'an until-midnight-only window is empty',
);
assert.equal(
  isWithinActivationWindow({ startMinute: 9 * 60, endMinute: 9 * 60 }, base),
  false,
  'equal time bounds form an empty window',
);

// nextWindowOpening
assert.equal(
  nextWindowOpening({ startMinute: 13 * 60 }, base),
  new Date('2026-08-19T13:00:00').getTime(),
  'same-day opening',
);
assert.equal(
  nextWindowOpening({ days: [4], startMinute: 9 * 60 }, base),
  new Date('2026-08-20T09:00:00').getTime(),
  'next allowed day opening',
);
assert.equal(
  nextWindowOpening({ startMinute: 22 * 60, endMinute: 6 * 60 }, new Date('2026-08-19T07:00:00')),
  new Date('2026-08-19T22:00:00').getTime(),
  'overnight window reopens at night',
);
assert.equal(
  nextWindowOpening({ endMinute: 0 }, wednesday),
  wednesday,
  'empty windows return a numeric epoch without searching for an opening',
);
assert.equal(
  nextWindowOpening({ startMinute: 9 * 60, endMinute: 9 * 60 }, wednesday),
  wednesday,
  'equal bounds return a numeric epoch without searching for an opening',
);

// describeActivationWindow
assert.equal(describeActivationWindow({}), 'every day, any time');
assert.equal(
  describeActivationWindow({ days: [1, 3], startMinute: 540, endMinute: 1080 }),
  'Mon, Wed, 09:00-18:00',
);
assert.equal(describeActivationWindow({ startMinute: 540 }), 'every day, from 09:00');

const [preloadSource, runtimeSource] = await Promise.all([
  readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8'),
  readFile(new URL('../src/main/runtime.js', import.meta.url), 'utf8'),
]);
const preloadBotChannels = [...preloadSource.matchAll(/invoke\('(bots:[^']+)'/g)]
  .map((match) => match[1]);
assert.ok(preloadBotChannels.length > 0, 'preload must expose bot channels');
for (const channel of preloadBotChannels) {
  assert.ok(
    runtimeSource.includes(`applicationIpc.handle('${channel}'`),
    `runtime must register the ${channel} application handler`,
  );
}
// The retired work queue must not surface in either boundary again.
assert.ok(!preloadBotChannels.includes('bots:remove-priority-item'), 'preload must not expose the removed priority queue channel');
assert.ok(!preloadBotChannels.includes('bots:reorder-priority-queue'), 'preload must not expose the removed priority queue channel');
assert.doesNotMatch(runtimeSource, /bots:remove-priority-item|bots:reorder-priority-queue/, 'runtime must not register priority queue handlers');
assert.doesNotMatch(runtimeSource, /workQueueId/, 'runtime must not reference the removed work queue focus');
assert.doesNotMatch(preloadSource, /workQueueId/, 'preload must not reference the removed work queue focus');

console.log('bot scheduling and IPC contract tests passed');
