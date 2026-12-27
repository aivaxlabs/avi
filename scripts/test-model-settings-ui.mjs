import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { createServer, transformWithEsbuild } from 'vite';

if (process.env.CHAT_APP_MODEL_SETTINGS_UI_TEST !== '1') {
  console.error('Run via: CHAT_APP_MODEL_SETTINGS_UI_TEST=1 bun x electron --no-sandbox scripts/test-model-settings-ui.mjs');
  process.exit(1);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const timestamp = `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`;
const artifacts = join(tmpdir(), '.avi', 'visualizations', timestamp, 'model-settings-ui');
await mkdir(artifacts, { recursive: true });
app.setPath('userData', join(artifacts, 'profile'));

// Renders the ACTUAL SettingsPage with mocked data only.
// No database, no providers, no paid AI calls.
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsPage } from '/src/renderer/components/SettingsPage.jsx';
import { themes } from '/src/renderer/lib/themes.js';
import { readAppearance, saveAppearance } from '/src/renderer/lib/apply-theme.js';
import '/src/renderer/styles.css';
window.__calls = [];
window.__tuningCalls = [];
window.__themeCalls = [];
window.__providerSaveCalls = [];
const models = [
  { id: 'openai:gpt-5', name: 'GPT-5', providerId: 'openai', providerName: 'OpenAI', reasoning: ['low', 'medium', 'high'] },
  { id: 'anthropic:claude', name: 'Claude', providerId: 'anthropic', providerName: 'Anthropic', reasoning: [] },
  { id: '@fast-fallback', name: 'Fast fallback', providerId: '', providerName: 'Routers', reasoning: ['low', 'medium'] },
];
const seedSettings = {
  auxiliary: null,
  supervision: null,
  quickChat: null,
  compactation: null,
  rules: [
    { modelId: 'openai:gpt-5', role: 'main', instructions: 'Behave' },
    { modelId: 'ghost:model', role: 'bot', instructions: 'Hidden' },
  ],
  subagents: { enabled: false, small: null, medium: null, large: null },
  intelligence: { levels: [
    { id: 'l1', modelId: 'openai:gpt-5', reasoningEffort: null },
    { id: 'l2', modelId: 'anthropic:claude', reasoningEffort: null },
    { id: 'l3', modelId: 'openai:gpt-5', reasoningEffort: 'high' },
  ] },
};
const seedProviderTypes = [{
  id: 'chat-completions', name: 'OpenAI Compatible', description: 'Chat completions API',
  endpoint: '/v1/chat/completions', icon: 'server', connection: 'custom', models: 'custom',
  supportsModelListing: true, fields: [], modelFields: [],
  advancedSettings: [{
    id: 'singleReasoningField',
    label: 'Use a single reasoning field',
    description: 'Read only the first non-empty reasoning field for each response.',
  }, {
    id: 'recoverDuplicatedToolCallArguments',
    label: 'Recover duplicated tool call arguments',
    description: 'If tool arguments are invalid JSON, try removing consecutive identical entries within the same streaming event. Valid JSON is never changed. Review recovered arguments before approval.',
  }, {
    id: 'normalizeStreamOrder',
    label: 'Normalize stream order',
    description: 'Show and save reasoning first, then text, then tool calls within each request. Use the same order in conversation history. Leave off if the model intentionally interleaves them.',
  }],
}];
const seedProviders = [{
  id: 'provider-advanced', name: 'Advanced Fixture Provider', interface: 'chat-completions',
  baseUrl: 'https://example.invalid/v1', apiKey: 'fixture-key', enabled: true,
  advancedSettings: { singleReasoningField: true, recoverDuplicatedToolCallArguments: false, normalizeStreamOrder: false },
  models: [
    {
      id: 'fixture/inherited', instanceId: 'model-inherited', name: 'Inherited model', enabled: true,
      capabilities: { images: false, video: false, audio: false, pdfFiles: false },
      context: { input: '128000', output: '16384' }, reasoning: [],
    },
    {
      id: 'fixture/override', instanceId: 'model-override', name: 'Override model', enabled: true,
      advancedSettings: { singleReasoningField: false, recoverDuplicatedToolCallArguments: true, normalizeStreamOrder: true },
      capabilities: { images: false, video: false, audio: false, pdfFiles: false },
      context: { input: '128000', output: '16384' }, reasoning: [],
    },
  ],
}];
const tuning = {
  personality: null, verbosity: 'medium',
  userName: '', userProfession: '', userLocation: '', userPreferredLanguage: '',
  chatReasoningTraces: 'visible',
  continuationRepliesEnabled: true, automaticCompactionThreshold: 0.9,
  toolOutputLimit: 8192, defaultPermissionMode: 'approve_for_me',
  messageDeliveryMode: 'queue', terminalShell: 'auto', terminalTimeoutSeconds: 30,
  maxConcurrentSubagents: 128, maxParallelThreads: 10, rubberDuckMaxTurns: 20, logLevel: 'minimal',
};
window.chatApp = {
  routers: { list: async () => [] },
  app: { openExternal: () => {}, favicon: async () => null },
  context: { folders: async () => [] },
  tuning: { shells: async () => [{ id: 'auto', label: 'Automatic' }] },
  providers: { state: async () => ({}) },
  models: { metadata: async () => null },
};
const root = createRoot(document.getElementById('root'));
function Fixture() {
  const [providers, setProviders] = React.useState(() => seedProviders);
  const [appearance, setAppearance] = React.useState(() => ({
    ...readAppearance(), scheme: 'dark', themeId: 'axion', backgroundBlendMode: 'normal', backgroundOpacity: 0.3,
  }));
  return <SettingsPage
  providers={providers} providerTypes={seedProviderTypes} tuning={tuning} models={models}
  defaultModels={seedSettings} initialView="default-models"
  appearance={appearance}
  backgroundUrl="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" pluginCatalog={{ themes }} desktop={{ sidebarTransparency: false }}
  updateState={null} onAppearanceChange={(value) => { saveAppearance(value); setAppearance(value); }} onBackgroundSelect={async () => {}}
  onBackgroundRemove={async () => {}} onDesktopChange={async () => {}} onClose={() => {}}
  onCreateTheme={async (draft) => {
    window.__themeCalls.push(JSON.parse(JSON.stringify(draft)));
    if (window.__themeCalls.length === 1) throw new Error('Could not save theme');
  }}
    onSave={async (provider) => {
    window.__providerSaveCalls.push(JSON.parse(JSON.stringify(provider)));
    const savedProvider = JSON.parse(JSON.stringify(provider));
    const nextProviders = providers.some((item) => item.id === savedProvider.id)
      ? providers.map((item) => item.id === savedProvider.id ? savedProvider : item)
      : [...providers, savedProvider];
    setProviders(nextProviders);
    return nextProviders;
  }} onRemove={async () => []} onModelsChange={async () => {}}
  onRoutersChange={async () => {}}
  onSaveDefaultModels={async (settings) => {
    window.__calls.push(['saveDefaultModels', JSON.parse(JSON.stringify(settings))]);
    return { settings, warnings: [] };
  }}
  onSaveTuning={async (value) => {
    window.__tuningCalls.push(JSON.parse(JSON.stringify(value)));
    return value;
  }}
  />;
}
root.render(<Fixture />);
`;

const desktopChecks = `(async () => {
  const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { try { if (predicate()) return; } catch (e) {} await new Promise((r) => setTimeout(r, 20)); } throw new Error('UI timeout: ' + label); };
  const qa = (sel, scope) => Array.from((scope || document).querySelectorAll(sel));
  const fails = [];
  const check = (name, cond, extra) => { if (!cond) fails.push(name + (extra ? ' :: ' + extra : '')); };
  const tab = (id) => document.getElementById('models-tab-' + id);
  const panel = (id) => document.getElementById('models-panel-' + id);
  const tablist = () => document.querySelector('[role="tablist"][aria-label="Model settings"]');
  const saveBtn = () => document.querySelector('.settings-actions .button.primary');
  const setSelect = (el, value) => { const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set; setter.call(el, value); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const fieldSelect = (panelEl, label) => {
    const field = qa('.default-model-field', panelEl).filter((f) => { const s = f.querySelector(':scope > span'); return s && s.textContent === label; })[0];
    if (!field) throw new Error('missing field: ' + label);
    return field.querySelector('.default-model-row select');
  };
  const ruleCard = (index) => qa('#models-panel-rules .model-rule')[index];
  const ruleModel = (index) => ruleCard(index).querySelectorAll('.model-rule-selection select')[0];
  const ruleRole = (index) => ruleCard(index).querySelectorAll('.model-rule-selection select')[1];
  const ruleText = (index) => ruleCard(index).querySelector('.long-text-button');
  const setLongText = async (trigger, value) => {
    trigger.click();
    await wait(() => document.querySelector('.long-text-dialog .monaco-editor'), 'long text editor');
    const { monaco } = await import('/src/renderer/lib/monaco.js');
    monaco.editor.getEditors().at(-1).setValue(value);
    await wait(() => !document.querySelector('.long-text-dialog .button.primary').disabled, 'long text dirty');
    document.querySelector('.long-text-dialog .button.primary').click();
    await wait(() => !document.querySelector('.long-text-dialog'), 'long text dialog closed');
  };
  const key = (el, name) => el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  const controlsInsideCards = (scope) => {
    qa('#models-panel-rules .model-rule').forEach((card, cardIndex) => {
      const cardRect = card.getBoundingClientRect();
      const style = getComputedStyle(card);
      const innerLeft = cardRect.left + parseFloat(style.paddingLeft);
      const innerRight = cardRect.right - parseFloat(style.paddingRight);
      qa('select, textarea, input', card).forEach((el) => {
        const r = el.getBoundingClientRect();
        check(scope + ': rule ' + (cardIndex + 1) + ' ' + el.tagName + ' right edge inside card', r.right <= innerRight + 2, 'right=' + r.right.toFixed(1) + ' inner=' + innerRight.toFixed(1));
        check(scope + ': rule ' + (cardIndex + 1) + ' ' + el.tagName + ' left edge inside card', r.left >= innerLeft - 2, 'left=' + r.left.toFixed(1) + ' inner=' + innerLeft.toFixed(1));
      });
    });
  };

  await wait(() => tab('auxiliary') && tab('slider'), 'models tabs render');
  const labels = qa('[role="tab"]', tablist()).map((el) => el.textContent);
  check('four tabs with screenshot labels', JSON.stringify(labels) === JSON.stringify(['Auxiliar models', 'Sub-agents', 'Rules', 'Model slider']), labels.join(' | '));
  check('tabs reference their panels', qa('[role="tab"]', tablist()).every((el) => document.getElementById(el.getAttribute('aria-controls'))), 'aria-controls');
  check('auxiliary selected by default', tab('auxiliary').getAttribute('aria-selected') === 'true' && tab('rules').getAttribute('aria-selected') === 'false');
  check('roving tabIndex', tab('auxiliary').tabIndex === 0 && tab('rules').tabIndex === -1);
  check('only auxiliary panel visible', !panel('auxiliary').hidden && panel('subagents').hidden && panel('rules').hidden && panel('slider').hidden);
  check('real generated CSS applied (tablist flex)', getComputedStyle(tablist()).display === 'flex', getComputedStyle(tablist()).display);
  check('tablist wraps', getComputedStyle(tablist()).flexWrap === 'wrap', getComputedStyle(tablist()).flexWrap);
  check('hidden panels display none', getComputedStyle(panel('rules')).display === 'none', getComputedStyle(panel('rules')).display);

  tab('rules').focus();
  key(tab('rules'), 'ArrowRight');
  await wait(() => tab('slider').getAttribute('aria-selected') === 'true', 'arrowright selection');
  check('ArrowRight moves to slider with focus', document.activeElement === tab('slider'));
  key(tab('slider'), 'ArrowLeft');
  await wait(() => tab('rules').getAttribute('aria-selected') === 'true', 'arrowleft selection');
  check('ArrowLeft moves back to rules', document.activeElement === tab('rules'));
  key(tab('rules'), 'End');
  await wait(() => tab('slider').getAttribute('aria-selected') === 'true', 'end selection');
  check('End jumps to slider', document.activeElement === tab('slider'));
  key(tab('slider'), 'Home');
  await wait(() => tab('auxiliary').getAttribute('aria-selected') === 'true' && !panel('auxiliary').hidden, 'home selection');
  check('Home jumps to auxiliary', document.activeElement === tab('auxiliary'));

  const auxSelect = fieldSelect(panel('auxiliary'), 'Auxiliary model');
  const auxOptions = Array.from(auxSelect.options).map((o) => o.value);
  check('virtual @router selectable in auxiliary field', auxOptions.includes('@fast-fallback'), auxOptions.join(','));
  setSelect(auxSelect, '@fast-fallback');
  check('auxiliary draft takes @router', auxSelect.value === '@fast-fallback', auxSelect.value);
  tab('rules').click();
  await wait(() => !panel('rules').hidden, 'rules panel opens');
  tab('auxiliary').click();
  await wait(() => !panel('auxiliary').hidden, 'auxiliary panel reopens');
  check('auxiliary draft persists across tabs', fieldSelect(panel('auxiliary'), 'Auxiliary model').value === '@fast-fallback');

  tab('subagents').click();
  await wait(() => !panel('subagents').hidden, 'subagents panel opens');
  const toggle = panel('subagents').querySelector('input[type="checkbox"]');
  check('subagent levels off by default', toggle.checked === false);
  check('save enabled with valid seed rules', saveBtn().disabled === false, 'disabled=' + saveBtn().disabled);
  toggle.click();
  await wait(() => qa('.default-model-field', panel('subagents')).length === 3, 'level fields appear');
  check('save disabled until small/medium/large set', saveBtn().disabled === true);
  setSelect(fieldSelect(panel('subagents'), 'Small model'), 'openai:gpt-5');
  setSelect(fieldSelect(panel('subagents'), 'Medium model'), 'anthropic:claude');
  setSelect(fieldSelect(panel('subagents'), 'Large model'), 'openai:gpt-5');
  check('save re-enabled after levels set', saveBtn().disabled === false);


  tab('rules').click();
  await wait(() => !panel('rules').hidden, 'rules panel reopens');
  check('two seeded rules render', qa('#models-panel-rules .model-rule').length === 2);
  const ghostOptions = Array.from(ruleModel(1).options).map((o) => o.value + '=' + o.textContent);
  check('unavailable rule preserved with marker', ghostOptions.some((o) => o.indexOf('ghost:model (unavailable)') >= 0), ghostOptions.join(' | '));
  check('unavailable rule counts as filled', ruleModel(1).getAttribute('aria-invalid') === 'false');

  const roles = ['bot', 'subagent', 'all', 'main'];
  for (const role of roles) { setSelect(ruleRole(0), role); check('role selectable: ' + role, ruleRole(0).value === role, ruleRole(0).value); }
  await setLongText(ruleText(0), 'Behave well\\nAlways');
  check('rule instructions editable', ruleText(0).textContent.trim() === '2 lines', ruleText(0).textContent);

  qa('button', panel('rules')).filter((b) => b.textContent.includes('Add rule'))[0].click();
  await wait(() => qa('#models-panel-rules .model-rule').length === 3, 'rule added');
  check('blank rule disables save', saveBtn().disabled === true);
  setSelect(ruleModel(2), 'openai:gpt-5');
  setSelect(ruleRole(2), 'main');
  await setLongText(ruleText(2), 'Dup check');
  check('duplicate model+role disables save', saveBtn().disabled === true, 'model=' + ruleModel(2).value + ' role=' + ruleRole(2).value);
  setSelect(ruleRole(2), 'all');
  check('unique role re-enables save', saveBtn().disabled === false);

  qa('button[aria-label="Remove rule 3"]', panel('rules'))[0].click();
  await wait(() => qa('#models-panel-rules .model-rule').length === 2, 'rule removed');
  check('save enabled after removing invalid rule', saveBtn().disabled === false);
  qa('button', panel('rules')).filter((b) => b.textContent.includes('Add rule'))[0].click();
  await wait(() => qa('#models-panel-rules .model-rule').length === 3, 'rule re-added');
  setSelect(ruleModel(2), 'openai:gpt-5');
  setSelect(ruleRole(2), 'all');
  await setLongText(ruleText(2), 'Dup check');
  check('drafts persist across tabs (aux + rule text)', fieldSelect(panel('auxiliary'), 'Auxiliary model') && ruleText(0).textContent.trim() === '2 lines');
  tab('auxiliary').click();
  await wait(() => !panel('auxiliary').hidden, 'auxiliary check');
  check('auxiliary still @router before save', fieldSelect(panel('auxiliary'), 'Auxiliary model').value === '@fast-fallback');
  tab('rules').click();
  await wait(() => !panel('rules').hidden, 'rules check before save');
  controlsInsideCards('desktop rules');

  tab('slider').click();
  await wait(() => !panel('slider').hidden, 'slider visible');
  const levels = () => qa('.slider-level', panel('slider'));
  const levelSelect = (index, selectIndex) => levels()[index].querySelectorAll('select')[selectIndex];
  const levelButton = (label) => panel('slider').querySelector('button[aria-label="' + label + '"]');
  const addLevel = () => qa('button', panel('slider')).find((button) => button.textContent.trim() === 'Add level');
  check('three slider levels render', levels().length === 3);
  check('each level has two selects and one drag handle', levels().every((level) => qa('select', level).length === 2 && qa('[draggable="true"]', level).length === 1));
  check('level controls are labeled', Boolean(levelButton('Move level 1 up') && levelButton('Move level 1 down') && levelButton('Remove level 1') && addLevel()));
  check('minimum prevents removal', levels().every((_, index) => levelButton('Remove level ' + (index + 1)).disabled));
  check('empty GPT effort displays Medium', /medium/i.test(levelSelect(0, 1).selectedOptions[0].textContent));
  setSelect(levelSelect(0, 1), 'low');
  await wait(() => levelSelect(0, 1).value === 'low', 'slider effort changed');
  levelButton('Move level 1 down').click();
  await wait(() => levelSelect(0, 0).value === 'anthropic:claude', 'slider moved down');
  levelButton('Move level 2 up').click();
  await wait(() => levelSelect(0, 0).value === 'openai:gpt-5', 'slider moved up');
  addLevel().click();
  await wait(() => levels().length === 4, 'blank slider level added');
  check('empty slider level disables save', saveBtn().disabled);
  levelButton('Remove level 4').click();
  await wait(() => levels().length === 3, 'blank slider level removed without confirmation');
  check('blank removal does not open confirmation', !document.querySelector('dialog[open], [role="alertdialog"]'));
  addLevel().click();
  await wait(() => levels().length === 4, 'duplicate test level added');
  setSelect(levelSelect(3, 0), 'openai:gpt-5');
  await wait(() => levelSelect(3, 0).value === 'openai:gpt-5', 'duplicate model selected');
  setSelect(levelSelect(3, 1), 'low');
  await wait(() => saveBtn().disabled, 'duplicate level disables save');
  setSelect(levelSelect(3, 0), '@fast-fallback');
  await wait(() => levelSelect(3, 0).value === '@fast-fallback', 'unique model selected');
  setSelect(levelSelect(3, 1), '');
  await wait(() => !saveBtn().disabled, 'unique slider level enables save');
  const handle = levels()[3].querySelector('[draggable="true"]');
  const drag = { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() };
  handle.dispatchEvent(new DragEvent('dragstart', drag));
  await new Promise(requestAnimationFrame);
  levels()[1].dispatchEvent(new DragEvent('dragover', drag));
  levels()[1].dispatchEvent(new DragEvent('drop', drag));
  await wait(() => levelSelect(1, 0).value === '@fast-fallback', 'drag across two levels');
  key(handle, 'ArrowDown');
  await wait(() => levelSelect(2, 0).value === '@fast-fallback', 'keyboard reorder');
  tab('rules').click();
  await wait(() => !panel('rules').hidden, 'rules restored');

  saveBtn().click();
  await wait(() => window.__calls.length === 1, 'save callback fired');
  await wait(() => saveBtn().textContent.includes('Saved'), 'saved label');
  const payload = window.__calls[0][1];
  check('save receives full settings object', payload && payload.auxiliary && payload.subagents && Array.isArray(payload.rules) && payload.intelligence, Object.keys(payload || {}).join(','));
  check('save carries @router auxiliary', payload.auxiliary.modelId === '@fast-fallback', JSON.stringify(payload.auxiliary));
  check('save carries subagent levels', payload.subagents.enabled === true && payload.subagents.small.modelId === 'openai:gpt-5' && payload.subagents.medium.modelId === 'anthropic:claude' && payload.subagents.large.modelId === 'openai:gpt-5', JSON.stringify(payload.subagents));
  check('save carries all three rules', payload.rules.length === 3, JSON.stringify(payload.rules.length));
  check('save carries edited rule', payload.rules[0].modelId === 'openai:gpt-5' && payload.rules[0].role === 'main' && payload.rules[0].instructions === 'Behave well\\nAlways', JSON.stringify(payload.rules[0]));
  check('save preserves unavailable rule', payload.rules[1].modelId === 'ghost:model' && payload.rules[1].role === 'bot' && payload.rules[1].instructions === 'Hidden', JSON.stringify(payload.rules[1]));
  check('save carries new rule', payload.rules[2].modelId === 'openai:gpt-5' && payload.rules[2].role === 'all' && payload.rules[2].instructions === 'Dup check', JSON.stringify(payload.rules[2]));
  check('save carries slider levels in edited order', JSON.stringify(payload.intelligence.levels.map((level) => [level.modelId, level.reasoningEffort])) === JSON.stringify([
    ['openai:gpt-5', 'low'], ['anthropic:claude', null], ['@fast-fallback', null], ['openai:gpt-5', 'high'],
  ]), JSON.stringify(payload.intelligence.levels));
  check('save button shows Saved', saveBtn().textContent.includes('Saved'), saveBtn().textContent.trim());
  if (fails.length) throw new Error('Model settings defects:\\n- ' + fails.join('\\n- '));
  return true;
})()`;

const personalizationChecks = `(async () => {
  const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('UI timeout: ' + label); };
  const qa = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const fails = [];
  const check = (name, condition) => { if (!condition) fails.push(name); };
  const tab = (id) => document.getElementById('personalization-tab-' + id);
  const panel = (id) => document.getElementById('personalization-panel-' + id);
  const tablist = () => document.querySelector('[role="tablist"][aria-label="Personalization"]');
  const field = (scope, label) => qa('label', scope).find((element) => qa('span, strong', element).some((text) => text.textContent.trim() === label));
  const select = (scope, label) => field(scope, label)?.querySelector('select');
  const input = (scope, label) => field(scope, label)?.querySelector('input');
  const setSelect = (element, value) => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const setInput = (element, value) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (element, name) => element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  const isVisible = (element) => Boolean(element && element.getClientRects().length);
  const selected = async (id) => {
    await wait(() => tab(id)?.getAttribute('aria-selected') === 'true', id + ' selected');
    check(id + ' is the only visible panel', ['personality', 'theme', 'background'].every((name) => isVisible(panel(name)) === (name === id)));
    check(id + ' is the only tab in tab order', ['personality', 'theme', 'background'].every((name) => tab(name).tabIndex === (name === id ? 0 : -1)));
  };

  qa('button').find((button) => button.textContent.trim() === 'Personalization').click();
  await wait(() => tablist() && tab('personality') && tab('theme') && tab('background'), 'personalization tabs');
  check('three labeled tabs', JSON.stringify(qa('[role="tab"]', tablist()).map((element) => element.textContent.trim())) === JSON.stringify(['Personality', 'Theme', 'Background']));
  check('tabs and panels are linked', ['personality', 'theme', 'background'].every((id) => tab(id).getAttribute('aria-controls') === panel(id).id && panel(id).getAttribute('aria-labelledby') === tab(id).id));
  await selected('personality');
  check('personality and verbosity controls are visible in Personality', isVisible(select(panel('personality'), 'Personality')) && isVisible(select(panel('personality'), 'Verbosity')));
  const userInputs = ['User name', 'User profession', 'User location', 'User preferred language'].map((label) => input(panel('personality'), label));
  check('User has four optional free-text fields', userInputs.every((element) => isVisible(element) && element.type === 'text' && !element.required));
  check('User recommends open values and no sensitive data', panel('personality').textContent.includes('open values') && panel('personality').textContent.includes('do not enter sensitive data'));
  const save = document.querySelector('.settings-actions .button.primary');
  check('one page-level Save', qa('.settings-actions .button.primary').length === 1 && save.textContent.trim() === 'Save changes');
  setSelect(select(panel('personality'), 'Personality'), 'friendly');
  setSelect(select(panel('personality'), 'Verbosity'), 'high');
  await wait(() => select(panel('personality'), 'Personality').value === 'friendly' && select(panel('personality'), 'Verbosity').value === 'high', 'tuning draft edited');
  setInput(input(panel('personality'), 'User name'), 'John McAffee');
  setInput(input(panel('personality'), 'User profession'), 'IT Developer');
  setInput(input(panel('personality'), 'User location'), 'United Kingdom');
  setInput(input(panel('personality'), 'User preferred language'), 'English');
  await wait(() => userInputs.every((element) => element.value), 'user profile draft edited');

  tab('personality').focus();
  key(tab('personality'), 'ArrowRight');
  await selected('theme');
  check('ArrowRight moves focus', document.activeElement === tab('theme'));
  check('theme controls are visible in Theme', isVisible(select(panel('theme'), 'Color mode')) && isVisible(field(panel('theme'), 'Transparent sidebar')?.querySelector('input')) && isVisible(panel('theme').querySelector('.appearance-theme-card')));
  check('background controls are not visible in Theme', !isVisible(panel('background').querySelector('.appearance-background-select')));

  key(tab('theme'), 'End');
  await selected('background');
  check('End moves focus', document.activeElement === tab('background'));
  check('background controls are visible in Background', isVisible(panel('background').querySelector('.appearance-background-select')) && isVisible(select(panel('background'), 'Blend mode')) && isVisible(panel('background').querySelector('#chat-background-opacity')));
  check('theme controls are not visible in Background', !isVisible(select(panel('theme'), 'Color mode')));

  const fit = select(panel('background'), 'Image fit');
  const position = select(panel('background'), 'Image position');
  const image = panel('background').querySelector('.chat-background-image');
  check('image fit choices are labeled', isVisible(fit) && JSON.stringify(qa('option', fit).map((option) => [option.textContent.trim(), option.value])) === JSON.stringify([['Cover', 'cover'], ['Fit', 'fit'], ['None', 'none']]));
  check('image position choices are labeled', isVisible(position) && JSON.stringify(qa('option', position).map((option) => [option.textContent.trim(), option.value])) === JSON.stringify([['Centered', 'centered'], ['Right', 'right'], ['Left', 'left']]));
  check('background preview has an image layer', Boolean(image));
  if (fit && position && image) {
    const mockImage = new Image();
    mockImage.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    await mockImage.decode();
    check('preview uses a valid mock image', mockImage.naturalWidth > 0 && getComputedStyle(image).backgroundImage.includes('data:image/gif'));
    const styleMatches = (size, repeat, x) => {
      const style = getComputedStyle(image);
      return style.backgroundSize === size && style.backgroundRepeat === repeat && style.backgroundPositionX === x && style.backgroundPositionY === '50%';
    };
    check('default background is covered and centered', fit.value === 'cover' && position.value === 'centered' && styleMatches('cover', 'no-repeat', '50%'));
    setSelect(fit, 'fit');
    await wait(() => fit.value === 'fit' && styleMatches('contain', 'no-repeat', '50%'), 'fit background preview');
    setSelect(position, 'right');
    await wait(() => position.value === 'right' && styleMatches('contain', 'no-repeat', '100%'), 'right background preview');
    setSelect(fit, 'none');
    await wait(() => fit.value === 'none' && styleMatches('auto', 'repeat', '100%'), 'repeated background preview');
    setSelect(position, 'left');
    await wait(() => position.value === 'left' && styleMatches('auto', 'repeat', '0%'), 'left background preview');

    const { readAppearance, saveAppearance } = await import('/src/renderer/lib/apply-theme.js');
    const { THEMES_STORAGE_KEY } = await import('/src/renderer/lib/themes.js');
    const saved = localStorage.getItem(THEMES_STORAGE_KEY);
    try {
      const selectedAppearance = readAppearance();
      check('appearance changes persist through save and read', selectedAppearance.backgroundFit === 'none' && selectedAppearance.backgroundPosition === 'left');
      localStorage.removeItem(THEMES_STORAGE_KEY);
      const missing = readAppearance();
      check('missing appearance uses image defaults', missing.backgroundFit === 'cover' && missing.backgroundPosition === 'centered');
      saveAppearance({ backgroundFit: 'invalid', backgroundPosition: 'invalid' });
      const invalid = readAppearance();
      check('invalid appearance uses image defaults', invalid.backgroundFit === 'cover' && invalid.backgroundPosition === 'centered');
      saveAppearance({ backgroundFit: 'fit', backgroundPosition: 'right' });
      const valid = readAppearance();
      check('valid appearance round trips', valid.backgroundFit === 'fit' && valid.backgroundPosition === 'right');
    } finally {
      if (saved === null) localStorage.removeItem(THEMES_STORAGE_KEY);
      else localStorage.setItem(THEMES_STORAGE_KEY, saved);
    }
  }
  key(tab('background'), 'ArrowRight');
  await selected('personality');
  check('ArrowRight wraps focus', document.activeElement === tab('personality'));
  key(tab('personality'), 'ArrowLeft');
  await selected('background');
  check('ArrowLeft wraps focus', document.activeElement === tab('background'));
  key(tab('background'), 'Home');
  await selected('personality');
  check('Home moves focus', document.activeElement === tab('personality'));
  check('draft survives tab switches', select(panel('personality'), 'Personality').value === 'friendly' && select(panel('personality'), 'Verbosity').value === 'high' && userInputs.every((element) => element.value));
  check('tab changes do not save', window.__tuningCalls.length === 0);
  tab('theme').click();
  await selected('theme');
  check('clicking a tab does not save', window.__tuningCalls.length === 0);
  check('same page-level Save remains available', document.querySelector('.settings-actions .button.primary') === save);
  await wait(() => !save.disabled, 'tuning Save enabled');
  save.click();
  await wait(() => window.__tuningCalls.length === 1, 'explicit tuning save');
  check('Save persists retained draft', window.__tuningCalls[0].personality === 'friendly' && window.__tuningCalls[0].verbosity === 'high');
  check('Save persists optional User fields', window.__tuningCalls[0].userName === 'John McAffee' && window.__tuningCalls[0].userProfession === 'IT Developer' && window.__tuningCalls[0].userLocation === 'United Kingdom' && window.__tuningCalls[0].userPreferredLanguage === 'English');
  if (fails.length) throw new Error('Personalization settings defects:\\n- ' + fails.join('\\n- '));
  return true;
})()`;

const openThemeCreator = `(async () => {
  const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('UI timeout: ' + label); };
  const opener = Array.from(document.querySelectorAll('#personalization-panel-theme button')).find((button) => button.textContent.trim() === 'Create theme');
  if (!opener || opener.getAttribute('aria-haspopup') !== 'dialog') throw new Error('Create theme opener missing or not labeled as a dialog');
  opener.focus();
  opener.click();
  await wait(() => document.querySelector('dialog.theme-creator-dialog[open]'), 'theme creator dialog');
  const dialog = document.querySelector('dialog.theme-creator-dialog[open]');
  if (document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent.trim() !== 'Create theme') throw new Error('Theme creator dialog has the wrong accessible name');
  await wait(() => document.activeElement === Array.from(dialog.querySelectorAll('label')).find((label) => label.textContent.includes('Theme name'))?.control, 'theme name receives initial focus');
  return true;
})()`;

const themeCreatorChecks = `(async () => {
  const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('UI timeout: ' + label); };
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const opener = Array.from(document.querySelectorAll('#personalization-panel-theme button')).find((button) => button.textContent.trim() === 'Create theme');
  await wait(() => !document.querySelector('dialog.theme-creator-dialog[open]'), 'Escape closes theme creator');
  await wait(() => document.activeElement === opener, 'focus restored after Escape');
  check(window.__themeCalls.length === 0, 'Escape must not save a theme');
  opener.click();
  await wait(() => document.querySelector('dialog.theme-creator-dialog[open]'), 'theme creator reopened');
  const dialog = document.querySelector('dialog.theme-creator-dialog[open]');
  const control = (label) => Array.from(dialog.querySelectorAll('label')).find((element) => element.textContent.trim().startsWith(label))?.control;
  const name = control('Theme name');
  const font = control('Interface font');
  const accent = control('Accent color');
  const contrast = control('Contrast');
  check(name && font && accent && contrast, 'Theme creator fields must have accessible labels');
  const preview = dialog.querySelector('.theme-creator-preview');
  const modes = dialog.querySelector('[role="group"][aria-label="Preview color mode"]');
  const mode = (text) => Array.from(modes.querySelectorAll('button')).find((button) => button.textContent.trim() === text);
  const token = (name) => preview.style.getPropertyValue(name);
  const setInput = (element, value) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const initialAccent = token('--primary-color');
  const initialBorder = token('--border-color');
  const save = dialog.querySelector('button[type="submit"]');
  check(save.disabled, 'An empty name must disable saving');
  setInput(name, '  My theme  ');
  Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(font, 'serif');
  font.dispatchEvent(new Event('change', { bubbles: true }));
  setInput(accent, '#aa3366');
  setInput(contrast, '80');
  await wait(() => !save.disabled && contrast.getAttribute('aria-valuetext') === '80%' && token('--font-ui').includes('Georgia') && token('--primary-color') !== initialAccent && token('--border-color') !== initialBorder, 'draft updates preview');
  check(mode('Dark').getAttribute('aria-pressed') === 'true', 'Preview should start in the selected dark mode');
  const darkSurface = token('--background-1');
  mode('Light').click();
  await wait(() => mode('Light').getAttribute('aria-pressed') === 'true' && token('--background-1') !== darkSurface, 'light preview');
  const lightSurface = token('--background-1');
  mode('Dark').click();
  await wait(() => mode('Dark').getAttribute('aria-pressed') === 'true' && token('--background-1') === darkSurface, 'dark preview');
  mode('Light').click();
  await wait(() => token('--background-1') === lightSurface, 'light preview restored');
  save.click();
  await wait(() => dialog.querySelector('[role="alert"]')?.textContent.includes('Could not save theme'), 'theme save error');
  check(dialog.open && name.value === '  My theme  ' && font.value === 'serif' && accent.value === '#aa3366' && contrast.value === '80', 'Save failure must retain the full draft');
  check(mode('Light').getAttribute('aria-pressed') === 'true' && !save.disabled, 'Save failure must retain the preview and allow retry');
  const expected = { name: 'My theme', font: 'serif', accent: '#aa3366', contrast: 80 };
  check(JSON.stringify(window.__themeCalls[0]) === JSON.stringify(expected), 'First save must receive the validated draft');
  save.click();
  await wait(() => window.__themeCalls.length === 2 && !document.querySelector('dialog.theme-creator-dialog[open]'), 'theme save retry');
  await wait(() => document.activeElement === opener, 'focus restored after successful save');
  check(JSON.stringify(window.__themeCalls[1]) === JSON.stringify(expected), 'Retry must submit the retained draft');
  return true;
})()`;

const narrowChecks = `(async () => {
  const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { try { if (predicate()) return; } catch (e) {} await new Promise((r) => setTimeout(r, 20)); } throw new Error('UI timeout: ' + label); };
  const fails = [];
  const check = (name, cond, extra) => { if (!cond) fails.push(name + (extra ? ' :: ' + extra : '')); };
  await wait(() => document.getElementById('models-tab-rules'), 'tabs present');
  const tablist = document.querySelector('[role="tablist"][aria-label="Model settings"]');
  const rect = tablist.getBoundingClientRect();
  check('narrow: tablist visible', rect.width > 0 && rect.height > 0, rect.width + 'x' + rect.height);
  check('narrow: tabs wrap without horizontal overflow', tablist.scrollWidth <= tablist.clientWidth + 1, 'scroll=' + tablist.scrollWidth + ' client=' + tablist.clientWidth);
  document.getElementById('models-tab-slider').click();
  await wait(() => !document.getElementById('models-panel-slider').hidden, 'slider visible narrow');
  const slider = document.getElementById('models-panel-slider');
  check('narrow: slider has no horizontal overflow', slider.scrollWidth <= slider.clientWidth + 1);
  slider.querySelectorAll('.slider-level').forEach((level, index) => {
    const bounds = level.getBoundingClientRect();
    level.querySelectorAll('select, button, [draggable="true"]').forEach((control) => {
      const box = control.getBoundingClientRect();
      check('narrow: level ' + (index + 1) + ' control fits', box.left >= bounds.left - 2 && box.right <= bounds.right + 2 && box.right <= innerWidth + 1);
    });
  });
  document.getElementById('models-tab-rules').click();
  await wait(() => !document.getElementById('models-panel-rules').hidden, 'rules visible narrow');
  const visible = ['auxiliary', 'subagents', 'rules', 'slider'].filter((id) => !document.getElementById('models-panel-' + id).hidden);
  check('narrow: exactly one panel visible', JSON.stringify(visible) === JSON.stringify(['rules']), visible.join(','));
  check('narrow: rule selection grid renders', Boolean(document.querySelector('#models-panel-rules .model-rule-selection')), 'missing');
  (() => {
    const failsNarrow = [];
    document.querySelectorAll('#models-panel-rules .model-rule').forEach((card, cardIndex) => {
      const cardRect = card.getBoundingClientRect();
      const style = getComputedStyle(card);
      const innerLeft = cardRect.left + parseFloat(style.paddingLeft);
      const innerRight = cardRect.right - parseFloat(style.paddingRight);
      card.querySelectorAll('select, textarea, input').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.right > innerRight + 2) failsNarrow.push('narrow: rule ' + (cardIndex + 1) + ' ' + el.tagName + ' overflows right :: right=' + r.right.toFixed(1) + ' inner=' + innerRight.toFixed(1));
        if (r.left < innerLeft - 2) failsNarrow.push('narrow: rule ' + (cardIndex + 1) + ' ' + el.tagName + ' overflows left :: left=' + r.left.toFixed(1) + ' inner=' + innerLeft.toFixed(1));
      });
    });
    failsNarrow.forEach((f) => fails.push(f));
  })();
  const saveRect = document.querySelector('.settings-actions .button.primary').getBoundingClientRect();
  check('narrow: save action visible', saveRect.width > 0 && saveRect.height > 0);
  if (fails.length) throw new Error('Narrow layout defects:\\n- ' + fails.join('\\n- '));
  return true;
})()`;

const captureGate = `(async () => {
  const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { try { if (predicate()) return; } catch (e) {} await new Promise((r) => setTimeout(r, 20)); } throw new Error('Capture gate timeout: ' + label); };
  await wait(() => document.documentElement.getAttribute('data-theme') === 'axion', 'axion theme');
  await wait(() => document.getElementById('models-tab-rules'), 'rules tab exists');
  document.getElementById('models-tab-rules').click();
  await wait(() => document.getElementById('models-tab-rules').getAttribute('aria-selected') === 'true', 'rules tab selected');
  await wait(() => !document.getElementById('models-panel-rules').hidden, 'rules panel unhidden');
  await wait(() => getComputedStyle(document.getElementById('models-panel-rules')).display !== 'none', 'rules panel painted');
  const visible = ['auxiliary', 'subagents', 'rules', 'slider'].filter((id) => getComputedStyle(document.getElementById('models-panel-' + id)).display !== 'none');
  if (JSON.stringify(visible) !== JSON.stringify(['rules'])) throw new Error('Capture gate: unexpected visible panels: ' + visible.join(','));
  const active = Array.from(document.querySelectorAll('[role="tab"]')).filter((el) => el.getAttribute('aria-selected') === 'true').map((el) => el.id);
  if (JSON.stringify(active) !== JSON.stringify(['models-tab-rules'])) throw new Error('Capture gate: unexpected active tab: ' + active.join(','));
  const state = {
    theme: document.documentElement.getAttribute('data-theme'),
    scheme: document.documentElement.getAttribute('data-color-scheme'),
    active,
    visible,
    displays: Object.fromEntries(['auxiliary', 'subagents', 'rules', 'slider'].map((id) => [id, getComputedStyle(document.getElementById('models-panel-' + id)).display])),
  };
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return state;
})()`;

const advancedSettingsChecks = `(async () => {
  const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { try { if (predicate()) return; } catch (e) {} await new Promise((r) => setTimeout(r, 20)); } throw new Error('UI timeout: ' + label); };
  const qa = (sel, scope) => Array.from((scope || document).querySelectorAll(sel));
  const fails = [];
  const check = (name, cond, extra) => { if (!cond) fails.push(name + (extra ? ' :: ' + extra : '')); };
  const toggle = () => document.querySelector('input.toggle[name="singleReasoningField"]');
  const recoverToggle = () => document.querySelector('input.toggle[name="recoverDuplicatedToolCallArguments"]');
  const normalizeToggle = () => document.querySelector('input.toggle[name="normalizeStreamOrder"]');
  const trigger = () => document.getElementById('advanced-settings');
  const dialog = () => document.querySelector('.advanced-settings-dialog');
  const heading = () => qa('h2', dialog()).find((element) => element.textContent.trim() === 'Advanced Settings');
  const helpText = () => document.getElementById(toggle()?.getAttribute('aria-describedby'))?.textContent || '';
  const recoverHelpText = () => document.getElementById(recoverToggle()?.getAttribute('aria-describedby'))?.textContent || '';
  const normalizeHelpText = () => document.getElementById(normalizeToggle()?.getAttribute('aria-describedby'))?.textContent || '';
  const openDialog = async (label) => { if (!dialog()) must(trigger(), 'advanced settings trigger').click(); await wait(() => dialog() && toggle(), label || 'advanced settings dialog'); };
  const applyDialog = async () => { const button = qa('button', dialog()).find((element) => element.textContent.trim() === 'Apply'); must(button, 'advanced settings Apply').click(); await wait(() => !dialog(), 'advanced settings dialog closed'); };
  const closeDialog = async () => { const button = qa('button', dialog()).find((element) => element.textContent.trim() === 'Cancel'); must(button, 'advanced settings Cancel').click(); await wait(() => !dialog(), 'advanced settings dialog closed'); };
  const useDefaultButton = (id) => { const row = document.getElementById('advanced-setting-' + (id || 'singleReasoningField'))?.closest('.settings-toggle-row'); return row ? qa('button', row).find((button) => button.textContent.trim() === 'Use provider default') : undefined; };
  const saveButton = (label) => qa('.settings-actions .button.primary').find((button) => button.textContent.trim().includes(label));
  const entityButton = (text) => qa('button.settings-entity-main').find((button) => button.textContent.includes(text));
  const savedModel = (id) => window.__providerSaveCalls.at(-1)?.models?.find((model) => model.id === id);
  const must = (element, label) => { if (!element) throw new Error('Missing element: ' + label); return element; };
  const hasOverride = (model, id) => Boolean(model && Object.hasOwn(model.advancedSettings || {}, id || 'singleReasoningField'));
  const providersNav = qa('button').find((button) => button.textContent.trim() === 'Providers');
  check('providers navigation present', Boolean(providersNav));
  must(providersNav, 'providers nav').click();
  await wait(() => entityButton('Advanced Fixture Provider'), 'provider row');
  must(entityButton('Advanced Fixture Provider'), 'provider row').click();
  await wait(() => trigger(), 'provider advanced trigger');
  check('provider: trigger summary shows one enabled', trigger().textContent.includes('1 enabled'), trigger().textContent);
  await openDialog('provider advanced toggle');
  check('provider: Advanced Settings heading', Boolean(heading()));
  check('provider: toggle seeded on', toggle().checked === true);
  check('provider: Apply disabled without changes', qa('button', dialog()).find((element) => element.textContent.trim() === 'Apply')?.disabled === true);
  check('provider: label associated', document.querySelector('label[for="advanced-setting-singleReasoningField"]')?.textContent.includes('Use a single reasoning field') === true);
  check('provider: no Use provider default button', !useDefaultButton());
  check('provider: recover toggle seeded off', recoverToggle()?.checked === false);
  check('provider: recover label associated', document.querySelector('label[for="advanced-setting-recoverDuplicatedToolCallArguments"]')?.textContent.includes('Recover duplicated tool call arguments') === true);
  check('provider: recover description shown', recoverHelpText().includes('If tool arguments are invalid JSON, try removing consecutive identical entries within the same streaming event. Valid JSON is never changed. Review recovered arguments before approval.'), recoverHelpText());
  check('provider: recover rendered beside single reasoning field', toggle().closest('.settings-toggle-row')?.nextElementSibling === recoverToggle()?.closest('.settings-toggle-row'));
  check('provider: normalize toggle seeded off', normalizeToggle()?.checked === false);
  check('provider: normalize label associated', document.querySelector('label[for="advanced-setting-normalizeStreamOrder"]')?.textContent.includes('Normalize stream order') === true);
  check('provider: normalize description shown', normalizeHelpText().includes('Show and save reasoning first, then text, then tool calls within each request. Use the same order in conversation history. Leave off if the model intentionally interleaves them.'), normalizeHelpText());
  check('provider: normalize rendered beside recover', recoverToggle()?.closest('.settings-toggle-row')?.nextElementSibling === normalizeToggle()?.closest('.settings-toggle-row'));
  must(toggle(), 'singleReasoningField toggle').click();
  await wait(() => toggle().checked === false, 'provider toggle off');
  await applyDialog();
  await wait(() => saveButton('Save provider'), 'save provider button'); must(saveButton('Save provider'), 'save provider button').click();
  await wait(() => window.__providerSaveCalls.length === 1, 'provider save off');
  check('provider: save persists false', window.__providerSaveCalls[0].advancedSettings?.singleReasoningField === false, JSON.stringify(window.__providerSaveCalls[0].advancedSettings));
  check('provider: toggling single off keeps recover off', window.__providerSaveCalls[0].advancedSettings?.recoverDuplicatedToolCallArguments === false, JSON.stringify(window.__providerSaveCalls[0].advancedSettings));
  check('provider: toggling single off keeps normalize off', window.__providerSaveCalls[0].advancedSettings?.normalizeStreamOrder === false, JSON.stringify(window.__providerSaveCalls[0].advancedSettings));
  await wait(() => trigger()?.textContent.includes('Off'), 'provider trigger off after save');
  await openDialog('provider reopened after save');
  check('provider: toggle stays off after save', toggle().checked === false);
  check('provider: recover stays off after save', recoverToggle().checked === false);
  must(toggle(), 'singleReasoningField toggle').click();
  await wait(() => toggle().checked === true, 'provider toggle on');
  await applyDialog();
  await wait(() => saveButton('Save provider'), 'save provider button'); must(saveButton('Save provider'), 'save provider button').click();
  await wait(() => window.__providerSaveCalls.length === 2, 'provider save on');
  check('provider: save persists true', window.__providerSaveCalls[1].advancedSettings?.singleReasoningField === true, JSON.stringify(window.__providerSaveCalls[1].advancedSettings));
  check('provider: restoring single keeps recover off', window.__providerSaveCalls[1].advancedSettings?.recoverDuplicatedToolCallArguments === false, JSON.stringify(window.__providerSaveCalls[1].advancedSettings));
  await wait(() => trigger()?.textContent.includes('1 enabled'), 'provider trigger one enabled after save');
  await openDialog('provider reopened for recover');
  must(recoverToggle(), 'recoverDuplicatedToolCallArguments toggle').click();
  await wait(() => recoverToggle().checked === true && toggle().checked === true, 'provider recover on');
  await applyDialog();
  await wait(() => saveButton('Save provider'), 'save provider button'); must(saveButton('Save provider'), 'save provider button').click();
  await wait(() => window.__providerSaveCalls.length === 3, 'provider recover save on');
  check('provider: save persists recover true', window.__providerSaveCalls[2].advancedSettings?.recoverDuplicatedToolCallArguments === true, JSON.stringify(window.__providerSaveCalls[2].advancedSettings));
  check('provider: toggling recover on keeps single on', window.__providerSaveCalls[2].advancedSettings?.singleReasoningField === true, JSON.stringify(window.__providerSaveCalls[2].advancedSettings));
  check('provider: toggling recover on keeps normalize off', window.__providerSaveCalls[2].advancedSettings?.normalizeStreamOrder === false, JSON.stringify(window.__providerSaveCalls[2].advancedSettings));
  await wait(() => trigger()?.textContent.includes('2 enabled'), 'provider trigger two enabled after save');
  await openDialog('provider reopened for recover off');
  must(recoverToggle(), 'recoverDuplicatedToolCallArguments toggle').click();
  await wait(() => recoverToggle().checked === false && toggle().checked === true, 'provider recover back off');
  await applyDialog();
  await wait(() => saveButton('Save provider'), 'save provider button'); must(saveButton('Save provider'), 'save provider button').click();
  await wait(() => window.__providerSaveCalls.length === 4, 'provider recover save off');
  check('provider: save persists recover false', window.__providerSaveCalls[3].advancedSettings?.recoverDuplicatedToolCallArguments === false, JSON.stringify(window.__providerSaveCalls[3].advancedSettings));
  check('provider: restoring recover keeps single on', window.__providerSaveCalls[3].advancedSettings?.singleReasoningField === true, JSON.stringify(window.__providerSaveCalls[3].advancedSettings));
  await wait(() => trigger()?.textContent.includes('1 enabled'), 'provider trigger back to one enabled after save');
  await openDialog('provider reopened for normalize');
  must(normalizeToggle(), 'normalizeStreamOrder toggle').click();
  await wait(() => normalizeToggle().checked === true && toggle().checked === true && recoverToggle().checked === false, 'provider normalize on');
  await applyDialog();
  await wait(() => saveButton('Save provider'), 'save provider button'); must(saveButton('Save provider'), 'save provider button').click();
  await wait(() => window.__providerSaveCalls.length === 5, 'provider normalize save on');
  check('provider: save persists normalize true', window.__providerSaveCalls[4].advancedSettings?.normalizeStreamOrder === true, JSON.stringify(window.__providerSaveCalls[4].advancedSettings));
  check('provider: toggling normalize on keeps single on', window.__providerSaveCalls[4].advancedSettings?.singleReasoningField === true, JSON.stringify(window.__providerSaveCalls[4].advancedSettings));
  check('provider: toggling normalize on keeps recover off', window.__providerSaveCalls[4].advancedSettings?.recoverDuplicatedToolCallArguments === false, JSON.stringify(window.__providerSaveCalls[4].advancedSettings));
  await wait(() => trigger()?.textContent.includes('2 enabled'), 'provider trigger two enabled after normalize save');
  await openDialog('provider reopened for normalize off');
  must(normalizeToggle(), 'normalizeStreamOrder toggle').click();
  await wait(() => normalizeToggle().checked === false && toggle().checked === true && recoverToggle().checked === false, 'provider normalize back off');
  await applyDialog();
  await wait(() => saveButton('Save provider'), 'save provider button'); must(saveButton('Save provider'), 'save provider button').click();
  await wait(() => window.__providerSaveCalls.length === 6, 'provider normalize save off');
  check('provider: save persists normalize false', window.__providerSaveCalls[5].advancedSettings?.normalizeStreamOrder === false, JSON.stringify(window.__providerSaveCalls[5].advancedSettings));
  check('provider: restoring normalize keeps single on', window.__providerSaveCalls[5].advancedSettings?.singleReasoningField === true, JSON.stringify(window.__providerSaveCalls[5].advancedSettings));
  check('provider: restoring normalize keeps recover off', window.__providerSaveCalls[5].advancedSettings?.recoverDuplicatedToolCallArguments === false, JSON.stringify(window.__providerSaveCalls[5].advancedSettings));
  await wait(() => trigger()?.textContent.includes('1 enabled'), 'provider trigger back to one enabled after normalize save');
  must(entityButton('Inherited model'), 'inherited model row').click();
  await wait(() => qa('h3').some((element) => element.textContent.trim() === 'Model details'), 'model details heading');
  await wait(() => trigger(), 'model editor advanced trigger');
  await openDialog('model editor toggle');
  check('model inherited: Advanced Settings heading', Boolean(heading()));
  check('model inherited: toggle inherits provider on', toggle().checked === true);
  check('model inherited: help reports provider default on', helpText().includes('Using provider default (on)'), helpText());
  check('model inherited: no Use provider default button', !useDefaultButton());
  check('model inherited: recover inherits provider off', recoverToggle()?.checked === false && recoverHelpText().includes('Using provider default (off)'), recoverHelpText());
  check('model inherited: no recover Use provider default button', !useDefaultButton('recoverDuplicatedToolCallArguments'));
  check('model inherited: normalize inherits provider off', normalizeToggle()?.checked === false && normalizeHelpText().includes('Using provider default (off)'), normalizeHelpText());
  check('model inherited: no normalize Use provider default button', !useDefaultButton('normalizeStreamOrder'));
  must(toggle(), 'singleReasoningField toggle').click();
  await wait(() => toggle().checked === false && useDefaultButton(), 'model inherited override off');
  check('model override: help no longer reports provider default', !helpText().includes('Using provider default'), helpText());
  must(toggle(), 'singleReasoningField toggle').click();
  await wait(() => toggle().checked === true, 'model override back on');
  check('model override: button remains while key is present', Boolean(useDefaultButton()));
  must(useDefaultButton(), 'use provider default button').click();
  await wait(() => !useDefaultButton() && toggle().checked === true, 'model cleared to provider default');
  check('model cleared: help reports provider default on', helpText().includes('Using provider default (on)'), helpText());
  check('model cleared single: recover still inherits provider off', recoverToggle().checked === false && !useDefaultButton('recoverDuplicatedToolCallArguments'), recoverHelpText());
  check('model cleared single: normalize still inherits provider off', normalizeToggle().checked === false && !useDefaultButton('normalizeStreamOrder') && normalizeHelpText().includes('Using provider default (off)'), normalizeHelpText());
  must(recoverToggle(), 'recoverDuplicatedToolCallArguments toggle').click();
  await wait(() => recoverToggle().checked === true && useDefaultButton('recoverDuplicatedToolCallArguments') && toggle().checked === true && !useDefaultButton() && normalizeToggle().checked === false && !useDefaultButton('normalizeStreamOrder'), 'model recover override on');
  check('model recover override: help omits provider default', !recoverHelpText().includes('Using provider default'), recoverHelpText());
  must(normalizeToggle(), 'normalizeStreamOrder toggle').click();
  await wait(() => normalizeToggle().checked === true && useDefaultButton('normalizeStreamOrder') && recoverToggle().checked === true && toggle().checked === true && !useDefaultButton(), 'model normalize override on');
  check('model normalize override: help omits provider default', !normalizeHelpText().includes('Using provider default'), normalizeHelpText());
  must(useDefaultButton('normalizeStreamOrder'), 'normalize use provider default button').click();
  await wait(() => normalizeToggle().checked === false && !useDefaultButton('normalizeStreamOrder') && recoverToggle().checked === true && toggle().checked === true && !useDefaultButton(), 'model normalize cleared to provider default');
  check('model normalize cleared: help reports provider default off', normalizeHelpText().includes('Using provider default (off)'), normalizeHelpText());
  check('model normalize cleared: recover override still on', recoverToggle().checked === true && useDefaultButton('recoverDuplicatedToolCallArguments'), recoverHelpText());
  await applyDialog();
  await wait(() => saveButton('Save model'), 'save model button'); must(saveButton('Save model'), 'save model button').click();
  await wait(() => window.__providerSaveCalls.length === 7, 'inherited model save');
  check('model inherited: saved without override key', !hasOverride(savedModel('fixture/inherited')), JSON.stringify(savedModel('fixture/inherited')?.advancedSettings));
  check('model inherited: saved without normalize override key', !hasOverride(savedModel('fixture/inherited'), 'normalizeStreamOrder'), JSON.stringify(savedModel('fixture/inherited')?.advancedSettings));
  check('model inherited: clearing single keeps recover override', savedModel('fixture/inherited')?.advancedSettings?.recoverDuplicatedToolCallArguments === true, JSON.stringify(savedModel('fixture/inherited')?.advancedSettings));
  await wait(() => entityButton('Override model'), 'provider view after inherited save');
  must(entityButton('Override model'), 'override model row').click();
  await wait(() => qa('h3').some((element) => element.textContent.trim() === 'Model details'), 'override model details heading');
  await wait(() => trigger(), 'override model advanced trigger');
  await openDialog('override model advanced dialog');
  check('model override seeded: toggle off', toggle().checked === false);
  check('model override seeded: Use provider default present', Boolean(useDefaultButton()));
  check('model override seeded: help omits provider default', !helpText().includes('Using provider default'), helpText());
  check('model override seeded: recover toggle on', recoverToggle().checked === true);
  check('model override seeded: recover Use provider default present', Boolean(useDefaultButton('recoverDuplicatedToolCallArguments')));
  check('model override seeded: recover help omits provider default', !recoverHelpText().includes('Using provider default'), recoverHelpText());
  check('model override seeded: normalize toggle on', normalizeToggle().checked === true);
  check('model override seeded: normalize Use provider default present', Boolean(useDefaultButton('normalizeStreamOrder')));
  check('model override seeded: normalize help omits provider default', !normalizeHelpText().includes('Using provider default'), normalizeHelpText());
  must(useDefaultButton('recoverDuplicatedToolCallArguments'), 'recover use provider default button').click();
  await wait(() => recoverToggle().checked === false && !useDefaultButton('recoverDuplicatedToolCallArguments') && toggle().checked === false && useDefaultButton(), 'recover cleared to provider default');
  check('model recover cleared: help reports provider default off', recoverHelpText().includes('Using provider default (off)'), recoverHelpText());
  check('model recover cleared: single override still off', toggle().checked === false && !helpText().includes('Using provider default'), helpText());
  check('model recover cleared: normalize override still on', normalizeToggle().checked === true && useDefaultButton('normalizeStreamOrder'), normalizeHelpText());
  must(useDefaultButton('normalizeStreamOrder'), 'normalize use provider default button').click();
  await wait(() => normalizeToggle().checked === false && !useDefaultButton('normalizeStreamOrder') && toggle().checked === false && useDefaultButton() && recoverToggle().checked === false && !useDefaultButton('recoverDuplicatedToolCallArguments'), 'normalize cleared to provider default');
  check('model normalize cleared: help reports provider default off', normalizeHelpText().includes('Using provider default (off)'), normalizeHelpText());
  check('model normalize cleared: single override still off', toggle().checked === false && !helpText().includes('Using provider default'), helpText());
  check('model normalize cleared: recover still inherits provider off', recoverToggle().checked === false && !useDefaultButton('recoverDuplicatedToolCallArguments'), recoverHelpText());
  await applyDialog();
  await wait(() => saveButton('Save model'), 'save model button'); must(saveButton('Save model'), 'save model button').click();
  await wait(() => window.__providerSaveCalls.length === 8, 'override model save');
  check('model override: saved without recover override key', !hasOverride(savedModel('fixture/override'), 'recoverDuplicatedToolCallArguments'), JSON.stringify(savedModel('fixture/override')?.advancedSettings));
  check('model override: saved without normalize override key', !hasOverride(savedModel('fixture/override'), 'normalizeStreamOrder'), JSON.stringify(savedModel('fixture/override')?.advancedSettings));
  check('model override: clearing recover keeps single override', hasOverride(savedModel('fixture/override')) && savedModel('fixture/override')?.advancedSettings?.singleReasoningField === false, JSON.stringify(savedModel('fixture/override')?.advancedSettings));
  await wait(() => entityButton('Inherited model') && trigger(), 'provider view after override save');
  check('provider: trigger summary at end', trigger().textContent.includes('1 enabled'), trigger().textContent);
  await openDialog('provider dialog at end');
  check('provider: toggle still on at end', toggle().checked === true);
  check('provider: recover still off at end', recoverToggle()?.checked === false);
  check('provider: normalize still off at end', normalizeToggle()?.checked === false);
  await closeDialog();
  if (fails.length) throw new Error('Provider advanced settings defects:\\n- ' + fails.join('\\n- '));
  return true;
})()`;

let server;
const backgroundPickerLayout = `(() => {
  const card = document.querySelector('.appearance-background-card');
  const cardBounds = card.getBoundingClientRect();
  return [...card.querySelectorAll('.appearance-background-actions button')].map((button) => {
    const bounds = button.getBoundingClientRect();
    return {
      label: button.textContent.trim(),
      fits: bounds.width > 0 && bounds.left >= cardBounds.left && bounds.right <= cardBounds.right,
    };
  });
})()`;

let testWindow;
const timeout = setTimeout(() => app.exit(2), 150000);
app.whenReady().then(async () => {
  try {
    server = await createServer({ root, server: { host: '127.0.0.1', port: 0, strictPort: false }, plugins: [{
      name: 'model-settings-test',
      resolveId(id) { if (id === '/model-settings-test.jsx') return '\0model-settings-test'; },
      async load(id) { if (id === '\0model-settings-test') return (await transformWithEsbuild(entry, 'model-settings-test.jsx', { loader: 'jsx', jsx: 'transform' })).code; },
      configureServer(vite) { vite.middlewares.use('/__model-settings', async (_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end(await vite.transformIndexHtml('/__model-settings', '<html lang="en" data-theme="axion" data-color-scheme="light" data-transparency-mode="opaque"><body><div id="root"></div><script type="module" src="/model-settings-test.jsx"></script></body></html>'));
      }); },
    }] });
    await server.listen();
    testWindow = new BrowserWindow({ show: true, width: 1280, height: 900, webPreferences: { backgroundThrottling: false } });
    testWindow.webContents.on('console-message', (_event, _level, message) => console.log(message));
    await testWindow.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/__model-settings`);
    await testWindow.webContents.executeJavaScript('(async () => { for (let i = 0; i < 200; i++) { if (document.getElementById("models-tab-auxiliary")) return true; await new Promise((r) => setTimeout(r, 20)); } throw new Error("UI timeout: initial render"); })()');
    assert.equal(await testWindow.webContents.executeJavaScript(desktopChecks), true);
    console.log('Desktop model settings UI tests passed.');
    const editorPoint = await testWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('#models-panel-rules .long-text-button').click();
      for (let i = 0; i < 200 && !document.querySelector('.long-text-dialog .view-lines'); i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 300));
      const rect = document.querySelector('.long-text-dialog .view-lines').getBoundingClientRect();
      return { x: Math.round(rect.left + 40), y: Math.round(rect.top + 23) };
    })()`);
    testWindow.focus();
    testWindow.webContents.focus();
    testWindow.webContents.sendInputEvent({ type: 'mouseDown', ...editorPoint, button: 'left', clickCount: 1 });
    testWindow.webContents.sendInputEvent({ type: 'mouseUp', ...editorPoint, button: 'left', clickCount: 1 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await testWindow.webContents.insertText('typed');
    assert.deepEqual(await testWindow.webContents.executeJavaScript(`(async () => {
      const { monaco } = await import('/src/renderer/lib/monaco.js');
      const result = {
        focused: Boolean(document.activeElement?.closest('.long-text-dialog')),
        typed: monaco.editor.getEditors().at(-1).getValue().includes('typed'),
      };
      document.querySelector('.long-text-dialog .button.primary').click();
      for (let i = 0; i < 200 && document.querySelector('.long-text-dialog'); i++) await new Promise((r) => setTimeout(r, 20));
      return result;
    })()`), { focused: true, typed: true }, 'Clicking inside the long text editor must keep focus and accept typing');
    console.log('Long text editor keeps focus for real input.');
    const desktopGate = await testWindow.webContents.executeJavaScript(captureGate);
    assert.deepEqual(desktopGate.active, ['models-tab-rules']);
    assert.deepEqual(desktopGate.visible, ['rules']);
    console.log('Desktop capture gate:', JSON.stringify(desktopGate));
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(artifacts, 'settings-models-rules-desktop.png'), (await testWindow.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript(`(async () => {
      const root = document.documentElement;
      window.__sliderCaptureAppearance = { theme: root.getAttribute('data-theme'), scheme: root.getAttribute('data-color-scheme') };
      document.getElementById('models-tab-slider').click();
      root.setAttribute('data-theme', 'axion');
      root.setAttribute('data-color-scheme', 'light');
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(artifacts, 'settings-models-slider-axion-light-desktop.png'), (await testWindow.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript(`(async () => {
      document.documentElement.setAttribute('data-theme', 'code');
      document.documentElement.setAttribute('data-color-scheme', 'dark');
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(artifacts, 'settings-models-slider-code-dark-desktop.png'), (await testWindow.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript(`(() => {
      document.documentElement.setAttribute('data-theme', window.__sliderCaptureAppearance.theme);
      document.documentElement.setAttribute('data-color-scheme', window.__sliderCaptureAppearance.scheme);
      document.getElementById('models-tab-rules').click();
    })()`);
    testWindow.setContentSize(430, 800);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await testWindow.webContents.executeJavaScript(narrowChecks), true);
    console.log('Narrow model settings UI tests passed.');
    const narrowGate = await testWindow.webContents.executeJavaScript(captureGate);
    assert.deepEqual(narrowGate.active, ['models-tab-rules']);
    assert.deepEqual(narrowGate.visible, ['rules']);
    console.log('Narrow capture gate:', JSON.stringify(narrowGate));
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(artifacts, 'settings-models-rules-narrow.png'), (await testWindow.capturePage()).toPNG());
    console.log(`Screenshots: ${artifacts}`);
    assert.equal(await testWindow.webContents.executeJavaScript(personalizationChecks), true);
    console.log('Personalization settings UI tests passed.');
    assert.equal(await testWindow.webContents.executeJavaScript(openThemeCreator), true);
    testWindow.focus();
    testWindow.webContents.focus();
    testWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    testWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    assert.equal(await testWindow.webContents.executeJavaScript(themeCreatorChecks), true);
    console.log('Theme creator UI tests passed.');
    await testWindow.webContents.executeJavaScript("document.getElementById('personalization-tab-background').click()");
    for (const width of [1000, 430]) {
      testWindow.setContentSize(width, 800);
      const layout = await testWindow.webContents.executeJavaScript(`(async () => {
        while (innerWidth !== ${width}) await new Promise(requestAnimationFrame);
        return ${backgroundPickerLayout};
      })()`);
      assert.deepEqual(layout, [
        { label: 'Change image', fits: true },
        { label: 'Remove', fits: true },
      ], `Image picker actions fit inside the card at ${width} px`);
    }
    console.log('Background image picker layout tests passed.');
    testWindow.setContentSize(1000, 800);
    await testWindow.webContents.executeJavaScript("document.getElementById('personalization-tab-personality').click()");
    for (const [theme, scheme] of [['axion', 'light'], ['code', 'dark']]) {
      await testWindow.webContents.executeJavaScript(`(async () => {
        document.documentElement.setAttribute('data-theme', '${theme}');
        document.documentElement.setAttribute('data-color-scheme', '${scheme}');
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()`);
      await new Promise((resolve) => setTimeout(resolve, 400));
      writeFileSync(join(artifacts, `settings-personality-user-${theme}-${scheme}.png`), (await testWindow.capturePage()).toPNG());
    }
    console.log('Running provider advanced settings checks.');
    testWindow.setContentSize(1280, 900);
    await testWindow.webContents.executeJavaScript(`(async () => {
      document.documentElement.setAttribute('data-theme', 'axion');
      document.documentElement.setAttribute('data-color-scheme', 'light');
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    assert.equal(await testWindow.webContents.executeJavaScript(advancedSettingsChecks), true);
    console.log('Provider advanced settings UI tests passed.');
    for (const [theme, scheme] of [['axion', 'light'], ['code', 'dark']]) {
      const themeState = await testWindow.webContents.executeJavaScript(`(async () => {
        document.documentElement.setAttribute('data-theme', '${theme}');
        document.documentElement.setAttribute('data-color-scheme', '${scheme}');
        const wait = async (predicate, label) => { for (let i = 0; i < 200; i++) { try { if (predicate()) return; } catch (e) {} await new Promise((r) => setTimeout(r, 20)); } throw new Error('UI timeout: ' + label); };
        if (!document.querySelector('.advanced-settings-dialog')) document.getElementById('advanced-settings')?.click();
        await wait(() => document.querySelector('.advanced-settings-dialog'), 'advanced settings dialog');
        const dialog = document.querySelector('.advanced-settings-dialog');
        const toggle = dialog.querySelector('input.toggle[name="singleReasoningField"]');
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return {
          theme: document.documentElement.getAttribute('data-theme'),
          scheme: document.documentElement.getAttribute('data-color-scheme'),
          checked: toggle?.checked ?? null,
          heading: dialog.querySelector('h2')?.textContent.trim() === 'Advanced Settings',
        };
      })()`);
      assert.deepEqual(themeState, { theme, scheme, checked: true, heading: true }, `Advanced Settings dialog visible in ${theme}/${scheme}`);
      await new Promise((resolve) => setTimeout(resolve, 400));
      writeFileSync(join(artifacts, `settings-provider-advanced-${theme}-${scheme}.png`), (await testWindow.capturePage()).toPNG());
    }
    console.log('Provider advanced settings theme captures passed.');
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
