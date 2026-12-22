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

window.savedDrafts = [];
window.chatApp = {
  composerDraft: {
    get: async () => null,
    save: async (state) => { window.savedDrafts.push(JSON.parse(JSON.stringify(state))); },
  },
  composerState: {
    get: async () => null,
    save: async (state) => { window.savedDrafts.push(JSON.parse(JSON.stringify(state))); },
  },
  providers: { usages: async () => [] },
  context: { commands: async () => [
    ...Array.from({ length: 20 }, (_, index) => ({
      id: 'workflow-' + index,
      type: 'workflow',
      path: '/workflows/workflow-' + index + '.md',
      name: 'workflow-' + index,
      description: 'Test workflow ' + index,
    })),
    { id: 'skill-test', type: 'skill', name: 'skill-test', path: '/skills/skill-test/SKILL.md', description: 'Test skill' },
  ] },
  mentions: { list: async () => ({
    paths: [{ type: 'file', path: 'src/example.js', text: true }],
    servers: [],
  }) },
};
window.sentMessages = [];
window.canceledMessages = [];
window.immediateMessages = [];
window.snoozedMessages = [];
window.chatApp.chat = {
  sendQueuedImmediately: async (payload) => { window.immediateMessages.push(payload); },
  snoozeDelayed: async (payload) => { window.snoozedMessages.push(payload); },
};
function TestComposer() {
  const [queuedMessages, setQueuedMessages] = React.useState([]);
  window.setQueuedMessages = setQueuedMessages;
  return <Composer
    conversationId="test-conversation"
    models={[]}
    favorites={[]}
    persistState
    showProject={false}
    project={{ path: '/test-project' }}
    queuedMessages={queuedMessages}
    onCancelQueued={async (id) => {
      window.canceledMessages.push(id);
      setQueuedMessages((messages) => messages.filter((message) => message.id !== id));
      return true;
    }}
    onSend={(message) => {
      window.sentMessages.push({ content: message.text, attachments: message.attachments, role: 'user', delayMinutes: message.delayMinutes });
    }}
  />;
}
createRoot(document.getElementById('root')).render(
  <div id="outer" style={{ height: '100vh', overflow: 'auto' }}>
    <div style={{ height: 320 }} />
    <TestComposer />
    <div style={{ height: 320 }} />
  </div>,
);
`;

let server;
let win;
const timeout = setTimeout(() => app.exit(2), 60000);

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

    const readDraft = () => win.webContents.executeJavaScript(`(() => {
      const field = document.querySelector('.composer-frame textarea');
      const highlights = [...document.querySelectorAll('.composer-context-highlight')];
      return {
        text: field.value,
        focused: document.activeElement === field,
        highlights: highlights.map((element) => ({
          text: element.textContent,
          hidden: !!element.closest('[aria-hidden="true"]'),
        })),
        cards: document.querySelectorAll('.attachment-chip.context-marker').length,
      };
    })()`);
    const waitForDraft = async (expected) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const draft = await readDraft();
        if (draft.text === expected) return draft;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Draft did not become ${JSON.stringify(expected)}: ${JSON.stringify(await readDraft())}`);
    };
    const choose = async (token) => {
      await win.webContents.insertText(token);
      await win.webContents.executeJavaScript(`(async () => {
        for (let attempt = 0; attempt < 200; attempt++) {
          const option = [...document.querySelectorAll('.command-picker-list [role="option"]')]
            .find((element) => element.querySelector('strong')?.textContent === ${JSON.stringify(token)});
          if (option) { option.click(); return; }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('Picker option not found: ' + ${JSON.stringify(token)});
      })()`);
    };
    const clearDraft = async () => {
      press('Escape');
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] });
      press('Backspace');
      await waitForDraft('');
    };
    const tokens = ['/workflow-0', '$skill-test', '@src/example.js'];
    await clearDraft();
    for (const token of tokens) {
      await choose(token);
      const draft = await waitForDraft(`${token} `);
      assert.equal(draft.focused, true, `${token} selection keeps focus in the composer`);
      assert.deepEqual(draft.highlights.map((highlight) => highlight.text), [token], `${token} is highlighted inline`);
      assert.equal(draft.highlights[0].hidden, true, 'The highlight overlay is hidden from accessibility');
      assert.equal(draft.cards, 0, `${token} does not create a context card`);
      press('Backspace');
      const cleared = await waitForDraft('');
      assert.deepEqual(cleared.highlights, [], `Backspace removes ${token} and its automatic separator`);
      assert.equal(cleared.cards, 0);
    }

    await win.webContents.insertText('Please review ');
    let expectedDraft = 'Please review ';
    for (const token of tokens) {
      await choose(token);
      expectedDraft += `${token} `;
      await waitForDraft(expectedDraft);
    }
    await win.webContents.insertText('and explain the changes.');
    const mixedText = `Please review ${tokens.join(' ')} and explain the changes.`;
    const mixedDraft = await waitForDraft(mixedText);
    assert.deepEqual(mixedDraft.highlights.map((highlight) => highlight.text), tokens);
    assert.ok(mixedDraft.highlights.every((highlight) => highlight.hidden));
    assert.equal(mixedDraft.cards, 0, 'Mixed selections do not create context cards');
    for (const [theme, scheme] of [['axion', 'light'], ['code', 'dark']]) {
      const layout = await win.webContents.executeJavaScript(`(() => {
        document.documentElement.dataset.theme = '${theme}';
        document.documentElement.dataset.colorScheme = '${scheme}';
        const input = document.querySelector('.composer textarea');
        const overlay = document.querySelector('.composer-highlights');
        const metrics = (element) => {
          const style = getComputedStyle(element);
          return [element.offsetTop, element.offsetWidth, element.offsetHeight, style.font, style.padding];
        };
        return { input: metrics(input), overlay: metrics(overlay),
          background: getComputedStyle(overlay.querySelector('.composer-context-highlight')).backgroundColor };
      })()`);
      assert.deepEqual(layout.input, layout.overlay, theme);
      assert.notEqual(layout.background, 'rgba(0, 0, 0, 0)');
    }
    press('Enter');
    const sent = await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (window.sentMessages.length) return window.sentMessages;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Message was not sent');
    })()`);
    assert.deepEqual(sent.map((message) => message.content), [mixedText]);
    const { messageToApiBlock } = await import('../src/main/database.js');
    assert.equal(messageToApiBlock(sent[0]).content, [
      mixedText,
      '',
      'Attached context:',
      '- Workflow /workflow-0: /workflows/workflow-0.md',
      '- Skill $skill-test: /skills/skill-test/SKILL.md',
      '- File @src/example.js: /test-project/src/example.js',
    ].join('\n'));
    const secretValues = ['  synthetic-first\nline  ', 'synthetic-removed', '\t synthetic-third \n'];
    const menuLabels = await win.webContents.executeJavaScript(`(async () => {
      document.querySelector('[aria-label="Open composer actions"]').click();
      for (let attempt = 0; attempt < 200; attempt++) {
        const menu = document.querySelector('.attachment-dropdown-menu');
        const buttons = [...(menu?.querySelectorAll('button') ?? [])];
        if (buttons.some((button) => button.textContent.trim() === 'Attach Secret')) {
          const labels = buttons.map((button) => button.textContent.trim());
          buttons.find((button) => button.textContent.trim() === 'Attach Secret').click();
          return labels;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Attach Secret menu item did not render');
    })()`);
    assert.ok(menuLabels.indexOf('Attach Secret') < menuLabels.indexOf('Attach from computer'));
    assert.ok(menuLabels.includes('Attach from computer'));

    await win.webContents.executeJavaScript(`(async () => {
      const waitFor = async (predicate, description) => {
        for (let attempt = 0; attempt < 200; attempt++) {
          const result = predicate();
          if (result) return result;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(description);
      };
      const dialog = await waitFor(() => document.querySelector('.attach-secret-dialog'), 'Secret dialog did not open');
      const button = (label) => [...dialog.querySelectorAll('button')].find((item) => item.textContent.trim() === label);
      const setField = (field, value) => {
        const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const labels = ['first', 'removed', 'third'];
      const values = ${JSON.stringify(secretValues)};
      for (let index = 0; index < labels.length; index++) {
        const row = await waitFor(() => dialog.querySelectorAll('.attach-secret-row')[index], 'Secret row did not render');
        setField(row.querySelector('.input'), labels[index]);
        await new Promise((resolve) => setTimeout(resolve, 20));
        setField(row.querySelector('textarea'), values[index]);
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (index < labels.length - 1) {
          button('Add another').click();
          await waitFor(() => dialog.querySelectorAll('.attach-secret-row').length === index + 2, 'Additional secret row did not render');
        }
      }
      dialog.querySelectorAll('.attach-secret-row')[1].querySelector('.icon-button').click();
      await waitFor(() => dialog.querySelectorAll('.attach-secret-row').length === 2, 'Secret row was not removed');
      button('Attach').click();
      await waitFor(() => !document.querySelector('.attach-secret-dialog'), 'Secret dialog did not close');
    })()`);

    await win.webContents.executeJavaScript("document.querySelector('.composer-frame textarea').focus()");
    await win.webContents.insertText('Synthetic secret test');
    await waitForDraft('Synthetic secret test');
    const savedDrafts = await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (window.savedDrafts.some((draft) => draft.draftText === 'Synthetic secret test')) return window.savedDrafts;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Composer draft was not saved');
    })()`);
    for (const value of secretValues) {
      assert.equal(JSON.stringify(savedDrafts).includes(JSON.stringify(value)), false, 'Saved drafts must not contain secret plaintext');
    }
    press('Enter');
    const secretMessage = await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (window.sentMessages.length === 2) return window.sentMessages[1];
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Secret attachment message was not sent');
    })()`);
    assert.equal(secretMessage.content, 'Synthetic secret test');
    assert.deepEqual(secretMessage.attachments.map(({ kind, label, value }) => ({ kind, label, value })), [
      { kind: 'secret', label: 'first', value: secretValues[0] },
      { kind: 'secret', label: 'third', value: secretValues[2] },
    ]);
    await win.webContents.insertText('/delay');
    await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const selected = document.querySelector('.command-picker-list [role="option"][aria-selected="true"]');
        if (selected?.querySelector('strong')?.textContent === '/delay') return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('/delay command did not appear');
    })()`);
    press('Enter');
    const durationLabels = await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const options = [...document.querySelectorAll('.command-picker-list [role="option"]')];
        if (options.length === 9 && options[0].textContent.includes('3 minutes')) {
          return options.map((option) => option.textContent.trim());
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Delay duration picker did not show nine options');
    })()`);
    const expectedDurations = ['3 minutes', '5 minutes', '10 minutes', '30 minutes', '1 hour', '2 hours', '4 hours', '6 hours', '12 hours'];
    for (const [index, duration] of expectedDurations.entries()) {
      assert.ok(durationLabels[index].includes(duration), `Duration ${index + 1} should be ${duration}: ${durationLabels[index]}`);
    }
    press('Down');
    await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const selected = document.querySelector('.command-picker-list [role="option"][aria-selected="true"]');
        if (selected?.textContent.includes('5 minutes')) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('ArrowDown did not select 5 minutes');
    })()`);
    press('Up');
    await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const selected = document.querySelector('.command-picker-list [role="option"][aria-selected="true"]');
        const field = document.querySelector('.composer-frame textarea');
        if (selected?.textContent.includes('3 minutes') && field?.getAttribute('aria-activedescendant') === selected.id) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('ArrowUp did not select 3 minutes');
    })()`);
    press('Enter');
    await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (document.body.textContent.includes('Send in 3 minutes')) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Selected delay chip did not render: ' + JSON.stringify({ text: document.querySelector('.composer-frame textarea')?.value, chip: document.querySelector('.delay-chip')?.textContent, selected: document.querySelector('.command-picker-list [role="option"][aria-selected="true"]')?.textContent, header: document.querySelector('.command-picker-header')?.textContent }));
    })()`);
    await win.webContents.insertText('A delayed prompt');
    press('Enter');
    const delayedMessage = await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const message = window.sentMessages.find((item) => item.content === 'A delayed prompt');
        if (message) return message;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Delayed prompt was not sent');
    })()`);
    assert.equal(delayedMessage.delayMinutes, 3);

    const deliverAt = '2030-01-02T03:04:05.000Z';
    await win.webContents.executeJavaScript(`window.setQueuedMessages([{ id: 'delayed-edit', status: 'queued', content: 'Edit delayed prompt', attachments: [], deliverAt: ${JSON.stringify(deliverAt)} }])`);
    for (const [theme, scheme] of [['axion', 'light'], ['code', 'dark']]) {
      const delayedSection = await win.webContents.executeJavaScript(`(async () => {
        document.documentElement.dataset.theme = '${theme}';
        document.documentElement.dataset.colorScheme = '${scheme}';
        for (let attempt = 0; attempt < 200; attempt++) {
          const section = document.querySelector('[aria-label="Delayed messages"]');
          if (section?.textContent.includes('Edit delayed prompt')) return section.textContent;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('Queued item with deliverAt did not render under Delayed');
      })()`);
      assert.ok(delayedSection.includes('Delayed'), `${theme} displays the delayed section`);
    }
    await win.webContents.executeJavaScript(`(async () => {
      const waitFor = async (predicate, message) => {
        for (let attempt = 0; attempt < 200; attempt++) {
          const result = predicate();
          if (result) return result;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(message);
      };
      const trigger = await waitFor(() => document.querySelector('[data-queue-menu-trigger="delayed-edit"]'), 'Delayed edit action trigger did not render');
      trigger.click();
      const menu = await waitFor(() => {
        const currentTrigger = document.querySelector('[data-queue-menu-trigger="delayed-edit"]');
        const currentMenu = document.querySelector('[aria-label="Queued message actions"]:not([data-closing], [data-closing] *)');
        return currentTrigger?.getAttribute('aria-expanded') === 'true' ? currentMenu : null;
      }, 'Delayed message actions did not open for delayed-edit');
      const labels = [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim());
      if (!labels.includes('Send now')) throw new Error('Send now action label was missing: ' + JSON.stringify(labels));
      if (!labels.includes('Snooze')) throw new Error('Snooze action label was missing: ' + JSON.stringify(labels));
      [...menu.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Send now').click();
      await waitFor(() => window.immediateMessages.length === 1, 'Send now did not call chat.sendQueuedImmediately');
    })()`);
    assert.deepEqual(await win.webContents.executeJavaScript('window.immediateMessages'), [
      { conversationId: 'test-conversation', messageId: 'delayed-edit' },
    ]);
    await win.webContents.executeJavaScript(`window.setQueuedMessages([{ id: 'delayed-snooze', status: 'queued', content: 'Snooze delayed prompt', attachments: [], deliverAt: ${JSON.stringify(deliverAt)} }])`);
    const snoozeLabels = await win.webContents.executeJavaScript(`(async () => {
      const waitFor = async (predicate, message) => {
        for (let attempt = 0; attempt < 200; attempt++) {
          const result = predicate();
          if (result) return result;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(message);
      };
      const trigger = await waitFor(() => document.querySelector('[data-queue-menu-trigger="delayed-snooze"]'), 'Delayed snooze action trigger did not render');
      trigger.click();
      const menu = await waitFor(() => {
        const currentTrigger = document.querySelector('[data-queue-menu-trigger="delayed-snooze"]');
        const currentMenu = document.querySelector('[aria-label="Queued message actions"]:not([data-closing], [data-closing] *)');
        return currentTrigger?.getAttribute('aria-expanded') === 'true' ? currentMenu : null;
      }, 'Delayed message actions did not open for delayed-snooze');
      const snooze = [...menu.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Snooze');
      if (!snooze) throw new Error('Snooze action label was missing');
      snooze.click();
      const options = await waitFor(() => {
        const snoozeMenu = document.querySelector('[aria-label="Snooze"]:not([data-closing], [data-closing] *)');
        const snoozeTrigger = [...document.querySelectorAll('[aria-haspopup="menu"]')]
          .find((item) => item.textContent.includes('Snooze'));
        if (snoozeTrigger?.getAttribute('aria-expanded') !== 'true') return null;
        return snoozeMenu ? [...snoozeMenu.querySelectorAll('[role="menuitem"]')] : null;
      }, 'Snooze duration dropdown did not open');
      return options.map((item) => item.textContent.trim());
    })()`);
    for (const minutes of [3, 5, 10]) {
      assert.ok(snoozeLabels.some((label) => new RegExp(`${minutes}\\s*min`, 'i').test(label)), `Snooze menu should include ${minutes} minutes: ${JSON.stringify(snoozeLabels)}`);
    }
    await win.webContents.executeJavaScript(`(async () => {
      const snoozeMenu = document.querySelector('[aria-label="Snooze"]:not([data-closing], [data-closing] *)');
      const option = [...(snoozeMenu?.querySelectorAll('[role="menuitem"]') ?? [])]
        .find((item) => /5\\s*min/i.test(item.textContent));
      if (!option) throw new Error('5-minute snooze option was not available');
      option.click();
      for (let attempt = 0; attempt < 200; attempt++) {
        if (window.snoozedMessages.length === 1) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Snooze did not call chat.snoozeDelayed');
    })()`);
    assert.deepEqual(await win.webContents.executeJavaScript('window.snoozedMessages'), [
      { conversationId: 'test-conversation', messageId: 'delayed-snooze', minutes: 5 },

    ]);
    await win.webContents.executeJavaScript(`window.setQueuedMessages([{ id: 'delayed-edit', status: 'queued', content: 'Edit delayed prompt', attachments: [], deliverAt: ${JSON.stringify(deliverAt)} }])`);
    await win.webContents.executeJavaScript(`(async () => {
      const waitFor = async (predicate, message) => {
        for (let attempt = 0; attempt < 200; attempt++) {
          const result = predicate();
          if (result) return result;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(message);
      };
      const trigger = await waitFor(() => document.querySelector('[data-queue-menu-trigger="delayed-edit"]'), 'Delayed edit action trigger did not render');
      trigger.click();
      const menu = await waitFor(() => {
        const currentTrigger = document.querySelector('[data-queue-menu-trigger="delayed-edit"]');
        const currentMenu = document.querySelector('[aria-label="Queued message actions"]:not([data-closing], [data-closing] *)');
        return currentTrigger?.getAttribute('aria-expanded') === 'true' ? currentMenu : null;
      }, 'Delayed message actions did not open for delayed-edit');
      const edit = [...menu.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.includes('Edit message'));
      if (!edit) throw new Error('Delayed message edit action did not appear');
      edit.click();
    })()`);
    await waitForDraft('Edit delayed prompt');
    assert.deepEqual(await win.webContents.executeJavaScript('window.canceledMessages'), ['delayed-edit']);
    await clearDraft();
    await win.webContents.executeJavaScript(`window.setQueuedMessages([{ id: 'delayed-cancel', status: 'queued', content: 'Cancel delayed prompt', attachments: [], deliverAt: ${JSON.stringify(deliverAt)} }])`);
    await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const section = document.querySelector('[aria-label="Delayed messages"]');
        const cancel = section?.querySelector('[aria-label="Remove from delayed"]');
        if (cancel && section.textContent.includes('Cancel delayed prompt')) { cancel.click(); return; }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Delayed message cancel action did not appear');
    })()`);
    await win.webContents.executeJavaScript(`(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (window.canceledMessages.includes('delayed-cancel') && !document.querySelector('[aria-label="Delayed messages"]')) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Delayed message was not canceled');
    })()`);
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
