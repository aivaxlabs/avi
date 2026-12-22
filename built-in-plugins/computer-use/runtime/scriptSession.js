import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { WindowsBackend } from './windowsBackend.js';

// 2026-12-20: Cache the trusted API source, never a previous guest's VM or globals.
let compiledApi;

const visualActions = new Set([
  'key', 'type', 'mouse_move', 'left_click', 'right_click', 'middle_click',
  'double_click', 'left_click_drag', 'right_click_drag', 'scroll', 'get_screenshot',
]);
const windowOperations = new Set(['snapshot', 'waitFor', 'focus', 'capture', 'click', 'fill', 'key', 'type']);

function checkText(value, limit, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value) || value.length > limit || value.includes('\0')) {
    throw new Error(`Expected text up to ${limit} characters.`);
  }
}

function validateAction(input) {
  if (!visualActions.has(input?.action)) throw new Error('Unsupported computer action.');
  const { action, coordinate, monitor_id, text } = input;
  if (action === 'type' || action === 'key') checkText(text, action === 'type' ? 4096 : 128);
  if (action === 'scroll' && (typeof text !== 'string' || !/^(up|down|left|right)(:[1-9]\d?)?$/.test(text))) {
    throw new Error('Invalid scroll direction or amount.');
  }
  if (action === 'get_screenshot' || coordinate !== undefined) checkText(monitor_id, 256);
  if (coordinate !== undefined && (!Array.isArray(coordinate) || coordinate.length !== 2 || !coordinate.every(Number.isSafeInteger))) {
    throw new Error('Expected a pair of integer coordinates.');
  }
  return { action, coordinate, monitor_id, text };
}

async function encodeWindow({ width, height, data }, region) {
  const { nativeImage } = await import('electron');
  if (!(data instanceof Uint8Array) || data.byteLength !== width * height * 4) throw new Error('Invalid window pixels.');
  let image = nativeImage.createFromBitmap(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { width, height });
  if (region !== undefined) {
    const { x, y, width: w, height: h } = region;
    if (![x, y, w, h].every(Number.isSafeInteger) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > width || y + h > height) {
      throw new Error('Region is outside the window.');
    }
    image = image.crop({ x, y, width: w, height: h });
  }
  const size = image.getSize();
  const scale = Math.min(1, 1568 / Math.max(size.width, size.height), Math.sqrt(1200000 / (size.width * size.height)));
  if (scale < 1) image = image.resize({ width: Math.max(1, Math.floor(size.width * scale)), quality: 'good' });
  const jpeg = image.toJPEG(85);
  if (!jpeg.length) throw new Error('Window capture encoding failed.');
  return {
    data: { source: 'window', width, height, region, image: image.getSize() },
    content: [{ type: 'image', mimeType: 'image/jpeg', data: jpeg.toString('base64') }],
  };
}

export class ScriptSession {
  observed = new Map();
  revision = 0;
  snapshot;
  running;

  constructor(manager, backend = process.platform === 'win32' ? new WindowsBackend() : null) {
    this.manager = manager;
    this.backend = backend;
    this.session = manager.session;
  }

  async layout() {
    try {
      const windows = await this.manager.windowEnumerator();
      if (windows.length) return JSON.stringify(windows.map(({ id, pid, bounds }) => [id, pid, bounds]));
    } catch {
      // 2026-12-20: Some compositors allow monitor capture but not enumeration.
      // Report degraded coverage rather than silently promising target validation.
    }
    return null;
  }

  invalidate() {
    this.screen = undefined;
    this.revision++;
    this.snapshot = undefined;
  }

  close() {
    this.invalidate();
    this.running?.abort(new Error('Computer session ended.'));
    this.backend?.close();
  }

  async guard(signal) {
    signal.throwIfAborted();
    await this.manager.waitForUnpaused(signal);
    signal.throwIfAborted();
    if (this.manager.session !== this.session) throw new Error('Computer session changed.');
  }

  async observe(window, signal) {
    this.invalidate();
    const revision = this.revision;
    const result = await this.backend.call('snapshot', window.id, window.pid);
    await this.guard(signal);
    if (revision !== this.revision) throw new Error('Observation interrupted. Inspect again.');
    const elements = result.elements.map((element, index) => ({ ...element, ref: `@${revision}:${index}` }));
    this.snapshot = { id: window.id, pid: window.pid, elements, truncated: result.truncated };
    return this.snapshot;
  }

  async locate(input, window, signal) {
    if (input.ref !== undefined) {
      const state = this.snapshot;
      if (state?.id !== window.id || state.pid !== window.pid) throw new Error('Stale reference. Refresh the snapshot.');
      const index = state.elements.findIndex(element => element.ref === input.ref);
      if (index < 0) throw new Error('Unknown reference. Refresh the snapshot.');
      return index;
    }
    checkText(input.role, 64);
    if (input.name !== undefined) checkText(input.name, 256, true);
    const timeout = input.operation === 'waitFor' ? (input.timeout ?? 3000) : 0;
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > 10000) throw new Error('Invalid wait timeout.');
    const end = Date.now() + timeout;
    for (;;) {
      const state = await this.observe(window, signal);
      const matches = state.elements.filter(item => item.role === input.role &&
        (input.name === undefined || (!item.shortened && item.name === input.name)));
      if (state.truncated || matches.length > 1) throw new Error('Ambiguous or truncated snapshot. Inspect and use an exact ref.');
      if (matches.length === 1) return state.elements.indexOf(matches[0]);
      if (Date.now() >= end) throw new Error('Control not found. Inspect the window or use visual actions.');
      await delay(Math.min(150, end - Date.now()), undefined, { signal });
      await this.guard(signal);
    }
  }

  async dispatch(input, signal, content) {
    await this.guard(signal);
    const { operation, id } = input;
    if (operation === 'windows') {
      const windows = await this.manager.windowEnumerator();
      await this.guard(signal);
      this.observed = new Map(windows.map(window => [window.id, window]));
      if (this.snapshot && this.observed.get(this.snapshot.id)?.pid !== this.snapshot.pid) this.invalidate();
      return windows;
    }
    if (operation === 'action' || operation === 'screenshot') {
      const action = validateAction(operation === 'action' ? input.action : {
        action: 'get_screenshot', monitor_id: input.monitor_id,
      });
      const capture = action.action === 'get_screenshot';
      if (capture && content.length >= 4) throw new Error('Four screenshots per call.');
      const pointer = !capture && action.action !== 'type' && action.action !== 'key';
      const previous = this.screen;
      if (pointer && (!action.coordinate || !previous || previous.monitor !== action.monitor_id)) {
        throw new Error('Use coordinates from a fresh screenshot of this monitor.');
      }
      this.invalidate();
      const revision = this.revision;
      const layout = capture ? await this.layout() : previous?.layout;
      const verifyLayout = async () => {
        const current = await this.layout();
        if (revision !== this.revision || current !== layout) {
          throw new Error('Window layout changed. Take a fresh monitor screenshot.');
        }
      };
      if (pointer) await verifyLayout();
      await this.guard(signal);
      const result = await this.manager.executeAction(this.session.session_id, action, {
        signal, verifyFocus: pointer ? verifyLayout : undefined,
      });
      if (capture) {
        await verifyLayout();
        this.screen = { monitor: action.monitor_id, layout };
        result.data.layout_checked = layout !== null;
      }
      if (result.content) content.push(...result.content);
      return result.data;
    }
    if (operation !== 'capabilities' && !windowOperations.has(operation)) throw new Error('Unknown computer operation.');
    const features = this.backend ? await this.backend.capabilities(signal) : {
      accessibility: false, windowCapture: false, reason: 'Use monitor actions on this platform.',
    };
    if (operation === 'capabilities') return { ...features, platform: process.platform, inputMonitor: this.session.input_monitor };
    const window = this.observed.get(id);
    if (!window || !Number.isSafeInteger(id)) throw new Error('Inspect computer.windows() before targeting a window.');
    await this.guard(signal);
    if (!this.backend || features.reason) throw new Error(features.reason);
    if (operation === 'capture') {
      this.invalidate();
      if (!features.windowCapture) throw new Error('Window capture unavailable. Use an authorized monitor screenshot.');
      if (content.length >= 4) throw new Error('Four screenshots per call.');
      const pixels = await this.backend.call('capture', id, window.pid);
      const result = await encodeWindow(pixels, input.region);
      content.push(...result.content);
      return result.data;
    }
    if (operation === 'focus') {
      this.invalidate();
      return this.backend.call('focus', id, window.pid);
    }
    if (operation === 'key' || operation === 'type') {
      const action = validateAction({ action: operation, text: input.text });
      this.invalidate();
      const revision = this.revision;
      const verifyFocus = async () => {
        await this.backend.call('foreground', id, window.pid);
        if (revision !== this.revision) throw new Error('Window interrupted. Recheck focus.');
      };
      const result = await this.manager.executeAction(this.session.session_id, action, { signal, verifyFocus });
      return result.data;
    }
    if (!features.accessibility) throw new Error('Accessibility unavailable. Inspect visually.');
    if (operation === 'snapshot') return this.observe(window, signal);
    if (operation === 'fill') checkText(input.text, 8192, true);
    const index = await this.locate(input, window, signal);
    await this.guard(signal);
    if (!this.snapshot) throw new Error('Control changed. Observe again.');
    if (operation === 'waitFor') return this.snapshot.elements[index];
    this.invalidate();
    return this.backend.call(operation, id, window.pid, index, input.text);
  }

  async run(code, timeout = 30000) {
    const controller = new AbortController();
    const { signal } = controller;
    const content = [];
    const worker = new Worker(new URL('./scriptWorker.js', import.meta.url), {
      workerData: { code, api: compiledApi, deadline: Date.now() + timeout },
      execArgv: [],
    });
    this.running = controller;
    const timer = setTimeout(() => controller.abort(new Error('Computer script timed out.')), timeout);
    let calls = 0;
    let active;
    try {
      const result = await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        worker.once('error', reject);
        worker.once('exit', () => reject(new Error('Computer worker exited unexpectedly.')));
        worker.on('message', async message => {
          if (signal.aborted) return;
          if (message.api) {
            compiledApi = message.api;
            return;
          }
          try {
            if (message.error) throw new Error(message.error);
            if (message.output !== undefined) return resolve(JSON.parse(message.output));
            if (++calls > 50) throw new Error('Limit of 50 computer operations exceeded.');
            const input = JSON.parse(message.request);
            active = this.dispatch(input, signal, content);
            const value = await active;
            if (!signal.aborted) worker.postMessage(JSON.stringify({ value }));
          } catch (error) {
            if (message.request && calls <= 50 && !signal.aborted) {
              worker.postMessage(JSON.stringify({ error: error.message }));
            } else reject(error);
          } finally {
            active = undefined;
          }
        });
      });
      return {
        content,
        structuredContent: { ok: true, session_id: this.session.session_id, operations: calls, result },
      };
    } finally {
      clearTimeout(timer);
      this.running = undefined;
      if (signal.aborted && this.backend?.pending) this.backend.close();
      await worker.terminate();
      await active?.catch(() => {});
    }
  }
}
