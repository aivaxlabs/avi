import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, appendFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

const marker = '# Avi Desktop CLI (net.aivax.avi)';
const launcherHeader = `#!/bin/sh\n${marker}\n`;
const shellPath = `${marker}
if [ -x "$HOME/.local/bin/avi" ]; then
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) export PATH="\${PATH:+$PATH:}$HOME/.local/bin" ;;
  esac
fi
`;
const fishPath = `${marker}
if test -x "$HOME/.local/bin/avi"; and not contains -- "$HOME/.local/bin" $PATH
    set -gx PATH $PATH "$HOME/.local/bin"
end
`;

async function entry(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function addShellPath(path) {
  const file = await entry(path);
  // 2026-12-27: Never append shell commands through a managed link or modify a shared inode.
  if (file && (!file.isFile() || file.nlink !== 1)) {
    const error = new Error('Linked shell profile: add ~/.local/bin to PATH manually.');
    error.code = 'AVI_MANUAL_SHELL_PATH';
    throw error;
  }
  if (file && (await readFile(path, 'utf8')).includes(marker)) return;
  await appendFile(path, `\n${shellPath}`, {
    flag: constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
    mode: 0o600,
  });
}

async function configureShell(home, env, platform) {
  const shell = basename(env.SHELL || (platform === 'darwin' ? 'zsh' : 'bash'));
  if (shell === 'fish') {
    const config = env.XDG_CONFIG_HOME || join(home, '.config');
    if (!isAbsolute(config)) return;
    const path = join(config, 'fish', 'conf.d', 'avi.fish');
    if (await entry(path)) return;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, fishPath, { flag: 'wx', mode: 0o600 });
    return;
  }
  if (shell === 'zsh') {
    const directory = env.ZDOTDIR || home;
    if (isAbsolute(directory)) await addShellPath(join(directory, '.zshrc'));
    return;
  }
  if (shell === 'bash') {
    await addShellPath(join(home, '.bashrc'));
    // 2026-12-26: Creating a higher-priority login file would mask the user's existing profile.
    for (const name of ['.bash_profile', '.bash_login']) {
      const path = join(home, name);
      if (await entry(path)) return addShellPath(path);
    }
  }
  if (['bash', 'sh', 'dash', 'ksh'].includes(shell)) await addShellPath(join(home, '.profile'));
}

export async function installUnixCli({ platform, home, env, execPath }) {
  if (platform !== 'darwin' && platform !== 'linux') return;
  // 2026-12-26: Electron runs inside a temporary mount on Linux. Neither that mount nor a macOS disk image survives ejecting it.
  const target = platform === 'linux' ? env.APPIMAGE : execPath;
  if (!target || !isAbsolute(target) || !isAbsolute(home) || home.includes(':')) return;
  if (platform === 'darwin' && (target.startsWith('/Volumes/') || target.includes('/AppTranslocation/'))) return;
  await access(target, constants.X_OK);

  const bin = join(home, '.local', 'bin');
  const launcher = join(bin, 'avi');
  const script = `${launcherHeader}exec '${target.replaceAll("'", "'\\''")}' "$@"\n`;
  const existing = await entry(launcher);
  if (existing) {
    if (!existing.isFile() || existing.nlink !== 1 || existing.size > 16384) return;
    const contents = await readFile(launcher, 'utf8');
    if (!contents.startsWith(launcherHeader) || contents === script) return;
    const temporary = `${launcher}.${randomUUID()}`;
    await writeFile(temporary, script, { flag: 'wx', mode: 0o755 });
    try {
      await rename(temporary, launcher);
    } finally {
      await rm(temporary, { force: true });
    }
    return;
  }

  const directories = (env.PATH || '').split(':').filter(isAbsolute);
  for (const directory of directories) {
    if (platform === 'linux' && env.APPDIR && (directory === env.APPDIR || directory.startsWith(`${env.APPDIR}/`))) continue;
    if (await entry(join(directory, 'avi'))) return;
  }
  await mkdir(bin, { recursive: true });
  await writeFile(launcher, script, { flag: 'wx', mode: 0o755 });
  if (!directories.includes(bin)) await configureShell(home, env, platform);
}
