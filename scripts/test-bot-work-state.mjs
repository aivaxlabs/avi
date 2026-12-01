import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  BOT_ACTIVITY_CATEGORIES,
  BOT_WORK_STATE_FILES,
  appendBotActivity,
  ensureBotWorkStateFiles,
  mutateBotWorkState,
  readBotWorkState,
} from '../src/main/bot-work-state.js';

const root = mkdtempSync(join(tmpdir(), 'bot-ws-test-'));
let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return { name, fn };
}

async function run(suite) {
  for (const t of suite) {
    try {
      await t.fn();
      passed++;
    } catch (err) {
      failed++;
      failures.push({ name: t.name, err });
    }
  }
}

function sub(name) {
  return resolve(join(root, name));
}

const T = '2026-01-01T00:00:00.000Z';

await run([
  test('constants: BOT_WORK_STATE_FILES has activity only', async () => {
    assert.deepEqual(Object.keys(BOT_WORK_STATE_FILES), ['activity']);
    assert.equal(BOT_WORK_STATE_FILES.activity, 'diary.json');
  }),
  test('constants: BOT_ACTIVITY_CATEGORIES', async () => {
    assert.deepEqual(BOT_ACTIVITY_CATEGORIES, new Set(['progress', 'discovery', 'decision', 'completed', 'failure']));
  }),
  test('ensure: creates diary.json on empty folder without inbox.json', async () => {
    const d = sub('ensure-create');
    await ensureBotWorkStateFiles(d);
    const activity = await readFile(join(d, 'diary.json'), 'utf8');
    assert.equal(activity.trim(), '[]');
    await assert.rejects(() => readFile(join(d, 'inbox.json'), 'utf8'), { code: 'ENOENT' });
  }),
  test('ensure: does not overwrite existing diary.json or legacy files', async () => {
    const d = sub('ensure-nooverwrite');
    await mkdir(d, { recursive: true });
    await writeFile(join(d, 'diary.json'), '[{"id":"a1","title":"Keep","description":"Kept","category":"progress","createdAt":"2026-01-01T00:00:00.000Z"}]', 'utf8');
    await writeFile(join(d, 'inbox.json'), '{"legacy":true}', 'utf8');
    await ensureBotWorkStateFiles(d);
    const state = await readBotWorkState(d);
    assert.equal(state.activity.length, 1);
    assert.equal(state.activity[0].title, 'Keep');
    assert.equal(await readFile(join(d, 'inbox.json'), 'utf8'), '{"legacy":true}');
  }),
  test('read: missing folder returns empty activity without error', async () => {
    const state = await readBotWorkState(sub('missing-dir'));
    assert.deepEqual(state, { activity: [] });
  }),
  test('read: corrupt diary.json throws validation error', async () => {
    const d = sub('corrupt-diary');
    await mkdir(d, { recursive: true });
    await writeFile(join(d, 'diary.json'), '{not-json', 'utf8');
    await assert.rejects(() => readBotWorkState(d));
  }),
  test('appendBotActivity: persists validated entry and rejects empty description', async () => {
    const d = sub('append-activity');
    await ensureBotWorkStateFiles(d);
    const entry = await appendBotActivity(d, {
      title: 'Finished audit',
      description: 'Checked every endpoint and confirmed zero regressions.',
      category: 'completed',
      createdAt: T,
    });
    assert.equal(entry.title, 'Finished audit');
    assert.equal(entry.category, 'completed');
    assert.ok(Date.parse(entry.createdAt) > 0);

    const state = await readBotWorkState(d);
    assert.equal(state.activity.length, 1);
    assert.equal(state.activity[0].id, entry.id);

    await assert.rejects(() => appendBotActivity(d, {
      title: 'Empty description',
      description: '   ',
      category: 'progress',
    }));
  }),
  test('mutateBotWorkState: serializes concurrent mutations on the same folder', async () => {
    const d = sub('concurrent');
    await ensureBotWorkStateFiles(d);
    await Promise.all([
      appendBotActivity(d, { title: 'One', description: 'First', category: 'progress' }),
      appendBotActivity(d, { title: 'Two', description: 'Second', category: 'decision' }),
    ]);
    const state = await readBotWorkState(d);
    assert.equal(state.activity.length, 2);
  }),
]);

rmSync(root, { recursive: true, force: true });

if (failed > 0) {
  for (const { name, err } of failures) {
    console.error(`FAIL ${name}:`, err);
  }
  process.exit(1);
}

console.log(`bot work state tests passed (${passed}/${passed})`);
