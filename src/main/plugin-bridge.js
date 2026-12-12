import { randomUUID } from 'node:crypto';
import { pluginApi } from './plugin-api.js';
import { callDesktopSync } from './core-ipc.js';

// 2026-12-12: This codec is private to the trusted plugin host. Plain objects are
// tagged separately so plugin input cannot be interpreted as callback handles.
export function createPluginBridge(peer, isCore) {
  const callbacks = new Map();
  const signals = new Map();
  const releases = new FinalizationRegistry((id) => peer.notify('releasePluginCallback', id));

  function encode(value, key = '') {
    if (value === undefined) return { type: 'undefined' };
    if (typeof value === 'function') {
      const id = randomUUID();
      callbacks.set(id, value);
      return { type: 'callback', id, key };
    }
    if (value instanceof AbortSignal) {
      const id = randomUUID();
      if (!value.aborted) value.addEventListener('abort', () => peer.notify('pluginAbort', id), { once: true });
      return { type: 'signal', id, aborted: value.aborted };
    }
    if (value instanceof Response) {
      const reader = value.body?.getReader();
      return {
        type: 'response',
        status: value.status,
        headers: [...value.headers],
        read: reader && encode(async () => {
          const chunk = await reader.read();
          return chunk.done ? null : Buffer.from(chunk.value).toString('base64');
        }),
        cancel: reader && encode(() => reader.cancel()),
      };
    }
    if (Array.isArray(value)) return value.map((item) => encode(item));
    if (!value || typeof value !== 'object') return value;
    if (isCore && key === 'storage') {
      const entries = Object.keys(value).map((name) => [name, encode((...args) => value[name](...args), name)]);
      return { type: 'object', entries };
    }
    if (isCore && key === 'app' && typeof value.getInfo === 'function') {
      return { type: 'app', info: value.getInfo() };
    }
    const entries = Object.entries(value).map(([name, item]) => [name, encode(item, name)]);
    return { type: 'object', entries };
  }

  function decode(value) {
    if (Array.isArray(value)) return value.map(decode);
    if (!value || typeof value !== 'object') return value;
    if (value.type === 'undefined') return undefined;
    if (value.type === 'app') return { getInfo: () => structuredClone(value.info) };
    if (value.type === 'object') return Object.fromEntries(value.entries.map(([key, item]) => [key, decode(item)]));
    if (value.type === 'signal') {
      const controller = new AbortController();
      if (value.aborted) controller.abort();
      else signals.set(value.id, new WeakRef(controller));
      return controller.signal;
    }
    if (value.type === 'response') {
      const read = decode(value.read);
      const cancel = decode(value.cancel);
      const stream = read && new ReadableStream({
        async pull(controller) {
          const data = await read();
          if (data === null) controller.close();
          else controller.enqueue(Buffer.from(data, 'base64'));
        },
        cancel,
      });
      return new Response(stream, { status: value.status, headers: value.headers });
    }
    if (value.type !== 'callback') throw new TypeError('Invalid plugin callback.');
    const { id, key } = value;
    const callback = (...args) => {
      const request = { id, key, args: encode(args) };
      if (isCore && ['eventsFrom', 'getContributions'].includes(key)) {
        const reply = callDesktopSync('pluginCallback', request);
        if (reply.state) Object.assign(args[1], reply.state);
        return decode(reply.result);
      }
      return peer.call('pluginCallback', request).then((reply) => decode(reply.result));
    };
    releases.register(callback, id);
    return callback;
  }

  const handlers = {
    releasePluginCallback: (id) => callbacks.delete(id),
    pluginAbort(id) {
      signals.get(id)?.deref()?.abort();
      signals.delete(id);
    },
    async pluginCallback({ id, key, args }) {
      const handler = callbacks.get(id);
      if (!handler) throw new Error('Plugin callback expired.');
      const parameters = decode(args);
      if (key === 'eventsFrom') {
        return { result: encode([...handler(...parameters)]), state: parameters[1] };
      }
      if (!isCore && key === 'activate') {
        const [api] = parameters;
        const registrations = [];
        for (const namespace of [api.tools, api.actionPages, api.panels, api.providers.types,
          api.providers.usages, api.events, api.interceptors.tools, api.lifecycle]) {
          for (const method of ['register', 'on', 'onDeactivate', 'track']) {
            const register = namespace?.[method];
            if (!register) continue;
            namespace[method] = (...args) => {
              const pending = register(...args);
              registrations.push(pending);
              pending.catch(() => {});
              let disposed = false;
              return {
                get disposed() { return disposed; },
                dispose() {
                  disposed = true;
                  return pending.then((handle) => handle.dispose());
                },
                refresh: () => pending.then((handle) => handle.refresh()),
              };
            };
          }
        }
        await handler(api);
        await Promise.all(registrations);
        return { result: encode(undefined) };
      }
      return { result: encode(await handler(...parameters)) };
    },
  };
  if (!isCore) {
    handlers.loadPlugin = async (url) => {
      const module = await import(url);
      const plugin = typeof module.default === 'function' ? await module.default(pluginApi) : module.default;
      return encode(plugin);
    };
  }
  return {
    handlers,
    load: async (url) => decode(await peer.call('loadPlugin', url)),
  };
}
