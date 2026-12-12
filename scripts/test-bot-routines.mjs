import assert from 'node:assert/strict';
import {
  emptyRoutinesDocument,
  observeRoutineSchedule,
  parseRoutines,
  parseRoutinesFile,
  routineNextRunAt,
  serializeRoutines,
} from '../src/main/bot-routines.js';

const minutes = (value) => `${value} * * * *`;
// Cron matches local time, so the fixtures must be built with local dates.
const at = (year, month, day, hour, minute) => new Date(year, month - 1, day, hour, minute, 0);

// Parsing
const valid = parseRoutines({
  version: 1,
  routines: [
    { id: 'triage', name: 'Triage inbox', cron: '0 9 * * 1-5', prompt: 'Review new items.' },
    { id: 'heartbeat', name: 'Heartbeat', cron: '*/30 * * * *', prompt: 'Check status.', enabled: false },
  ],
});
assert.deepEqual(valid.errors, [], 'valid routines produce no errors');
assert.equal(valid.routines.length, 2);
assert.equal(valid.routines[1].enabled, false, 'enabled defaults to true when omitted and is preserved when false');

const broken = parseRoutines({
  version: 1,
  routines: [
    { id: 'ok', name: 'Ok', cron: '0 9 * * *', prompt: 'Fine.' },
    { id: 'bad-cron', name: 'Bad cron', cron: 'nope', prompt: 'P.' },
    { id: 'ok', name: 'Duplicate', cron: '0 9 * * *', prompt: 'P.' },
    { id: 'missing prompt', name: 'Missing', cron: '0 9 * * *' },
    'not an object',
  ],
});
assert.equal(broken.routines.length, 1, 'invalid entries are skipped without disabling the others');
assert.equal(broken.routines[0].id, 'ok');
assert.equal(broken.errors.length, 4, 'each invalid entry reports one error');
assert.match(broken.errors[0], /cron/);
assert.match(broken.errors[1], /duplicate/i);

assert.deepEqual(
  parseRoutines({ version: 2, routines: [] }).errors.length,
  1,
  'unsupported versions are rejected',
);
assert.deepEqual(
  parseRoutines({ routines: 'nope' }).errors.length,
  1,
  'a missing or non-array routines list is rejected',
);
assert.deepEqual(parseRoutinesFile('{not json').errors, ['routines.json: invalid JSON.']);
assert.deepEqual(parseRoutinesFile(JSON.stringify(emptyRoutinesDocument())), { routines: [], errors: [] });

// Serialization round-trip
const document = { version: 1, routines: [{ id: 'a', name: 'A', cron: minutes(5), prompt: 'p' }] };
assert.deepEqual(parseRoutinesFile(serializeRoutines(document)).routines[0].id, 'a');

// Next run
const enabledRoutine = { id: 'a', cron: '0 9 * * *', enabled: true };
assert.deepEqual(
  routineNextRunAt(enabledRoutine, at(2026, 12, 10, 8, 0)),
  at(2026, 12, 10, 9, 0),
  'next run is the first occurrence strictly after the reference time',
);
assert.equal(routineNextRunAt({ ...enabledRoutine, enabled: false }, at(2026, 12, 10, 8, 0)), null);

const routine = { id: 'a', name: 'A', cron: '0 4 * * *', prompt: 'p', enabled: true };
const before = at(2026, 12, 10, 3, 59);
const scheduled = at(2026, 12, 10, 4, 0);
const resumed = at(2026, 12, 10, 8, 0);
const observe = (now, options = {}, routines = [routine]) => observeRoutineSchedule(routines, {
  now,
  eligible: true,
  catchUp: true,
  maxTickGapMs: 60_000,
  ...options,
});
const initial = observe(before);
assert.deepEqual(observe(resumed).due, [], 'a newly observed routine is never retroactive');
const normal = observe(scheduled, { state: initial.state, catchUp: false });
assert.equal(normal.due[0].scheduledFor, scheduled.toISOString(), 'a never-run routine fires at its first observed time');
assert.equal(normal.due[0].recovered, false);
assert.deepEqual(observe(resumed, { state: initial.state, catchUp: false }).due, []);
const recovered = observe(resumed, { state: initial.state });
assert.deepEqual(recovered.due, [{ routine, scheduledFor: scheduled.toISOString(), recovered: true }]);
assert.deepEqual(observe(resumed, { state: recovered.state }).due, recovered.due, 'pending work survives another tick');
assert.deepEqual(observe(resumed, { state: recovered.state, windows: [{ endMinute: 9 * 60 }] }).due, recovered.due,
  'a window change preserves a pending occurrence that still qualifies');
assert.deepEqual(observe(resumed, {
  state: recovered.state,
  routineRuns: { a: resumed.toISOString() },
}).due, [], 'a sent activation is not duplicated');
assert.deepEqual(observe(resumed, { state: recovered.state, catchUp: false }).due, [], 'disabling catch-up cancels pending recovered work');

for (const windows of [
  [{ startMinute: 8 * 60 }, {}],
  [{}, { startMinute: 8 * 60 }],
]) {
  const { state } = observe(before, { windows });
  const rejected = observe(scheduled, { state, windows });
  assert.deepEqual(rejected.due, [], 'a live occurrence outside either window is skipped');
  assert.deepEqual(observe(resumed, { state, windows }).due, [], 'a missed occurrence outside either window is not recovered');
  assert.deepEqual(observe(resumed, { state: rejected.state, windows }).due, [], 'opening the window does not resurrect skipped work');
}

const mixed = [{ ...routine, cron: '0 4,5,6 * * *' }];
const overnight = [{ startMinute: 21 * 60, endMinute: 8 * 60 }, { startMinute: 5 * 60 }];
const beforeMixed = observe(before, { windows: overnight }, mixed);
const recoveredMixed = observe(resumed, { state: beforeMixed.state, windows: overnight }, mixed);
assert.deepEqual(recoveredMixed.due.map(({ scheduledFor }) => scheduledFor), [at(2026, 12, 10, 5, 0).toISOString()],
  'an ineligible occurrence does not hide a later allowed one, and missed times collapse into one run');
assert.deepEqual(observe(resumed, { state: initial.state }, [{ ...routine, enabled: false }]).due, []);
assert.deepEqual(observe(resumed, { state: initial.state }, [{ ...routine, cron: '0 5 * * *' }]).due, [],
  'editing the cron does not replay time under the old schedule');

console.log('bot routines tests passed');
