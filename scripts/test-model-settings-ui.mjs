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
const tuning = {
  personality: null, verbosity: 'medium', chatReasoningTraces: 'visible',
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
};
const root = createRoot(document.getElementById('root'));
function Fixture() {
  const [appearance, setAppearance] = React.useState(() => ({
    ...readAppearance(), scheme: 'dark', themeId: 'axion', backgroundBlendMode: 'normal', backgroundOpacity: 0.3,
  }));
  return <SettingsPage
  providers={[]} providerTypes={[]} tuning={tuning} models={models}
  defaultModels={seedSettings} initialView="default-models"
  appearance={appearance}
  backgroundUrl="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" pluginCatalog={{ themes }} desktop={{ sidebarTransparency: false }}
  updateState={null} onAppearanceChange={(value) => { saveAppearance(value); setAppearance(value); }} onBackgroundSelect={async () => {}}
  onBackgroundRemove={async () => {}} onDesktopChange={async () => {}} onClose={() => {}}
  onCreateTheme={async (draft) => {
    window.__themeCalls.push(JSON.parse(JSON.stringify(draft)));
    if (window.__themeCalls.length === 1) throw new Error('Could not save theme');
  }}
  onSave={async () => []} onRemove={async () => []} onModelsChange={async () => {}}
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
  const setSelect = (element, value) => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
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
  const save = document.querySelector('.settings-actions .button.primary');
  check('one page-level Save', qa('.settings-actions .button.primary').length === 1 && save.textContent.trim() === 'Save changes');
  setSelect(select(panel('personality'), 'Personality'), 'friendly');
  setSelect(select(panel('personality'), 'Verbosity'), 'high');
  await wait(() => select(panel('personality'), 'Personality').value === 'friendly' && select(panel('personality'), 'Verbosity').value === 'high', 'tuning draft edited');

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
  check('draft survives tab switches', select(panel('personality'), 'Personality').value === 'friendly' && select(panel('personality'), 'Verbosity').value === 'high');
  check('tab changes do not save', window.__tuningCalls.length === 0);
  tab('theme').click();
  await selected('theme');
  check('clicking a tab does not save', window.__tuningCalls.length === 0);
  check('same page-level Save remains available', document.querySelector('.settings-actions .button.primary') === save);
  await wait(() => !save.disabled, 'tuning Save enabled');
  save.click();
  await wait(() => window.__tuningCalls.length === 1, 'explicit tuning save');
  check('Save persists retained draft', window.__tuningCalls[0].personality === 'friendly' && window.__tuningCalls[0].verbosity === 'high');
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
