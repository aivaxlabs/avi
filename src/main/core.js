import { connectPeer } from './core-ipc.js';
import { createPluginBridge } from './plugin-bridge.js';

if (!process.connected || !process.versions.bun) throw new Error('Start Avi Core from Avi Desktop.');

export let host;
let runtime;
let stopping;
function shutdown() {
  if (!stopping) {
    setTimeout(() => process.exit(1), 10_000);
    stopping = Promise.resolve(runtime?.shutdown());
  }
  return stopping;
}

const handlers = {
  async start(settings) {
    if (host) throw new Error('Core already started.');
    host = settings;
    if (host.packaged) process.resourcesPath = host.resourcesPath;
    runtime = await import('./runtime.js');
    return runtime.startupState();
  },
  invoke: (request) => runtime.invokeApplicationRequest(request),
  closeQuickChat: (id) => runtime.closeQuickChat(id),
  closeQuestions: () => runtime.closeQuestions(),
  resume: () => runtime?.resume(),
  flush: () => runtime.flushSecureStorage(),
  shutdown,
};
export const desktop = connectPeer(process, handlers);
export const plugins = createPluginBridge(desktop, true);
Object.assign(handlers, plugins.handlers);
process.once('disconnect', () => {
  shutdown().then(() => process.exit(0), () => process.exit(1));
});
