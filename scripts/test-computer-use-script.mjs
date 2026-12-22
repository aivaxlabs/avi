import assert from 'node:assert/strict';
import { app } from 'electron';
import plugin from '../built-in-plugins/computer-use/plugin.js';
import { ComputerSessionManager } from '../built-in-plugins/computer-use/runtime/computerRuntime.js';
import { ScriptSession } from '../built-in-plugins/computer-use/runtime/scriptSession.js';
import { WindowsBackend } from '../built-in-plugins/computer-use/runtime/windowsBackend.js';

async function testInputGuards() {
  const effects = [];
  const controller = new AbortController();
  const manager = new ComputerSessionManager({
    onEscape() {}, onDisplaysChanged() {},
    async flash() { controller.abort(); },
  }, { stop() {} });
  manager.session = { session_id: 'input' };
  manager.requireTarget = () => ({ monitor: { monitor_id: 'test' }, x: 10, y: 20 });
  manager.pointer = {
    async pressButton() { effects.push('down'); },
    async setPosition() { throw new Error('position failed'); },
    async releaseButton() { effects.push('up'); },
    async leftClick() { effects.push('click'); },
  };
  await assert.rejects(manager.executeAction('input', {
    action: 'left_click', coordinate: [10, 20],
  }, { signal: controller.signal }), /abort/i);
  assert.deepEqual(effects, []);
  await assert.rejects(manager.executeAction('input', { action: 'left_click_drag' }), /position failed/);
  assert.deepEqual(effects, ['down', 'up']);
  manager.keys = { async type(chunk) { effects.push(chunk); } };
  const verifyFocus = async () => {
    if (effects.length > 2) throw new Error('Lost focus');
  };
  await assert.rejects(manager.executeAction('input', { action: 'type', text: 'abcdefgh12345678' }, {
    signal: new AbortController().signal, verifyFocus,
  }), /Lost focus/);
  assert.deepEqual(effects, ['down', 'up', 'abcdefgh']);
}

async function test() {
  await testInputGuards();
  const observed = { id: 42, pid: 27, name: 'Notes', title: 'Fixture' };
  const session = { session_id: 'fixture', input_monitor: 'active' };
  const events = [];
  const manager = new ComputerSessionManager({
    onEscape() {}, onDisplaysChanged() {}, async hideOverlay() { events.push('hide'); },
  }, { stop() {} }, async () => [observed]);
  manager.session = session;
  manager.executeAction = async (_, action, { verifyFocus } = {}) => {
    await verifyFocus?.();
    events.push(action.action);
    return { data: { ok: true }, content: [{ type: 'image', mimeType: 'image/png', data: 'fixture' }] };
  };
  const backend = {
    async capabilities() { return { accessibility: true, windowCapture: true }; },
    async call(operation, id, pid, index, text) {
      assert.equal(id, 42);
      assert.equal(pid, 27);
      events.push(operation);
      if (operation === 'snapshot') return { elements: [{ role: 'textbox', name: 'Title', enabled: true }] };
      if (operation === 'fill') {
        assert.equal(index, 0);
        assert.equal(text, 'Updated');
      }
      if (operation === 'capture') return { width: 4, height: 4, data: Buffer.alloc(64, 255) };
      return true;
    },
    close() { events.push('close'); },
  };
  const use = code => manager.use({ session_id: session.session_id, code });
  const scripts = manager.scripts = new ScriptSession(manager, backend);
  await assert.rejects(manager.use({ ...session, code: '1', actions: [] }), /only code/);
  await assert.rejects(use(' '), /only code/);
  assert.equal((await manager.use({ session_id: 'wrong', code: '1' })).structuredContent.ok, false);
  const boundary = await use(`
    let imported = false;
    try { await import('node:fs'); imported = true; } catch {}
    return [imported, typeof process, typeof require, typeof fetch, typeof WebSocket,
      typeof window, typeof electron, typeof Buffer, typeof ipcRenderer, typeof XMLHttpRequest,
      Function('return typeof process')()];
  `);
  assert.deepEqual(boundary.structuredContent.result, [false, ...Array(10).fill('undefined')]);
  await assert.rejects(use('await computer.window(42).snapshot()'), /Inspect computer.windows/);
  const result = await use(`
    const win = await computer.app('Notes').mainWindow();
    await win.getByRole('textbox', {name: 'Title'}).fill('Updated');
    await win.screenshot({x: 0, y: 0, width: 2, height: 2});
    return await win.waitFor({role: 'textbox', timeout: 200});
  `);
  assert.equal(result.structuredContent.operations, 4);
  assert.equal(result.content[0].mimeType, 'image/jpeg');
  assert.deepEqual(events, ['snapshot', 'fill', 'capture', 'snapshot']);
  const ref = result.structuredContent.result.ref;
  await use(`await computer.window(42).click('${ref}')`);
  await assert.rejects(use(`await computer.window(42).click('${ref}')`), /Stale/);
  await assert.rejects(use('await computer.window(42).getByRole("canvas").click()'), /not found/);
  assert.equal(events.filter(event => event === 'click').length, 1);
  const originalCall = backend.call;
  backend.call = async operation => {
    if (operation === 'capture') throw new Error('Access denied');
    return { elements: [] };
  };
  const canvas = await use(`
    const win = computer.window(42);
    if (!(await win.snapshot()).elements.length) {
      try { await win.screenshot(); } catch (error) { return error.message; }
    }
  `);
  assert.match(canvas.structuredContent.result, /Access denied/);
  assert.equal(canvas.content.length, 0, 'a window failure must never widen capture scope');
  backend.call = originalCall;
  const snapshot = (await use('return await computer.window(42).snapshot()')).structuredContent.result;
  manager.windowEnumerator = async () => [{ ...observed, pid: 28 }];
  await use('await computer.windows()');
  await assert.rejects(use(`await computer.window(42).click('${snapshot.elements[0].ref}')`), /Stale/);
  const fallback = new ScriptSession(manager, null);
  const visual = await fallback.run(`
    const capabilities = await computer.capabilities();
    if (!capabilities.accessibility) await computer.screenshot('display');
    return capabilities.windowCapture;
  `);
  assert.equal(visual.structuredContent.result, false);
  assert.equal(visual.content[0].mimeType, 'image/png');
  const click = `await computer.action({action:'left_click',monitor_id:'display',coordinate:[10,20]})`;
  manager.windowEnumerator = async () => [{ ...observed, pid: 28, bounds: { x: 50, y: 10 } }];
  await assert.rejects(fallback.run(click), /layout changed/);
  assert.equal(events.includes('left_click'), false, 'never click after a window moved');
  const refreshed = await fallback.run(`return await computer.screenshot('display')`);
  assert.equal(refreshed.structuredContent.result.layout_checked, true);
  let checks = 0;
  manager.windowEnumerator = async () => [{
    ...observed,
    pid: 28,
    bounds: { x: ++checks === 1 ? 50 : 120, y: 10 },
  }];
  await assert.rejects(fallback.run(click), /layout changed/);
  assert.equal(checks, 2);
  assert.equal(events.includes('left_click'), false, 'movement during dispatch must cancel the click');
  await fallback.run(`await computer.screenshot('display')`);
  await fallback.run(click);
  assert.equal(events.filter(event => event === 'left_click').length, 1);
  await assert.rejects(fallback.run(click), /fresh screenshot/);
  manager.windowEnumerator = async () => { throw new Error('No window enumeration'); };
  const degraded = await fallback.run(`return await computer.screenshot('display')`);
  assert.equal(degraded.structuredContent.result.layout_checked, false);
  await assert.rejects(use('await computer.action({action:"unknown"})'), /Unsupported/);
  await assert.rejects(use('return "A".repeat(140000)'), /too large/);
  await assert.rejects(use('for(let i=0;i<51;i++) await computer.capabilities()'), /50 computer operations/);
  await assert.rejects(scripts.run('while(true) {}', 600), /timed out|interrupted/);
  assert.equal((await use('return 12')).structuredContent.result, 12);

  manager.pauseUntil = Date.now() + 5000;
  const before = events.length;
  await assert.rejects(scripts.run('await computer.action({action:"key",text:"CTRL+A"})', 600), /timed out/);
  assert.ok(Date.now() < manager.pauseUntil, 'timeout must not wait for the manual pause to finish');
  assert.equal(events.length, before, 'no paused action may escape cancellation');
  manager.pauseUntil = 0;

  const interrupted = Promise.withResolvers();
  manager.waitForUnpaused = async () => {
    interrupted.resolve();
    await gate.promise;
  };
  const gate = Promise.withResolvers();
  const delayed = use('await computer.action({action:"key",text:"CTRL+A"})');
  await interrupted.promise;
  await manager.endByUserEscape();
  gate.resolve();
  await assert.rejects(delayed, /session ended/);
  assert.equal(events.includes('key'), false);
  assert.deepEqual(events.slice(-2), ['close', 'hide']);
  assert.equal(manager.endedSession.ended_by, 'user_escape');

  if (process.platform === 'win32') {
    const windows = new WindowsBackend();
    try {
      const features = await windows.capabilities(new AbortController().signal);
      console.log('Electron Windows capabilities:', features);
      assert.equal(features.reason, undefined);
      assert.equal(features.accessibility, true);
      assert.equal(typeof features.windowCapture, 'boolean');
      await assert.rejects(windows.call('snapshot', 0, 0), /Window changed/);
    } finally {
      windows.close();
    }
  }

  const definition = await plugin({ definePlugin: value => value });
  const tools = new Map();
  let deactivate;
  await definition.activate({
    tools: { register: tool => tools.set(tool.name, tool) },
    lifecycle: { onDeactivate: callback => { deactivate = callback; } },
  });
  const tool = tools.get('computer_use');
  assert.equal(tool.annotations.destructive, true);
  assert.equal(tool.inputSchema.properties.code.type, 'string');
  assert.equal(tool.inputSchema.properties.actions.maxItems, 50);
  await assert.rejects(tool.execute({ ...session, code: 'return 1' }, {
    threadId: 'first', signal: new AbortController().signal,
  }), /inactive|session/i);
  const start = ComputerSessionManager.prototype.startSession;
  try {
    ComputerSessionManager.prototype.startSession = async function () {
      this.driver = { async hideOverlay() {}, async dispose() {} };
      this.session = { ...session };
      return this.result({ ok: true, session: this.session });
    };
    const abort = new AbortController();
    const owner = { threadId: 'first', signal: abort.signal };
    await tools.get('computer_toggle_session').execute({ action: 'start' }, owner);
    const input = { session_id: 'fixture', code: 'return 1' };
    await assert.rejects(tool.execute(input, { ...owner, threadId: 'other' }), /Another conversation/);
    assert.equal(JSON.parse((await tool.execute(input, owner)).output).result, 1);
    const running = tool.execute({ ...input, code: 'while (true) {}' }, owner);
    abort.abort();
    await assert.rejects(running, /abort|session/i);
    await assert.rejects(tool.execute(input, { threadId: 'first', signal: new AbortController().signal }), /ended/);
  } finally {
    ComputerSessionManager.prototype.startSession = start;
    await deactivate();
  }
  console.log('Computer Use script checks passed.');
}

app.whenReady().then(test).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
