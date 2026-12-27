import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { createServer, transformWithEsbuild } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
app.setPath('userData', await mkdtemp(join(tmpdir(), 'avi-chat-scroll-test-')));

const entry = `
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ChatView } from '/src/renderer/components/ChatView.jsx';
import '/src/renderer/styles.css';

window.chatApp = {
  composerState: { get: async () => null, save: async () => {} },
  providers: { usages: async () => [] },
  context: { commands: async () => [] },
};

const model = { id: 'test-model', name: 'Test model', reasoning: [], capabilities: {} };
const props = {
  currentConversation: { id: 'chat' },
  currentModel: model.id,
  models: [model],
  favorites: [],
  recentProjects: [],
  emptyBackgroundEnabled: false,
  pendingSendRef: React.createRef(),
  onSend: ({ messageId }) => new Promise((resolve) => {
    window.pendingSend = { messageId, resolve };
  }),
};
const root = createRoot(document.querySelector('#root'));
window.renderChat = (currentMessages, isRunning, options = {}) => {
  const view = { ...props, ...options };
  flushSync(() => root.render(<React.StrictMode>
    <ChatView key={view.currentConversation?.id ?? 'draft'} {...view} currentMessages={currentMessages} isRunning={isRunning} />
  </React.StrictMode>));
};
`;
const entryPath = '/chat-scroll-test.jsx';
const fixturePath = '/__chat-scroll-test';
let phase = 'starting Electron';
const timer = setTimeout(() => {
  console.error(`Chat scroll test timed out while ${phase}.`);
  app.exit(2);
}, 60000);
let server;
let win;

app.whenReady().then(async () => {
try {
  server = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [{
      name: 'chat-scroll-test',
      resolveId(id) {
        if (id === entryPath) return '\0chat-scroll-test';
      },
      async load(id) {
        if (id !== '\0chat-scroll-test') return undefined;
        return (await transformWithEsbuild(entry, entryPath, { loader: 'jsx', jsx: 'automatic' })).code;
      },
      configureServer(vite) {
        vite.middlewares.use(fixturePath, (_req, res) => {
          res.setHeader('Content-Type', 'text/html');
          res.end('<!doctype html><html><head><style>#root { height: 100vh; }</style></head><body>'
            + '<div id="root"></div><script type="module" src="' + entryPath + '"></script></body></html>');
        });
      },
    }],
  });
  await server.listen();
  win = new BrowserWindow({
    show: false,
    width: 900,
    height: 850,
    webPreferences: { backgroundThrottling: false, offscreen: true },
  });
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error') console.error(message);
  });
  phase = 'loading the fixture';
  await win.loadURL(`http://127.0.0.1:${server.httpServer.address().port}${fixturePath}`);

  const runInPage = (fn, ...args) => win.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  const message = (id, role, status, content, extra) => ({
    id,
    role,
    status,
    content,
    attachments: [],
    segments: [],
    continuations: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  });
  const history = [message('old', 'user', 'sent', 'Earlier message.\n\n'.repeat(40))];
  const human = message('human', 'user', 'sent', 'New question');
  const final = message('final', 'assistant', 'completed', 'Short answer', { segments: [{ type: 'content' }] });
  const report = message('report', 'user', 'sent', '<subagent_report thread_id="child" title="Review">Done</subagent_report>', { fromAgent: true });
  const reply = message('reply', 'assistant', 'streaming', '');
  const render = (messages, running) => runInPage(async (messages, running) => {
    window.renderChat(messages, running);
    for (let frame = 0; frame < 24; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const scroll = document.querySelector('.chat-scroll');
    return {
      top: scroll.scrollTop,
      remaining: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
      humanOffset: document.querySelector('[data-message-id="human"]')?.getBoundingClientRect().top
        - scroll.getBoundingClientRect().top,
      paddingTop: parseFloat(getComputedStyle(scroll).paddingTop),
      hasReserve: Boolean(scroll.style.paddingBottom),
      hasTrailer: Boolean(document.querySelector('[data-message-id="final"] .trailing-messages')),
    };
  }, messages, running);

  phase = 'rendering the conversation';
  await render(history, false);
  const sent = await render([...history, human], false);
  assert.ok(sent.hasReserve, 'short turn needs bottom padding to align the human message');
  assert.ok(Math.abs(sent.humanOffset - sent.paddingTop) <= 1, 'new human send is aligned at the top');
  await render([...history, human, { ...final, status: 'streaming' }], true);
  await render([...history, human, final], false);
  const withReport = await render([...history, human, final, report], false);
  assert.ok(withReport.hasTrailer && withReport.hasReserve);
  const automaticRun = await render([...history, human, final, report, reply], true);
  assert.ok(Math.abs(automaticRun.top - withReport.top) <= 1,
    `automatic follow-up must not jump upward: ${withReport.top} → ${automaticRun.top}`);

  const longReply = { ...reply, content: 'Follow-up paragraph.\n\n'.repeat(45) };
  const following = await render([...history, human, final, report, longReply], true);
  assert.ok(following.remaining <= 1 && !following.hasReserve, 'new output consumes the reserve and follows the live edge');
  const settledReply = { ...longReply, status: 'completed' };
  await render([...history, human, final, report, settledReply], false);
  phase = 'scrolling back into the conversation';
  const readingTop = await runInPage(async () => {
    const scroll = document.querySelector('.chat-scroll');
    scroll.scrollTop -= 500;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return scroll.scrollTop;
  });
  assert.ok(following.top - readingTop > 300, 'the reader is well above the live edge');
  const secondReport = { ...report, id: 'second-report' };
  const secondReply = { ...reply, id: 'second-reply', content: 'More output.\n\n'.repeat(20) };
  const reading = await render([...history, human, final, report, settledReply, secondReport, secondReply], true);
  assert.ok(Math.abs(reading.top - readingTop) <= 1, 'background activity must not pull the reader to the live edge');
  for (const scenario of ['draft', 'focused', 'queued', 'steered', 'reduced']) {
    phase = `checking ${scenario} send motion`;
    const motion = await runInPage(async (scenario, history, human, reply) => {
      const draft = scenario === 'draft';
      const options = scenario === 'focused' ? { botChatView: 'focused' } : {};
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query) => query === '(prefers-reduced-motion: reduce)'
        ? { matches: scenario === 'reduced' }
        : matchMedia(query);
      const previous = draft ? [] : history;
      window.renderChat(previous, false, draft ? { currentConversation: null } : options);
      const field = document.querySelector('.composer-wrap textarea');
      const setText = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setText.call(field, human.content);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
      const origin = field.getBoundingClientRect();
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const { messageId, resolve } = window.pendingSend;
      if (draft) {
        resolve('chat');
        await new Promise(requestAnimationFrame);
      }
      const sent = { ...human, id: messageId };
      if (scenario === 'queued' || scenario === 'steered') {
        window.renderChat([...previous, { ...sent, status: scenario }], true, options);
      }
      const messages = [...previous, sent];
      window.renderChat(messages, true, options);
      const bubble = document.querySelector(`[data-message-id="${messageId}"] .user-message-content`);
      const [flight] = bubble.getAnimations();
      if (!flight) {
        resolve('chat');
        return { started: false };
      }
      flight.pause();
      flight.currentTime = 0;
      const start = bubble.getBoundingClientRect();
      if (!draft) resolve('chat');
      window.renderChat([...messages, reply], true, options);
      await new Promise(requestAnimationFrame);
      const animations = bubble.getAnimations();
      flight.finish();
      return {
        started: true,
        fromField: Math.abs(start.top + start.height / 2 - origin.top - origin.height / 2) < 1,
        sameFlight: animations.length === 1 && animations[0] === flight,
        movedUp: bubble.getBoundingClientRect().top < start.top,
      };
    }, scenario, history, human, reply);
    const expected = scenario === 'draft' || scenario === 'focused'
      ? { started: true, fromField: true, sameFlight: true, movedUp: true }
      : { started: false };
    assert.deepEqual(motion, expected, phase);
  }
  console.log('Chat scroll Electron UI tests passed.');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  win?.destroy();
  await server?.close();
  app.exit(process.exitCode || 0);
}
});
