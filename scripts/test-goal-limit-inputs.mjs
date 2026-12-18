import assert from 'node:assert/strict';
import { goalLimitDraft, parseGoalLimit, timeUnits, tokenUnits } from '../src/renderer/lib/goal-limits.js';

assert.equal(parseGoalLimit({ amount: ' ', unit: 'Hours' }, timeUnits), null);
assert.equal(parseGoalLimit({ amount: '50', unit: 'Thousands' }, tokenUnits), 50_000);
assert.equal(parseGoalLimit({ amount: '1,5', unit: 'Millions' }, tokenUnits), 1_500_000);
assert.equal(parseGoalLimit({ amount: '1.5', unit: 'Hours' }, timeUnits), 5_400_000);
assert.equal(parseGoalLimit({ amount: '30', unit: 'Minutes' }, timeUnits), 1_800_000);
assert.equal(parseGoalLimit({ amount: '0.001', unit: 'Seconds' }, timeUnits), 1);
for (const amount of ['0', '-1', '1.5', '1k', '9007199254740992']) {
  assert.ok(Number.isNaN(parseGoalLimit({ amount, unit: 'Tokens' }, tokenUnits)));
}
for (const value of [null, 1, 999, 1_000, 50_000, 1_000_000, 3_600_000, Number.MAX_SAFE_INTEGER]) {
  assert.equal(parseGoalLimit(goalLimitDraft(value, tokenUnits, 'Tokens'), tokenUnits), value);
  assert.equal(parseGoalLimit(goalLimitDraft(value, timeUnits, 'Minutes'), timeUnits), value);
}
console.log('Goal limit unit tests passed.');
