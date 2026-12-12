import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCustomThemeCss, validateCustomTheme } from '../shared/custom-theme.js';

export async function createCustomTheme(pluginManager, input) {
  const draft = validateCustomTheme(input);
  const themeId = `custom-theme-${randomUUID()}`;
  const definition = {
    apiVersion: 2,
    id: themeId,
    name: draft.name,
    version: '1.0.0',
    description: 'A custom theme created in Avi.',
    capabilities: [],
    contributions: {
      themes: [{
        id: themeId,
        name: draft.name,
        tagline: 'Custom theme',
        css: buildCustomThemeCss(themeId, draft),
      }],
    },
  };
  const sourceDirectory = join(pluginManager.pluginsDir, `.install-source-${randomUUID()}`);
  const sourcePath = join(sourceDirectory, 'plugin.js');

  await mkdir(pluginManager.pluginsDir, { recursive: true });
  await mkdir(sourceDirectory);
  try {
    await writeFile(sourcePath, `export default ${JSON.stringify(definition, null, 2)};\n`, { flag: 'wx' });
    await pluginManager.sideload(sourcePath, { createOnly: true });
  } finally {
    await rm(sourceDirectory, { recursive: true, force: true });
  }

  const themes = pluginManager.getContributions('themes');
  if (!themes.some((theme) => theme.id === themeId && theme.pluginId === themeId)) {
    const plugin = pluginManager.list().find((item) => item.id === themeId);
    throw new Error(plugin?.error ?? 'The custom theme could not be activated.');
  }
  return { themeId, themes };
}
