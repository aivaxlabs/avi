import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, 'build', 'core');
const promptSource = join(root, 'src', 'prompts');

await mkdir(output, { recursive: true });

async function build(args) {
  const child = Bun.spawn(['bun', 'build', ...args], {
    cwd: root,
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) throw new Error(`Core build failed with exit code ${exitCode}`);
}

await build([
  'src/main/search-worker.js',
  'src/main/overview-worker.js',
  '--target=bun',
  '--external=electron',
  '--external=node:sqlite',
  `--outdir=${output}`,
]);
await build([
  'src/main/core.js',
  '--compile',
  '--target=bun',
  '--external=electron',
  '--external=node:sqlite',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-bunfig',
  '--no-compile-autoload-package-json',
  '--no-compile-autoload-tsconfig',
  `--outfile=${join(output, process.platform === 'win32' ? 'avi-core.exe' : 'avi-core')}`,
]);
await cp(promptSource, join(output, 'prompts'), {
  recursive: true,
  filter: (source) => source !== join(promptSource, 'context'),
});
