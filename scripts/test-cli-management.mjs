// Integration test for the `avi` management CLI (local commands only).
//
// Run from the avi-desktop root: `node scripts/test-cli-management.mjs`
//
// Each command spawns a fresh Electron process loading the app (`electron .`)
// with an isolated userData/profile root, so no real Avi data is touched.
// Commands run sequentially: without --skip-single-instance, a second
// concurrent process for the same userData would quit before running the CLI.
//
// Contract under test: stdout is JSON (surrounding whitespace allowed),
// failures exit non-zero, global `--profile NAME`, `--data <JSON>` or
// `--data -` (stdin), and `--yes` to confirm destructive commands.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const electronPath = createRequire(import.meta.url)('electron');
const SPAWN_TIMEOUT_MS = 120_000;

const tempRoot = mkdtempSync(join(tmpdir(), 'avi-cli-management-test-'));
const home = join(tempRoot, 'home');
const projectPath = join(tempRoot, 'project');
mkdirSync(home, { recursive: true });
mkdirSync(projectPath, { recursive: true });

const env = {
  ...process.env,
  USERPROFILE: home,
  HOME: home,
  APPDATA: join(tempRoot, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(tempRoot, 'AppData', 'Local'),
};

function tryParseJson(text) {
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}

function runCli(args, { input } = {}) {
  const result = spawnSync(
    electronPath,
    [`--user-data-dir=${join(tempRoot, 'user-data')}`, '.', ...args],
    { cwd: repoRoot, env, encoding: 'utf8', input, timeout: SPAWN_TIMEOUT_MS },
  );
  assert.equal(result.error, undefined, `spawn failed for ${args.join(' ')}: ${result.error}`);
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    json: tryParseJson(result.stdout ?? ''),
  };
}

function runCliOk(args, options) {
  const result = runCli(args, options);
  assert.equal(
    result.status,
    0,
    `${args.join(' ')} exited ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  );
  assert.notEqual(result.json, null, `${args.join(' ')} did not print JSON to stdout: ${result.stdout}`);
  return result.json;
}

function asList(json) {
  if (Array.isArray(json)) return json;
  for (const key of ['profiles', 'items', 'entries', 'data', 'results']) {
    if (Array.isArray(json?.[key])) return json[key];
  }
  return null;
}

function findIdByName(value, name) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findIdByName(item, name);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    if (value.name === name && typeof value.id === 'string') return value.id;
    for (const child of Object.values(value)) {
      const found = findIdByName(child, name);
      if (found) return found;
    }
  }
  return null;
}

try {
  // profiles: list (fresh root has only Default), create, resolve by --profile NAME.
  const initialProfiles = asList(runCliOk(['profiles', 'list']));
  assert.ok(initialProfiles, 'profiles list should return a list');
  assert.ok(
    initialProfiles.some((profile) => profile?.isDefault === true || profile?.name === 'Default'),
    'profiles list should contain the Default profile',
  );

  const createdName = 'CLI Test Profile';
  const createdId = findIdByName(runCliOk(['profiles', 'create', createdName]), createdName);
  assert.ok(createdId, 'profiles create should return the created profile id');

  const info = runCliOk(['info', '--profile', createdName]);
  const infoProfileName = info?.profile?.name ?? info?.profileName;
  assert.equal(infoProfileName, createdName, 'info should report the --profile profile');
  const version = info?.version ?? info?.appVersion;
  assert.equal(typeof version, 'string', 'info should report the Avi version');
  assert.ok(version.length > 0, 'info version should not be empty');

  // personalization: inline --data, then --data - from stdin.
  runCliOk(['personalization', 'set', '--data', JSON.stringify({ userName: 'CLI Tester' })]);
  let personalization = runCliOk(['personalization', 'get']);
  assert.ok(
    JSON.stringify(personalization).includes('CLI Tester'),
    'personalization get should reflect the inline --data set',
  );

  runCliOk(['personalization', 'set', '--data', '-'], {
    input: `${JSON.stringify({ userName: 'CLI Tester Two' })}\n`,
  });
  personalization = runCliOk(['personalization', 'get']);
  assert.ok(
    JSON.stringify(personalization).includes('CLI Tester Two'),
    'personalization get should reflect the stdin --data set',
  );

  // Read-only management listings on the fresh profile.
  assert.notEqual(runCliOk(['settings', 'get']), null, 'settings get should return JSON');
  assert.notEqual(runCliOk(['models', 'defaults']), null, 'models defaults should return JSON');
  assert.notEqual(runCliOk(['maintenance', 'database']), null, 'maintenance database should return JSON');

  for (const args of [
    ['vault', 'list'],
    ['providers', 'list'],
    ['routers', 'list'],
    ['plugins', 'list'],
    ['bots', 'list'],
    ['threads', 'list'],
    ['job', 'list'],
    ['remote', 'status'],
  ]) {
    assert.notEqual(runCliOk(args), null, `${args.join(' ')} should return JSON`);
  }

  // context: list the temp project, create a skill inside it, verify on disk.
  assert.notEqual(
    runCliOk(['context', 'list', '--project', projectPath]),
    null,
    'context list should return JSON',
  );
  runCliOk(['context', 'create', 'skill', 'cli-test-skill', '--project', projectPath]);
  assert.ok(
    existsSync(join(projectPath, '.agents', 'skills', 'cli-test-skill', 'SKILL.md')),
    'context create skill should write .agents/skills/cli-test-skill/SKILL.md',
  );

  // profiles delete: without --yes must fail and keep the profile; with --yes removes it.
  const refused = runCli(['profiles', 'delete', createdId]);
  assert.notEqual(refused.status, 0, 'profiles delete without --yes should exit non-zero');

  runCliOk(['profiles', 'delete', createdId, '--yes']);
  const afterDelete = asList(runCliOk(['profiles', 'list']));
  assert.ok(afterDelete, 'profiles list after delete should return a list');
  assert.ok(
    !afterDelete.some((profile) => profile?.id === createdId),
    'profiles delete --yes should remove the profile',
  );

  process.stdout.write('test-cli-management: ok\n');
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
