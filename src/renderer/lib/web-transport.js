import { createChatApp } from '../../preload/preload.cjs?contract';
import { ORPC_PROTOCOL, OrpcPeer, utf8Text } from '../../shared/orpc.js';
import { installWebAttachments } from './web-attachments.js';

const encoder = new TextEncoder();

export async function openDesktop(token, onDisconnect, forgetSession) {
  const listeners = new Map();
  const url = new URL('/desktop/bridge', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url, [ORPC_PROTOCOL, `avi-desktop.${token}`]);
  socket.binaryType = 'arraybuffer';
  const peer = new OrpcPeer({
    limits: { retries: 0 },
    send: (frame) => socket.send(frame),
    bufferedAmount: () => socket.bufferedAmount,
    isOpen: () => socket.readyState === WebSocket.OPEN,
    onError: () => socket.close(),
    onClose: () => socket.close(),
    onRequest: (method, bytes) => {
      if (method !== 'desktop.events') throw new Error('Unexpected desktop message.');
      for (const { channel, payload } of JSON.parse(utf8Text(bytes))) {
        for (const callback of listeners.get(channel) ?? []) callback(payload);
      }
    },
  });
  socket.onmessage = (event) => peer.receive(event.data);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => socket.close(), 12_000);
    socket.onopen = () => {
      clearTimeout(timeout);
      resolve();
    };
    socket.onclose = () => {
      clearTimeout(timeout);
      peer.terminate();
      reject(new Error('Could not connect. Check Remote Control or generate a new code.'));
    };
  });
  let disconnectRequested = false;
  socket.onclose = (event) => {
    peer.terminate();
    listeners.clear();
    const confirmed = event.code === 4001;
    const unconfirmed = !confirmed && (disconnectRequested || event.code === 4002);
    if (confirmed || unconfirmed) forgetSession(token);
    onDisconnect(confirmed || unconfirmed, unconfirmed);
  };
  window.addEventListener('pagehide', () => socket.close(), { once: true });

  async function invoke(channel, payload) {
    const request = encoder.encode(JSON.stringify({ channel, payload }));
    const response = JSON.parse(utf8Text(await peer.call('desktop.invoke', request)));
    if (!response.ok) throw Object.assign(new Error(response.error.message), response.error);
    return response.value;
  }
  const api = createChatApp({
    invoke,
    subscribe(channel, callback) {
      if (typeof callback !== 'function') throw new TypeError('Event callback must be a function.');
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      const handlers = listeners.get(channel);
      handlers.add(callback);
      return () => handlers.delete(callback);
    },
    reportRendererFatal: (type, operation, error) => console.error(type, operation, error),
    pathForFile: () => null,
  });
  const capabilities = JSON.parse(utf8Text(await peer.call('desktop.capabilities', new Uint8Array())));
  api.isWeb = true;
  api.isPhone = document.documentElement.hasAttribute('data-phone');
  api.restrictedBrowser = capabilities.fullAccess !== true;
  api.browserFullAccess = capabilities.fullAccess === true;
  api.headless = capabilities.headless;
  api.plugins.reloadWindow = async () => location.reload();
  api.remote.disconnect = () => {
    // 2026-12-26: A lost acknowledgement must not sign this browser back in after an explicit disconnect.
    disconnectRequested = true;
    forgetSession(token);
    return peer.call('desktop.disconnect', new Uint8Array()).catch(() => socket.close());
  };
  api.plugins.restoreReload = async () => null;
  api.app.openExternal = async (value) => {
    const target = new URL(value);
    if (!['https:', 'http:'].includes(target.protocol)) throw new Error('Only HTTP and HTTPS links can be opened.');
    window.open(target.href, '_blank', 'noopener,noreferrer');
  };
  api.projects.select = async ({ defaultPath } = {}) => {
    const path = window.prompt('Folder path on the computer running Avi', defaultPath ?? '');
    if (!path?.trim()) return null;
    try {
      return await api.projects.inspect(path.trim());
    } catch (error) {
      window.alert(error.message);
      return null;
    }
  };
  api.bots.chooseFolder = async () => (await api.projects.select())?.path ?? null;
  api.files.copyPath = ({ filePath }) => navigator.clipboard.writeText(filePath);
  installWebAttachments(api, invoke);
  return api;
}
