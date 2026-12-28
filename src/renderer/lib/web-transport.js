import { createChatApp } from '../../preload/preload.cjs?contract';
import { utf8Text } from '../../shared/orpc.js';
import { installWebAttachments } from './web-attachments.js';
import { createWebDrafts } from './web-drafts.js';
import { connectSession } from './web-session.js';

const encoder = new TextEncoder();

export async function openDesktop({ token, expiresAt }, onDisconnect, forgetSession, onStatus) {
  const listeners = new Map();
  async function invoke(channel, payload) {
    const request = encoder.encode(JSON.stringify({ channel, payload }));
    const response = JSON.parse(utf8Text(await session.call(request)));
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
  api.isWeb = true;
  api.isPhone = document.documentElement.hasAttribute('data-phone');
  api.plugins.reloadWindow = async () => location.reload();
  api.remote.disconnect = () => {
    // 2026-12-26: A lost acknowledgement must not sign this browser back in after an explicit disconnect.
    forgetSession(token);
    return session.disconnect();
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

  const initial = Promise.withResolvers();
  const session = connectSession({
    token,
    expiresAt,
    onStatus,
    onRequest(method, bytes) {
      if (method !== 'desktop.events') throw new Error('Unexpected desktop message.');
      for (const { channel, payload } of JSON.parse(utf8Text(bytes))) {
        for (const callback of listeners.get(channel) ?? []) callback(payload);
      }
    },
    onReady(capabilities, resumed) {
      api.restrictedBrowser = capabilities.fullAccess !== true;
      api.browserFullAccess = capabilities.fullAccess === true;
      api.headless = capabilities.headless;
      if (resumed) {
        window.dispatchEvent(new Event('avi:reconnected'));
      } else {
        api.webDrafts = createWebDrafts(api, capabilities.draftScope);
        initial.resolve(api);
      }
    },
    onEnd(unconfirmed) {
      forgetSession(token);
      if (!api.webDrafts) {
        initial.reject(new Error('Session ended. Generate a new pairing code in Avi Desktop.'));
        return;
      }
      listeners.clear();
      api.webDrafts.dispose();
      onDisconnect(unconfirmed);
    },
  });
  return initial.promise;
}
