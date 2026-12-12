import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceDirectory = fileURLToPath(new URL('.', import.meta.url));

function coreAssetDirectory() {
  return typeof Bun !== 'undefined' && process.resourcesPath
    ? join(process.resourcesPath, 'core')
    : null;
}

export function resolveCoreWorkerPath(name) {
  return join(coreAssetDirectory() ?? sourceDirectory, name);
}

export function resolveCorePromptPath(name) {
  const coreDirectory = coreAssetDirectory();
  return coreDirectory
    ? join(coreDirectory, 'prompts', name)
    : join(sourceDirectory, '..', 'prompts', name);
}
