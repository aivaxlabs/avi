import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const here = fileURLToPath(new URL('.', import.meta.url));
const harnessDir = join(here, '.tmp-sidebar-bot-menu-harness');
const buildDir = join(tmpdir(), 'avi-sidebar-bot-menu-ui-build');

rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });

const bundle = spawnSync('bun', [
  'build',
  join(harnessDir, 'test-entry.jsx'),
  '--target=browser',
  '--outdir', buildDir,
], { encoding: 'utf8', shell: true, cwd: here });

if (bundle.status !== 0) {
  console.error(`Bundle failed:\n${bundle.stdout}${bundle.stderr}`);
  process.exit(1);
}

writeFileSync(join(buildDir, 'index.html'), [
  '<!doctype html>',
  '<html><head><meta charset="utf-8"></head>',
  '<body><div id="root"></div>',
  '<script src="./test-entry.js"></script>',
  '</body></html>',
].join('\n'));

const driver = `
const results = [];
function check(name, pass, info) { results.push({ name, pass, info: info ?? '' }); }
function q(selector, root) { return (root || document).querySelector(selector); }
function qa(selector, root) { return [...(root || document).querySelectorAll(selector)]; }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function waitFor(fn, label) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 2000) {
    const value = fn();
    if (value) return value;
    await sleep(25);
  }
  throw new Error('Timed out waiting for ' + label);
}
function click(element) { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
function menuItem(text, root) {
  return qa('.dropdown-menu-item', root).find((item) => item.textContent.trim() === text);
}
(async () => {
  const actionsButton = await waitFor(() => q('.bot-item .icon-button'), 'bot actions button');
  click(actionsButton);
  const parentMenu = await waitFor(() => q('.dropdown-menu.fixed'), 'bot menu');
  const activateItem = menuItem('Activate now', parentMenu);
  check('Activate now is a direct action', Boolean(activateItem) && activateItem.getAttribute('aria-haspopup') !== 'menu');
  click(activateItem);
  await sleep(50);
  check('Activate now triggers a plain activation', JSON.stringify(window.__harness.activationCalls[0]) === JSON.stringify({ botId: 'bot-1' }));

  click(actionsButton);
  const reopenedMenu = await waitFor(() => q('.dropdown-menu.fixed'), 'reopened bot menu');
  const labels = qa('.dropdown-menu-item', reopenedMenu).map((item) => item.textContent.trim());
  check('bot menu lists settings, activation and Snooze', ['Bot settings', 'Activate now', 'Snooze'].every((label) => labels.includes(label)), JSON.stringify(labels));
  check('retired work queue submenu is gone', !q('.bot-work-queue-menu'));

  const botsMenuButton = await waitFor(() => q('.bots-label-actions .recent-filter-button'), 'bots section menu button');
  check('inactive bots are hidden by default', qa('.bot-item').length === 1, qa('.bot-item').length + ' row(s)');

  click(botsMenuButton);
  const botsMenu = await waitFor(() => q('.bots-menu'), 'bots section menu');
  const botsMenuLabels = qa(':scope > .dropdown-menu-item, :scope > .bot-submenu-holder > .dropdown-menu-item', botsMenu)
    .map((item) => item.textContent.trim());
  check(
    'bots menu lists New bot, Snooze and Show inactive bots',
    ['New bot', 'Snooze', 'Show inactive bots'].every((label) => botsMenuLabels.includes(label)),
    JSON.stringify(botsMenuLabels),
  );
  check('bots menu replaced the standalone action buttons', !q('.bots-label-actions button[aria-label="New bot"]') && !q('.bots-label-actions button[aria-label="Snooze bots"]'));

  const snoozeTrigger = qa(':scope > .bot-submenu-holder > .dropdown-menu-item', botsMenu)[0];
  click(snoozeTrigger);
  const snoozeSubmenu = await waitFor(() => q('.bots-menu .bot-submenu'), 'bots Snooze submenu');
  const snoozeLabels = qa('.dropdown-menu-item', snoozeSubmenu).map((item) => item.textContent.trim());
  check(
    'Snooze submenu keeps the duration options',
    ['Snooze for 1h', 'Snooze for 6h', 'Snooze for 24h', 'Snooze until restart'].every((label) => snoozeLabels.includes(label)),
    JSON.stringify(snoozeLabels),
  );

  const inactiveToggle = qa(':scope > .dropdown-menu-item', botsMenu)
    .find((item) => item.textContent.trim() === 'Show inactive bots');
  click(inactiveToggle);
  await sleep(50);
  check('Show inactive bots reveals the inactive bot', qa('.bot-item').length === 2 && Boolean(q('.bot-item.disabled')), qa('.bot-item').length + ' row(s)');
  check(
    'Show inactive bots is announced as a checkbox',
    inactiveToggle.getAttribute('role') === 'menuitemcheckbox' && inactiveToggle.getAttribute('aria-checked') === 'true',
  );

  click(inactiveToggle);
  await sleep(50);
  check('Show inactive bots hides the inactive bot again', qa('.bot-item').length === 1, qa('.bot-item').length + ' row(s)');

  return results;
})()
`;

if (process.env.CHAT_APP_SIDEBAR_BOT_MENU_TEST !== '1') {
  console.error('Run via: bun x electron --no-sandbox scripts/test-sidebar-bot-menu-ui.mjs');
  process.exit(1);
}

const botStyles = readFileSync(new URL('../src/styles/components/bots.xcss', import.meta.url), 'utf8');
const dropdownStyles = readFileSync(new URL('../src/styles/components/dropdown-menu.xcss', import.meta.url), 'utf8');
if (/bot-work-queue-menu/.test(botStyles)) {
  throw new Error('The retired work queue submenu style must be removed.');
}
if (!/text-overflow:\s*ellipsis;/.test(dropdownStyles)) {
  throw new Error('Dropdown menu items must truncate long work items with ellipsis.');
}

setTimeout(() => app.exit(3), 60_000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  let failures = 0;
  try {
    await win.loadFile(join(buildDir, 'index.html'));
    const results = await win.webContents.executeJavaScript(driver, true);
    for (const { name, pass, info } of results) {
      console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? ` (${info})` : ''}`);
      if (!pass) failures += 1;
    }
  } catch (error) {
    failures += 1;
    console.error(error);
  }

  win.destroy();
  console.log(failures === 0
    ? 'Sidebar bot menu UI: all checks passed'
    : `Sidebar bot menu UI: ${failures} check(s) failed`);
  app.exit(failures === 0 ? 0 : 1);
});
