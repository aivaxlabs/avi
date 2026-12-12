import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCustomTheme } from '../src/main/custom-theme-plugin.js';
import { PluginManager } from '../src/main/plugin-manager.js';
import { buildCustomThemeCss } from '../src/shared/custom-theme.js';

const timestamp = new Date().toISOString().slice(0, 16).replace('T', '-').replaceAll(':', '-');
const testParent = join(tmpdir(), '.avi', 'visualizations', `${timestamp}-UTC`, 'custom-theme-plugin');
await mkdir(testParent, { recursive: true });
const root = await mkdtemp(join(testParent, 'test-'));

try {
  const pluginsDir = join(root, 'plugins');
  const manager = new PluginManager({ pluginsDir });
  await manager.initialize();
  const staleManager = new PluginManager({ pluginsDir });
  await staleManager.initialize();

  const draft = { name: 'Blue "Hour" \\ Theme', font: 'serif', accent: '#834fac', contrast: 70 };
  const first = await createCustomTheme(manager, draft);
  const second = await createCustomTheme(manager, draft);
  assert.match(first.themeId, /^custom-theme-[0-9a-f-]{36}$/);
  assert.notEqual(first.themeId, second.themeId);
  assert.equal(second.themes.length, 2);
  const firstTheme = second.themes.find((theme) => theme.id === first.themeId);
  assert.equal(firstTheme.pluginId, first.themeId);
  assert.equal(firstTheme.name, draft.name);
  assert.equal(firstTheme.css, buildCustomThemeCss(first.themeId, draft));

  const sourcePath = join(pluginsDir, first.themeId, 'plugin.js');
  const source = await readFile(sourcePath, 'utf8');
  const plugin = (await import(pathToFileURL(sourcePath).href)).default;
  assert.deepEqual(plugin.capabilities, []);
  assert.equal(plugin.contributions.themes.length, 1);
  assert.equal(manager.getStatus().reloadRequired, true);

  const copiedSource = join(root, 'existing.js');
  await writeFile(copiedSource, source);
  await assert.rejects(() => manager.sideload(copiedSource, { createOnly: true }), /already exists/);
  await assert.rejects(() => staleManager.sideload(copiedSource, { createOnly: true }), /EEXIST|exist/i);
  assert.equal(await readFile(sourcePath, 'utf8'), source);
  const firstDirectory = join(pluginsDir, first.themeId);
  const caseVariant = join(pluginsDir, first.themeId.toUpperCase());
  const holdingDirectory = join(root, 'holding');
  await rename(firstDirectory, holdingDirectory);
  await rename(holdingDirectory, caseVariant);
  await assert.rejects(() => staleManager.sideload(copiedSource, { createOnly: true }), /already exists/);
  assert.equal(await readFile(join(caseVariant, 'plugin.js'), 'utf8'), source);
  await rename(caseVariant, holdingDirectory);
  await rename(holdingDirectory, firstDirectory);
  await assert.rejects(() => createCustomTheme(manager, { ...draft, css: ':root{}' }));
  assert.equal(manager.getContributions('themes').length, 2);
  assert.equal((await readdir(pluginsDir)).some((entry) => entry.startsWith('.install-')), false);

  const reloaded = new PluginManager({ pluginsDir });
  await reloaded.initialize();
  assert.deepEqual(
    reloaded.getContributions('themes').map((theme) => theme.id).sort(),
    [first.themeId, second.themeId].sort(),
  );
  console.log('Custom theme plugin integration passed.');
} finally {
  await rm(root, { recursive: true, force: true });
}
