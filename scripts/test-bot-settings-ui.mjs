import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { createServer, transformWithEsbuild } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const timestamp = `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`;
const artifacts = join(tmpdir(), '.avi', 'visualizations', timestamp, 'bot-settings-ui');
await mkdir(artifacts, { recursive: true });
app.setPath('userData', join(artifacts, 'profile'));

const moduleId = '\0bot-settings-ui-test';
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsPage } from '/src/renderer/components/SettingsPage.jsx';
import { BotSettingsDialog } from '/src/renderer/components/BotSettingsDialog.jsx';
import '/src/renderer/styles.css';

const clone = (value) => JSON.parse(JSON.stringify(value));
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const seedSettings = { maxConcurrentBots: 3, executionMode: 'orchestrator', activationWindow: null, crossBotInbox: false, chatMode: 'complete' };
const statsFor = (days) => ({
  totals: {
    tokens: days * 1000,
    inputTokens: days * 300,
    cachedInputTokens: days * 100,
    outputTokens: days * 500,
    reasoningTokens: days * 100,
    responses: days,
    createdThreads: Math.max(1, Math.floor(days / 2)),
    cost: days * 0.0123,
    unpricedResponses: 0,
  },
  bots: [{
    id: 'bot-builder',
    name: 'Builder ' + days + 'd',
    scheduleState: 'active',
    totals: {
      tokens: days * 1000,
      responses: days,
      createdThreads: Math.max(1, Math.floor(days / 2)),
      cost: days * 0.0123,
    },
  }],
  timeline: [{
    date: '2026-09-19',
    usageMessages: days,
    tokens: days * 1000,
    bots: [{ id: 'bot-builder', name: 'Builder', tokens: days * 1000, cost: days * 0.0123 }],
  }],
});

window.__test = {
  mode: 'success',
  settingsDelay: 150,
  settingsCalls: 0,
  statisticsCalls: [],
  saves: [],
  renderKey: 0,
};
window.chatApp = {
  mcp: {
    folders: async () => [],
    bot: async () => ({ servers: [], configPath: '/fixture/mcpconfig.json' }),
    workspace: async () => [],
  },
  onMcpEvent: () => () => {},
  bots: {
    settings: async () => {
      window.__test.settingsCalls += 1;
      await delay(window.__test.settingsDelay);
      if (window.__test.mode === 'settings-error') throw new Error('Settings data unavailable');
      return clone(seedSettings);
    },
    statistics: async (days) => {
      window.__test.statisticsCalls.push(days);
      await delay(25);
      if (window.__test.mode === 'statistics-error') throw new Error('Statistics data unavailable');
      return statsFor(days);
    },
    saveSettings: async (settings) => {
      window.__test.saves.push(clone(settings));
      await delay(25);
      if (window.__test.mode === 'save-error') throw new Error('Save activation settings failed');
      return clone(settings);
    },
  },
  app: { openExternal: () => {} },
};

const settingsProps = {
  providers: [], providerTypes: [], tuning: {}, models: [], defaultModels: {}, initialView: 'bots',
  appearance: { scheme: 'dark' }, backgroundUrl: null, pluginCatalog: {}, desktop: {}, updateState: null,
  onAppearanceChange: () => {}, onBackgroundSelect: async () => {}, onBackgroundRemove: async () => {},
  onDesktopChange: async () => {}, onClose: () => {}, onSave: async () => [], onRemove: async () => [],
  onModelsChange: async () => {}, onRoutersChange: async () => {}, onSaveDefaultModels: async () => {},
  onSaveTuning: async () => {},
};
const rootNode = createRoot(document.getElementById('root'));
window.__test.remount = () => {
  window.__test.renderKey += 1;
  rootNode.render(<SettingsPage key={window.__test.renderKey} {...settingsProps} />);
};
window.__test.botSaves = [];
window.__test.work = { instructions: 'Keep this line.\\nDelete this rule.', routines: [] };
window.__test.fileWrites = [];
window.__test.loadMonaco = () => import('/src/renderer/lib/monaco.js');
window.__test.mountBot = (permissionMode) => {
  window.__test.renderKey += 1;
  rootNode.render(<BotSettingsDialog
    key={window.__test.renderKey}
    bot={{ id: 'permission-test', name: 'Permission test', model: 'test:model', permissionMode,
      resolvedWorkingFolder: '/fixture', resolvedDataFolder: '/fixture/.avi-bots/permission-test', ...window.__test.work }}
    onOpenDirectory={async (path) => { window.__test.opened = path; }}
    onSaveInstructions={async (_, instructions) => {
      window.__test.fileWrites.push('instructions');
      window.__test.work.instructions = instructions;
    }}
    onSaveRoutines={async (_, routines) => {
      window.__test.fileWrites.push('routines');
      window.__test.work.routines = routines;
    }}
    models={[{ id: 'test:model', name: 'Test model', reasoning: ['high'] }, { id: 'fusion', name: 'Fusion', routerMode: 'fusion' }]}
    onClose={() => {}}
    onSave={async (config) => { window.__test.botSaves.push(config); }}
  />);
};
window.__test.remount();
`;

const helpers = `
  const results = [];
  const wait = async (predicate, label) => {
    for (let index = 0; index < 200; index += 1) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('UI timeout: ' + label);
  };
  const check = (name, value) => results.push({ name, pass: Boolean(value) });
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find((item) => item.textContent.trim() === text);
  const setValue = (element, value) => {
    const setter = Object.getOwnPropertyDescriptor(element.constructor.prototype, 'value')?.set
      || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };
`;

const checks = `(async () => {
  ${helpers}
  const findPeriod = (period) => [...document.querySelectorAll('[aria-label="Statistics period"] button')]
    .find((item) => item.textContent.trim() === period + 'd');

  await wait(() => document.querySelector('#bots-tab-activation'), 'activation tab');
  check('SettingsPage wrapper renders the bots view', Boolean(document.querySelector('.settings-page .settings-sidebar')));
  check('Activation loading state is visible', document.querySelector('#bots-panel-activation .settings-empty')?.textContent.includes('Loading activation settings'));
  await wait(() => document.querySelector('#bots-panel-activation input[type="number"]'), 'activation settings');
  check('Settings data loaded through the mocked bridge', window.__test.settingsCalls === 1);
  check('Footer portal is mounted by SettingsPage', Boolean(document.querySelector('footer.settings-actions .button.primary')));
  check('Statistics is not rendered while Activation settings is selected',
    getComputedStyle(document.getElementById('bots-panel-statistics')).display === 'none'
    && document.getElementById('bots-panel-statistics').getClientRects().length === 0);
  check('Save starts disabled for a clean draft', document.querySelector('footer.settings-actions .button.primary').disabled);

  const concurrent = document.querySelector('#bots-panel-activation input[type="number"]');
  setValue(concurrent, '8');
  setValue(document.querySelector('#bots-panel-activation select'), 'direct');
  document.querySelector('#bots-panel-activation input[type="checkbox"]').click();
  await wait(() => document.querySelector('#bots-panel-activation [role="group"]'));
  button('Mon', document.querySelector('#bots-panel-activation [role="group"]')).click();
  await wait(() => [...document.querySelectorAll('#bots-panel-activation [role="group"] button')]
    .find((item) => item.textContent.trim() === 'Mon').getAttribute('aria-pressed') === 'true', 'active Monday');
  setValue([...document.querySelectorAll('#bots-panel-activation input[type="time"]')][0], '09:00');
  setValue([...document.querySelectorAll('#bots-panel-activation input[type="time"]')][1], '17:00');
  await wait(() => !document.querySelector('footer.settings-actions .button.primary').disabled, 'dirty activation draft');
  check('Activation draft editing enables save', document.querySelector('footer.settings-actions .button.primary').disabled === false);
  check('Edited activation values are rendered', concurrent.value === '8' && document.querySelector('#bots-panel-activation select').value === 'direct');
  check('Edited activation window is rendered', document.querySelector('#bots-panel-activation input[type="checkbox"]').checked
    && [...document.querySelectorAll('#bots-panel-activation [role="group"] button')].find((item) => item.textContent.trim() === 'Mon').getAttribute('aria-pressed') === 'true'
    && [...document.querySelectorAll('#bots-panel-activation input[type="time"]')][0].value === '09:00');
  const dayGroup = document.querySelector('#bots-panel-activation [role="group"]');
  const dayStyle = getComputedStyle(dayGroup);
  check('Active days uses the settings row without a native fieldset frame',
    dayStyle.borderLeftWidth === '0px' && dayStyle.borderRightWidth === '0px'
    && dayStyle.borderBottomWidth === '0px' && dayStyle.display === 'grid');
  const daysSelector = dayGroup.querySelector('.bot-settings-days');
  const dayButtons = [...daysSelector.querySelectorAll('button')];
  check('All seven days fit without horizontal scrolling on desktop',
    daysSelector.scrollWidth <= daysSelector.clientWidth + 1 && dayButtons.length === 7
    && dayButtons.every((button) => button.getBoundingClientRect().top === dayButtons[0].getBoundingClientRect().top));
  check('Day choices sit below their label and hint',
    daysSelector.getBoundingClientRect().top >= document.getElementById('bots-active-days-hint').getBoundingClientRect().bottom);
  check('Activation window uses the shared styled switch',
    getComputedStyle(document.querySelector('#bots-panel-activation input[type="checkbox"]')).appearance === 'none');
  check('Unsaved status is rendered in the footer portal', document.querySelector('footer.settings-actions').textContent.includes('Unsaved activation settings'));

  const activationTab = document.getElementById('bots-tab-activation');
  const chatTab = document.getElementById('bots-tab-chat');
  const statisticsTab = document.getElementById('bots-tab-statistics');
  activationTab.focus();
  activationTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await wait(() => chatTab.getAttribute('aria-selected') === 'true', 'keyboard tab navigation');
  check('ArrowRight moves to Chat Mode and focuses its tab', document.activeElement === chatTab && chatTab.tabIndex === 0);
  const chatModeChoices = [...document.querySelectorAll('#bots-panel-chat input[name="bot-chat-mode"]')];
  check('Chat Mode lists Complete and Focused with the saved mode selected', chatModeChoices.length === 2
    && chatModeChoices[0].checked && !chatModeChoices[1].checked);
  const confirmSwitch = window.confirm;
  window.confirm = () => false;
  chatModeChoices[1].click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  check('Declining the confirmation keeps the chat mode', window.__test.saves.length === 0 && chatModeChoices[0].checked);
  window.confirm = () => true;
  chatModeChoices[1].click();
  await wait(() => window.__test.saves.length === 1 && chatModeChoices[1].checked, 'chat mode switch');
  check('Confirmed switch saves only chatMode', JSON.stringify(window.__test.saves[0]) === JSON.stringify({ chatMode: 'focused' }));
  check('Focused hides Cross-bot Inbox access', ![...document.querySelectorAll('#bots-panel-activation .settings-toggle-row')]
    .some((row) => row.textContent.includes('Cross-bot Inbox access')));
  chatModeChoices[0].click();
  await wait(() => window.__test.saves.length === 2 && chatModeChoices[0].checked, 'chat mode switch back');
  window.confirm = confirmSwitch;
  window.__test.saves.length = 0;
  chatTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await wait(() => statisticsTab.getAttribute('aria-selected') === 'true', 'keyboard statistics navigation');
  check('ArrowRight moves to Statistics and focuses its tab', document.activeElement === statisticsTab && statisticsTab.tabIndex === 0);
  activationTab.focus();
  activationTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
  await wait(() => activationTab.getAttribute('aria-selected') === 'true', 'keyboard return navigation');
  check('Home returns to Activation settings', document.activeElement === activationTab && activationTab.tabIndex === 0);
  statisticsTab.focus();
  statisticsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  await wait(() => statisticsTab.getAttribute('aria-selected') === 'true', 'End key navigation');
  check('End keeps focus on the final tab', document.activeElement === statisticsTab && statisticsTab.getAttribute('aria-selected') === 'true');

  statisticsTab.click();
  await wait(() => document.querySelector('[aria-label="Statistics period"]'), 'statistics panel');
  await wait(() => document.querySelector('.usage-breakdown-list')?.textContent.includes('Builder 7d'), 'seven day statistics');
  check('Draft remains retained while Statistics is active', document.querySelector('#bots-panel-activation input[type="number"]').value === '8'
    && document.querySelector('#bots-panel-activation').hidden);
  check('Activation panel has no layout box in Statistics',
    getComputedStyle(document.getElementById('bots-panel-activation')).display === 'none'
    && document.getElementById('bots-panel-activation').getClientRects().length === 0);
  check('Consumption components receive shared Orchestration layouts',
    getComputedStyle(document.querySelector('.token-overview')).display === 'grid'
    && getComputedStyle(document.querySelector('.token-overview-total')).display === 'grid'
    && getComputedStyle(document.querySelector('.token-overview-metrics')).display === 'grid'
    && getComputedStyle(document.querySelector('.usage-breakdown-content')).display === 'flex'
    && getComputedStyle(document.querySelector('.usage-breakdown-copy')).display === 'grid'
    && document.querySelector('.usage-breakdown-track').getBoundingClientRect().height === 3);
  check('Token label and value occupy separate lines',
    document.querySelector('.token-overview-total > strong').getBoundingClientRect().top
      >= document.querySelector('.token-overview-total > span').getBoundingClientRect().bottom);
  check('Existing statistics rendering shows totals and bot breakdown', document.querySelector('.token-overview')?.textContent.includes('Total tokens')
    && document.querySelector('.usage-breakdown-list')?.textContent.includes('Builder 7d')
    && document.querySelector('.usage-breakdown-track'));
  check('Default statistics period is 7 days', window.__test.statisticsCalls.at(-1) === 7 && findPeriod(7).getAttribute('aria-pressed') === 'true');

  findPeriod(1).click();
  await wait(() => window.__test.statisticsCalls.at(-1) === 1 && document.querySelector('.usage-breakdown-list')?.textContent.includes('Builder 1d'), 'one day statistics');
  check('Statistics period 1d reloads data', window.__test.statisticsCalls.at(-1) === 1 && findPeriod(1).getAttribute('aria-pressed') === 'true');
  findPeriod(30).click();
  await wait(() => window.__test.statisticsCalls.at(-1) === 30 && document.querySelector('.usage-breakdown-list')?.textContent.includes('Builder 30d'), 'thirty day statistics');
  check('Statistics period 30d reloads data', window.__test.statisticsCalls.at(-1) === 30 && findPeriod(30).getAttribute('aria-pressed') === 'true');
  findPeriod(7).click();
  await wait(() => window.__test.statisticsCalls.at(-1) === 7 && document.querySelector('.usage-breakdown-list')?.textContent.includes('Builder 7d'), 'seven day reload');

  window.__test.mode = 'statistics-error';
  findPeriod(1).click();
  await wait(() => document.querySelector('#bots-panel-statistics [role="alert"]')?.textContent.includes('Statistics data unavailable'), 'statistics data error');
  check('Statistics data error is exposed as an alert', document.querySelector('#bots-panel-statistics [role="alert"]')?.textContent === 'Statistics data unavailable');
  window.__test.mode = 'success';
  findPeriod(7).click();
  await wait(() => document.querySelector('.usage-breakdown-list')?.textContent.includes('Builder 7d'), 'statistics recovery');

  activationTab.click();
  await wait(() => getComputedStyle(document.getElementById('bots-panel-statistics')).display === 'none', 'activation after statistics');
  check('Loaded consumption disappears after switching back to Activation settings',
    document.getElementById('bots-panel-statistics').getClientRects().length === 0);
  window.__test.mode = 'success';
  const crossBotToggle = [...document.querySelectorAll('#bots-panel-activation .settings-toggle-row')]
    .find((row) => row.textContent.includes('Cross-bot Inbox access'))?.querySelector('input[type="checkbox"]');
  check('Cross-bot Inbox access starts disabled', crossBotToggle && !crossBotToggle.checked);
  crossBotToggle.click();
  await wait(() => crossBotToggle.checked, 'cross-bot toggle');
  button('Save changes', document.querySelector('footer.settings-actions')).click();
  await wait(() => document.querySelector('footer.settings-actions').textContent.includes('Activation settings saved.'), 'successful save');
  check('Save success persists the edited draft', window.__test.saves.length === 1
    && window.__test.saves[0].crossBotInbox === true
    && window.__test.saves[0].maxConcurrentBots === 8
    && window.__test.saves[0].executionMode === 'direct'
    && window.__test.saves[0].activationWindow.startMinute === 540);
  check('Save success notice is rendered', document.querySelector('footer.settings-actions').textContent.includes('Activation settings saved.'));

  setValue(document.querySelector('#bots-panel-activation input[type="number"]'), '9');
  await wait(() => !document.querySelector('footer.settings-actions .button.primary').disabled, 'dirty draft before failed save');
  window.__test.mode = 'save-error';
  button('Save changes', document.querySelector('footer.settings-actions')).click();
  await wait(() => document.querySelector('footer.settings-actions [role="alert"]')?.textContent.includes('Save activation settings failed'), 'failed save');
  check('Save failure is exposed as an alert', document.querySelector('footer.settings-actions [role="alert"]')?.textContent === 'Save activation settings failed');
  check('Save failure retains the edited draft', document.querySelector('#bots-panel-activation input[type="number"]').value === '9'
    && document.querySelector('#bots-tab-activation').getAttribute('aria-selected') === 'true');

  window.__test.mode = 'settings-error';
  window.__test.settingsDelay = 0;
  window.__test.remount();
  await wait(() => document.querySelector('#bots-panel-activation .settings-empty')?.textContent.includes('Settings data unavailable'), 'settings data error');
  check('Activation settings data error is exposed in the page', document.querySelector('#bots-panel-activation .settings-empty')?.textContent === 'Settings data unavailable');

  return results;
})()`;

const workChecks = `(async () => {
  ${helpers}
  await wait(() => window.__test?.mountBot, 'bot editor fixture');
  window.__test.mountBot();
  await wait(() => document.querySelector('#bot-settings-tab-schedule'), 'bot settings dialog');
  const profile = document.querySelector('#bot-settings-panel-profile');
  setValue(profile.querySelector('textarea'), 'Release notes\\nDaily\\nsummary');
  profile.querySelector('.toggle').click();
  setValue(profile.querySelectorAll('select')[0], 'cloud');
  setValue(profile.querySelectorAll('select')[1], 'coral');
  const permission = () => [...document.querySelectorAll('#bot-settings-panel-model select')].find((select) => select.querySelector('[value="read_only"]'));
  document.querySelector('#bot-settings-tab-profile').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await wait(permission, 'permission choices');
  check('New bot defaults to Approve for me', permission().value === 'approve_for_me');
  check('Bot models exclude Fusion', !document.querySelector('[aria-label="Model"] option[value="fusion"]'));
  setValue(document.querySelector('[aria-label="Model reasoning effort"]'), 'high');
  setValue(permission(), 'full_access');
  document.querySelector('#bot-settings-tab-profile').click();
  await wait(() => !profile.hidden, 'return to profile');
  document.querySelector('#bot-settings-tab-model').click();
  await wait(() => permission()?.value === 'full_access', 'permission draft across tabs');
  button('Save bot').click();
  await wait(() => window.__test.botSaves.length === 1, 'bot save');
  check('Save persists the selected Full access mode', window.__test.botSaves[0].permissionMode === 'full_access');
  const saved = window.__test.botSaves[0];
  check('Profile keeps two lines, shape, color and status', saved.description === 'Release notes\\nDaily summary' && saved.avatarShape === 'cloud' && saved.avatarColor === 'coral' && !saved.enabled);
  check('Model saves reasoning', saved.reasoningEffort === 'high');
  window.__test.mountBot(saved.permissionMode);
  await wait(() => document.querySelector('#bot-settings-tab-profile')?.getAttribute('aria-selected') === 'true', 'reopened bot dialog');
  document.querySelector('#bot-settings-tab-model').click();
  await wait(permission, 'reopened permission choices');
  check('Reopening preserves Full access', permission().value === 'full_access');
  setValue(permission(), 'approve_for_me');
  await wait(() => permission().value === 'approve_for_me', 'Approve for me selection');
  button('Save bot').click();
  await wait(() => window.__test.botSaves.length === 2, 'safe-mode save');
  check('Bot can return to Approve for me', window.__test.botSaves[1].permissionMode === 'approve_for_me');
  window.__test.mountBot(window.__test.botSaves[1].permissionMode);
  await wait(() => document.querySelector('#bot-settings-tab-profile')?.getAttribute('aria-selected') === 'true', 'reopened bot dialog for read-only');
  document.querySelector('#bot-settings-tab-model').click();
  await wait(permission, 'read-only permission choices');
  setValue(permission(), 'read_only');
  await wait(() => permission().value === 'read_only', 'Read-only selection');
  button('Save bot').click();
  await wait(() => window.__test.botSaves.length === 3, 'read-only save');
  check('Bot can use Read-only', window.__test.botSaves[2].permissionMode === 'read_only');
  check('Profile saves leave both files untouched', window.__test.fileWrites.length === 0);

  const { monaco } = await window.__test.loadMonaco();
  const openWork = async () => {
    window.__test.mountBot('read_only');
    await wait(() => document.querySelector('#bot-settings-tab-profile')?.getAttribute('aria-selected') === 'true', 'fresh dialog');
    document.querySelector('#bot-settings-tab-instructions').click();
    await wait(() => document.querySelector('[aria-label="Edit instructions"]'), 'Work tab');
  };
  await openWork();
  document.querySelector('[aria-label="Edit instructions"]').click();
  await wait(() => monaco.editor.getModels().length, 'open instructions');
  monaco.editor.getModels()[0].setValue('Keep this line.');
  await wait(() => button('Apply') && !button('Apply').disabled, 'edit instructions');
  button('Apply').click();
  await wait(() => !document.querySelector('.long-text-dialog'), 'apply instructions');
  button('Save bot').click();
  await wait(() => window.__test.work.instructions === 'Keep this line.', 'save instructions');
  check('An empty agenda is not written on instruction edits', window.__test.fileWrites.join() === 'instructions');

  window.__test.work.routines = Array.from({ length: 5 }, (_, index) => ({
    id: 'routine-' + index, name: 'Daily ' + index, cron: '0 ' + index + ' * * *', prompt: 'Test', enabled: true,
  }));
  await openWork();
  check('Reopened instructions show one line', document.querySelector('[aria-label="Edit instructions"]').textContent === '1 line');
  const edit = document.querySelector('[aria-label="Edit Daily 4"]');
  edit.focus();
  edit.click();
  const dialog = () => document.querySelector('dialog[aria-labelledby="bot-routine-title"]');
  await wait(() => dialog()?.open, 'edit routine');
  dialog().querySelector('.toggle').click();
  dialog().querySelector('[aria-label="Close"]').click();
  await wait(() => !dialog(), 'cancel routine');
  check('Cancel restores focus to Edit', document.activeElement === edit);
  edit.click();
  await wait(() => dialog()?.open, 'reopen routine');
  check('Cancel discards changes', dialog().querySelector('.toggle').checked);
  const routineInstructions = dialog().querySelector('[aria-label="Edit routine instructions"]');
  routineInstructions.focus();
  routineInstructions.click();
  const longTextDialog = () => document.querySelector('dialog.long-text-dialog');
  await wait(() => longTextDialog()?.open, 'routine instructions editor');
  await wait(() => longTextDialog().contains(document.activeElement), 'routine instructions editor focus');
  const longTextRect = longTextDialog().getBoundingClientRect();
  const topElement = document.elementFromPoint(longTextRect.left + longTextRect.width / 2, longTextRect.top + longTextRect.height / 2);
  check('Routine instructions editor is the topmost dialog', longTextDialog().contains(topElement));
  check('Bot and routine dialogs stay open under the instructions editor', dialog().open && document.querySelector('dialog[aria-labelledby="bot-settings-title"]')?.open && longTextDialog().contains(document.activeElement));
  button('Cancel', longTextDialog()).click();
  await wait(() => !longTextDialog(), 'close routine instructions editor');
  check('Closing the instructions editor restores focus to its trigger', document.activeElement === routineInstructions);
  check('Routine dialog stays open after the instructions editor closes', dialog().open);
  dialog().querySelector('.toggle').click();
  document.querySelector('#bot-routine-tab-interval').click();
  await wait(() => dialog().querySelector('input[type="time"]'), 'interval tab');
  const time = dialog().querySelector('input[type="time"]');
  setValue(time, '08:15');
  dialog().querySelector('.primary').click();
  await wait(() => !dialog(), 'apply routine');
  check('Apply only changes the draft', window.__test.fileWrites.length === 1);
  document.querySelector('[aria-label="Actions for Daily 0"]').click();
  await wait(() => button('Delete routine'), 'routine menu');
  window.confirm = () => false;
  button('Delete routine').click();
  await wait(() => !button('Delete routine'), 'cancel deletion');
  button('Save bot').click();
  await wait(() => window.__test.fileWrites.length === 2, 'save routines');
  check('Editing the fifth routine preserves all five', window.__test.work.routines.length === 5 && !window.__test.work.routines[4].enabled);
  check('Routine keeps ID and new interval', window.__test.work.routines[4].id === 'routine-4' && window.__test.work.routines[4].cron === '15 8 * * *');
  document.querySelector('[aria-label="Actions for Daily 0"]').click();
  await wait(() => button('Delete routine'), 'reopen menu');
  window.confirm = () => true;
  button('Delete routine').click();
  await wait(() => !document.querySelector('[aria-label="Edit Daily 0"]'), 'delete routine');
  check('Delete changes only the list until Save', window.__test.work.routines.length === 5 && document.querySelectorAll('.bot-routines li').length === 4);
  document.querySelector('#bot-settings-tab-mcp').click();
  await wait(() => button('Add server') && document.querySelector('.mcp-scope-heading'), 'bot MCP servers');
  check('MCP hides config path', !document.querySelector('#bot-settings-panel-mcp').innerHTML.includes('mcpconfig.json'));
  document.querySelector('#bot-settings-tab-advanced').click();
  await wait(() => button('Open bot directory'), 'advanced settings');
  button('Open bot directory').click();
  await wait(() => window.__test.opened, 'open directory');
  check('Opens bot data, not the project', window.__test.opened === '/fixture/.avi-bots/permission-test');
  document.querySelector('#bot-settings-tab-schedule').click();
  await wait(() => document.querySelector('#bot-settings-panel-schedule .toggle'), 'schedule window');
  document.querySelector('#bot-settings-panel-schedule .toggle').click();
  await wait(() => button('Mon'), 'days');
  button('Mon').click();
  const times = document.querySelectorAll('input[type="time"]');
  setValue(times[0], '22:00');
  setValue(times[1], '06:00');
  button('Save bot').click();
  await wait(() => window.__test.fileWrites.length === 3, 'save deletion');
  const schedule = window.__test.botSaves.at(-1).activationWindow;
  check('Overnight schedule saved', schedule.days.join() === '1' && schedule.startMinute === 1320 && schedule.endMinute === 360);
  check('Only selected routine deleted', window.__test.work.routines.map((item) => item.id).join() === 'routine-1,routine-2,routine-3,routine-4');

  return results;
})()`;

let server;
let testWindow;
const timeout = setTimeout(() => app.exit(2), 150000);

app.whenReady().then(async () => {
  try {
    server = await createServer({
      root,
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [{
        name: 'bot-settings-ui-test',
        resolveId(id) {
          if (id === '/bot-settings-ui-test.jsx') return moduleId;
        },
        async load(id) {
          if (id === moduleId) return (await transformWithEsbuild(entry, 'bot-settings-ui-test.jsx', { loader: 'jsx', jsx: 'transform' })).code;
        },
        configureServer(vite) {
          vite.middlewares.use('/__bot-settings', async (_request, response) => {
            response.setHeader('Content-Type', 'text/html');
            response.end(await vite.transformIndexHtml('/__bot-settings', '<html lang="en" data-theme="axion" data-color-scheme="dark" data-transparency-mode="opaque"><body><div id="root"></div><script type="module" src="/bot-settings-ui-test.jsx"></script></body></html>'));
          });
        },
      }],
    });
    await server.listen();
    testWindow = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { backgroundThrottling: false } });
    testWindow.webContents.on('console-message', (_event, _level, message) => console.log(message));
    await testWindow.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/__bot-settings`);
    const workOnly = process.argv.includes('--work-only');
    const results = workOnly ? [] : await testWindow.webContents.executeJavaScript(checks, true);
    results.push(...await testWindow.webContents.executeJavaScript(workChecks, true));
    for (const result of results) {
      console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.name}`);
      assert.equal(result.pass, true);
    }
    for (const tab of ['schedule', 'instructions', 'model', 'mcp', 'advanced', 'profile']) {
      await testWindow.webContents.executeJavaScript(`(async () => {
        document.querySelector('#bot-settings-tab-${tab}').click();
        await new Promise(requestAnimationFrame);
        await Promise.all(document.getAnimations().filter((entry) => entry.effect.getTiming().iterations !== Infinity).map((entry) => entry.finished.catch(() => {})));
        await new Promise(requestAnimationFrame);
        if (document.querySelector('#bot-settings-panel-${tab}').hidden) throw new Error('Inactive ${tab} panel');
      })()`);
      await writeFile(join(artifacts, `bot-dialog-${tab}.png`), (await testWindow.capturePage()).toPNG());
    }
    if (workOnly) {
      console.log(`Bot editor passed. Artifacts: ${artifacts}`);
      return;
    }
    await testWindow.webContents.executeJavaScript(`(async () => {
      window.__test.mode = 'success';
      window.__test.remount();
      for (let index = 0; index < 200; index += 1) {
        if (document.querySelector('#bots-panel-activation input[type="number"]')) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      document.querySelector('#bots-panel-activation input[type="checkbox"]').click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    })()`, true);
    await testWindow.webContents.executeJavaScript("document.querySelector('.bot-activation-days').scrollIntoView({ block: 'center', behavior: 'instant' })");
    await new Promise((resolve) => setTimeout(resolve, 500));
    await writeFile(join(artifacts, 'bot-settings-activation.png'), (await testWindow.capturePage()).toPNG());
    const previews = await testWindow.webContents.executeJavaScript(`(async () => {
      document.getElementById('bots-tab-chat').click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return [...document.querySelectorAll('#bots-panel-chat .bot-chat-preview')].map((preview) => ({
        bubbles: preview.querySelectorAll('.focused-bot-bubble').length,
        steps: preview.querySelectorAll('.bot-chat-preview-step').length,
      }));
    })()`, true);
    assert.deepEqual(previews, [{ bubbles: 0, steps: 3 }, { bubbles: 2, steps: 0 }]);
    console.log('PASS Chat Mode choices preview the Complete and Focused chats');
    await writeFile(join(artifacts, 'bot-settings-chat-mode.png'), (await testWindow.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript(`(async () => {
      document.getElementById('bots-tab-statistics').click();
      for (let index = 0; index < 200; index += 1) {
        if (document.querySelector('#bots-panel-statistics .token-overview')) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('UI timeout: narrow statistics setup');
    })()`, true);
    await writeFile(join(artifacts, 'bot-settings-desktop.png'), (await testWindow.capturePage()).toPNG());
    testWindow.setSize(430, 800);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const narrow = await testWindow.webContents.executeJavaScript(`(() => {
      const page = document.querySelector('.settings-page');
      const statistics = document.querySelector('#bots-panel-statistics');
      const rows = [...document.querySelectorAll('.usage-breakdown-row')];
      return {
        viewport: window.innerWidth,
        pageFits: page.scrollWidth <= page.clientWidth + 1,
        statisticsFits: statistics.scrollWidth <= statistics.clientWidth + 1,
        rowsFit: rows.every((row) => row.scrollWidth <= row.clientWidth + 1),
        statsVisible: !statistics.hidden && statistics.querySelector('.token-overview')?.textContent.includes('Total tokens'),
      };
    })()`);
    assert.ok(narrow.pageFits && narrow.statisticsFits && narrow.rowsFit && narrow.statsVisible, `Narrow layout failed: ${JSON.stringify(narrow)}`);
    console.log('PASS Narrow width keeps the existing statistics rendering within the viewport');
    await writeFile(join(artifacts, 'bot-settings-narrow.png'), (await testWindow.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.getElementById('bots-tab-activation').click()");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const narrowDays = await testWindow.webContents.executeJavaScript(`(() => {
      const selector = document.querySelector('.bot-activation-days .bot-settings-days');
      selector.scrollIntoView({ block: 'center' });
      const rect = selector.getBoundingClientRect();
      return selector.scrollWidth <= selector.clientWidth + 1
        && [...selector.querySelectorAll('button')].every((button) => {
          const bounds = button.getBoundingClientRect();
          return bounds.left >= rect.left - 1 && bounds.right <= rect.right + 1;
        });
    })()`);
    assert.ok(narrowDays, 'All seven weekdays must remain accessible without horizontal scrolling at narrow width');
    console.log('PASS Weekday choices wrap without horizontal scrolling at narrow width');
    await new Promise((resolve) => setTimeout(resolve, 500));
    await writeFile(join(artifacts, 'bot-settings-days-narrow.png'), (await testWindow.capturePage()).toPNG());
    await writeFile(join(artifacts, 'results.json'), JSON.stringify({ results, narrow, narrowDays }, null, 2));
    console.log(`Bot Settings UI passed. Artifacts: ${artifacts}`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    testWindow?.destroy();
    await server?.close();
    app.exit(process.exitCode || 0);
  }
});
