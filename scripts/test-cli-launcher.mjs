// Offline behavioral test for the Windows `avi` launcher (installer/cli/avi.mjs).
//
// Runs avi.mjs under ELECTRON_RUN_AS_NODE with the repo Electron binary, exactly
// like avi.cmd does with the packaged Avi.exe. avi.mjs must dispatch to
// process.execPath (the GUI binary) with ELECTRON_RUN_AS_NODE removed and piped
// stdio, forwarding argv/stdin/stdout/stderr and the child exit code. The probe
// below stands in for the GUI entry point: the unpackaged Electron binary loads
// it as the main script, and it reads stdin synchronously from fd 0 (the async
// stdin 'data' event does not fire reliably in a GUI-subsystem child).
//
// This test never touches the real user PATH and never runs the installer.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const aviMjsPath = join(repoRoot, 'installer', 'cli', 'avi.mjs');
assert.ok(existsSync(aviMjsPath), 'installer/cli/avi.mjs exists');

const electronCandidates = [
  join(repoRoot, 'node_modules', '.bin', 'electron.exe'),
  join(repoRoot, 'node_modules', '.bin', 'electron'),
];
const electronPath = electronCandidates.find((candidate) => existsSync(candidate));

if (process.platform !== 'win32' || !electronPath) {
  console.log('ok - launcher behavioral test skipped (requires Windows and the repo Electron binary)');
} else {
  const probeDirectory = mkdtempSync(join(tmpdir(), 'avi-cli-launcher-'));
  try {
    const probePath = join(probeDirectory, 'gui-child-probe.cjs');
    writeFileSync(
      probePath,
      [
        "const fs = require('node:fs');",
        "let input = '';",
        "try { input = fs.readFileSync(0, 'utf8'); } catch { input = ''; }",
        "console.log('ARGV:' + JSON.stringify(process.argv.slice(2)));",
        "console.log('STDIN:' + input);",
        "console.error('STDERR-MARKER');",
        "process.exit(Number(process.env.AVI_PROBE_EXIT_CODE || '7'));",
        '',
      ].join('\n'),
      'utf8',
    );

    const runLauncher = (expectedExitCode) => spawnSync(
      electronPath,
      [aviMjsPath, probePath, '--profile=foo', 'arg with spaces'],
      {
        encoding: 'utf8',
        input: 'pipe-data',
        timeout: 30_000,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          AVI_PROBE_EXIT_CODE: String(expectedExitCode),
        },
      },
    );

    for (const expectedExitCode of [7, 0]) {
      const result = runLauncher(expectedExitCode);
      assert.equal(result.error, undefined, `launcher runs without spawn error (exit ${expectedExitCode}): ${result.error}`);
      assert.equal(result.status, expectedExitCode, `launcher propagates child exit code ${expectedExitCode}`);
      assert.ok(result.stdout.includes('--profile=foo'), 'launcher forwards --profile=foo to the GUI child');
      assert.ok(result.stdout.includes('arg with spaces'), 'launcher forwards arguments with spaces to the GUI child');
      assert.ok(result.stdout.includes('STDIN:pipe-data'), 'launcher forwards stdin to the GUI child');
      assert.ok(result.stderr.includes('STDERR-MARKER'), 'launcher forwards child stderr');
    }
    console.log('ok - avi.mjs forwards argv/stdin/stdout/stderr and propagates exit codes 7 and 0');
  } finally {
    rmSync(probeDirectory, { recursive: true, force: true });
  }
}
