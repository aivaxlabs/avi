import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installUnixCli } from '../src/main/cli/unix-path.js';

if (process.platform === 'win32') {
  console.log('Unix shell tests require Linux or macOS.');
  process.exit(0);
}

const root = await mkdtemp(join(tmpdir(), 'avi-cli-unix-'));
const image = join(root, "Avi's $(false) image.AppImage");
const mac = join(root, 'User Applications/Avi.app/Contents/MacOS/Avi');
const executable = '#!/bin/sh\nprintf "%s\\n" "$0" "$#" "$@"\ncat\nexit 7\n';

function checkLaunch(command, args, env, target) {
  const result = spawnSync(command, args, { env, input: 'stdin\n', encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 7, `${command}: ${result.error || result.stderr}`);
  assert.equal(result.stdout, `${target}\n2\nhello world\n--flag\nstdin\n`);
}

try {
  await mkdir(dirname(mac), { recursive: true });
  await writeFile(mac, executable, { mode: 0o755 });
  await writeFile(image, executable, { mode: 0o755 });
  const linkedHome = join(root, 'linked');
  const managedProfile = join(root, 'managed-zshrc');
  await mkdir(linkedHome);
  await writeFile(managedProfile, '# managed');
  await symlink(managedProfile, join(linkedHome, '.zshrc'));
  await assert.rejects(installUnixCli({
    platform: 'linux',
    home: linkedHome,
    env: { SHELL: 'zsh', PATH: '/usr/bin:/bin', APPIMAGE: image },
  }), { code: 'AVI_MANUAL_SHELL_PATH' });
  assert.equal(await readFile(managedProfile, 'utf8'), '# managed');
  assert.ok(existsSync(join(linkedHome, '.local/bin/avi')));
  for (const [shell, profile, flags] of [
    ['bash', '.bashrc', ['-i']],
    ['bash', '.bash_profile', ['-l']],
    ['zsh', '.zshrc', ['-i']],
    ['fish', 'config/fish/conf.d/avi.fish', []],
  ]) {
    const home = await mkdtemp(join(root, `${shell} home `));
    const env = { HOME: home, SHELL: shell, PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: join(home, 'config'), APPIMAGE: image };
    const platform = shell === 'zsh' ? 'darwin' : 'linux';
    const target = platform === 'darwin' ? mac : image;
    const options = { home, platform, env, execPath: platform === 'darwin' ? mac : '/tmp/.mount_Avi/avi' };
    const launcher = join(home, '.local/bin/avi');
    const config = join(home, profile);
    if (shell !== 'fish') await writeFile(config, '# existing configuration');
    await installUnixCli(options);
    const configured = await readFile(config, 'utf8');
    if (shell !== 'fish') assert.ok(configured.startsWith('# existing configuration\n'));
    if (profile === '.bashrc') assert.ok(existsSync(join(home, '.profile')));
    assert.match(configured, /\.local\/bin/);
    checkLaunch(launcher, ['hello world', '--flag'], env, target);
    const shellPath = process.env.PATH.split(':').map((dir) => join(dir, shell)).find(existsSync);
    if (shellPath) {
      checkLaunch(shellPath, [...flags, '-c', 'test "$(command -v avi)" = "$HOME/.local/bin/avi" && avi "hello world" --flag'], env, target);
      console.log(`ok - ${shell} ${profile}`);
    } else {
      console.log(`skip - ${shell} unavailable`);
    }
    await installUnixCli(options);
    const moved = join(home, 'Moved Avi');
    await rename(target, moved);
    if (platform === 'linux') env.APPIMAGE = moved;
    else options.execPath = moved;
    await installUnixCli(options);
    checkLaunch(launcher, ['hello world', '--flag'], env, moved);
    assert.equal(await readFile(config, 'utf8'), configured);
    await rename(moved, target);
  }

  const home = join(root, 'conflicts');
  const bin = join(home, '.local/bin');
  const launcher = join(bin, 'avi');
  const mount = join(root, '.mount_Avi');
  await mkdir(mount);
  await writeFile(join(mount, 'avi'), executable, { mode: 0o755 });
  const env = { SHELL: 'zsh', PATH: `${mount}:${bin}`, APPDIR: mount, APPIMAGE: image };
  const options = { home, env, platform: 'linux', execPath: mac };
  for (const execPath of ['/Volumes/Avi/Avi.app/Contents/MacOS/Avi', '/private/AppTranslocation/Avi.app/Contents/MacOS/Avi']) {
    await installUnixCli({ ...options, platform: 'darwin', execPath });
  }
  await installUnixCli({ ...options, platform: 'win32' });
  await installUnixCli({ ...options, env: {} });
  await installUnixCli({ ...options, env: { APPIMAGE: 'relative.AppImage' } });
  assert.ok(!existsSync(launcher));
  await installUnixCli(options);
  assert.ok(existsSync(launcher));
  assert.ok(!existsSync(join(home, '.zshrc')));
  await writeFile(launcher, 'foreign command');
  await installUnixCli(options);
  assert.equal(await readFile(launcher, 'utf8'), 'foreign command');
  await rm(launcher);
  await symlink(mac, launcher);
  await installUnixCli(options);
  assert.equal(await readlink(launcher), mac);
  await installUnixCli({ ...options, home: join(root, 'other') });
  assert.ok(!existsSync(join(root, 'other/.local/bin/avi')));
  console.log('Unix CLI PATH tests passed.');
} finally {
  await rm(root, { recursive: true, force: true });
}
