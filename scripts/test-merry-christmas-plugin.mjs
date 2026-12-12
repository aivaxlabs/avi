import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { minimatch } from 'minimatch';
import { PluginManager } from '../src/main/plugin-manager.js';

const source = fileURLToPath(new URL('../built-in-plugins/merry-christmas/', import.meta.url));
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const resources = packageJson.build.extraResources.find((entry) => entry.from === 'built-in-plugins');
assert.equal(resources?.to, 'built-in-plugins');
for (const file of await readdir(source, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const relativePath = `merry-christmas/${relative(source, join(file.parentPath, file.name)).split(sep).join('/')}`;
  const included = resources.filter.some((pattern) => !pattern.startsWith('!') && minimatch(relativePath, pattern));
  const excluded = resources.filter.some((pattern) => pattern.startsWith('!') && minimatch(relativePath, pattern.slice(1), { dot: true }));
  assert.ok(included && !excluded, `${relativePath} must be packaged`);
}

const parent = join(tmpdir(), '.avi', 'visualizations', `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`, 'merry-christmas-tests');
await mkdir(parent, { recursive: true });
const root = await mkdtemp(join(parent, 'run-'));
let state = null;
const options = {
  pluginsDir: join(root, 'installed'),
  builtInPluginsDir: join(root, 'bundled'),
  getBuiltInPluginState: () => state,
  setBuiltInPluginState: (value) => { state = value; },
};
try {
  await cp(source, join(options.builtInPluginsDir, 'merry-christmas'), { recursive: true });
  const manager = new PluginManager(options);
  await manager.initialize();
  assert.deepEqual(manager.getFailures(), []);
  const plugin = manager.list().find((entry) => entry.id === 'merry-christmas');
  assert.ok(plugin, 'built-in plugin is discovered');
  assert.equal(plugin.builtIn, true);
  assert.equal(plugin.enabled, false);
  assert.deepEqual(manager.getContributions('stylesheets'), []);

  await manager.setEnabled('merry-christmas', true);
  assert.deepEqual(manager.getFailures(), []);
  assert.equal(manager.list()[0].status, 'active');
  const stylesheet = manager.getContributions('stylesheets').find((entry) => entry.id === 'merry-christmas');
  assert.equal(stylesheet?.pluginId, 'merry-christmas');
  const village = await readFile(join(source, 'village.svg'), 'base64');
  assert.ok(stylesheet.css.includes(`data:image/svg+xml;base64,${village}`), 'the renderer receives the complete village artwork');
  assert.doesNotMatch(stylesheet.css, /url\(\s*['"]?\.\//, 'no plugin-relative asset URLs remain');
  assert.equal(state['merry-christmas'], true);
  await manager.deactivateAll();

  const reloaded = new PluginManager(options);
  await reloaded.initialize();
  await reloaded.activateAll();
  assert.deepEqual(reloaded.getFailures(), []);
  assert.equal(reloaded.list()[0].enabled, true);
  assert.equal(reloaded.getContributions('stylesheets').some((entry) => entry.id === 'merry-christmas'), true);
  await reloaded.setEnabled('merry-christmas', false);
  assert.equal(state['merry-christmas'], false);
  assert.deepEqual(reloaded.getContributions('stylesheets'), []);
  await reloaded.deactivateAll();

  const disabled = new PluginManager(options);
  await disabled.initialize();
  assert.equal(disabled.list()[0].enabled, false);
  assert.deepEqual(disabled.getContributions('stylesheets'), []);
  assert.deepEqual(disabled.getFailures(), []);
  console.log('Merry Christmas built-in discovery, lifecycle, persistence and packaging checks passed.');
} finally {
  await rm(root, { recursive: true, force: true });
}
