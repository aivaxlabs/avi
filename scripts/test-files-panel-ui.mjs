import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

if (process.env.CHAT_APP_FILES_UI_TEST !== '1') {
  console.error('Run via: CHAT_APP_FILES_UI_TEST=1 bun x electron --no-sandbox scripts/test-files-panel-ui.mjs');
  process.exit(1);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const pad = (value) => String(value).padStart(2, '0');
const now = new Date();
const offset = -now.getTimezoneOffset();
const timezone = `utc${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${timezone}`;
const testDir = join(tmpdir(), '.avi', 'visualizations', timestamp, 'files-panel-ui');
const buildDir = join(testDir, 'build');
const slash = (value) => value.replaceAll('\\', '/');
mkdirSync(buildDir, { recursive: true });
app.setPath('userData', join(testDir, 'electron-profile'));

const entryPath = join(testDir, 'entry.jsx');
const configPath = join(testDir, 'vite.config.mjs');
writeFileSync(entryPath, `
import React, { useState } from ${JSON.stringify(slash(join(root, 'node_modules/react/index.js')))};
import { createRoot } from ${JSON.stringify(slash(join(root, 'node_modules/react-dom/client.js')))};
import { FilesPanel } from ${JSON.stringify(slash(join(root, 'src/renderer/components/FilesPanel.jsx')))};
import { GitReviewPanel } from ${JSON.stringify(slash(join(root, 'src/renderer/components/GitReviewPanel.jsx')))};

const directory = (name, path) => ({ name, path, type: 'directory' });
const file = (name, path) => ({ name, path, type: 'file' });
const directories = {
  '': [directory('src', 'src'), file('preview.txt', 'preview.txt')],
  src: [directory('nested', 'src/nested')],
  'src/nested': [file('edit.txt', 'src/nested/edit.txt')],
};
window.__events = { chat: [], consumed: [], reads: [], directories: [] };
window.chatApp = {
  files: {
    workspace: async () => ({ name: 'project', children: directories[''] }),
    directory: async ({ directoryPath }) => { window.__events.directories.push(directoryPath); return directories[directoryPath] ?? []; },
    read: async (payload) => {
      window.__events.reads.push(payload);
      return { kind: 'text', name: payload.filePath.split(/[\\\\/]/).at(-1), content: 'alpha <tag> & beta\\nsecond line\\n' };
    },
    open: async () => ({}), reveal: async () => ({}), copyPath: async () => ({}),
  },
  gitReview: {
    repositories: async () => ({ root: '/workspace/project', repositories: [{ path: '.', name: 'project' }] }),
    index: async () => ({ path: '.', name: 'project', branch: 'main', version: 1, files: [{ path: 'preview.txt', status: 'modified', unstaged: true, staged: false }] }),
    file: async () => ({ path: 'preview.txt', content: 'alpha\\n', diff: '--- a/preview.txt\\n+++ b/preview.txt\\n@@ -1 +1 @@\\n-old\\n+alpha\\n', binary: false }),
  },
};
function Harness() {
  const [navigation, setNavigation] = useState(null);
  window.__navigate = (value) => setNavigation(value);
  return React.createElement('div', { style: { height: '100vh', display: 'flex' } },
    React.createElement('div', { style: { width: '50%', height: '100%' } }, React.createElement(FilesPanel, {
      project: { path: '/workspace/project', name: 'project' }, navigation,
      onNavigationConsumed: (id) => window.__events.consumed.push(id),
      onAddToChat: (attachment) => window.__events.chat.push(attachment),
    })),
    React.createElement('div', { style: { width: '50%', height: '100%' } }, React.createElement(GitReviewPanel, {
      conversationId: 'conversation', project: { path: '/workspace/project' },
      onAddToChat: (attachment) => window.__events.chat.push(attachment),
    }))
  );
}
createRoot(document.getElementById('root')).render(React.createElement(Harness));
`);
writeFileSync(configPath, `export default {
  root: ${JSON.stringify(slash(root))},
  base: './',
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: ${JSON.stringify(slash(buildDir))},
    emptyOutDir: false,
    rollupOptions: { input: ${JSON.stringify(slash(entryPath))}, output: { entryFileNames: 'entry.js' } },
  },
};\n`);

const vite = join(root, 'node_modules/vite/bin/vite.js');
const build = spawnSync('bun', [vite, 'build', '--config', configPath], { cwd: root, encoding: 'utf8' });
if (build.status !== 0) {
  console.error('Fixture build failed:', build.stdout, build.stderr);
  process.exit(1);
}
copyFileSync(join(root, 'src/renderer/styles.css'), join(buildDir, 'styles.css'));
writeFileSync(join(buildDir, 'index.html'), '<!doctype html><html data-theme="goblin"><head><link rel="stylesheet" href="./styles.css"></head><body><div id="root"></div><script type="module" src="./entry.js"></script></body></html>');

const driver = `
(async () => {
  const results = [];
  const check = (name, pass, details = '') => results.push({ name, pass: Boolean(pass), details });
  const q = (selector, root = document) => root.querySelector(selector);
  const qa = (selector, root = document) => [...root.querySelectorAll(selector)];
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      const result = predicate();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw new Error('Timed out: ' + label);
  };
  const navigate = async (id, path, kind = 'edit') => {
    window.__navigate({ id, path, kind, edit: { filePath: path, before: 'old value\\n', after: 'new <value> & text\\n' }, allowExternalReference: true });
    await wait(() => window.__events.consumed.includes(id), 'navigation ' + id);
  };
  const treeItem = (path) => qa('.files-panel [role="treeitem"]').find((item) => item.title === path);
  const setInput = (element, value) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const selectText = (code, text) => {
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const offset = node.data.indexOf(text);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + text.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      code.closest('pre').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return;
    }
    throw new Error('Selection text not found: ' + text);
  };
  const annotate = async (code, text, expectedPath) => {
    const previousCount = window.__events.chat.length;
    selectText(code, text);
    const toolbar = await wait(() => q('.selection-action-group'), 'selection toolbar');
    const annotateButton = qa('button', toolbar).find((button) => button.textContent.includes('Annotate'));
    check('Selection offers Annotate for ' + expectedPath, annotateButton);
    if (!annotateButton) throw new Error('Annotate action missing');
    annotateButton.click();
    const textarea = await wait(() => q('textarea[aria-label="Review comment"]'), 'comment editor');
    setInput(textarea, 'review <this> & verify');
    const form = textarea.closest('form');
    const submit = await wait(() => {
      const button = q('button[type="submit"]', form);
      return button && !button.disabled && button;
    }, 'enabled comment submit');
    submit.click();
    await wait(() => window.__events.chat.length === previousCount + 1, 'attachment callback');
    const attachment = window.__events.chat.at(-1);
    check('Annotation carries a contextual file citation for ' + expectedPath,
      attachment.kind === 'context_marker' && attachment.markerType === 'file_citation'
      && attachment.filepath === expectedPath && attachment.text.includes('<comment>review &lt;this&gt; &amp; verify</comment>')
      && attachment.text.includes(text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')),
      JSON.stringify(attachment));
    await wait(() => !q('.selection-action-group'), 'toolbar closes after annotation');
  };

  await wait(() => treeItem('src') && q('.git-review-panel'), 'panels loaded');
  await navigate('inside', '/workspace/project/src/nested/edit.txt');
  const inside = await wait(() => treeItem('src/nested/edit.txt'), 'selected nested file');
  check('Chat edit selects project-relative file and expands each ancestor',
    inside.getAttribute('aria-selected') === 'true'
    && treeItem('src').getAttribute('aria-expanded') === 'true'
    && treeItem('src/nested').getAttribute('aria-expanded') === 'true');
  check('Chat edit opens a diff without reading the working copy',
    Boolean(q('.files-diff')) && q('.files-diff').textContent.includes('new <value> & text')
    && !window.__events.reads.some((call) => call.filePath.includes('edit.txt')));
  for (const row of [treeItem('src'), inside]) {
    const chevron = q('.file-browser-chevron', row)?.getBoundingClientRect();
    const icon = q('.files-node-icon', row)?.getBoundingClientRect();
    const delta = chevron && icon ? Math.abs((chevron.top + chevron.height / 2) - (icon.top + icon.height / 2)) : Infinity;
    check('Tree row icon is vertically aligned for ' + row.title, delta <= 1.5, 'center difference: ' + delta);
  }
  const gitRoot = await wait(() => q('.git-review-tree-row[data-git-path="."]'), 'Git root row');
  const gitFile = await wait(() => q('.git-review-tree-row[data-git-path="preview.txt"]'), 'Git file row');
  for (const row of [gitRoot, gitFile]) {
    const chevron = q('.file-browser-chevron', row)?.getBoundingClientRect();
    const icon = q(':scope > svg', row)?.getBoundingClientRect();
    const delta = chevron && icon ? Math.abs((chevron.top + chevron.height / 2) - (icon.top + icon.height / 2)) : Infinity;
    check('Git row icon is vertically aligned for ' + row.dataset.gitPath, delta <= 1.5, 'center difference: ' + delta);
  }
  const filesIconOffset = q('.files-node-icon', treeItem('src')).getBoundingClientRect().left - treeItem('src').getBoundingClientRect().left;
  const gitIconOffset = q(':scope > svg', gitRoot).getBoundingClientRect().left - gitRoot.getBoundingClientRect().left;
  check('Files and Git align icons at the same tree depth', Math.abs(filesIconOffset - gitIconOffset) <= 1.5, filesIconOffset + ' vs ' + gitIconOffset);
  await annotate(q('.files-diff code'), 'new', '/workspace/project/src/nested/edit.txt');

  for (const [id, path] of [['outside', '/elsewhere/external.txt'], ['missing', '/workspace/project/src/nested/missing.txt']]) {
    await navigate(id, path);
    const selected = await wait(() => qa('.files-panel [aria-selected="true"]').find((item) => item.textContent.includes(path.split('/').at(-1))), id + ' selected item');
    check('Unlisted ' + id + ' edit appears selected in a separate section',
      Boolean(selected.closest('.files-current-diff'))
      && selected.closest('.files-current-diff').textContent.includes('Current diff')
      && !selected.closest('.files-root') && Boolean(q('.files-diff')),
      selected.outerHTML);
  }

  await navigate('preview', '/workspace/project/preview.txt', 'file');
  const preview = await wait(() => q('.files-code:not(.files-diff) code'), 'text preview');
  await annotate(preview, 'alpha <tag> & beta', '/workspace/project/preview.txt');

  for (const selector of ['.files-panel', '.git-review-panel']) {
    const panel = q(selector);
    const separator = q('[role="separator"][aria-label="Resize file list"]', panel);
    check(selector + ' has accessible keyboard-focusable separator', separator && separator.tabIndex === 0);
    if (!separator) continue;
    const before = Number(separator.getAttribute('aria-valuenow'));
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await wait(() => Number(separator.getAttribute('aria-valuenow')) !== before, selector + ' separator resize');
    const after = Number(separator.getAttribute('aria-valuenow'));
    check(selector + ' ArrowRight increases list width', Number.isFinite(before) && after > before, before + ' -> ' + after);
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await wait(() => Number(separator.getAttribute('aria-valuenow')) < after, selector + ' separator reverse resize');
    check(selector + ' ArrowLeft reduces list width', Number(separator.getAttribute('aria-valuenow')) < after);
  }
  return results;
})()
`;

let failures = 0;
const timeout = setTimeout(() => {
  console.error('Files panel UI test timed out');
  app.exit(1);
}, 90_000);

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1600, height: 900, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  try {
    await win.loadFile(join(buildDir, 'index.html'));
    const results = await win.webContents.executeJavaScript(driver, true);
    for (const { name, pass, details } of results) {
      console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${!pass && details ? ` (${details})` : ''}`);
      if (!pass) failures += 1;
    }
    assert.ok(results.length > 0, 'No UI checks executed');

    for (const selector of ['.files-panel', '.git-review-panel']) {
      const target = await win.webContents.executeJavaScript(`(() => {
        const separator = document.querySelector(${JSON.stringify(selector)} + ' [role="separator"][aria-label="Resize file list"]');
        const rect = separator.getBoundingClientRect();
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round(rect.top + rect.height / 2);
        return { x, y, width: rect.width, height: rect.height, value: Number(separator.getAttribute('aria-valuenow')) };
      })()`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: target.x, y: target.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: target.x, y: target.y, button: 'left', clickCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 30));
      win.webContents.sendInputEvent({ type: 'mouseMove', x: target.x + 30, y: target.y, button: 'left', modifiers: ['leftButtonDown'] });
      await new Promise((resolve) => setTimeout(resolve, 30));
      win.webContents.sendInputEvent({ type: 'mouseUp', x: target.x + 30, y: target.y, button: 'left', clickCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const after = await win.webContents.executeJavaScript(`Number(document.querySelector(${JSON.stringify(selector)} + ' [role="separator"][aria-label="Resize file list"]').getAttribute('aria-valuenow'))`);
      const passed = after > target.value;
      console.log(`${passed ? 'PASS' : 'FAIL'}  ${selector} mouse drag increases list width (${target.value} -> ${after}; bounds ${target.width}x${target.height})`);
      if (!passed) failures += 1;
    }
  } catch (error) {
    failures += 1;
    console.error('FAIL  UI driver:', error);
  } finally {
    clearTimeout(timeout);
    win.destroy();
    console.log(failures ? `Files panel UI: ${failures} failure(s)` : 'Files panel UI: all checks passed');
    app.exit(failures ? 1 : 0);
  }
});
