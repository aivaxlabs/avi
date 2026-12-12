import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { app, BrowserWindow } from 'electron';
import { createServer, transformWithEsbuild } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const timestamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-');
const artifacts = join(tmpdir(), '.avi', 'visualizations', `${timestamp}-UTC`, 'composer-model-picker');
await mkdir(artifacts, { recursive: true });
app.setPath('userData', await mkdtemp(join(artifacts, 'profile-')));

const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Composer } from '/src/renderer/components/Composer.jsx';
import '/src/renderer/styles.css';

window.chatApp = {
  providers: { usages: async () => [{ id: 'test-provider' }] },
  context: { commands: async () => [] },
};
const model = { id: 'test-model', name: 'Test model', reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent-30min', 'persistent-1h', 'persistent-2h', 'persistent-4h', 'persistent-8h', 'persistent-12h', 'persistent'] };
createRoot(document.getElementById('root')).render(
  <Composer
    inline
    persistState={false}
    models={[model]}
    favorites={[model.id]}
    currentModel={model.id}
    initialState={{ text: 'Edit a message', reasoningEffort: 'xhigh' }}
    intelligenceLevels={['low', 'medium', 'high'].map((effort) => ({
      id: effort,
      modelId: model.id,
      reasoningEffort: effort,
    }))}
    contextUsage={{ tokens: 32, limit: 100 }}
    projectLocked
  />,
);
`;

let server;
let win;
const timeout = setTimeout(() => app.exit(2), 30000);

app.whenReady().then(async () => {
  try {
    server = await createServer({
      root,
      configFile: false,
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 5192, strictPort: false, hmr: false },
      plugins: [react(), {
        name: 'composer-model-picker-test',
        resolveId(id) {
          if (id === '/composer-model-picker-test.jsx') return '\0composer-model-picker-test';
        },
        async load(id) {
          if (id !== '\0composer-model-picker-test') return undefined;
          return (await transformWithEsbuild(entry, 'composer-model-picker-test.jsx', { loader: 'jsx', jsx: 'automatic' })).code;
        },
        configureServer(vite) {
          vite.middlewares.use('/__composer-model-picker-test', async (_req, res) => {
            res.setHeader('Content-Type', 'text/html');
            res.end(await vite.transformIndexHtml('/__composer-model-picker-test', '<!doctype html><html><body><div id="root"></div><script type="module" src="/composer-model-picker-test.jsx"></script></body></html>'));
          });
        },
      }],
    });
    await server.listen();
    win = new BrowserWindow({
      show: false,
      width: 740,
      height: 540,
      webPreferences: { backgroundThrottling: false },
    });

    win.showInactive();

    win.webContents.on('console-message', ({ level, message }) => {
      if (level === 'error') console.error(message);
    });

    const runInPage = (fn, ...args) => win.webContents.executeJavaScript(
      `(${fn})(...${JSON.stringify(args)})`,
    );
    const waitFor = (selector) => runInPage(async (selector) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const node = document.querySelector(selector);
        const overlay = node?.closest('.dropdown-menu');
        if (node && !overlay?.getAnimations().some((animation) => animation.playState === 'running')) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Did not find ${selector} ready for interaction`);
    }, selector);
    const waitForGone = (selector) => runInPage(async (selector) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (!document.querySelector(selector)) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Did not remove ${selector}`);
    }, selector);
    const click = async (selector) => {
      const point = await runInPage((selector) => {
        const node = document.querySelector(selector);
        const rect = node.getBoundingClientRect();
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round(rect.top + rect.height / 2);
        const hit = document.elementFromPoint(x, y);
        return { x, y, receivesClick: node.contains(hit), hit: hit?.className };
      }, selector);
      assert.ok(point.receivesClick, `${selector} is covered by ${JSON.stringify(point.hit)}`);
      const { x, y } = point;
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    };

    for (const [theme, colorScheme] of [['axion', 'light'], ['code', 'dark']]) {
      await win.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/__composer-model-picker-test`);
      await runInPage((theme, colorScheme) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorScheme = colorScheme;
      }, theme, colorScheme);
      await waitFor('.provider-usages-trigger');
      await runInPage(() => document.querySelector('.model-input-trigger').click());
      const advancedMenu = '[aria-label="Model and reasoning"]:not([data-closing])';
      await waitFor(advancedMenu);
      await click(`${advancedMenu} > button:first-child`);
      await waitFor('[aria-label="Intelligence level"]');
      await runInPage(() => document.querySelector('.intelligence-menu:not([data-closing]) > button').click());
      await waitFor(advancedMenu);
      await runInPage((selector) => document.querySelector(selector).click(),
        `${advancedMenu} > .model-reasoning-submenu-holder:last-child > .model-reasoning-trigger`);
      const efforts = `${advancedMenu} > .model-reasoning-submenu-holder:last-child > .model-reasoning-submenu:not([data-closing])`;
      const persistentTrigger = `${efforts} [aria-label="Persistent"]`;
      const persistentMenu = '[aria-label="Persistent deadline"]:not([data-closing])';
      await waitFor(persistentTrigger);
      assert.equal(await runInPage((selector) => (
        [...document.querySelectorAll(`${selector} > button`)].at(-1)?.textContent.trim()
      ), efforts), 'Max');
      await click(persistentTrigger);
      await waitFor(persistentMenu);
      const placement = await runInPage((triggerSelector, menuSelector) => {
        const trigger = document.querySelector(triggerSelector);
        const parent = trigger.closest('.dropdown-menu').getBoundingClientRect();
        const menu = document.querySelector(menuSelector).getBoundingClientRect();
        return {
          besideParent: menu.left >= parent.right || menu.right <= parent.left,
          left: menu.left,
          right: menu.right,
          top: menu.top,
          bottomMargin: window.innerHeight - menu.bottom,
          viewportWidth: window.innerWidth,
        };
      }, persistentTrigger, persistentMenu);
      assert.ok(placement.besideParent, `Persistent menu overlaps Effort: ${JSON.stringify(placement)}`);
      assert.ok(placement.left >= 0 && placement.right <= placement.viewportWidth && placement.top >= 0,
        `Persistent menu is outside the viewport: ${JSON.stringify(placement)}`);
      assert.ok(placement.bottomMargin >= 24, `Persistent menu bottom margin is less than 24px: ${JSON.stringify(placement)}`);
      const firstDeadline = `${persistentMenu} button:first-of-type`;
      assert.deepEqual(await runInPage((selector) => (
        [...document.querySelectorAll(selector)].map((item) => item.textContent.trim())
      ), `${persistentMenu} button`), ['30min', '1h', '2h', '4h', '8h', '12h', '24h']);
      await click(firstDeadline);
      await waitFor('.model-input-trigger .model-input-label[title="Test model - Persistent - 30min"]');
      assert.equal(await runInPage(() => document.querySelector('.model-input-trigger').textContent.trim()),
        'Test model - Persistent - 30min');
      await waitForGone('.model-input-menu');
      await runInPage(() => document.querySelector('.model-input-trigger').click());
      await waitFor(advancedMenu);
      await click('.context-usage');
      await waitFor('.context-usage[aria-expanded="true"]');
      assert.equal(await runInPage((selector) => document.querySelector(selector) === null, advancedMenu), true);
      console.log(`Inline model picker UI test passed (${theme} ${colorScheme}).`);
    }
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
