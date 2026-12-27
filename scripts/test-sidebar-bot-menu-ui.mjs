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
  while (Date.now() - startedAt < 3000) {
    const value = fn();
    if (value) return value;
    await sleep(25);
  }
  throw new Error('Timed out waiting for ' + label);
}
function click(element) { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
function press(element, key) {
  element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}
function menuItem(text, root) {
  return qa('.dropdown-menu-item', root).find((item) => item.textContent.trim() === text);
}
function buttonByText(text, root) {
  return qa('button', root).find((item) => item.textContent.trim() === text);
}
function setTextarea(element, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}
const expectedPrompt = 'Copy yourself into a portable prompt for a new bot to take over your functions. Include in your prompt a summary of your capabilities, routines, instructions, memories, and duties. Start the prompt by indicating who you are, what your role is, what you represent to the user, and configuration instructions.';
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
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await waitFor(() => !q('.dropdown-menu.fixed'), 'bot item menu closes');

  const botsMenuButton = await waitFor(() => q('.bots-label-actions .recent-filter-button'), 'bots section menu button');
  check('inactive bots are hidden by default', qa('.bot-item').length === 1, qa('.bot-item').length + ' row(s)');

  click(botsMenuButton);
  const botsMenu = await waitFor(() => q('.bots-menu'), 'bots section menu');
  await waitFor(() => document.activeElement?.textContent?.trim() === 'New bot', 'bots menu initial focus');
  check('bots menu is portaled to the document body', botsMenu.parentElement === document.body);
  check('opening the bots menu does not create or import a bot', window.__harness.newBotCalls.length === 0 && window.__harness.importBotCalls.length === 0, JSON.stringify({ newBot: window.__harness.newBotCalls.length, importBot: window.__harness.importBotCalls.length }));
  const botsMenuLabels = qa(':scope > .dropdown-menu-item, :scope > .bot-submenu-holder > .dropdown-menu-item', botsMenu)
    .map((item) => item.textContent.trim());
  check(
    'bots menu lists New bot, Import bot, Snooze and Show inactive bots',
    ['New bot', 'Import bot', 'Snooze', 'Show inactive bots'].every((label) => botsMenuLabels.includes(label)),
    JSON.stringify(botsMenuLabels),
  );
  check(
    'Import bot is immediately below New bot',
    botsMenuLabels.indexOf('Import bot') === botsMenuLabels.indexOf('New bot') + 1,
    JSON.stringify(botsMenuLabels),
  );
  check('bots menu replaced the standalone action buttons', !q('.bots-label-actions button[aria-label="New bot"]') && !q('.bots-label-actions button[aria-label="Snooze bots"]'));

  press(document.activeElement, 'ArrowDown');
  check('ArrowDown moves focus to the next menu item', document.activeElement?.textContent?.trim() === 'Import bot', document.activeElement?.textContent?.trim());
  press(document.activeElement, 'End');
  check('End moves focus to the last menu item', document.activeElement?.textContent?.trim() === 'Show inactive bots', document.activeElement?.textContent?.trim());
  press(document.activeElement, 'Home');
  check('Home moves focus to the first menu item', document.activeElement?.textContent?.trim() === 'New bot', document.activeElement?.textContent?.trim());

  const snoozeTrigger = qa(':scope > .bot-submenu-holder > .dropdown-menu-item', botsMenu)[0];
  click(snoozeTrigger);
  const snoozeSubmenu = await waitFor(() => q('.bots-menu .bot-submenu'), 'bots Snooze submenu');
  const snoozeLabels = qa('.dropdown-menu-item', snoozeSubmenu).map((item) => item.textContent.trim());
  check(
    'Snooze submenu keeps the duration options',
    ['Snooze for 1h', 'Snooze for 6h', 'Snooze for 24h', 'Snooze until restart'].every((label) => snoozeLabels.includes(label)),
    JSON.stringify(snoozeLabels),
  );
  await waitFor(() => document.activeElement?.textContent?.trim() === 'Snooze for 1h', 'snooze submenu focus');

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

  press(document.activeElement, 'Escape');
  await waitFor(() => !q('.bots-menu .bot-submenu'), 'snooze submenu closes on Escape');
  check('Escape closes the submenu first and returns focus to its trigger', document.activeElement?.classList.contains('bot-submenu-trigger') === true, document.activeElement?.className);
  press(document.activeElement, 'Escape');
  await waitFor(() => !q('.bots-menu'), 'bots menu closes on Escape');
  check('Escape closes the bots menu and returns focus to the trigger', document.activeElement === botsMenuButton);

  click(botsMenuButton);
  const menuAgain = await waitFor(() => q('.bots-menu'), 'bots menu reopened');
  click(menuItem('New bot', menuAgain));
  await waitFor(() => !q('.bots-menu'), 'bots menu closes after New bot');
  check(
    'New bot closes the menu and returns focus before opening the bot flow',
    window.__harness.newBotCalls.length === 1 && window.__harness.newBotCalls[0].activeElement === 'Bot actions',
    JSON.stringify(window.__harness.newBotCalls),
  );
  check('New bot does not open the import dialog', !q('dialog.import-bot-dialog'));

  click(botsMenuButton);
  const menuForImport = await waitFor(() => q('.bots-menu'), 'bots menu reopened for import');
  click(menuItem('Import bot', menuForImport));
  const dialog = await waitFor(() => q('dialog.import-bot-dialog'), 'import bot dialog');
  check(
    'Import bot closes the menu and returns focus before opening the dialog',
    window.__harness.importBotCalls.length === 1 && window.__harness.importBotCalls[0].activeElement === 'Bot actions',
    JSON.stringify(window.__harness.importBotCalls),
  );
  check('Import bot opens a native modal dialog', dialog.open === true && dialog.tagName === 'DIALOG');
  await waitFor(() => !q('.bots-menu'), 'bots menu closes before dialog interaction');

  const dialogTitle = q('.import-bot-dialog .dialog-header h2');
  check('dialog header is Import bot', dialogTitle?.textContent.trim() === 'Import bot', dialogTitle?.textContent);
  check('step indicator shows step 1', q('.import-bot-dialog .import-bot-step')?.textContent.trim() === 'Step 1 of 2', q('.import-bot-dialog .import-bot-step')?.textContent);
  const step1Text = dialog.textContent;
  check(
    'step 1 names example bots and asks for the response',
    ['ChatGPT Dot', 'Grokbot', 'Muse'].every((name) => step1Text.includes(name)) && /response/i.test(step1Text),
  );
  const promptElement = q('.import-bot-prompt', dialog);
  check('step 1 shows the literal portable prompt', promptElement?.textContent.trim() === expectedPrompt, promptElement?.textContent);
  check('step 1 offers Copy prompt and Next', Boolean(buttonByText('Copy prompt', dialog)) && Boolean(buttonByText('Next', dialog)));

  const clipboardWrites = [];
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => { clipboardWrites.push(text); } },
  });
  click(buttonByText('Copy prompt', dialog));
  await waitFor(() => q('.import-bot-dialog [role="status"]')?.textContent.trim() === 'Copied', 'copy prompt feedback');
  check('Copy prompt writes the exact prompt to the clipboard mock', clipboardWrites.length === 1 && clipboardWrites[0] === expectedPrompt, JSON.stringify(clipboardWrites));
  navigator.clipboard.writeText = async () => { throw new Error('Clipboard denied'); };
  click(buttonByText('Copy prompt', dialog));
  await waitFor(() => q('.import-bot-dialog [role="alert"]')?.textContent.includes('Clipboard denied'), 'copy prompt error');
  check('Copy prompt shows clipboard failures inline', q('.import-bot-dialog [role="alert"]')?.textContent.includes('Clipboard denied'));
  navigator.clipboard.writeText = async (text) => { clipboardWrites.push(text); };

  click(buttonByText('Next', dialog));
  await waitFor(() => q('.import-bot-dialog .import-bot-response'), 'step 2 textarea');
  const step2 = q('.import-bot-dialog');
  check('step indicator shows step 2', q('.import-bot-step', step2)?.textContent.trim() === 'Step 2 of 2', q('.import-bot-step', step2)?.textContent);
  const responseLabel = q('.import-bot-dialog label', step2);
  check('step 2 asks for the bot response', responseLabel?.textContent.includes('Paste your bot’s response here'), responseLabel?.textContent);
  const textarea = q('.import-bot-dialog textarea.input', step2);
  check('step 2 uses an inline compose textarea', Boolean(textarea) && textarea.tagName === 'TEXTAREA' && textarea.classList.contains('input'));
  check('step 2 warns about secrets and the new chat in ~/', step2.textContent.includes('Remove secrets') && step2.textContent.includes('~/') && /new chat/i.test(step2.textContent));
  await waitFor(() => document.activeElement === textarea, 'textarea focus');
  check('step 2 focuses the response field', document.activeElement === textarea);
  const importButton = () => buttonByText('Import bot', q('.import-bot-dialog'));
  check('Import bot is disabled for an empty response', importButton()?.disabled === true);
  setTextarea(textarea, '   ');
  await sleep(30);
  check('Import bot is disabled for whitespace-only text', importButton()?.disabled === true);
  setTextarea(textarea, '  Portable response  ');
  await sleep(30);
  check('Import bot enables when the response has content', importButton()?.disabled === false);

  click(buttonByText('Back', q('.import-bot-dialog')));
  await waitFor(() => q('.import-bot-prompt'), 'step 1 after Back');
  check('Back returns to step 1', Boolean(q('.import-bot-prompt')) && q('.import-bot-step')?.textContent.trim() === 'Step 1 of 2');
  click(buttonByText('Next', q('.import-bot-dialog')));
  await waitFor(() => q('.import-bot-dialog .import-bot-response'), 'step 2 again');
  const restoredTextarea = q('.import-bot-dialog .import-bot-response');
  check('Back preserves the response', restoredTextarea.value === '  Portable response  ', JSON.stringify(restoredTextarea.value));
  await waitFor(() => document.activeElement === restoredTextarea, 'textarea refocused after Next');
  check('Next focuses the response field again', document.activeElement === restoredTextarea);

  window.__harness.importBehavior = 'reject';
  click(buttonByText('Import bot', q('.import-bot-dialog')));
  await waitFor(() => q('.import-bot-dialog .import-bot-error'), 'import error');
  check('rejected import shows Error.message inline', q('.import-bot-dialog .import-bot-error')?.textContent.trim() === 'Import failed', q('.import-bot-dialog .import-bot-error')?.textContent);
  check('failed import keeps the response for retry', q('.import-bot-dialog .import-bot-response')?.value === '  Portable response  ', JSON.stringify(q('.import-bot-dialog .import-bot-response')?.value));
  check('failed import calls onImport with trimmed text', window.__harness.importCalls.length === 1 && window.__harness.importCalls[0] === 'Portable response', JSON.stringify(window.__harness.importCalls));
  check('failed import keeps the dialog open and Import bot enabled', Boolean(q('dialog.import-bot-dialog')) && buttonByText('Import bot', q('.import-bot-dialog'))?.disabled === false);
  window.__harness.importBehavior = 'resolve';
  click(buttonByText('Import bot', q('.import-bot-dialog')));
  await waitFor(() => !q('dialog.import-bot-dialog'), 'dialog closes after successful import');
  check('successful import calls onImport again and closes the dialog', window.__harness.importCalls.length === 2 && window.__harness.importCalls[1] === 'Portable response', JSON.stringify(window.__harness.importCalls));
  await waitFor(() => document.activeElement === botsMenuButton, 'focus restored to bot menu trigger');
  check('closing the import dialog restores focus to the menu trigger', document.activeElement === botsMenuButton);

  click(botsMenuButton);
  const menuForDouble = await waitFor(() => q('.bots-menu'), 'bots menu for double submit');
  click(menuItem('Import bot', menuForDouble));
  const doubleDialog = await waitFor(() => q('dialog.import-bot-dialog'), 'import dialog for double submit');
  click(buttonByText('Next', doubleDialog));
  await waitFor(() => q('.import-bot-dialog .import-bot-response'), 'step 2 for double submit');
  const doubleTextarea = q('.import-bot-dialog .import-bot-response');
  setTextarea(doubleTextarea, 'Double submit response');
  await sleep(30);
  window.__harness.importBehavior = 'pending';
  const beforeDouble = window.__harness.importCalls.length;
  const doubleButton = buttonByText('Import bot', q('.import-bot-dialog'));
  click(doubleButton);
  click(doubleButton);
  await waitFor(() => window.__harness.importCalls.length === beforeDouble + 1, 'single import call');
  await waitFor(() => window.__harness.pendingImport, 'pending import handle');
  await sleep(30);
  check('double submit only calls onImport once', window.__harness.importCalls.length === beforeDouble + 1, String(window.__harness.importCalls.length - beforeDouble));
  const busyAction = qa('.import-bot-dialog .workspace-dialog-footer button').find((item) => item.type === 'submit');
  check('import button is disabled and announces busy while busy', busyAction?.disabled === true && busyAction?.textContent.trim() === 'Starting chat…', JSON.stringify({ disabled: busyAction?.disabled, text: busyAction?.textContent, footer: q('.import-bot-dialog .dialog-footer')?.textContent }));
  check('busy import disables Back and Cancel', buttonByText('Back', q('.import-bot-dialog'))?.disabled === true && buttonByText('Cancel', q('.import-bot-dialog'))?.disabled === true);
  window.__harness.pendingImport.resolve();
  await waitFor(() => !q('dialog.import-bot-dialog'), 'dialog closes after pending import resolves');
  check('pending import resolves and closes once', window.__harness.importCalls.length === beforeDouble + 1, String(window.__harness.importCalls.length));
  window.__harness.importBehavior = 'resolve';

  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else delete navigator.clipboard;

  window.__harness.setBots([]);
  await waitFor(() => qa('.bot-item').length === 0 && q('.nav-actions button[aria-label="New bot"]'), 'empty bots sidebar');
  const emptyNewBotButton = q('.nav-actions button[aria-label="New bot"]');
  check('empty bots sidebar keeps the New bot trigger under search', Boolean(emptyNewBotButton) && emptyNewBotButton.getAttribute('aria-haspopup') === 'menu');
  const newBotCountBefore = window.__harness.newBotCalls.length;
  const importBotCountBefore = window.__harness.importBotCalls.length;
  emptyNewBotButton.click();
  const emptyMenu = await waitFor(() => q('.bots-menu'), 'empty bots menu');
  await waitFor(() => document.activeElement?.textContent?.trim() === 'From scratch', 'empty menu initial focus');
  check('empty bots menu is portaled to the document body', emptyMenu.parentElement === document.body);
  const emptyLabels = qa(':scope > .dropdown-menu-item', emptyMenu).map((item) => item.textContent.trim());
  check('empty bots menu only lists From scratch and Import bot', JSON.stringify(emptyLabels) === JSON.stringify(['From scratch', 'Import bot']), JSON.stringify(emptyLabels));
  check('opening the empty bots menu does not create or import a bot', window.__harness.newBotCalls.length === newBotCountBefore && window.__harness.importBotCalls.length === importBotCountBefore);
  check('empty bots menu does not include Snooze or Show inactive bots', !menuItem('Snooze', emptyMenu) && !menuItem('Show inactive bots', emptyMenu));

  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await waitFor(() => !q('.bots-menu'), 'empty bots menu closes on outside pointerdown');
  check('outside pointerdown closes the empty bots menu', !q('.bots-menu'));

  press(emptyNewBotButton, 'ArrowDown');
  await waitFor(() => q('.bots-menu'), 'empty bots menu opens from keyboard');
  await waitFor(() => document.activeElement?.textContent?.trim() === 'From scratch', 'empty menu keyboard focus');
  check('ArrowDown on the trigger opens the menu and focuses the first item', document.activeElement?.textContent?.trim() === 'From scratch');
  press(document.activeElement, 'Escape');
  await waitFor(() => !q('.bots-menu'), 'empty bots menu closes on Escape');
  check('Escape closes the empty bots menu and returns focus to the trigger', document.activeElement === emptyNewBotButton);

  click(emptyNewBotButton);
  const emptyMenuAgain = await waitFor(() => q('.bots-menu'), 'empty bots menu for From scratch');
  click(menuItem('From scratch', emptyMenuAgain));
  await waitFor(() => !q('.bots-menu'), 'empty bots menu closes after From scratch');
  check(
    'From scratch closes the menu and returns focus before manual creation',
    window.__harness.newBotCalls.length === newBotCountBefore + 1
      && window.__harness.newBotCalls[window.__harness.newBotCalls.length - 1].activeElement === 'New bot',
    JSON.stringify(window.__harness.newBotCalls),
  );
  check('From scratch does not open the import dialog', !q('dialog.import-bot-dialog'));

  click(emptyNewBotButton);
  const emptyMenuForImport = await waitFor(() => q('.bots-menu'), 'empty bots menu for Import bot');
  click(menuItem('Import bot', emptyMenuForImport));
  const emptyDialog = await waitFor(() => q('dialog.import-bot-dialog'), 'import bot dialog from empty menu');
  check(
    'empty menu Import bot closes the menu and returns focus before opening the dialog',
    window.__harness.importBotCalls.length === importBotCountBefore + 1
      && window.__harness.importBotCalls[importBotCountBefore].activeElement === 'New bot',
    JSON.stringify(window.__harness.importBotCalls),
  );
  check('empty menu Import bot opens the wizard', emptyDialog.open === true && q('.import-bot-dialog .dialog-header h2')?.textContent.trim() === 'Import bot');
  click(buttonByText('Cancel', emptyDialog));
  await waitFor(() => !q('dialog.import-bot-dialog'), 'import dialog closes from Cancel');
  await waitFor(() => document.activeElement === emptyNewBotButton, 'focus restored to empty New bot trigger');
  check('Cancel closes the wizard and restores focus to the empty menu trigger', document.activeElement === emptyNewBotButton);

  return results;
})()
`;

if (!process.versions.electron && process.env.CHAT_APP_SIDEBAR_BOT_MENU_TEST !== '1') {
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
if (!/\.workspace-dialog\.import-bot-dialog/.test(botStyles)) {
  throw new Error('Import bot dialog styles must live in bots.xcss.');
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
