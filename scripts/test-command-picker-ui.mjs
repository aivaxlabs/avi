import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { createServer, transformWithEsbuild } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const timestamp = `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`;
const artifacts = join(tmpdir(), '.avi', 'visualizations', timestamp, 'command-picker');
await mkdir(artifacts, { recursive: true });
app.setPath('userData', join(artifacts, 'profile'));

const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Composer } from '/src/renderer/components/Composer.jsx';
import '/src/renderer/styles.css';

window.chatApp = {
  providers: { usages: async () => [] },
  context: { commands: async () => Array.from({ length: 20 }, (_, index) => ({
    id: 'workflow-' + index,
    type: 'workflow',
    name: 'workflow-' + index,
    description: 'Test workflow ' + index,
  })) },
};
createRoot(document.getElementById('root')).render(
  <div id="outer" style={{ height: '100vh', overflow: 'auto' }}>
    <div style={{ height: 320 }} />
    <Composer models={[]} favorites={[]} persistState={false} showProject={false} />
    <div style={{ height: 320 }} />
  </div>,
);
`;

let server;
let win;
const timeout = setTimeout(() => app.exit(2), 30000);

app.whenReady().then(async () => {
  try {
    server = await createServer({
      root,
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 5191, strictPort: false },
      plugins: [{
        name: 'command-picker-test',
        resolveId(id) {
          if (id === '/command-picker-test.jsx') return '\0command-picker-test';
        },
        async load(id) {
          if (id !== '\0command-picker-test') return undefined;
          return (await transformWithEsbuild(entry, 'command-picker-test.jsx', { loader: 'jsx', jsx: 'automatic' })).code;
        },
        configureServer(vite) {
          vite.middlewares.use('/__command-picker-test', async (_req, res) => {
            res.setHeader('Content-Type', 'text/html');
            res.end(await vite.transformIndexHtml('/__command-picker-test', '<!doctype html><html data-theme="axion" data-color-scheme="light"><body><div id="root"></div><script type="module" src="/command-picker-test.jsx"></script></body></html>'));
          });
        },
      }],
    });
    await server.listen();
    win = new BrowserWindow({
      show: false,
      width: 960,
      height: 800,
      webPreferences: { backgroundThrottling: false },
    });
    win.webContents.on('console-message', (_event, _level, message) => console.log(message));
    await win.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/__command-picker-test`);
    await win.webContents.executeJavaScript(`(async () => {
      for (let i = 0; i < 200; i++) {
        const input = document.querySelector('.composer-frame textarea');
        if (input) { input.focus(); return; }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Composer textarea did not render');
    })()`);
    win.webContents.sendInputEvent({ type: 'char', keyCode: '/' });
    const count = await win.webContents.executeJavaScript(`(async () => {
      for (let i = 0; i < 200; i++) {
        const rows = document.querySelectorAll('.command-picker-list [role="option"]');
        const list = document.querySelector('.command-picker-list');
        if (rows.length > 1 && list.scrollHeight > list.clientHeight) return rows.length;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Scrollable command picker did not render: ' + JSON.stringify({ value: document.querySelector('.composer-frame textarea')?.value, rows: document.querySelectorAll('.command-picker-list [role="option"]').length, picker: !!document.querySelector('.command-picker') }));
    })()`);

    const failures = [];
    const checkSelection = async (expected, scenario) => {
      const state = await win.webContents.executeJavaScript(`(async () => {
        for (let i = 0; i < 200; i++) {
          const rows = [...document.querySelectorAll('.command-picker-list [role="option"]')];
          if (rows[${expected}]?.getAttribute('aria-selected') === 'true') {
            await new Promise((resolve) => setTimeout(resolve, 40));
            const list = document.querySelector('.command-picker-list');
            const row = rows[${expected}].getBoundingClientRect();
            const viewport = list.getBoundingClientRect();
            return {
              visible: row.top >= viewport.top - 1 && row.bottom <= viewport.bottom + 1,
              focused: document.activeElement === document.querySelector('.composer-frame textarea'),
              outerScroll: document.getElementById('outer').scrollTop,
              listScroll: list.scrollTop,
              rowTop: row.top,
              rowBottom: row.bottom,
              viewportTop: viewport.top,
              viewportBottom: viewport.bottom,
            };
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('Selection did not reach index ${expected}');
      })()`);
      if (!state.visible || !state.focused || state.outerScroll !== outerScroll) {
        failures.push(`${scenario}: ${JSON.stringify(state)}`);
      }
    };
    const press = (keyCode) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    };
    const outerScroll = await win.webContents.executeJavaScript("document.getElementById('outer').scrollTop");
    const pointer = await win.webContents.executeJavaScript(`(() => {
      const row = document.querySelector('.command-picker-list [role="option"]').getBoundingClientRect();
      return { x: Math.round(row.left + row.width / 2), y: Math.round(row.top + row.height / 2) };
    })()`);
    win.webContents.sendInputEvent({ type: 'mouseMove', ...pointer });
    await checkSelection(0, 'Pointer over first row');

    press('Up');
    await checkSelection(count - 1, 'ArrowUp first to last');
    press('Down');
    await checkSelection(0, 'ArrowDown last to first');
    for (let index = 1; index < count; index++) {
      press('Down');
      await checkSelection(index, `ArrowDown to ${index}`);
    }
    assert.deepEqual(failures, [], 'Selected row must remain visible without moving focus or the outer scroller');
    console.log('Command picker UI test passed.');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    win?.destroy();
    await server?.close();
    app.exit(process.exitCode || 0);
  }
});
