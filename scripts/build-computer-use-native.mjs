import { copyFile, cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch)) {
  throw new Error('Build Computer Use on Windows x64 or ARM64 with the target architecture.');
}

const plugin = fileURLToPath(new URL('../built-in-plugins/computer-use/', import.meta.url));
const native = join(plugin, 'native');
const nodeGyp = join(plugin, 'node_modules/node-gyp/bin/node-gyp.js');
const output = join(native, `avi-computer-win32-${process.arch}.node`);

// 2026-12-20: extraResources copies the plugin tree, so keep MSBuild intermediates outside it.
const staging = await mkdtemp(join(tmpdir(), 'avi-computer-'));
try {
  await copyFile(join(native, 'binding.gyp'), join(staging, 'binding.gyp'));
  await cp(join(native, 'windows'), join(staging, 'windows'), { recursive: true });
  const build = Bun.spawn(['node', nodeGyp, 'rebuild', '--release', `--arch=${process.arch}`], {
    cwd: staging, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit',
  });
  if (await build.exited !== 0) throw new Error(`Computer Use build failed for ${process.arch}.`);

  await copyFile(join(staging, 'build/Release/avi_computer.node'), output);
  console.log(`Built ${output}.`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
