import { ORPC_PROTOCOL, OrpcPeer, utf8Text } from '../../shared/orpc.js';

const silenceMs = 3_000;
const slowPingMs = 800;
const maxRetryMs = 30_000;

export function connectSession({ token, expiresAt, onStatus, onReady, onRequest, onEnd }) {
  const url = new URL('/desktop/bridge', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let current = null;
  let ready = false;
  let stopped = false;
  let disconnectRequested = false;
  let delay = 500;
  let retryTimer;
  let noticeTimer;
  let expiryTimer;

  function warnAfterSilence() {
    noticeTimer ??= setTimeout(() => onStatus('lost'), silenceMs + 1);
  }

  function clearNotice() {
    clearTimeout(noticeTimer);
    noticeTimer = null;
    onStatus(null);
  }

  function closeAttempt() {
    const attempt = current;
    current = null;
    if (!attempt) return;
    clearTimeout(attempt.timer);
    attempt.peer.terminate();
    attempt.socket.close();
  }

  function end(unconfirmed) {
    if (stopped) return;
    stopped = true;
    closeAttempt();
    clearTimeout(retryTimer);
    clearTimeout(expiryTimer);
    clearNotice();
    window.removeEventListener('online', resume);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('pagehide', suspend);
    document.removeEventListener('visibilitychange', resume);
    onEnd(unconfirmed);
  }

  function checkExpiry() {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return end(false);
    expiryTimer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
  }

  function retry(attempt, code) {
    if (current !== attempt || stopped) return;
    if (code === 4001) return end(false);
    if (code === 4002 || disconnectRequested) return end(true);
    closeAttempt();
    warnAfterSilence();
    retryTimer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, maxRetryMs);
  }

  async function probe(attempt) {
    const started = performance.now();
    try {
      await attempt.peer.ping(silenceMs + 1);
    } catch {
      if (attempt === current && performance.now() - attempt.lastResponse > silenceMs) {
        onStatus('lost');
        retry(attempt);
        return;
      }
    }
    if (attempt !== current || disconnectRequested) return;
    delay = 500;
    onStatus(performance.now() - started >= slowPingMs ? 'slow' : null);
    attempt.timer = setTimeout(() => probe(attempt), 1_000);
  }

  function connect() {
    if (current || stopped) return;
    if (Date.now() >= expiresAt) return end(false);
    clearTimeout(retryTimer);
    const socket = new WebSocket(url, [ORPC_PROTOCOL, `avi-desktop.${token}`, 'avi-resume']);
    socket.binaryType = 'arraybuffer';
    const peer = new OrpcPeer({
      limits: { retries: 0 },
      send: (frame) => socket.send(frame),
      bufferedAmount: () => socket.bufferedAmount,
      isOpen: () => socket.readyState === WebSocket.OPEN,
      onError: () => socket.close(),
      onClose: () => socket.close(),
      onRequest,
    });
    const attempt = { socket, peer, connected: false };
    current = attempt;
    attempt.timer = setTimeout(() => retry(attempt), 12_000);
    socket.onclose = (event) => retry(attempt, event.code);
    socket.onmessage = (event) => {
      if (attempt !== current) return;
      attempt.lastResponse = performance.now();
      peer.receive(event.data);
    };
    socket.onopen = async () => {
      if (attempt !== current) return;
      let capabilities;
      try {
        capabilities = JSON.parse(utf8Text(await peer.call('desktop.capabilities', new Uint8Array())));
      } catch {
        retry(attempt);
        return;
      }
      if (attempt !== current) return;
      clearTimeout(attempt.timer);
      clearNotice();
      attempt.connected = true;
      onReady(capabilities, ready);
      ready = true;
      void probe(attempt);
    };
  }

  function suspend() {
    clearTimeout(retryTimer);
    closeAttempt();
  }

  function resume() {
    if (document.hidden || stopped || current) return;
    warnAfterSilence();
    connect();
  }

  window.addEventListener('online', resume);
  window.addEventListener('pageshow', resume);
  window.addEventListener('pagehide', suspend);
  document.addEventListener('visibilitychange', resume);
  warnAfterSilence();
  checkExpiry();
  connect();
  return {
    async call(request) {
      if (!current?.connected) throw new Error('Waiting for Avi Desktop to reconnect.');
      return current.peer.call('desktop.invoke', request);
    },
    async disconnect() {
      disconnectRequested = true;
      if (!current?.connected) return end(true);
      const attempt = current;
      try {
        await attempt.peer.call('desktop.disconnect', new Uint8Array());
      } catch {
        // 2026-12-28: The server closes with 4001/4002 instead of returning an RPC result.
        // Only onclose can distinguish a confirmed revocation from a lost acknowledgement.
        attempt.socket.close();
      }
    },
  };
}
