import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));

assert.ok(!/chisel/i.test(JSON.stringify(pkg)), 'package.json no longer references Chisel');
assert.equal(pkg.build.beforePack, undefined, 'no beforePack hook');
for (const section of ['win', 'mac', 'linux']) {
  const extra = pkg.build[section]?.extraResources;
  assert.ok(
    !Array.isArray(extra) || extra.every((entry) => !/chisel|\.avi-bin/i.test(JSON.stringify(entry))),
    `${section} extraResources has no Chisel entries`,
  );
}
console.log('ok - package.json has no Chisel packaging hooks or resources');

for (const rendererOnly of ['boring-avatars', 'diff', 'dompurify', 'katex', 'mdast-util-to-string', 'mermaid', 'monaco-editor', 'remark-directive']) {
  assert.equal(pkg.dependencies[rendererOnly], undefined, `${rendererOnly} is bundled by Vite and stays out of app.asar`);
  assert.ok(pkg.devDependencies[rendererOnly], `${rendererOnly} remains available to the renderer build`);
}
assert.deepEqual(pkg.build.electronLanguages, ['en-US']);
const pluginFilter = pkg.build.extraResources.find((entry) => entry.from === 'built-in-plugins').filter;
for (const excluded of ['node-gyp', '@types']) {
  assert.ok(pluginFilter.includes(`!**/node_modules/${excluded}/**/*`), `built-in plugins exclude ${excluded}`);
}
console.log('ok - package excludes renderer sources, unused locales and build-only plugin modules');

// Windows PATH bin: installer/cli ships to <install>\bin (never the install root,
// where Avi.exe would shadow avi.cmd via PATHEXT .EXE precedence).
const normalizePackagingPath = (value) => String(value ?? '').replaceAll('\\', '/').replace(/\/$/, '');
const winExtraFiles = pkg.build.win?.extraFiles ?? [];
assert.ok(
  winExtraFiles.some((entry) => normalizePackagingPath(entry.from) === 'installer/cli' && normalizePackagingPath(entry.to) === 'bin'),
  'win.extraFiles ships installer/cli to bin',
);
const cliSource = (name) => {
  const path = join(repoRoot, 'installer', 'cli', name);
  assert.ok(existsSync(path), `installer/cli/${name} exists`);
  return readFileSync(path, 'utf8');
};
const aviCmd = cliSource('avi.cmd');
assert.match(aviCmd, /ELECTRON_RUN_AS_NODE=1/, 'avi.cmd runs Avi.exe as Node');
assert.match(aviCmd, /avi\.mjs/, 'avi.cmd dispatches to avi.mjs');
assert.match(aviCmd, /%\*/, 'avi.cmd forwards all arguments');
assert.match(aviCmd, /exit \/b %ERRORLEVEL%/i, 'avi.cmd propagates the exit code');
const aviMjs = cliSource('avi.mjs');
assert.match(aviMjs, /process\.execPath/, 'avi.mjs dispatches to the GUI binary via process.execPath');
assert.match(aviMjs, /delete\s+process\.env\.ELECTRON_RUN_AS_NODE/, 'avi.mjs removes ELECTRON_RUN_AS_NODE for the GUI child');
assert.match(aviMjs, /stdio\s*:\s*['"]pipe['"]/, 'avi.mjs spawns the GUI child with piped stdio');
assert.match(aviMjs, /process\.exit(Code)?\s*\(/, 'avi.mjs propagates the child exit code');
const pathPs1 = cliSource('path.ps1');
assert.match(pathPs1, /CurrentUser\.CreateSubKey\('Environment'\)/, 'PATH belongs to the installing user');
assert.match(pathPs1, /DoNotExpandEnvironmentNames/, 'PATH references must stay unexpanded');
assert.match(pathPs1, /SetValue\('Path'/, 'PATH changes are persisted');
assert.match(pathPs1, /\$Bin/, 'path.ps1 manages the bin directory entry');
const installerNsh = readFileSync(join(repoRoot, 'installer', 'installer.nsh'), 'utf8');
assert.match(installerNsh, /!macro customInstall/, 'installer.nsh defines customInstall');
assert.match(installerNsh, /!macro customUnInstall/, 'installer.nsh defines customUnInstall');
assert.match(installerNsh, /path\.ps1/, 'installer.nsh invokes path.ps1');
assert.match(installerNsh, /\$INSTDIR[\\/]bin/, 'installer.nsh passes the bin directory to path.ps1');
console.log('ok - Windows installer ships bin/avi.cmd + avi.mjs + path.ps1 and manages the per-user PATH');

for (const removed of ['scripts/before-pack.mjs', 'scripts/prepare-chisel.mjs', 'scripts/test-prepare-chisel.mjs']) {
  assert.ok(!existsSync(join(repoRoot, removed)), `${removed} is removed`);
}
console.log('ok - Chisel packaging scripts are removed');

for (const [name, command] of Object.entries(pkg.scripts)) {
  for (const match of command.matchAll(/scripts\/[\w.-]+\.mjs/g)) {
    assert.ok(existsSync(join(repoRoot, match[0])), `${name} target exists: ${match[0]}`);
  }
}
console.log('ok - every package.json script target exists');

for (const file of readdirSync(join(repoRoot, 'scripts'))) {
  if (!file.startsWith('test-') || !file.endsWith('.mjs')) continue;
  // This contract test is the one place allowed to name the removed scripts.
  if (file === 'test-package-contract.mjs') continue;
  const source = readFileSync(join(repoRoot, 'scripts', file), 'utf8');
  assert.ok(!/prepare-chisel|before-pack/i.test(source), `${file} does not reference removed Chisel scripts`);
}
console.log('ok - no test script references the removed Chisel packaging scripts');

const builtinSet = new Set(builtinModules.flatMap((name) => [name, name.replace(/^node:/, '')]));
const importPattern = /(?:import\s+(?:[^'"\n;]*?\s+from\s+)?|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
const runtimeDirs = ['src/main', 'src/preload', 'src/providers', 'src/shared'];

function collectRuntimeFiles(dirPath) {
  const files = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const entryPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectRuntimeFiles(entryPath));
    } else if (/\.(?:js|mjs|cjs)$/.test(entry.name)) {
      files.push(entryPath);
    }
  }
  return files;
}

for (const relativeDir of runtimeDirs) {
  for (const filePath of collectRuntimeFiles(join(repoRoot, relativeDir))) {
    const source = readFileSync(filePath, 'utf8');
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1];
      if (
        specifier.startsWith('./')
        || specifier.startsWith('../')
        || specifier.startsWith('/')
        || specifier === 'electron'
        || specifier.startsWith('node:')
        || builtinSet.has(specifier)
      ) {
        continue;
      }
      const packageName = specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0];
      assert.ok(
        pkg.dependencies[packageName],
        `${filePath.slice(repoRoot.length + 1)} imports '${specifier}', which must be declared in package.json dependencies`,
      );
    }
  }
}
console.log('ok - packaged runtime sources only import declared dependencies');
