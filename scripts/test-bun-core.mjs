import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createPluginBridge } from '../src/main/plugin-bridge.js';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectPeer } from '../src/main/core-ipc.js';

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const executable = join(repositoryRoot, 'build', 'core', process.platform === 'win32' ? 'avi-core.exe' : 'avi-core');
const testRoot = await mkdtemp(join(tmpdir(), 'avi-bun-core-test-'));
const home = join(testRoot, 'home');
const appPath = join(testRoot, 'app');
const temporary = join(testRoot, 'temp');
await Promise.all([
  mkdir(home, { recursive: true }),
  mkdir(join(appPath, 'built-in-plugins'), { recursive: true }),
  mkdir(temporary, { recursive: true }),
]);

const handlers = {
  encrypt: (text) => Buffer.from(text).toString('base64'),
  decrypt: (text) => Buffer.from(text, 'base64').toString(),
  registerShortcut: () => true,
  unregisterShortcut: () => {},
  event: () => {},
  tray: () => {},
  hourCycle: () => null,
  material: () => null,
};
const children = new Map();

function startCore() {
  const child = spawn(executable, ['--inactive-bots'], {
    cwd: appPath,
    env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: temporary, TMP: temporary, TEMP: temporary },
    stdio: ['pipe', 'inherit', 'inherit', 'ipc', 'pipe'],
  });
  const exited = new Promise((resolve, reject) => {
    child.once('error', (error) => {
      children.delete(child);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      children.delete(child);
      resolve({ code, signal });
    });
  });
  children.set(child, exited);
  exited.catch(() => {});
  const methods = { ...handlers };
  const peer = connectPeer(child, methods);
  Object.assign(methods, createPluginBridge(peer, false).handlers);
  return { child, exited, peer };
}

async function bounded(promise, description) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out: ${description}`)), 30_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function start(instance) {
  const result = await bounded(instance.peer.call('start', {
    appPath,
    resourcesPath: appPath,
    execPath: process.execPath,
    packaged: true,
    name: 'Avi',
    version: '1',
    downloads: testRoot,
  }), 'start core');
  assert.equal(result.pid, instance.child.pid);
  assert.ok(result.bun, 'the core must run on Bun');
}

async function invoke(instance, channel, payload = null) {
  const response = await bounded(instance.peer.call('invoke', {
    channel,
    payload,
    senderId: 1,
    main: true,
  }), channel);
  assert.equal(response.ok, true, `${channel}: ${JSON.stringify(response.error)}`);
  return response.value;
}

async function shutdown(instance) {
  await bounded(instance.peer.call('shutdown', null), 'shutdown core');
  assert.deepEqual(await bounded(instance.exited, 'core exit after shutdown'), { code: 0, signal: null });
}

try {
  await symlink(dirname(executable), join(appPath, 'core'), 'junction');
  const plugin = join(home, '.aivax', 'plugins', 'probe');
  await mkdir(plugin, { recursive: true });
  await writeFile(join(plugin, 'package.json'), JSON.stringify({ type: 'module' }));
  await writeFile(join(plugin, 'plugin.js'), `export default {
    apiVersion: 2, id: 'probe', name: 'Probe', version: '1.0.0', capabilities: ['actionPages.register'],
    async activate(avi) {
      const info = avi.app.getInfo();
      avi.actionPages.register({
        id: 'sample', title: 'Probe', kind: 'html',
        load: () => ({ html: info.name + ':' + process.pid }),
      });
    },
  };`);
  const first = startCore();
  await start(first);
  assert.ok(Array.isArray(await invoke(first, 'models:list')));
  const state = await invoke(first, 'app:state');
  assert.deepEqual(state.pluginFailures, []);
  const page = await invoke(first, 'action-pages:load', { pageId: 'plugin:probe:sample' });
  assert.equal(page.html, `Avi:${process.pid}`);

  const created = await invoke(first, 'conversations:create', {
    title: 'Isolated core test',
    model: 'test/model',
    projectPath: testRoot,
  });
  assert.ok(created.id);
  assert.equal(created.title, 'Isolated core test');
  const updated = await invoke(first, 'conversations:update', { id: created.id, title: 'Persisted core test' });
  assert.equal(updated.title, 'Persisted core test');
  assert.deepEqual(await invoke(first, 'conversations:messages', created.id), []);

  const failure = await bounded(first.peer.call('invoke', {
    channel: 'nonexistent:test',
    payload: null,
    senderId: 1,
    main: true,
  }), 'unknown channel');
  assert.equal(failure.ok, false);
  assert.ok(failure.error?.message);
  await shutdown(first);

  const second = startCore();
  await start(second);
  const restored = await invoke(second, 'conversations:update', { id: created.id });
  assert.equal(restored.id, created.id);
  assert.equal(restored.title, 'Persisted core test');
  await invoke(second, 'conversations:delete', created.id);
  await shutdown(second);

  const disconnected = startCore();
  await start(disconnected);
  disconnected.child.disconnect();
  const exit = await bounded(disconnected.exited, 'core exit after parent IPC disconnect');
  assert.equal(exit.signal, null);
  assert.equal(exit.code, 0);
  console.log('Compiled Bun core integration: all checks passed');
} finally {
  for (const child of children.keys()) child.kill();
  await bounded(Promise.allSettled([...children.values()]), 'forced core cleanup');
  await rm(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
