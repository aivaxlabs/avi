import {
  ArrowDown,
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleOff,
  ClipboardPaste,
  Copy,
  Ellipsis,
  ExternalLink,
  FileText,
  Folder,
  FolderCog,
  FolderOpen,
  Github,
  Globe2,
  GripVertical,
  Info,
  Keyboard,
  Link,
  Network,
  Palette,
  Pencil,
  Plus,
  RadioTower,
  RefreshCw,
  Save,
  ScanSearch,
  Search,
  Server,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserRound,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import aviIconUrl from '../../../assets/icon/avi.png';
import { questionAfkTimeoutOptions } from '../../shared/questions.js';
import { mediaSizeLimitOptions } from '../../shared/attachments.js';
import { classNames, formatTokens } from '../lib/format.js';
import { modelReasoningOptions } from '../../shared/model-reasoning.js';
import { intelligenceLevelLimits, titleCaseEffort } from '../lib/models.js';
import { AivaxFeaturesSettings } from './AivaxFeaturesSettings.jsx';
import { BackgroundSettings, ThemeSettings } from './AppearanceSettings.jsx';
import { MaintenanceSettings } from './MaintenanceSettings.jsx';
import { FolderNavigation } from './FolderNavigation.jsx';
import { ContextEditorDialog } from './ContextEditorDialog.jsx';
import { ContextItems } from './ContextItems.jsx';
import { ContextRefineDialog } from './ContextRefineDialog.jsx';
import { BotSettingsPage } from './BotSettingsPage.jsx';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { McpSettings } from './McpSettings.jsx';
import { PluginsSettings } from './PluginsSettings.jsx';
import { ProfilesSettings } from './ProfilesSettings.jsx';
import { KeyboardShortcutSettings } from './KeyboardShortcuts.jsx';
import { LongTextField } from './LongTextField.jsx';
import { ProviderAdvancedSettings } from './ProviderAdvancedSettings.jsx';
import { RemoteSettings } from './RemoteSettings.jsx';
import { Overlay, Presence } from './Overlay.jsx';

const contextSortOptions = [
  { value: 'default', label: 'Default' },
  { value: 'tokens', label: 'Token size' },
  { value: 'created-desc', label: 'Created at (desc)' },
  { value: 'created-asc', label: 'Created at (asc)' },
  { value: 'name-asc', label: 'A-Z' },
  { value: 'name-desc', label: 'Z-A' },
];
// Web session: host/credential management stays in the desktop app; the paired
// browser session must not query or render those surfaces (2026-12-26).
const DESKTOP_ONLY_VIEWS = new Set([
  'list',
  'type',
  'provider',
  'model',
  'routers',
  'router',
  'context-folders',
  'context-folder',
  'mcp',
  'plugins',
  'aivax',
  'profiles',
  'about',
]);
const capabilityOptions = [
  { value: 'images', label: 'Images' },
  { value: 'video', label: 'Video' },
  { value: 'audio', label: 'Audio' },
  { value: 'pdfFiles', label: 'PDF files' },
];
const personalizationTabs = [
  ['personality', 'Personality'],
  ['theme', 'Theme'],
  ['background', 'Background'],
];

const personalityDescriptions = Object.freeze({
  none: 'Uses only Avi base instructions without an additional personality.',
  candid: 'Direct and encouraging, with clear feedback and concrete next steps.',
  cynical: 'Critical and dryly sarcastic, questioning weak assumptions without hostility.',
  friendly: 'Warm, supportive, and collaborative while remaining honest and direct.',
  pragmatic: 'Concise, factual, and focused on technical clarity and momentum.',
  quirky: 'Playful and imaginative, using memorable explanations without losing precision.',
});
const verbosityOptions = Object.freeze([
  { value: 'low', label: 'Low', description: 'Terse UX with minimal prose and only the context needed to act.' },
  { value: 'medium', label: 'Medium', description: 'Balanced detail for clear, actionable answers without unnecessary expansion.' },
  { value: 'high', label: 'High', description: 'Thorough responses for audits, teaching, and hand-offs without repetition or filler.' },
]);
const userFields = Object.freeze([
  { key: 'userName', label: 'User name', example: 'John McAffee' },
  { key: 'userProfession', label: 'User profession', example: 'IT Developer' },
  { key: 'userLocation', label: 'User location', example: 'United Kingdom' },
  { key: 'userPreferredLanguage', label: 'User preferred language', example: 'English' },
]);

function isInvalidJsonObject(value) {
  if (!value?.trim()) return false;
  try {
    const parsed = JSON.parse(value);
    return !parsed || typeof parsed !== 'object' || Array.isArray(parsed);
  } catch {
    return true;
  }
}

function ProviderField({ field, idPrefix, onChange, value }) {
  const id = `${idPrefix}-${field.id}`;

  return (
    <label
      className={classNames(
        'settings-field settings-field-wide',
        field.type === 'json' && 'settings-json-field',
      )}
      htmlFor={field.type === 'json' ? id : undefined}
    >
      <span>{field.label}</span>
      {field.type === 'json' ? (
        <LongTextField
          id={id}
          label={field.label}
          language="avi-json"
          value={value ?? ''}
          placeholder={field.placeholder ?? ''}
          invalid={isInvalidJsonObject(value)}
          describedBy={field.description ? `${id}-help` : undefined}
          onChange={onChange}
        />
      ) : field.type === 'select' ? (
        <select className="select"
          value={value ?? field.default ?? ''}
          onChange={(event) => onChange(event.target.value)}
        >
          {field.options.map((option) => (
            <option value={option.value} key={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input className="input"
          type={field.type === 'password' ? 'password' : 'text'}
          value={value ?? field.default ?? ''}
          placeholder={field.placeholder ?? ''}
          autoComplete={field.type === 'password' ? 'off' : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {field.description && <small id={`${id}-help`}>{field.description}</small>}
    </label>
  );
}

function MultiSelect({ label, onChange, options, values }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const selectedLabels = options
    .filter((option) => values.includes(option.value))
    .map((option) => option.label);

  useEffect(() => {
    if (!open) return undefined;

    const closeOnPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const closeOnKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnPointerDown);
    document.addEventListener('keydown', closeOnKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown);
      document.removeEventListener('keydown', closeOnKeyDown);
    };
  }, [open]);

  return (
    <div className="model-multiselect" ref={rootRef}>
      <button
        className="button model-multiselect-trigger"
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={classNames(!selectedLabels.length && 'placeholder')}>
          {selectedLabels.length ? selectedLabels.join(', ') : 'None selected'}
        </span>
        <ChevronDown size={14} />
      </button>
      <Presence when={open}>{() => (
        <DropdownMenu
          className="model-multiselect-menu"
          role="listbox"
          aria-label={label}
          aria-multiselectable="true"
        >
          {options.map((option) => {
            const selected = values.includes(option.value);
            return (
              <DropdownMenuItem
                key={option.value}
                active={selected}
                role="option"
                aria-selected={selected}
                icon={<span className="model-multiselect-check">{selected && <Check size={13} />}</span>}
                onClick={() => onChange(selected
                  ? values.filter((value) => value !== option.value)
                  : [...values, option.value])}
              >
                {option.label}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenu>
      )}</Presence>
    </div>
  );
}

function sliderDefaultEffort(reasoning = []) {
  return reasoning.includes('medium') ? 'medium' : reasoning[0] ?? null;
}

function sliderIssue(levels, models) {
  if (!levels.length) return '';
  const modelsById = new Map(models.map((model) => [model.id, model]));
  const selections = new Map();
  for (const [index, level] of levels.entries()) {
    if (!level.modelId) return `Choose a model for level ${index + 1}.`;
    const model = modelsById.get(level.modelId);
    const effort = level.reasoningEffort ?? sliderDefaultEffort(model?.reasoning);
    const key = JSON.stringify([level.modelId, effort]);
    if (selections.has(key)) {
      return `Levels ${selections.get(key)} and ${index + 1} match. Change the model or reasoning effort.`;
    }
    selections.set(key, index + 1);
  }
  if (levels.length < intelligenceLevelLimits.min) {
    return `Add at least ${intelligenceLevelLimits.min} levels or remove all levels.`;
  }
  return '';
}

export function DefaultModelField({
  description,
  slider = false,
  label,
  models,
  onChange,
  required = false,
  value,
}) {
  const selectedModel = models.find((model) => model.id === value?.modelId) ?? null;
  const supportedReasoning = Array.isArray(selectedModel?.reasoning)
    ? selectedModel.reasoning
    : [];
  const modelsByProvider = models.reduce((groups, model) => {
    const providerId = model.providerId ?? '';
    const group = groups.get(providerId);
    if (group) {
      group.models.push(model);
    } else {
      groups.set(providerId, {
        label: model.providerName ?? providerId,
        models: [model],
      });
    }
    return groups;
  }, new Map());
  const controls = (
      <div className="default-model-row">
        <select className="select"
          aria-label={slider ? `${label} model` : label}
          aria-invalid={slider && !value?.modelId}
          title={slider ? selectedModel?.name ?? value?.modelId : undefined}
          value={value?.modelId ?? ''}
          onChange={(event) => {
            const model = models.find((item) => item.id === event.target.value);
            onChange(model ? {
              modelId: model.id,
              reasoningEffort: (Array.isArray(model.reasoning) ? model.reasoning : [])
                .includes(value?.reasoningEffort)
                ? value.reasoningEffort
                : null,
            } : null);
          }}
        >
          <option value="">{required ? 'Select a model' : 'None'}</option>
          {(slider || required) && value?.modelId && !selectedModel && (
            <option value={value.modelId}>{value.modelId} (unavailable)</option>
          )}
          {[...modelsByProvider].map(([providerId, group]) => (
            <optgroup key={providerId} label={group.label}>
              {group.models.map((model) => (
                <option key={model.id} value={model.id}>{model.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <ReasoningSelect
          label={label}
          slider={slider}
          disabled={!selectedModel}
          efforts={supportedReasoning}
          value={value?.reasoningEffort}
          onChange={(reasoningEffort) => onChange({ ...value, reasoningEffort })}
        />
      </div>
  );
  if (slider) return controls;
  return (
    <div className="settings-field settings-field-wide default-model-field">
      <span>{label}</span>
      {controls}
      {description && <small>{description}</small>}
    </div>
  );
}

function ReasoningSelect({ label, slider, disabled, efforts, value, onChange }) {
  const defaultEffort = slider && sliderDefaultEffort(efforts);
  return (
    <select className="select"
      aria-label={`${label} reasoning effort`}
      disabled={disabled || (slider && !efforts.length && !value)}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">{defaultEffort ? `Default (${titleCaseEffort(defaultEffort)})` : 'Default reasoning'}</option>
      {slider && value && !efforts.includes(value) && (
        <option value={value}>{titleCaseEffort(value)} (unavailable)</option>
      )}
      {efforts.map((effort) => (
        <option key={effort} value={effort}>{slider ? titleCaseEffort(effort) : effort}</option>
      ))}
    </select>
  );
}

export function SettingsTabs({ id, label, tabs, value, onChange }) {
  function navigate(event, index) {
    const targets = {
      Home: 0,
      End: tabs.length - 1,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const next = tabs[targets[event.key]][0];
    onChange(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  }

  return (
    <div className="maintenance-tabs" role="tablist" aria-label={label}>
      {tabs.map(([tab, title], index) => (
        <button key={tab} id={`${id}-tab-${tab}`} type="button" role="tab"
          aria-selected={value === tab} aria-controls={`${id}-panel-${tab}`}
          tabIndex={value === tab ? 0 : -1}
          onClick={() => onChange(tab)} onKeyDown={(event) => navigate(event, index)}
        >{title}</button>
      ))}
    </div>
  );
}

function SettingsNavigationSeparator() {
  return <hr className="settings-navigation-separator" />;
}

function ActionMenu({
  disabled = false,
  label,
  items,
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    const closeOnPointerDown = (event) => {
      if (buttonRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const closeOnKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const close = () => setOpen(false);
    const focusFrame = requestAnimationFrame(() => {
      menuRef.current?.querySelector('button')?.focus();
    });
    document.addEventListener('mousedown', closeOnPointerDown);
    document.addEventListener('keydown', closeOnKeyDown);
    window.addEventListener('resize', close);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener('mousedown', closeOnPointerDown);
      document.removeEventListener('keydown', closeOnKeyDown);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        className={classNames('icon-button', 'tiny', open && 'active')}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            setOpen(false);
            return;
          }
          const rect = buttonRef.current.getBoundingClientRect();
          const estimatedHeight = items.length * 34 + 12;
          setPosition({
            top: rect.bottom + estimatedHeight + 8 > window.innerHeight
              ? Math.max(8, rect.top - estimatedHeight - 4)
              : rect.bottom + 4,
            left: Math.max(8, rect.right - 184),
          });
          setOpen(true);
        }}
      >
        <Ellipsis size={16} />
      </button>
      <Presence when={open && position}>{(position) => createPortal(
        <div
          ref={menuRef}
          className="settings-action-menu"
          style={position}
          role="menu"
          onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
            event.preventDefault();
            const buttons = [...menuRef.current.querySelectorAll('button:not(:disabled)')];
            const currentIndex = buttons.indexOf(document.activeElement);
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            buttons[(currentIndex + direction + buttons.length) % buttons.length]?.focus();
          }}
        >
          <DropdownMenu className="settings-row-menu">
            {items.map((item) => (
              <DropdownMenuItem
                key={item.label}
                className={item.danger ? 'danger' : undefined}
                icon={item.icon}
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenu>
        </div>,
        document.body,
      )}</Presence>
    </>
  );
}

export function SettingsPage({
  folderMode = false,
  homeFolder = null,
  conversations = [],
  onOpenThread,
  onStartThread,
  onThreadsChange,
  providers,
  providerTypes,
  tuning,
  models,
  defaultModels,
  initialContextFolder = null,
  initialView = null,
  appearance,
  backgroundUrl,
  pluginCatalog = {},
  desktop,
  updateState = null,
  onAppearanceChange,
  onCreateTheme,
  onBackgroundSelect,
  onBackgroundRemove,
  onDesktopChange,
  onClose,
  onSave,
  onRemove,
  onModelsChange,
  onRoutersChange,
  onSaveDefaultModels,
  onSaveTuning,
}) {
  const isWeb = window.chatApp?.restrictedBrowser === true;
  const [view, setView] = useState(() => {
    const requestedView = initialView ?? (initialContextFolder ? 'context-folder' : folderMode ? 'folder-list' : 'general');
    return isWeb && DESKTOP_ONLY_VIEWS.has(requestedView) ? 'desktop-only' : requestedView;
  });
  useEffect(() => {
    if (isWeb && DESKTOP_ONLY_VIEWS.has(view)) setView('desktop-only');
  }, [isWeb, view]);
  const [shortcutFooter, setShortcutFooter] = useState(null);
  const [botFooter, setBotFooter] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [providerDraft, setProviderDraft] = useState(null);
  const [routers, setRouters] = useState([]);
  const [routerDraft, setRouterDraft] = useState(null);
  const [routersLoading, setRoutersLoading] = useState(false);
  const [modelDraft, setModelDraft] = useState(null);
  const [modelIndex, setModelIndex] = useState(-1);
  const [modelAutoFill, setModelAutoFill] = useState({ status: 'idle' });
  const modelAutoFillPending = useRef(false);
  const modelAutoFillRequest = useRef(0);
  const [modelCatalogContext, setModelCatalogContext] = useState(null);
  const [contextPresetOpen, setContextPresetOpen] = useState(false);
  const contextPresetRef = useRef(null);
  const [aivaxProviderLocked, setAivaxProviderLocked] = useState(false);
  const [aivaxMemoryActive, setAivaxMemoryActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updateAction, setUpdateAction] = useState(null);
  const [updateError, setUpdateError] = useState('');
  const updateBusy = Boolean(updateAction) || ['checking', 'downloading', 'installing'].includes(updateState?.status);
  const [error, setError] = useState('');
  const [providerListMessage, setProviderListMessage] = useState('');
  const [providerImportOpen, setProviderImportOpen] = useState(false);
  const [providerImportDialog, setProviderImportDialog] = useState(null);
  const [providerShareDialog, setProviderShareDialog] = useState(null);
  const providerImportRef = useRef(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelScanDialog, setModelScanDialog] = useState(null);
  const modelMenuRef = useRef(null);
  const [contextFolders, setContextFolders] = useState([]);
  const [selectedContextFolder, setSelectedContextFolder] = useState(initialContextFolder);
  const [contextFolder, setContextFolder] = useState(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextTab, setContextTab] = useState('instruction');
  const [contextQuery, setContextQuery] = useState('');
  const [contextSort, setContextSort] = useState('default');
  const [contextReload, setContextReload] = useState(0);
  const [contextCreateDialog, setContextCreateDialog] = useState(null);
  const [contextEditor, setContextEditor] = useState(null);
  const [contextRefine, setContextRefine] = useState(null);
  const [mcpNavigation, setMcpNavigation] = useState(null);
  const [providerState, setProviderState] = useState(null);
  const providerStateRequest = useRef(0);
  const [providerAuthInput, setProviderAuthInput] = useState({ sessionId: '', value: '' });
  const [copiedProviderValue, setCopiedProviderValue] = useState('');
  const [settingsQuery, setSettingsQuery] = useState('');
  const [previewScheme, setPreviewScheme] = useState(appearance.scheme);
  const [personalizationTab, setPersonalizationTab] = useState('personality');
  const [tuningDraft, setTuningDraft] = useState(tuning);
  const [defaultModelsDraft, setDefaultModelsDraft] = useState(defaultModels);
  const [defaultModelsSaved, setDefaultModelsSaved] = useState(false);
  const [modelsTab, setModelsTab] = useState('auxiliary');
  const [modelRuleKeys, setModelRuleKeys] = useState(() => (defaultModels?.rules ?? []).map(() => crypto.randomUUID()));
  const modelTabs = [['auxiliary', 'Auxiliar models'], ['subagents', 'Sub-agents'], ['rules', 'Rules'], ['slider', 'Model slider']];
  const modelRules = defaultModelsDraft?.rules ?? [];
  const invalidModelRules = modelRules.some((rule, index) => (
    !rule.modelId.trim() || !rule.instructions.trim()
    || !['main', 'bot', 'subagent', 'all'].includes(rule.role)
    || modelRules.some((other, otherIndex) => otherIndex < index
      && other.modelId.trim() === rule.modelId.trim() && other.role === rule.role)
  ));
  const updateModelRule = (index, changes) => {
    setDefaultModelsSaved(false);
    setDefaultModelsDraft((current) => ({
      ...current,
      rules: current.rules.map((rule, ruleIndex) => ruleIndex === index ? { ...rule, ...changes } : rule),
    }));
  };
  const levels = defaultModelsDraft?.intelligence?.levels ?? [];
  const levelError = view === 'default-models' ? sliderIssue(levels, models) : '';
  const [levelDrag, setLevelDrag] = useState(null);
  const changeLevels = (nextLevels) => {
    setDefaultModelsSaved(false);
    setDefaultModelsDraft((current) => ({ ...current, intelligence: { levels: nextLevels } }));
  };
  const moveIntelligenceLevel = (from, to) => {
    if (to < 0 || to >= levels.length || from === to) return;
    const reordered = [...levels];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    changeLevels(reordered);
  };
  const [tuningSaved, setTuningSaved] = useState(false);
  const [terminalShells, setTerminalShells] = useState(null);
  const [terminalShellError, setTerminalShellError] = useState('');
  const [terminalShellLoadAttempt, setTerminalShellLoadAttempt] = useState(0);
  const selectedProvider = providers.find((provider) => provider.id === selectedId) ?? null;
  const selectedType = providerTypes.find((type) => (
    type.id === (providerDraft?.interface ?? selectedProvider?.interface)
  ));
  const modelIdFields = (selectedType?.modelFields ?? [])
    .filter((field) => field.placement === 'modelId' && field.type === 'select');
  // Saved type fields can change how a managed provider connects, such as its authentication mode.
  const savedProviderFields = selectedProvider
    ? JSON.stringify([
        selectedProvider.interface,
        ...(providerTypes.find((type) => type.id === selectedProvider.interface)?.fields ?? [])
          .map((field) => selectedProvider[field.id] ?? null),
      ])
    : '';
  const selectedTerminalShell = terminalShells?.find(
    (shell) => shell.id === tuningDraft?.terminalShell,
  );
  const personalities = [
    { id: 'none', name: 'None', description: personalityDescriptions.none },
    ...Object.entries(personalityDescriptions)
      .filter(([id]) => id !== 'none')
      .map(([id, description]) => ({ id, name: `${id[0].toUpperCase()}${id.slice(1)}`, description })),
    ...(pluginCatalog.personalities ?? []).filter((personality) => (
      personality?.id && !Object.hasOwn(personalityDescriptions, personality.id)
    )),
  ];
  const activePersonality = personalities.find(
    (personality) => personality.id === (tuningDraft.personality ?? 'none'),
  ) ?? personalities[0];
  const activeVerbosity = verbosityOptions.find(
    (option) => option.value === (tuningDraft.verbosity ?? 'medium'),
  ) ?? verbosityOptions[1];

  useEffect(() => {
    if (!providerImportOpen) return undefined;

    const closeOnPointerDown = (event) => {
      if (!providerImportRef.current?.contains(event.target)) setProviderImportOpen(false);
    };
    const closeOnKeyDown = (event) => {
      if (event.key === 'Escape') setProviderImportOpen(false);
    };
    document.addEventListener('pointerdown', closeOnPointerDown);
    document.addEventListener('keydown', closeOnKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown);
      document.removeEventListener('keydown', closeOnKeyDown);
    };
  }, [providerImportOpen]);

  useEffect(() => {
    if (!modelMenuOpen) return undefined;

    const closeOnPointerDown = (event) => {
      if (!modelMenuRef.current?.contains(event.target)) setModelMenuOpen(false);
    };
    const closeOnKeyDown = (event) => {
      if (event.key === 'Escape') setModelMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOnPointerDown);
    document.addEventListener('keydown', closeOnKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown);
      document.removeEventListener('keydown', closeOnKeyDown);
    };
  }, [modelMenuOpen]);

  useEffect(() => {
    if (!contextPresetOpen) return undefined;

    const closeOnPointerDown = (event) => {
      if (!contextPresetRef.current?.contains(event.target)) setContextPresetOpen(false);
    };
    const closeOnKeyDown = (event) => {
      if (event.key === 'Escape') setContextPresetOpen(false);
    };
    document.addEventListener('pointerdown', closeOnPointerDown);
    document.addEventListener('keydown', closeOnKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown);
      document.removeEventListener('keydown', closeOnKeyDown);
    };
  }, [contextPresetOpen]);

  useEffect(() => {
    if (isWeb || view !== 'routers') return undefined;
    let cancelled = false;
    setRoutersLoading(true);
    setError('');
    window.chatApp.routers.list()
      .then((items) => {
        if (!cancelled) setRouters(items);
      })
      .catch((nextError) => {
        if (!cancelled) setError(nextError instanceof Error ? nextError.message : String(nextError));
      })
      .finally(() => {
        if (!cancelled) setRoutersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isWeb, view]);

  useEffect(() => {
    if (isWeb || view !== 'context-folders') return undefined;
    let cancelled = false;
    setContextLoading(true);
    setError('');
    window.chatApp.context.folders()
      .then((folders) => {
        if (!cancelled) setContextFolders(folders);
      })
      .catch((nextError) => {
        if (!cancelled) {
          setError(nextError instanceof Error ? nextError.message : String(nextError));
        }
      })
      .finally(() => {
        if (!cancelled) setContextLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isWeb, view]);

  useEffect(() => {
    if (view !== 'general') return undefined;
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      if (!cancelled) {
        setTerminalShells([]);
        setTerminalShellError('The shell detector did not respond within 10 seconds.');
      }
    }, 10_000);
    setTerminalShells(null);
    setTerminalShellError('');
    Promise.resolve()
      .then(() => window.chatApp.tuning.shells())
      .then((shells) => {
        if (!cancelled) setTerminalShells(shells);
      })
      .catch((nextError) => {
        if (!cancelled) {
          setTerminalShells([]);
          setTerminalShellError(nextError instanceof Error ? nextError.message : String(nextError));
        }
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [view, terminalShellLoadAttempt]);

  useEffect(() => {
    if (isWeb || view !== 'context-folder' || !selectedContextFolder) return undefined;
    let cancelled = false;
    setContextLoading(true);
    setError('');
    const folderRequest = folderMode && selectedContextFolder.path === homeFolder.path
      ? window.chatApp.context.folders().then((folders) => {
        const globalFolder = folders.find((folder) => folder.name === 'Global');
        if (!globalFolder) throw new Error('Global context folder is unavailable.');
        return window.chatApp.context.folder(globalFolder.path);
      })
      : window.chatApp.context.folder(selectedContextFolder.path);
    folderRequest
      .then((folder) => {
        if (!cancelled) setContextFolder(folder);
      })
      .catch((nextError) => {
        if (!cancelled) {
          setError(nextError instanceof Error ? nextError.message : String(nextError));
        }
      })
      .finally(() => {
        if (!cancelled) setContextLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [contextReload, folderMode, homeFolder?.path, isWeb, selectedContextFolder, view]);

  useEffect(() => {
    if (isWeb || view !== 'list' || !providers.some((provider) => provider.id === 'aivax')) return undefined;
    let active = true;
    window.chatApp.providers.state('aivax')
      .then((state) => {
        if (active) setAivaxProviderLocked(state.removable === false);
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      });
    return () => {
      active = false;
    };
  }, [isWeb, providers, view]);

  useEffect(() => {
    if (isWeb || view !== 'tuning') return undefined;
    let active = true;
    window.chatApp.aivax.state()
      .then((state) => {
        if (active) {
          setAivaxMemoryActive(Boolean(
            state.connected && state.settings?.memoryEnabled && state.settings.memoryCollectionId,
          ));
        }
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      });
    return () => {
      active = false;
    };
  }, [isWeb, view]);

  useEffect(() => {
    if (isWeb || !selectedProvider) {
      setProviderState(null);
      return undefined;
    }
    let active = true;
    const request = ++providerStateRequest.current;
    setProviderState(null);
    setCopiedProviderValue('');
    window.chatApp.providers.state(selectedProvider.id)
      .then((status) => {
        if (active && request === providerStateRequest.current) setProviderState(status);
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      });
    return () => {
      active = false;
    };
  }, [isWeb, selectedProvider?.id, savedProviderFields]);

  async function runProviderMutation(mutation) {
    setBusy(true);
    setError('');
    try {
      return await mutation();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function runProviderAction(action, input) {
    // Connection state fetched before this action started must not replace the action's result.
    providerStateRequest.current += 1;
    setBusy(true);
    setError('');
    try {
      const result = await window.chatApp.providers.action({
        providerId: selectedProvider.id,
        action,
        input,
      });
      setProviderAuthInput({ sessionId: '', value: '' });
      setProviderState(result?.state ?? result);
      if (result?.followUp) {
        try {
          const completed = await window.chatApp.providers.action({
            providerId: selectedProvider.id,
            action: result.followUp.action,
            input: result.followUp.input,
          });
          setProviderState(completed?.state ?? completed);
        } catch (nextError) {
          setProviderState(await window.chatApp.providers.state(selectedProvider.id));
          throw nextError;
        }
      }
      await onModelsChange();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      // A failed action can end a pending sign-in, so show the provider's current connection state.
      try {
        setProviderState(await window.chatApp.providers.state(selectedProvider.id));
      } catch {
        // Keep the previous state; the action error is already shown.
      }
    } finally {
      setBusy(false);
    }
  }

  async function shareProvider(includeApiKey) {
    const sharedProvider = structuredClone(providerShareDialog);
    if (!includeApiKey) delete sharedProvider.apiKey;
    await navigator.clipboard.writeText(JSON.stringify(sharedProvider, null, 2));
    setProviderShareDialog(null);
    setProviderListMessage(
      `Provider "${providerShareDialog.name}" copied to the clipboard ${includeApiKey ? 'with' : 'without'} its API key.`,
    );
  }

  async function reviewProviderImport(json, source) {
    if (!json.trim()) throw new Error('The provider JSON is empty.');
    let importedProvider;
    try {
      importedProvider = JSON.parse(json);
    } catch {
      throw new Error('The provider import does not contain valid JSON.');
    }
    if (!importedProvider || typeof importedProvider !== 'object' || Array.isArray(importedProvider)) {
      throw new Error('The shared JSON must contain one provider.');
    }
    const provider = await window.chatApp.providers.normalize({
      ...importedProvider,
      id: crypto.randomUUID(),
    });
    setProviderImportDialog({
      mode: 'review',
      provider,
      providerType: providerTypes.find((type) => type.id === provider.interface),
      source,
    });
  }

  function startProviderCreation(interfaceId) {
    const type = providerTypes.find((item) => item.id === interfaceId);
    const provider = {
      id: crypto.randomUUID(),
      name: type?.defaultName ?? '',
      baseUrl: '',
      interface: interfaceId,
      apiKey: '',
      ...Object.fromEntries((type?.fields ?? []).map((field) => [
        field.id,
        field.default ?? '',
      ])),
      enabled: true,
      models: [],
    };
    setSelectedId(provider.id);
    setProviderDraft(provider);
    setError('');
    setView('provider');
  }

  function openModelEditor(index) {
    const model = selectedProvider?.models[index];
    if (!model) return;
    setModelIndex(index);
    modelAutoFillPending.current = false;
    const request = ++modelAutoFillRequest.current;
    setModelAutoFill({ status: 'idle' });
    setModelCatalogContext(null);
    setContextPresetOpen(false);
    setModelDraft({
      ...structuredClone(model),
      instanceId: model.instanceId ?? model.id,
    });
    setError('');
    setView('model');
    window.chatApp.models.metadata(model.id)
      .then((metadata) => {
        if (request === modelAutoFillRequest.current) setModelCatalogContext(metadata?.context ?? null);
      })
      .catch(() => {});
  }

  function openNewModelEditor(id = '') {
    setModelMenuOpen(false);
    setModelIndex(-1);
    setModelDraft({
      id,
      instanceId: crypto.randomUUID(),
      name: '',
      enabled: true,
      capabilities: { images: false, video: false, audio: false, pdfFiles: false },
      context: { input: '', output: '' },
      reasoning: [],
    });
    setError('');
    setView('model');
    setModelCatalogContext(null);
    setContextPresetOpen(false);
    modelAutoFillPending.current = true;
    modelAutoFillRequest.current += 1;
    setModelAutoFill({ status: 'idle' });
    autoFillModel(id);
  }

  async function autoFillModel(id) {
    const name = id.trim();
    if (!name) return;
    modelAutoFillPending.current = false;
    const request = ++modelAutoFillRequest.current;
    setModelAutoFill({ status: 'loading' });
    try {
      const metadata = await window.chatApp.models.metadata(name);
      if (request !== modelAutoFillRequest.current) return;
      setModelCatalogContext(metadata?.context ?? null);
      if (!metadata) {
        setModelAutoFill({ status: 'missing', message: `"${name}" was not found in the AIVAX model catalog.` });
        return;
      }
      setModelDraft((current) => current && {
        ...current,
        name: metadata.name,
        capabilities: metadata.capabilities,
        reasoning: metadata.reasoning,
        context: {
          input: metadata.context.input ?? current.context.input,
          output: metadata.context.output ?? current.context.output,
        },
      });
      setModelAutoFill({ status: 'found', message: `Filled from ${metadata.id}. Review the values before saving.` });
    } catch (nextError) {
      if (request !== modelAutoFillRequest.current) return;
      setModelAutoFill({
        status: 'error',
        message: nextError instanceof Error ? nextError.message : String(nextError),
      });
    }
  }

  async function scanProviderModels() {
    const requestId = crypto.randomUUID();
    setModelMenuOpen(false);
    setModelScanDialog({ requestId, status: 'loading', models: [], filter: '', error: '' });
    try {
      const models = await window.chatApp.providers.availableModels(selectedProvider.id);
      setModelScanDialog((current) => current?.requestId === requestId
        ? { ...current, status: 'ready', models }
        : current);
    } catch (scanError) {
      setModelScanDialog((current) => current?.requestId === requestId
        ? {
            ...current,
            status: 'error',
            error: scanError instanceof Error ? scanError.message : String(scanError),
          }
        : current);
    }
  }

  function updateModelDraft(patch) {
    setModelDraft((current) => ({ ...current, ...patch }));
  }

  const pageTitle = {
    'folder-list': 'Folders',
    'folder-threads': `${selectedContextFolder?.name ?? ''} · Threads`,
    'folder-archive': `${selectedContextFolder?.name ?? ''} · Archive`,
    list: 'Providers',
    routers: 'Model routers',
    router: routerDraft?.name || 'New model router',
    type: 'Add provider',
    provider: providerDraft?.name || 'New provider',
    model: modelDraft?.name || (modelIndex < 0 ? 'New model' : 'Edit model'),
    'context-folders': 'Context',
    'context-folder': selectedContextFolder?.name || 'Context',
    mcp: mcpNavigation?.title || 'MCP servers',
    plugins: 'Plugins',
    remote: 'Remote control',
    aivax: 'AIVAX Features',
    maintenance: 'Maintenance',
    profiles: 'Profiles',
    bots: 'Bots',
    'default-models': 'Models',
    shortcuts: 'Keyboard shortcuts',
    general: 'General',
    tuning: 'Tuning',
    personalization: 'Personalization',
    about: 'About Avi',
    'desktop-only': 'Desktop only',
  }[view];
  const pageDescription = {
    'folder-list': 'Choose Global or a working folder to manage its servers, context, threads, and archive.',
    'folder-threads': selectedContextFolder?.displayPath || selectedContextFolder?.path || '',
    'folder-archive': 'Archived threads in this folder. Retention policies remain in Settings → Maintenance.',
    'desktop-only': 'These settings manage host credentials, profiles, and installed software, so they are available only in the desktop app.',
    list: 'Manage the connections and models available in chats.',
    routers: 'Route requests across an ordered set of available models.',
    router: 'Configure the routing mode and ordered model sequence.',
    type: 'Use a subscription you already have, or connect an API endpoint.',
    provider: selectedType
      ? `${selectedType.name} · ${selectedType.description}`
      : 'Configure this provider connection and its models.',
    model: `Configure the model exposed by ${selectedProvider?.name || 'this provider'}.`,
    'context-folders': 'Manage instructions, skills, workflows, and agents by folder.',
    'context-folder': selectedContextFolder?.displayPath || '',
    mcp: mcpNavigation?.description
      || 'Manage global and per-folder Model Context Protocol servers.',
    plugins: 'View trusted JavaScript plugins installed in Avi.',
    remote: 'Expose Avi orchestration through a local authenticated MCP server.',
    aivax: 'Add persistent memory, richer web tools, media generation, and semantic thread search through AIVAX.',
    maintenance: 'Manage archived conversations, storage cleanup, and semaphore permits.',
    profiles: 'Import and export profiles with their conversations, settings, and bots.',
    bots: 'Control new activations and review bot consumption.',
    'default-models': 'Configure model assignments, instructions, and the composer slider.',
    shortcuts: 'Customize shortcuts, desktop access, and plugin contributions.',
    general: 'Configure chat behavior and desktop integration.',
    tuning: 'Adjust context, tool execution, parallel work, and diagnostics.',
    personalization: 'Customize how Avi responds and how the app looks.',
    about: 'Project information, version, and links.',
  }[view];
  const showInlineBack = !['shortcuts', 'list', 'routers', 'context-folders', 'mcp', 'plugins', 'remote', 'aivax', 'maintenance', 'profiles', 'default-models', 'general', 'tuning', 'personalization', 'about'].includes(view)
    || (view === 'mcp' && Boolean(mcpNavigation?.onBack));

  return (
    <section className={classNames('settings-page', folderMode && 'folders-page')}>
      {folderMode ? (
        <FolderNavigation
          homeFolder={homeFolder}
          selectedFolder={selectedContextFolder}
          view={view}
          onSelectFolder={(folder) => {
            setSelectedContextFolder(folder);
            setContextFolder(null);
            setMcpNavigation(null);
            setError('');
            setView(folder ? 'folder-threads' : 'folder-list');
          }}
          onSelectView={(nextView) => {
            setView(nextView);
            setError('');
          }}
        />
      ) : (
      <aside className="settings-sidebar">
        <div className="settings-sidebar-titlebar" />
        <button className="settings-back" type="button" onClick={onClose}>
          <ArrowLeft size={15} />
          Back to app
        </button>
        <div className="settings-search">
          <Search size={14} />
          <input
            type="search"
            value={settingsQuery}
            aria-label="Search settings"
            placeholder="Search settings..."
            onChange={(event) => setSettingsQuery(event.target.value.toLowerCase())}
          />
        </div>
        <nav className="settings-navigation" aria-label="Settings sections">
          {(!settingsQuery || 'general reasoning traces permission message delivery shell terminal background tray login logon'.includes(settingsQuery)) && (
            <button
              className={view === 'general' ? 'active' : undefined}
              type="button"
              aria-current={view === 'general' ? 'page' : undefined}
              onClick={() => {
                setView('general');
                setError('');
                setTuningSaved(false);
              }}
            >
              <Boxes size={16} />
              General
            </button>
          )}
          {(!settingsQuery || 'tuning compaction context discovery skills memory hints passive tools output terminal timeout sub-agents quick chat instructions diagnostics logging logs'.includes(settingsQuery)) && (
            <button
              className={view === 'tuning' ? 'active' : undefined}
              type="button"
              aria-current={view === 'tuning' ? 'page' : undefined}
              onClick={() => {
                setView('tuning');
                setError('');
                setTuningSaved(false);
              }}
            >
              <SlidersHorizontal size={16} />
              Tuning
            </button>
          )}
          {(!settingsQuery || 'personalization personality user name profession location preferred language open values sensitive data verbosity response detail low medium high terse balanced verbose audit teaching hand-off theme themes color mode color scheme sidebar transparency light dark monokai absolute code goblin axion github catppuccin latte mocha solarized nord tokyo night darcula intellij jetbrains preview chat background image image fit image position cover fit pattern centered right left blend mode opacity'.includes(settingsQuery)) && (
            <button
              className={view === 'personalization' ? 'active' : undefined}
              type="button"
              aria-current={view === 'personalization' ? 'page' : undefined}
              onClick={() => {
                setView('personalization');
                setPreviewScheme(appearance.scheme);
                setError('');
                setTuningSaved(false);
              }}
            >
              <Palette size={16} />
              Personalization
            </button>
          )}
          {(!settingsQuery || 'keyboard shortcuts hotkeys'.includes(settingsQuery)) && (
            <button type="button" className={view === 'shortcuts' ? 'active' : undefined} aria-current={view === 'shortcuts' ? 'page' : undefined} onClick={() => setView('shortcuts')}>
              <Keyboard size={16} /> Keyboard shortcuts
            </button>
          )}

          <SettingsNavigationSeparator />
          <span>Models</span>
          {!isWeb && (!settingsQuery || 'models providers api'.includes(settingsQuery)) && (
            <button
              className={['list', 'type', 'provider', 'model'].includes(view) ? 'active' : undefined}
              type="button"
              aria-current={['list', 'type', 'provider', 'model'].includes(view) ? 'page' : undefined}
              onClick={() => {
                setView('list');
                setSelectedId(null);
                setProviderDraft(null);
                setModelDraft(null);
                setError('');
              }}
            >
              <Server size={16} />
              Providers
            </button>
          )}
          {!isWeb && (!settingsQuery || 'models routers routing fallback round robin ordered'.includes(settingsQuery)) && (
            <button
              className={['routers', 'router'].includes(view) ? 'active' : undefined}
              type="button"
              aria-current={['routers', 'router'].includes(view) ? 'page' : undefined}
              onClick={() => {
                setView('routers');
                setRouterDraft(null);
                setError('');
              }}
            >
              <Workflow size={16} />
              Routers
            </button>
          )}
          {(!settingsQuery || 'models default auxiliary supervision quick chat sub-agent orchestration fallback reasoning compactation compression rules instructions slider'.includes(settingsQuery)) && (
            <button
              className={view === 'default-models' ? 'active' : undefined}
              type="button"
              aria-current={view === 'default-models' ? 'page' : undefined}
              onClick={() => {
                setView('default-models');
                setError('');
                setDefaultModelsSaved(false);
              }}
            >
              <Network size={16} />
              Models
            </button>
          )}
          {!isWeb && (!settingsQuery || 'context instructions skills workflows agents'.includes(settingsQuery)) && (
            <button
              className={view.startsWith('context-') ? 'active' : undefined}
              type="button"
              aria-current={view.startsWith('context-') ? 'page' : undefined}
              onClick={() => {
                setView('context-folders');
                setSelectedContextFolder(null);
                setContextFolder(null);
                setError('');
              }}
            >
              <FolderCog size={16} />
              Context
            </button>
          )}
          {!isWeb && (!settingsQuery || 'mcp servers integrations tools'.includes(settingsQuery)) && (
            <button
              className={view === 'mcp' ? 'active' : undefined}
              type="button"
              aria-current={view === 'mcp' ? 'page' : undefined}
              onClick={() => {
                setView('mcp');
                setError('');
              }}
            >
              <RadioTower size={16} />
              MCP Servers
            </button>
          )}
          {!isWeb && (!settingsQuery || 'plugins extensions javascript themes personalities tools'.includes(settingsQuery)) && (
            <button
              className={view === 'plugins' ? 'active' : undefined}
              type="button"
              aria-current={view === 'plugins' ? 'page' : undefined}
              onClick={() => { setView('plugins'); setError(''); }}
            >
              <Boxes size={16} />
              Plugins
            </button>
          )}

          <SettingsNavigationSeparator />
          {!isWeb && (!settingsQuery || 'aivax features memory account balance plan web search fetch semantic thread rag collection index image audio speech tts generation enhancements fast compress name smart approve'.includes(settingsQuery)) && (
            <button
              className={view === 'aivax' ? 'active' : undefined}
              type="button"
              aria-current={view === 'aivax' ? 'page' : undefined}
              onClick={() => {
                setView('aivax');
                setError('');
              }}
            >
              <Sparkles size={16} />
              AIVAX Features
            </button>
          )}

          <SettingsNavigationSeparator />

          {(!settingsQuery || 'remote control mcp http api key bearer token port'.includes(settingsQuery)) && (
            <button
              className={view === 'remote' ? 'active' : undefined}
              type="button"
              aria-current={view === 'remote' ? 'page' : undefined}
              onClick={() => {
                setView('remote');
                setError('');
              }}
            >
              <Globe2 size={16} />
              Remote control
            </button>
          )}
          {(!settingsQuery || 'bots activation settings statistics consumption schedule'.includes(settingsQuery)) && (
            <button type="button" className={view === 'bots' ? 'active' : undefined}
              aria-current={view === 'bots' ? 'page' : undefined} onClick={() => { setView('bots'); setError(''); }}>
              <Workflow size={16} />Bots
            </button>
          )}
          {(!settingsQuery || 'maintenance archive archived conversations retention cleanup restore storage semaphores permits'.includes(settingsQuery)) && (
            <button
              className={view === 'maintenance' ? 'active' : undefined}
              type="button"
              aria-current={view === 'maintenance' ? 'page' : undefined}
              onClick={() => {
                setView('maintenance');
                setError('');
              }}
            >
              <Wrench size={16} />
              Maintenance
            </button>
          )}
          {!isWeb && (!settingsQuery || 'profiles profile import export backup transfer accounts'.includes(settingsQuery)) && (
            <button
              className={view === 'profiles' ? 'active' : undefined}
              type="button"
              aria-current={view === 'profiles' ? 'page' : undefined}
              onClick={() => {
                setView('profiles');
                setError('');
              }}
            >
              <UserRound size={16} />
              Profiles
            </button>
          )}

          <SettingsNavigationSeparator />
          {!isWeb && (!settingsQuery || 'about avi version website github repository project'.includes(settingsQuery)) && (
            <button
              className={view === 'about' ? 'active' : undefined}
              type="button"
              aria-current={view === 'about' ? 'page' : undefined}
              onClick={() => {
                setView('about');
                setError('');
              }}
            >
              <Info size={16} />
              About
            </button>
          )}
          {isWeb && (!settingsQuery || 'desktop only browser web host credentials access keys pairing updates software'.includes(settingsQuery)) && (
            <button
              className={view === 'desktop-only' ? 'active' : undefined}
              type="button"
              aria-current={view === 'desktop-only' ? 'page' : undefined}
              onClick={() => {
                setView('desktop-only');
                setError('');
              }}
            >
              <Info size={16} />
              Desktop only
            </button>
          )}
        </nav>
      </aside>
      )}

      <main className="settings-main">
        <header className="settings-page-header">
          <div>
            {showInlineBack && (!folderMode || (view === 'mcp' && mcpNavigation?.onBack)) && (
              <button
                className="settings-inline-back"
                type="button"
                onClick={() => {
                  if (view === 'mcp') {
                    mcpNavigation.onBack();
                    return;
                  }
                  if (view === 'context-folder') {
                    setView('context-folders');
                    setSelectedContextFolder(null);
                    setContextFolder(null);
                    setError('');
                    return;
                  }
                  if (view === 'model') {
                    setView('provider');
                    setModelDraft(null);
                    setModelIndex(-1);
                    setError('');
                    return;
                  }
                  if (view === 'router') {
                    setView('routers');
                    setRouterDraft(null);
                    setError('');
                    return;
                  }
                  setView('list');
                  setSelectedId(null);
                  setProviderDraft(null);
                  setModelDraft(null);
                  setModelIndex(-1);
                  setError('');
                }}
              >
                <ArrowLeft size={14} />
                {view === 'mcp'
                  ? mcpNavigation.backLabel
                  : view === 'context-folder'
                    ? 'Back to folders'
                    : view === 'model'
                      ? 'Back to provider'
                      : view === 'router'
                        ? 'Back to routers'
                        : 'Back'}
              </button>
            )}
            <div className="settings-page-title-row">
              <div>
                <h2>{pageTitle}</h2>
                <p>{pageDescription}</p>
              </div>
              {view === 'list' && (
                <div className="settings-add-provider-group" ref={providerImportRef}>
                  <span className="button-group">
                    <button
                      className="button primary"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setView('type');
                        setError('');
                        setProviderListMessage('');
                      }}
                    >
                      <Plus size={14} />
                      Add provider
                    </button>
                    <button
                      className="button primary"
                      type="button"
                      disabled={busy}
                      aria-label="More provider actions"
                      aria-haspopup="menu"
                      aria-expanded={providerImportOpen}
                      onClick={() => setProviderImportOpen((open) => !open)}
                    >
                      <ChevronDown size={14} />
                    </button>
                  </span>
                  <Presence when={providerImportOpen}>{() => (
                    <DropdownMenu className="settings-add-provider-menu" role="menu">
                      <DropdownMenuItem
                        icon={<ClipboardPaste size={14} />}
                        role="menuitem"
                        onClick={() => {
                          setProviderImportOpen(false);
                          setProviderListMessage('');
                          setError('');
                          setProviderImportDialog({ mode: 'json', json: '' });
                        }}
                      >
                        Import
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon={<Link size={14} />}
                        role="menuitem"
                        onClick={() => {
                          setProviderImportOpen(false);
                          setProviderListMessage('');
                          setError('');
                          setProviderImportDialog({ mode: 'url', url: '' });
                        }}
                      >
                        Import from URL
                      </DropdownMenuItem>
                    </DropdownMenu>
                  )}</Presence>
                </div>
              )}
              {view === 'routers' && (
                <button
                  className="button primary settings-add-provider"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setRouterDraft({
                      id: `@${crypto.randomUUID()}`,
                      name: '',
                      mode: 'fallback',
                      models: [],
                    });
                    setError('');
                    setView('router');
                  }}
                >
                  <Plus size={14} />
                  Add router
                </button>
              )}
              {view === 'context-folder' && contextFolder && (
                <button
                  className="button primary settings-add-provider"
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    const group = contextFolder.groups.find((item) => item.id === contextTab)
                      ?? contextFolder.groups[0];
                    setError('');
                    setBusy(true);
                    try {
                      const aivax = await window.chatApp.aivax.state();
                      if (!aivax.connected) {
                        throw new Error('Refine requires AIVAX. Connect an AIVAX account in Settings → AIVAX first.');
                      }
                      if (contextFolder.itemCount === 0) throw new Error('There is no context to refine.');
                      setContextRefine({
                        title: group.title,
                        scope: selectedContextFolder?.name ?? 'Context',
                        items: group.items.map((item) => ({ ...item, kind: group.id })),
                        allItems: contextFolder.groups.flatMap((item) => (
                          item.items.map((entry) => ({ ...entry, kind: item.id }))
                        )),
                      });
                    } catch (nextError) {
                      setError(nextError instanceof Error ? nextError.message : String(nextError));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Sparkles size={14} />
                  Refine
                </button>
              )}
              {view === 'mcp' && mcpNavigation?.onAction && (
                <button
                  className="button primary settings-add-provider"
                  type="button"
                  onClick={mcpNavigation.onAction}
                >
                  <Plus size={14} />
                  {mcpNavigation.actionLabel}
                </button>
              )}
            </div>
          </div>
        </header>

        <div className="settings-content">
          <div className="settings-content-inner">
            {view === 'list' && (
              <section className="settings-section">
                {(error || providerListMessage) && (
                  <div
                    className={classNames('settings-provider-notice', error && 'error')}
                    role={error ? 'alert' : 'status'}
                  >
                    {error || providerListMessage}
                  </div>
                )}
                <div className="settings-list-summary">
                  <span>{providers.length} {providers.length === 1 ? 'provider' : 'providers'}</span>
                  <span>{providers.filter((provider) => provider.enabled !== false).length} active</span>
                </div>
                <div className="settings-entity-list">
                  {providers.map((provider) => {
                    const enabled = provider.enabled !== false;
                    const type = providerTypes.find((item) => item.id === provider.interface);
                    return (
                      <article
                        className={classNames('settings-entity-row', !enabled && 'disabled')}
                        key={provider.id}
                      >
                        <button
                          className="settings-entity-main"
                          type="button"
                          onClick={() => {
                            setSelectedId(provider.id);
                            setProviderDraft(structuredClone(provider));
                            setError('');
                            setView('provider');
                          }}
                        >
                          <span className="settings-entity-icon">
                            {type?.icon === 'sparkles'
                              ? <Sparkles size={16} />
                              : <Server size={16} />}
                          </span>
                          <span className="settings-entity-copy">
                            <strong>{provider.name}</strong>
                            <small>
                              {type?.description ?? provider.interface}
                              {' · '}
                              {type?.models === 'managed'
                                ? 'Managed model catalog'
                                : `${provider.models.length} ${provider.models.length === 1 ? 'model' : 'models'
                                }`}
                            </small>
                          </span>
                          <span className={classNames('settings-status', enabled ? 'enabled' : 'disabled')}>
                            {enabled ? 'Active' : 'Disabled'}
                          </span>
                          <ArrowRight className="settings-entity-arrow" size={15} />
                        </button>
                        <ActionMenu
                          disabled={busy}
                          label={`Actions for ${provider.name}`}
                          items={[
                            {
                              label: 'Share',
                              icon: <Share2 size={14} />,
                              onClick: () => {
                                setProviderShareDialog(provider);
                                setProviderListMessage('');
                                setError('');
                              },
                            },
                            {
                              label: enabled ? 'Disable' : 'Enable',
                              icon: enabled ? <CircleOff size={14} /> : <CheckCircle2 size={14} />,
                              onClick: () => runProviderMutation(async () => {
                                const nextProviders = await onSave({ ...provider, enabled: !enabled });
                                const saved = nextProviders.find((item) => item.id === provider.id);
                                if (selectedId === provider.id && saved) {
                                  setProviderDraft(structuredClone(saved));
                                }
                              }),
                            },
                            !(provider.id === 'aivax' && aivaxProviderLocked) && {
                              label: 'Delete',
                              icon: <Trash2 size={14} />,
                              danger: true,
                              onClick: () => {
                                if (!window.confirm(
                                  `Delete provider "${provider.name}" and all of its models?`,
                                )) return;
                                runProviderMutation(async () => {
                                  await onRemove(provider.id);
                                  if (selectedId === provider.id) {
                                    setSelectedId(null);
                                    setProviderDraft(null);
                                    setView('list');
                                  }
                                });
                              },
                            },
                          ].filter(Boolean)}
                        />
                      </article>
                    );
                  })}
                  {providers.length === 0 && (
                    <div className="settings-empty settings-provider-empty">
                      <Server size={24} />
                      <strong>No providers configured</strong>
                      <span>Add a compatible API provider to make models available.</span>
                      <button className="button" type="button" onClick={() => setView('type')}>
                        <Plus size={14} />
                        Add provider
                      </button>
                    </div>
                  )}
                </div>
              </section>
            )}

            {view === 'routers' && (
              <section className="settings-section">
                {error && (
                  <div className="settings-provider-notice error" role="alert">{error}</div>
                )}
                <div className="settings-list-summary">
                  <span>{routers.length} {routers.length === 1 ? 'router' : 'routers'}</span>
                  <span>{routers.reduce((count, router) => count + router.models.length, 0)} routes</span>
                </div>
                <div className="settings-entity-list">
                  {routers.map((router) => (
                    <article className="settings-entity-row settings-router-row" key={router.id}>
                      <button
                        className="settings-entity-main"
                        type="button"
                        onClick={() => {
                          setRouterDraft(structuredClone(router));
                          setError('');
                          setView('router');
                        }}
                      >
                        <span className="settings-entity-icon"><Workflow size={16} /></span>
                        <span className="settings-entity-copy">
                          <strong>{router.name}</strong>
                          <small>
                            {{ 'round-robin': 'Round robin', fusion: 'Fusion' }[router.mode] ?? 'Fallback'}
                            {' · '}
                            {router.models.length} {router.models.length === 1 ? 'model' : 'models'}
                          </small>
                        </span>
                        <ArrowRight className="settings-entity-arrow" size={15} />
                      </button>
                      <button
                        className="icon-button danger"
                        type="button"
                        disabled={busy}
                        aria-label={`Delete ${router.name}`}
                        onClick={() => {
                          if (!window.confirm(`Delete model router "${router.name}"?`)) return;
                          runProviderMutation(async () => {
                            await window.chatApp.routers.remove(router.id);
                            const nextRouters = await window.chatApp.routers.list();
                            setRouters(nextRouters);
                            await onRoutersChange();
                          });
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </article>
                  ))}
                  {!routersLoading && routers.length === 0 && (
                    <div className="settings-empty settings-provider-empty">
                      <Workflow size={24} />
                      <strong>No model routers configured</strong>
                      <span>Add a router to combine models behind one selectable catalog entry.</span>
                      <button
                        className="button"
                        type="button"
                        onClick={() => {
                          setRouterDraft({
                            id: `@${crypto.randomUUID()}`,
                            name: '',
                            mode: 'fallback',
                            models: [],
                          });
                          setView('router');
                        }}
                      >
                        <Plus size={14} />
                        Add router
                      </button>
                    </div>
                  )}
                  {routersLoading && (
                    <div className="settings-empty" role="status">Loading model routers...</div>
                  )}
                </div>
              </section>
            )}

            {view === 'router' && routerDraft && (
              <section className="settings-router-detail settings-section">
                <div className="settings-section-card settings-form">
                  <label className="settings-field">
                    <span>Name</span>
                    <input className="input"
                      value={routerDraft.name}
                      required
                      placeholder="Reliable coding model"
                      onChange={(event) => setRouterDraft({
                        ...routerDraft,
                        name: event.target.value,
                      })}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Routing mode</span>
                    <select className="select"
                      value={routerDraft.mode}
                      onChange={(event) => setRouterDraft({
                        ...routerDraft,
                        mode: event.target.value,
                        models: (event.target.value === 'fusion') === (routerDraft.mode === 'fusion')
                          ? routerDraft.models
                          : [],
                      })}
                    >
                      <option value="fallback">Fallback</option>
                      <option value="round-robin">Round robin</option>
                      <option value="fusion">Fusion</option>
                    </select>
                    <small>
                      {{
                        'round-robin': 'Cycles through the configured models in order.',
                        fusion: 'A frontier lead plans, decides, and reviews; a cost-effective sidekick executes delegated work. Bots cannot use Fusion routers.',
                      }[routerDraft.mode] ?? 'Tries each configured model in order until one succeeds.'}
                    </small>
                  </label>
                  {routerDraft.mode === 'fusion' && ['Lead', 'Sidekick'].map((role, index) => (
                    <DefaultModelField
                      key={role}
                      label={`${role} model`}
                      description={index === 0
                        ? 'Talks to you, plans, decides, and reviews every delegated result.'
                        : 'Executes the briefs the lead dispatches and reports back to it.'}
                      models={models.filter((model) => !model.id.startsWith('@'))}
                      required
                      value={routerDraft.models[index] ?? null}
                      onChange={(selection) => {
                        const nextModels = [routerDraft.models[0] ?? null, routerDraft.models[1] ?? null];
                        nextModels[index] = selection;
                        setRouterDraft({ ...routerDraft, models: nextModels });
                      }}
                    />
                  ))}
                  {routerDraft.mode !== 'fusion' && (
                    <label className="settings-field settings-field-wide">
                      <span>Add model</span>
                      <select className="select"
                        value=""
                        onChange={(event) => {
                          if (!event.target.value) return;
                          setRouterDraft({
                            ...routerDraft,
                            models: [...routerDraft.models, { modelId: event.target.value }],
                          });
                        }}
                      >
                        <option value="">Select a model</option>
                        {models.map((model) => (
                          !model.id.startsWith('@')
                            && !routerDraft.models.some((entry) => entry.modelId === model.id)
                            ? (
                              <option key={model.id} value={model.id}>
                                {model.providerName ? `${model.providerName} · ` : ''}{model.name}
                              </option>
                            )
                            : null
                        ))}
                      </select>
                      <small>Models are attempted or selected in the order shown below.</small>
                    </label>
                  )}
                </div>

                {routerDraft.mode !== 'fusion' && (
                  <div className="settings-router-models" aria-label="Ordered router models">
                    {routerDraft.models.map((entry, index) => {
                      const model = models.find((item) => item.id === entry.modelId);
                      const available = entry.available
                        ?? entry.availability?.available
                        ?? Boolean(model);
                      return (
                        <div className="settings-router-model" key={entry.modelId}>
                          <span className="settings-router-model-order">{index + 1}</span>
                          <span className="settings-router-model-copy">
                            <strong>{model?.name ?? entry.modelId}</strong>
                            <small>{model?.providerName ?? (model ? entry.modelId : 'Missing from model catalog')}</small>
                          </span>
                          <span className={classNames('settings-status', available ? 'enabled' : 'disabled')}>
                            {available ? 'Available' : 'Unavailable'}
                          </span>
                          <div className="settings-router-model-actions">
                            <button
                              className="icon-button"
                              type="button"
                              disabled={index === 0}
                              aria-label={`Move ${model?.name ?? entry.modelId} up`}
                              onClick={() => {
                                const nextModels = [...routerDraft.models];
                                [nextModels[index - 1], nextModels[index]] = [nextModels[index], nextModels[index - 1]];
                                setRouterDraft({ ...routerDraft, models: nextModels });
                              }}
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              className="icon-button"
                              type="button"
                              disabled={index === routerDraft.models.length - 1}
                              aria-label={`Move ${model?.name ?? entry.modelId} down`}
                              onClick={() => {
                                const nextModels = [...routerDraft.models];
                                [nextModels[index], nextModels[index + 1]] = [nextModels[index + 1], nextModels[index]];
                                setRouterDraft({ ...routerDraft, models: nextModels });
                              }}
                            >
                              <ArrowDown size={14} />
                            </button>
                            <button
                              className="icon-button danger"
                              type="button"
                              aria-label={`Remove ${model?.name ?? entry.modelId}`}
                              onClick={() => setRouterDraft({
                                ...routerDraft,
                                models: routerDraft.models.filter((_, modelIndex) => modelIndex !== index),
                              })}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {routerDraft.models.length === 0 && (
                      <div className="settings-empty">
                        <Workflow size={22} />
                        <strong>No models in this router</strong>
                        <span>Select at least one model to save the router.</span>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {view === 'context-folders' && (
              <section className="settings-section">
                {!contextLoading && (
                  <div className="settings-list-summary">
                    <span>
                      {contextFolders.length}{' '}
                      {contextFolders.length === 1 ? 'folder' : 'folders'}
                    </span>
                  </div>
                )}
                {contextLoading ? (
                  <div className="settings-empty">Loading context folders...</div>
                ) : (
                  <div className="settings-entity-list">
                    {contextFolders.map((folder) => (
                      <article
                        className="settings-entity-row settings-context-folder-row"
                        key={folder.path}
                      >
                        <button
                          className="settings-entity-main"
                          type="button"
                          onClick={() => {
                            setSelectedContextFolder(folder);
                            setContextFolder(null);
                            setError('');
                            setView('context-folder');
                          }}
                        >
                          <span className="settings-entity-icon"><Folder size={16} /></span>
                          <span className="settings-entity-copy">
                            <strong>{folder.name}</strong>
                            <small>{folder.displayPath}</small>
                          </span>
                          <span className="settings-context-summary">Open to inspect</span>
                          <ArrowRight className="settings-entity-arrow" size={15} />
                        </button>
                      </article>
                    ))}
                  </div>
                )}
                {error && <div className="settings-context-error" role="alert">{error}</div>}
              </section>
            )}

            {view === 'context-folder' && (
              <section className="settings-context-groups">
                {contextLoading && !contextFolder && (
                  <div className="settings-empty">Loading context items...</div>
                )}
                {contextFolder && (() => {
                  const group = contextFolder.groups.find((item) => item.id === contextTab)
                    ?? contextFolder.groups[0];
                  const singular = { instruction: 'instruction', skill: 'skill', workflow: 'workflow', agent: 'agent' }[group.id];
                  return (
                    <>
                      <div className="maintenance-tabs settings-context-tabs" role="tablist" aria-label="Context types">
                        {contextFolder.groups.map((item) => (
                          <button
                            key={item.id}
                            id={`context-tab-${item.id}`}
                            type="button"
                            role="tab"
                            aria-selected={item.id === group.id}
                            aria-controls="context-tab-panel"
                            onClick={() => setContextTab(item.id)}
                          >
                            {item.title}
                            <span className="settings-context-tab-count">{item.items.length}</span>
                          </button>
                        ))}
                      </div>
                      <section
                        className="settings-context-group"
                        id="context-tab-panel"
                        role="tabpanel"
                        aria-labelledby={`context-tab-${group.id}`}
                      >
                        <header className="settings-context-group-header">
                          <div className="settings-search settings-context-search">
                            <Search size={14} />
                            <input
                              type="search"
                              value={contextQuery}
                              aria-label={`Search ${group.title.toLowerCase()}`}
                              placeholder={`Search ${group.title.toLowerCase()}...`}
                              onChange={(event) => setContextQuery(event.target.value)}
                            />
                          </div>
                          <label className="settings-context-sort">
                            <ArrowDownUp size={14} aria-hidden="true" />
                            <select className="select"
                              value={contextSort}
                              aria-label="Sort context items"
                              onChange={(event) => setContextSort(event.target.value)}
                            >
                              {contextSortOptions.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                              ))}
                            </select>
                          </label>
                          <div className="settings-context-group-actions">
                            {!contextFolder.readOnly && (
                              <button
                                className="icon-button tiny"
                                type="button"
                                aria-label={`Create ${singular}`}
                                title={`Create ${singular}`}
                                onClick={() => {
                                  setError('');
                                  setContextCreateDialog({ kind: group.id, label: singular, name: '' });
                                }}
                              >
                                <Plus size={16} />
                              </button>
                            )}
                            <ActionMenu
                              label={`Actions for ${group.title}`}
                              items={[{
                                label: 'Open in explorer',
                                icon: <FolderOpen size={14} />,
                                onClick: () => {
                                  setError('');
                                  window.chatApp.context.open(group.folderPath).catch((nextError) => {
                                    setError(
                                      nextError instanceof Error ? nextError.message : String(nextError),
                                    );
                                  });
                                },
                              }, {
                                label: 'Refresh',
                                icon: <RefreshCw size={14} />,
                                onClick: () => {
                                  setError('');
                                  window.chatApp.context.refresh()
                                    .then(() => setContextReload((current) => current + 1))
                                    .catch((nextError) => {
                                      setError(
                                        nextError instanceof Error ? nextError.message : String(nextError),
                                      );
                                    });
                                },
                              }]}
                            />
                          </div>
                        </header>
                        <ContextItems
                          group={group}
                          query={contextQuery}
                          sort={contextSort}
                          onOpen={(filePath) => {
                            setError('');
                            setContextEditor({
                              item: group.items.find((item) => item.path === filePath),
                              kind: group.id,
                            });
                          }}
                          onReveal={(item) => {
                            setError('');
                            window.chatApp.files.reveal({
                              folderPath: group.folderPath,
                              filePath: item.path,
                              allowExternalReference: true,
                            }).catch((nextError) => {
                              setError(nextError instanceof Error ? nextError.message : String(nextError));
                            });
                          }}
                          onDelete={!contextFolder.readOnly && ((item) => {
                            if (!window.confirm(group.id === 'skill'
                              ? `Delete skill "${item.title}" and its whole folder? It will be moved to the trash.`
                              : `Delete ${singular} "${item.title}"? It will be moved to the trash.`)) return;
                            setError('');
                            window.chatApp.context.delete(item.path)
                              .then(() => setContextReload((current) => current + 1))
                              .catch((nextError) => {
                                setError(nextError instanceof Error ? nextError.message : String(nextError));
                              });
                          })}
                        />
                      </section>
                    </>
                  );
                })()}
                {error && <div className="settings-context-error" role="alert">{error}</div>}
              </section>
            )}

            {view === 'folder-list' && (
              <div className="settings-empty">
                <Folder size={24} aria-hidden="true" />
                <strong>Select a folder</strong>
                <span>Global is always available at the top of the folder list.</span>
              </div>
            )}
            {view === 'folder-threads' && (
              <section className="settings-section">
                <div className="settings-entity-list">
                  {conversations.filter((thread) => thread.projectPath === selectedContextFolder?.path).map((thread) => (
                    <article className="settings-entity-row" key={thread.id}>
                      <button className="settings-entity-main" type="button" onClick={() => onOpenThread(thread.id)}>
                        <span className="settings-entity-icon"><FileText size={16} /></span>
                        <span className="settings-entity-copy">
                          <strong>{thread.title || thread.firstPrompt || 'Untitled conversation'}</strong>
                          <small>{thread.model}</small>
                        </span>
                        <ArrowRight className="settings-entity-arrow" size={15} />
                      </button>
                    </article>
                  ))}
                  {!conversations.some((thread) => thread.projectPath === selectedContextFolder?.path) && (
                    <div className="settings-empty">No active threads in this folder.</div>
                  )}
                </div>
              </section>
            )}
            {view === 'folder-archive' && (
              <MaintenanceSettings key={selectedContextFolder.path} archiveOnly
                folderPath={selectedContextFolder.path} onThreadsChange={onThreadsChange} />
            )}
            {isWeb && view === 'desktop-only' && (
              <section className="settings-section">
                <div className="settings-section-heading">
                  <h3>Available only in the desktop app</h3>
                  <p>
                    This browser session is paired with the desktop app and stays in the active profile.
                    It does not export credentials or manage access, so host configuration that
                    stores secrets or installs software remains on the desktop machine.
                  </p>
                </div>
                <div className="settings-section-card settings-row-card">
                  <div className="settings-card-row">
                    <div className="remote-row-copy">
                      <strong>Providers and API keys</strong>
                      <span>Provider connections, keys, model and router editing, and provider import stay in the desktop app. API keys are never sent to this browser session.</span>
                    </div>
                  </div>
                  <div className="settings-card-row">
                    <div className="remote-row-copy">
                      <strong>Profiles</strong>
                      <span>Create, open, import, export, edit, or remove profiles in the desktop app. This session keeps using the profile it was paired with.</span>
                    </div>
                  </div>
                  <div className="settings-card-row">
                    <div className="remote-row-copy">
                      <strong>Plugins and MCP servers</strong>
                      <span>Installing, enabling, removing, or configuring plugins and MCP servers runs trusted code on the desktop machine, so it stays in the desktop app.</span>
                    </div>
                  </div>
                  <div className="settings-card-row">
                    <div className="remote-row-copy">
                      <strong>AIVAX account and features</strong>
                      <span>Connecting or disconnecting an AIVAX account and creating collections stays in the desktop app.</span>
                    </div>
                  </div>
                  <div className="settings-card-row">
                    <div className="remote-row-copy">
                      <strong>Context files</strong>
                      <span>Editing instruction, skill, workflow, and agent files for host folders stays in the desktop app.</span>
                    </div>
                  </div>
                  <div className="settings-card-row">
                    <div className="remote-row-copy">
                      <strong>Secret Vault and remote access keys</strong>
                      <span>Revealing saved secrets and creating, copying, rotating, or removing access keys and pairings stays in the desktop app. This session cannot export credentials or manage who can access Avi.</span>
                    </div>
                  </div>
                  <div className="settings-card-row">
                    <div className="remote-row-copy">
                      <strong>Software updates</strong>
                      <span>Checking for and installing Avi updates happens in the desktop app.</span>
                    </div>
                  </div>
                </div>
              </section>
            )}
            {view === 'remote' && <RemoteSettings />}
            {view === 'plugins' && !isWeb && <PluginsSettings />}
            {view === 'aivax' && !isWeb && <AivaxFeaturesSettings />}
            {view === 'maintenance' && (
              <MaintenanceSettings onThreadsChange={onThreadsChange} />
            )}
            {view === 'profiles' && !isWeb && <ProfilesSettings />}
            {view === 'bots' && <BotSettingsPage footerTarget={botFooter} />}
            {!isWeb && view === 'mcp' && (
              <McpSettings
                key={folderMode ? selectedContextFolder?.path : 'settings'}
                initialFolder={folderMode ? selectedContextFolder : initialContextFolder}
                lockFolder={folderMode}
                onNavigationChange={setMcpNavigation}
              />
            )}

            {!isWeb && view === 'about' && (
              <section className="settings-about">
                <div className="settings-about-hero">
                  <img className="settings-about-logo" src={aviIconUrl} alt="Avi logo" />
                  <div>
                    <h3>Avi</h3>
                    <p>
                      A local desktop workspace for AI conversations, tools, and orchestration.
                    </p>
                  </div>
                </div>
                <dl className="settings-about-details">
                  <div>
                    <dt>Version</dt>
                    <dd>{__APP_VERSION__}</dd>
                  </div>
                  <div>
                    <dt>Website</dt>
                    <dd>
                      <a
                        className="settings-about-link"
                        href="https://avi.aivax.net"
                        onClick={(event) => {
                          event.preventDefault();
                          window.chatApp.app.openExternal(event.currentTarget.href);
                        }}
                      >
                        <Globe2 size={15} />
                        avi.aivax.net
                        <ExternalLink size={13} />
                      </a>
                    </dd>
                  </div>
                  <div>
                    <dt>Repository</dt>
                    <dd>
                      <a
                        className="settings-about-link"
                        href="https://github.com/aivaxlabs/avi"
                        onClick={(event) => {
                          event.preventDefault();
                          window.chatApp.app.openExternal(event.currentTarget.href);
                        }}
                      >
                        <Github size={15} />
                        github.com/aivaxlabs/avi
                        <ExternalLink size={13} />
                      </a>
                    </dd>
                  </div>
                </dl>
                <p className="settings-about-credit">
                  Created and maintained by <strong>AIVAX Labs</strong>.
                </p>
              </section>
            )}

            {view === 'default-models' && defaultModelsDraft && (
              <div className="settings-tuning settings-models">
                <SettingsTabs id="models" label="Model settings" tabs={modelTabs} value={modelsTab} onChange={setModelsTab} />
                <section className="settings-section" role="tabpanel" id="models-panel-auxiliary"
                  aria-labelledby="models-tab-auxiliary" hidden={modelsTab !== 'auxiliary'}>
                  <div className="settings-section-heading">
                    <h3>General tasks</h3>
                    <p>Optional models used for supporting tasks, Quick Chat, agent supervision, and context compactation.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <DefaultModelField
                      label="Auxiliary model"
                      description="Used for goal analysis, task titles, and other supporting tasks. Choose None to disable it."
                      models={models}
                      value={defaultModelsDraft.auxiliary}
                      onChange={(value) => {
                        setDefaultModelsSaved(false);
                        setDefaultModelsDraft((current) => ({ ...current, auxiliary: value }));
                      }}
                    />
                    <DefaultModelField
                      label="Supervision model"
                      description="Used to supervise agents and look for new tasks. Choose None to disable supervision."
                      models={models}
                      value={defaultModelsDraft.supervision}
                      onChange={(value) => {
                        setDefaultModelsSaved(false);
                        setDefaultModelsDraft((current) => ({ ...current, supervision: value }));
                      }}
                    />
                    <DefaultModelField
                      label="Compactation model"
                      description="Best-effort model used to compress the conversation context. When inference fails, the chat model performs the compactation. Choose None to always use the chat model."
                      models={models}
                      value={defaultModelsDraft.compactation}
                      onChange={(value) => {
                        setDefaultModelsSaved(false);
                        setDefaultModelsDraft((current) => ({ ...current, compactation: value }));
                      }}
                    />
                    <DefaultModelField
                      label="Quick chat model"
                      description="Reserved for the upcoming Quick Chat experience. Choose None to leave it unconfigured."
                      models={models}
                      value={defaultModelsDraft.quickChat}
                      onChange={(value) => {
                        setDefaultModelsSaved(false);
                        setDefaultModelsDraft((current) => ({ ...current, quickChat: value }));
                      }}
                    />
                  </div>
                </section>
                <section className="settings-section" role="tabpanel" id="models-panel-subagents"
                  aria-labelledby="models-tab-subagents" hidden={modelsTab !== 'subagents'}>
                  <div className="settings-section-heading">
                    <h3>Sub-agent model levels</h3>
                    <p>When enabled, orchestration tools request a task level instead of a model and reasoning effort.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Use model levels</strong>
                        <small>Requires small, medium, and large models. If one is unavailable, Avi uses the orchestrator or last-used model.</small>
                      </span>
                      <input className="toggle"
                        type="checkbox"
                        checked={defaultModelsDraft.subagents.enabled}
                        onChange={(event) => {
                          setDefaultModelsSaved(false);
                          setDefaultModelsDraft((current) => ({
                            ...current,
                            subagents: { ...current.subagents, enabled: event.target.checked },
                          }));
                        }}
                      />
                    </label>
                    {defaultModelsDraft.subagents.enabled && [
                      ['small', 'Small model', 'Code exploration, context aggregation, and research.'],
                      ['medium', 'Medium model', 'Reports, deeper research, and bug analysis.'],
                      ['large', 'Large model', 'Complex implementations and detailed exploration.'],
                    ].map(([key, label, description]) => (
                      <DefaultModelField
                        key={key}
                        label={label}
                        description={description}
                        models={models}
                        required
                        value={defaultModelsDraft.subagents[key]}
                        onChange={(value) => {
                          setDefaultModelsSaved(false);
                          setDefaultModelsDraft((current) => ({
                            ...current,
                            subagents: { ...current.subagents, [key]: value },
                          }));
                        }}
                      />
                    ))}
                  </div>
                </section>
                <section className="settings-section" role="tabpanel" id="models-panel-rules"
                  aria-labelledby="models-tab-rules" hidden={modelsTab !== 'rules'}>
                  <div className="settings-section-heading">
                    <h3>Model rules</h3>
                    <p>Set how a model should work in each thread role. Rules guide behavior without changing permissions.</p>
                  </div>
                  {modelRules.map((rule, index) => (
                    <div className="settings-section-card settings-form model-rule" key={modelRuleKeys[index]}>
                      <div className="settings-card-row">
                        <strong>Rule {index + 1}</strong>
                        <button type="button" className="icon-button tiny danger" aria-label={`Remove rule ${index + 1}`}
                          onClick={() => {
                            setDefaultModelsSaved(false);
                            setDefaultModelsDraft((current) => ({ ...current, rules: current.rules.filter((_, i) => i !== index) }));
                            setModelRuleKeys((current) => current.filter((_, i) => i !== index));
                          }}><Trash2 size={16} /></button>
                      </div>
                      <div className="model-rule-selection">
                        <label className="settings-field">
                          <span>Model</span>
                          <select className="select" value={rule.modelId} aria-invalid={!rule.modelId.trim()}
                            onChange={(event) => updateModelRule(index, { modelId: event.target.value })}>
                            <option value="">Choose a model</option>
                            {rule.modelId && !models.some((model) => model.id === rule.modelId)
                              && <option value={rule.modelId}>{rule.modelId} (unavailable)</option>}
                            {models.map((model) => <option key={model.id} value={model.id}>{model.name} · {model.providerName}</option>)}
                          </select>
                        </label>
                        <label className="settings-field">
                          <span>Thread role</span>
                          <select className="select" value={rule.role} onChange={(event) => updateModelRule(index, { role: event.target.value })}>
                            <option value="main">Main</option>
                            <option value="bot">Bot</option>
                            <option value="subagent">Sub-agents</option>
                            <option value="all">All roles</option>
                          </select>
                        </label>
                      </div>
                      <label className="settings-field" htmlFor={`model-rule-${modelRuleKeys[index]}-instructions`}>
                        <span>Instructions</span>
                        <LongTextField id={`model-rule-${modelRuleKeys[index]}-instructions`}
                          label={`Rule ${index + 1} instructions`} language="plaintext"
                          value={rule.instructions} invalid={!rule.instructions.trim()}
                          placeholder="For example: plan implementation tasks, delegate execution to sub-agents, and review the results."
                          onChange={(instructions) => updateModelRule(index, { instructions })} />
                      </label>
                    </div>
                  ))}
                  <p>To save, choose a model and write instructions for each rule. Use each model and role combination only once.</p>
                  <div><button type="button" className="button" onClick={() => {
                    setDefaultModelsSaved(false);
                    setDefaultModelsDraft((current) => ({ ...current, rules: [...(current.rules ?? []), { modelId: '', role: 'main', instructions: '' }] }));
                    setModelRuleKeys((current) => [...current, crypto.randomUUID()]);
                  }}><Plus size={16} /> Add rule</button></div>
                </section>
                <section className="settings-section" role="tabpanel" id="models-panel-slider"
                  aria-labelledby="models-tab-slider" hidden={modelsTab !== 'slider'}>
                  <div className="settings-section-heading">
                    <h3>Intelligence levels</h3>
                    <p>{levels.length
                      ? 'Level 1 is on the left of the composer slider. Drag levels or use the arrows to reorder them.'
                      : 'The composer uses Advanced mode. Add 3 to 10 levels to enable the slider.'}</p>
                  </div>
                  <div className="settings-section-card settings-row-card slider-levels">
                    {levels.length > 0 && (
                      <div className="slider-columns" aria-hidden="true">
                        <span>Level</span>
                        <div className="default-model-row"><span>Model</span><span>Reasoning effort</span></div>
                      </div>
                    )}
                    {levels.map((level, index) => (
                      <div
                        key={level.id}
                        className={classNames('slider-level', levelDrag?.over === index && 'drop-target')}
                        onDragOver={(event) => {
                          if (!levelDrag) return;
                          event.preventDefault();
                          event.dataTransfer.dropEffect = 'move';
                          if (levelDrag.over !== index) setLevelDrag({ ...levelDrag, over: index });
                        }}
                        onDrop={(event) => {
                          if (!levelDrag) return;
                          event.preventDefault();
                          moveIntelligenceLevel(levelDrag.from, index);
                          setLevelDrag(null);
                        }}
                      >
                        <span>
                          <button
                            type="button" className="icon-button tiny" draggable
                            aria-label={`Reorder level ${index + 1}`}
                            title="Drag or use the up and down arrow keys to reorder"
                            onKeyDown={(event) => {
                              if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                              event.preventDefault();
                              moveIntelligenceLevel(index, index + (event.key === 'ArrowUp' ? -1 : 1));
                            }}
                            onDragStart={(event) => {
                              event.dataTransfer.effectAllowed = 'move';
                              event.dataTransfer.setData('text/plain', level.id);
                              event.dataTransfer.setDragImage(event.currentTarget.closest('.slider-level'), 16, 16);
                              setLevelDrag({ from: index });
                            }}
                            onDragEnd={() => setLevelDrag(null)}
                          >
                            <GripVertical size={15} />
                          </button>
                          {index + 1}
                        </span>
                        <DefaultModelField
                          label={`Level ${index + 1}`}
                          models={models}
                          required
                          slider
                          value={level}
                          onChange={(value) => changeLevels(levels.with(index, {
                            id: level.id,
                            modelId: value?.modelId ?? '',
                            reasoningEffort: value?.reasoningEffort ?? null,
                          }))}
                        />
                        <span>
                            <button
                              className="icon-button tiny"
                              type="button"
                              disabled={index === 0}
                              title="Move up"
                              aria-label={`Move level ${index + 1} up`}
                              onClick={() => moveIntelligenceLevel(index, index - 1)}
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              className="icon-button tiny"
                              type="button"
                              disabled={index === levels.length - 1}
                              title="Move down"
                              aria-label={`Move level ${index + 1} down`}
                              onClick={() => moveIntelligenceLevel(index, index + 1)}
                            >
                              <ArrowDown size={13} />
                            </button>
                            <button
                              className="icon-button tiny danger"
                              type="button"
                              disabled={levels.length === intelligenceLevelLimits.min}
                              title={levels.length === intelligenceLevelLimits.min ? 'At least 3 levels required' : 'Remove level'}
                              aria-label={`Remove level ${index + 1}`}
                              onClick={() => {
                                if (level.modelId && !window.confirm(`Remove level ${index + 1} from the slider?`)) return;
                                changeLevels(levels.toSpliced(index, 1));
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                        </span>
                      </div>
                    ))}
                    <div className="slider-add">
                      <span>{levels.length} of {intelligenceLevelLimits.max} levels · Minimum {intelligenceLevelLimits.min}</span>
                      <button
                        className="button"
                        type="button"
                        disabled={levels.length >= intelligenceLevelLimits.max}
                        onClick={() => changeLevels([
                          ...levels,
                          { id: crypto.randomUUID(), modelId: '', reasoningEffort: null },
                        ])}
                      >
                        <Plus size={13} />
                        Add level
                      </button>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {!isWeb && (view === 'about' || (view === 'general' && updateState?.available)) && (
                <section className={`settings-section-card settings-update${updateState?.available ? ' available' : ''}`} aria-label="Application updates">
                  <div className="settings-update-copy" role="status">
                    <span className="settings-update-label">Software updates</span>
                    <h3>{updateState?.available ? `Avi ${updateState.latestVersion} is available` : 'Application updates'}</h3>
                    <p>{updateState?.unsupportedReason || (updateState?.available
                      ? 'Finish active work before installing. Avi will close and reopen after the update.'
                      : updateState?.latestVersion && updateState.status === 'idle' ? `Avi ${updateState.currentVersion} is up to date.`
                        : 'Avi checks GitHub for stable releases at startup and every six hours.')}</p>
                    {updateState?.status === 'checking' && <p>Checking for updates...</p>}
                    {updateState?.status === 'downloading' && (
                      <label>Downloading update: {updateState.progress ?? 0}%
                        <progress max="100" value={updateState.progress ?? 0} />
                      </label>
                    )}
                    {updateState?.status === 'installing' && <p>Starting installation. Avi will close shortly...</p>}
                  </div>
                  {(updateError || updateState?.error) && <p role="alert">{updateError || updateState.error}</p>}
                  <div className="settings-update-actions">
                    <button className="button" type="button" disabled={updateBusy || updateState?.supported === false}
                      onClick={async () => {
                        setUpdateAction('check');
                        setUpdateError('');
                        try { await window.chatApp.app.checkForUpdates(); }
                        catch (error) { setUpdateError(error.message); }
                        finally { setUpdateAction(null); }
                      }}>
                      {updateState?.status === 'checking' || updateAction === 'check' ? 'Checking...' : 'Check for updates'}
                    </button>
                    {updateState?.available && (
                      <button className="button" type="button" disabled={updateBusy || updateState.supported === false}
                        onClick={async () => {
                          setUpdateAction('install');
                          setUpdateError('');
                          try { await window.chatApp.app.installUpdate(); }
                          catch (error) { setUpdateError(error.message); }
                          finally { setUpdateAction(null); }
                        }}>
                        {updateState.status === 'downloading' ? 'Downloading...' : updateState.status === 'installing' ? 'Installing...' : 'Install update'}
                      </button>
                    )}
                  </div>
                </section>
            )}

            {view === 'shortcuts' && <KeyboardShortcutSettings footer={shortcutFooter} />}
            {view === 'general' && tuningDraft && (
              <div className="settings-tuning">
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Chat</h3>
                    <p>Set the defaults used by conversations and terminal commands.</p>
                  </div>
                  <div className="settings-section-card settings-form settings-row-card">
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Continuation replies</strong>
                        <small>Suggest up to four likely replies after the assistant finishes.</small>
                      </span>
                      <input
                        className="toggle"
                        type="checkbox"
                        checked={tuningDraft.continuationRepliesEnabled}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            continuationRepliesEnabled: event.target.checked,
                          }));
                        }}
                      />
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Chat reasoning traces</span>
                      <select className="select"
                        value={tuningDraft.chatReasoningTraces}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            chatReasoningTraces: event.target.value,
                          }));
                        }}
                      >
                        <option value="visible">Visible</option>
                        <option value="hidden">Hidden</option>
                      </select>
                      <small>
                        Controls whether reasoning and tool trace blocks appear in chats.
                      </small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Default permission mode</span>
                      <select className="select"
                        value={tuningDraft.defaultPermissionMode}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            defaultPermissionMode: event.target.value,
                          }));
                        }}
                      >
                        <option value="read_only">Read-only</option>
                        <option value="ask_for_approval">Ask for approval</option>
                        <option value="approve_for_me">Approve for me</option>
                        <option value="full_access">Full access</option>
                      </select>
                      <small>
                        Used as the initial permission mode when a new conversation is created.
                      </small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Message delivery mode</span>
                      <select className="select"
                        value={tuningDraft.messageDeliveryMode}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            messageDeliveryMode: event.target.value,
                          }));
                        }}
                      >
                        <option value="queue">Queue · Enter queues</option>
                        <option value="steer">Steer · Enter steers</option>
                      </select>
                      <small>
                        Queue uses Enter to enqueue and Ctrl+Enter to steer. Steer reverses these shortcuts.
                      </small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Terminal shell</span>
                      <select className="select"
                        value={tuningDraft.terminalShell}
                        disabled={!terminalShells}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            terminalShell: event.target.value,
                          }));
                        }}
                      >
                        {!selectedTerminalShell && tuningDraft.terminalShell !== 'auto' && (
                          <option value={tuningDraft.terminalShell} disabled>
                            {tuningDraft.terminalShell} · Not installed
                          </option>
                        )}
                        {terminalShells?.map((shell) => (
                          <option key={shell.id} value={shell.id}>
                            {shell.label}
                          </option>
                        ))}
                      </select>
                      <small className={
                        terminalShellError || (terminalShells && !selectedTerminalShell)
                          ? 'settings-field-warning'
                          : undefined
                      }>
                        {!terminalShells
                          ? 'Detecting installed shells...'
                          : terminalShellError
                            ? `Unable to detect installed shells: ${terminalShellError}`
                            : selectedTerminalShell
                              ? `Commands run with ${selectedTerminalShell.label}. The installation is checked again before every command.`
                              : 'This shell is no longer installed. Choose an available option to continue.'}
                      </small>
                    </label>
                    {terminalShellError && (
                      <button
                        className="button"
                        type="button"
                        onClick={() => setTerminalShellLoadAttempt((attempt) => attempt + 1)}
                      >
                        Try again
                      </button>
                    )}
                  </div>
                </section>

                {!isWeb && (
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Desktop</h3>
                    <p>Control how Avi behaves when the window closes and when you sign in.</p>
                  </div>
                  <div className="settings-section-card settings-form settings-row-card">
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Keep Avi in the background</strong>
                        <small>Continue running in the tray when the window is closed.</small>
                      </span>
                      <input
                        className="toggle"
                        type="checkbox"
                        checked={desktop?.closeToTray === true}
                        onChange={(event) => onDesktopChange({ ...desktop, closeToTray: event.target.checked })}
                      />
                    </label>
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Start Avi on logon</strong>
                        <small>Launch Avi in the background when you sign in to your computer.</small>
                      </span>
                      <input
                        className="toggle"
                        type="checkbox"
                        checked={desktop?.openAtLogin === true}
                        onChange={(event) => onDesktopChange({ ...desktop, openAtLogin: event.target.checked })}
                      />
                    </label>
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Notify when a conversation finishes or asks a question</strong>
                        <small>Notify after a user-created main thread finishes with no sub-agents still running, and whenever an agent asks you a question in the chat.</small>
                      </span>
                      <input
                        className="toggle"
                        type="checkbox"
                        checked={desktop?.notifyOnCompletion === true}
                        onChange={(event) => onDesktopChange({ ...desktop, notifyOnCompletion: event.target.checked })}
                      />
                    </label>
                  </div>
                </section>
                )}
              </div>
            )}

            {view === 'tuning' && tuningDraft && (
              <div className="settings-tuning">
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Resource limits</h3>
                    <p>Control concurrent model turns and stalled-thread protection.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-field settings-field-wide">
                      <span>Maximum parallel threads</span>
                      <input className="input"
                        type="number"
                        min="1"
                        max="1024"
                        step="1"
                        value={tuningDraft.maxParallelThreads ?? ''}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            maxParallelThreads: Number(event.target.value),
                          }));
                        }}
                      />
                      <small>From 1 to 1024 simultaneous model turns. Extra turns wait in a FIFO queue.</small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Stalled thread watchdog</span>
                      <select className="select"
                        value={tuningDraft.eventLoopWatchdogMs ?? 0}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            eventLoopWatchdogMs: Number(event.target.value),
                          }));
                        }}
                      >
                        <option value={0}>Disabled</option>
                        <option value={500}>Stop after 0.5 s of stalls</option>
                        <option value={1000}>Stop after 1 s of stalls</option>
                        <option value={3000}>Stop after 3 s of stalls</option>
                      </select>
                      <small>When Avi stops responding for this long several times in a row, the thread that used the most blocking time is stopped with an error.</small>
                    </label>
                  </div>
                </section>
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Context</h3>
                    <p>Choose when Avi compacts a conversation automatically.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-field settings-field-wide">
                      <span>Automatic compaction threshold</span>
                      <select className="select"
                        value={tuningDraft.automaticCompactionThreshold}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            automaticCompactionThreshold: Number(event.target.value),
                          }));
                        }}
                      >
                        <option value={0.8}>80%</option>
                        <option value={0.9}>90%</option>
                        <option value={0.95}>95%</option>
                      </select>
                      <small>
                        Creates a context checkpoint after the selected share of the model window is used.
                      </small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Context discovery</span>
                      <select className="select"
                        value={tuningDraft.contextDiscovery ?? 'minimal'}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            contextDiscovery: event.target.value,
                          }));
                        }}
                      >
                        <option value="minimal">Minimal</option>
                        <option value="full">Full</option>
                      </select>
                      <small>
                        Minimal lists only top-level skills and leaves nested sub-skills to their parent skill. Full lists every skill.
                      </small>
                    </label>
                  </div>
                </section>
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Memory</h3>
                    <p>Choose how agents keep persistent memory across conversations.</p>
                  </div>
                  <div className="settings-section-card settings-form settings-row-card">
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Default memory instructions</strong>
                        <small>
                          {aivaxMemoryActive
                            ? 'AIVAX Memory is enabled and replaces these instructions with its memory tools.'
                            : 'Instruct agents to keep memory in MEMORY.md: global knowledge in ~/.agents/MEMORY.md and project knowledge at the project root, kept compact.'}
                        </small>
                      </span>
                      <input
                        className="toggle"
                        type="checkbox"
                        disabled={aivaxMemoryActive}
                        checked={tuningDraft.defaultMemoryInstructionsEnabled ?? true}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            defaultMemoryInstructionsEnabled: event.target.checked,
                          }));
                        }}
                      />
                    </label>
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Async memory hints</strong>
                        <small>Run an invisible fork of the thread that records what was done in memory when a task step advances or blocks, the Ultra context changes, or an iteration ends.</small>
                      </span>
                      <input
                        className="toggle"
                        type="checkbox"
                        checked={tuningDraft.asyncMemoryHintsEnabled ?? true}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            asyncMemoryHintsEnabled: event.target.checked,
                          }));
                        }}
                      />
                    </label>
                  </div>
                </section>
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Tool execution</h3>
                    <p>Control retained tool output and the default terminal wait.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-field settings-field-wide">
                      <span>Tool output length</span>
                      <select className="select"
                        value={tuningDraft.toolOutputLimit ?? 'none'}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            toolOutputLimit: event.target.value === 'none'
                              ? null
                              : Number(event.target.value),
                          }));
                        }}
                      >
                        <option value={4_096}>Small · 1,024 tokens</option>
                        <option value={8_192}>Medium · 2,048 tokens</option>
                        <option value={32_768}>Long · 8,192 tokens</option>
                        <option value="none">Disabled · No limit</option>
                      </select>
                      <small>
                        Token count is estimated as output length divided by 4. Disabling truncation can exhaust the context window.
                      </small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Media size limit</span>
                      <select className="select"
                        value={tuningDraft.mediaSizeLimit ?? 'none'}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            mediaSizeLimit: event.target.value === 'none'
                              ? null
                              : Number(event.target.value),
                          }));
                        }}
                      >
                        {mediaSizeLimitOptions.map((option) => (
                          <option key={option.label} value={option.value ?? 'none'}>{option.label}</option>
                        ))}
                      </select>
                      <small>
                        Largest image, video, audio, or PDF sent inline from chat attachments or read_media_file. Larger attachments are sent as file paths. Models can override this limit.
                      </small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Question inactivity timeout</span>
                      <select className="select"
                        value={tuningDraft.questionAfkTimeoutSeconds}
                        onChange={(event) => {
                          const questionAfkTimeoutSeconds = Number(event.target.value);
                          setTuningSaved(false);
                          setTuningDraft((current) => ({ ...current, questionAfkTimeoutSeconds }));
                        }}
                      >
                        {questionAfkTimeoutOptions.map(({ value, label }) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                      <small>Interacting with a question restarts the timer. Plan mode always waits for your answer.</small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Terminal timeout</span>
                      <input className="input"
                        type="number"
                        min="5"
                        max="300"
                        step="1"
                        value={tuningDraft.terminalTimeoutSeconds}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            terminalTimeoutSeconds: Number(event.target.value),
                          }));
                        }}
                      />
                      <small>
                        Default wait in seconds when a terminal command does not provide its own timeout. From 5 to 300.
                      </small>
                    </label>
                    <label className="settings-toggle-row">
                      <span>
                        <strong>Passive tool groups</strong>
                        <small>Hide bot, thread management, semaphore, task scheduler, and Secret Vault tools until the model enables them with enable_tools.</small>
                      </span>
                      <input
                        className="toggle"
                        type="checkbox"
                        checked={tuningDraft.passiveToolGroups ?? true}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            passiveToolGroups: event.target.checked,
                          }));
                        }}
                      />
                    </label>
                  </div>
                </section>
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Orchestration</h3>
                    <p>Bound parallel agent work for each conversation.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-field settings-field-wide">
                      <span>Max concurrent sub-agents</span>
                      <input className="input"
                        type="number"
                        min="1"
                        max="128"
                        step="1"
                        value={tuningDraft.maxConcurrentSubagents}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            maxConcurrentSubagents: Number(event.target.value),
                          }));
                        }}
                      />
                      <small>
                        Global maximum of sub-agents that may run at the same time. From 1 to 128.
                      </small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Rubber Duck max turns</span>
                      <input className="input"
                        type="number"
                        min="10"
                        max="500"
                        step="1"
                        value={tuningDraft.rubberDuckMaxTurns ?? ''}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            rubberDuckMaxTurns: Number(event.target.value),
                          }));
                        }}
                      />
                      <small>
                        Maximum turns for a rubber-duck analysis before it must return its critique. From 10 to 500.
                      </small>
                    </label>
                  </div>
                </section>
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Quick Chat</h3>
                    <p>Instructions added to every Quick Chat, including quick_chat_invoke calls.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-field settings-field-wide" htmlFor="tuning-quick-chat-instructions">
                      <span>Quick Chat instructions</span>
                      <LongTextField id="tuning-quick-chat-instructions"
                        label="Quick Chat instructions" language="plaintext"
                        value={tuningDraft.quickChatInstructions ?? ''}
                        invalid={(tuningDraft.quickChatInstructions ?? '').length > 20_000}
                        placeholder="For example: when a request mentions a project, find its folder and delegate it to a thread there."
                        onChange={(quickChatInstructions) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({ ...current, quickChatInstructions }));
                        }} />
                      <small>
                        Added to every Quick Chat, including when a directory is selected. Up to 20,000 characters. Quick questions do not use these instructions.
                      </small>
                    </label>
                  </div>
                </section>
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Diagnostics</h3>
                    <p>Choose how much operational detail is written to ~/.aivax/trace.log. Fatal errors are always recorded.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-field settings-field-wide">
                      <span>Diagnosis log level</span>
                      <select className="select"
                        value={tuningDraft.logLevel}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            logLevel: event.target.value,
                          }));
                        }}
                      >
                        <option value="requests">Trace + Requests · Verbose trace and diagnostic files on errors</option>
                        <option value="verbose">Verbose · Detailed timings and errors</option>
                        <option value="minimal">Minimal · Errors only</option>
                        <option value="disabled">Disabled · Fatal errors only</option>
                      </select>
                      <small>
                        Operational trace excludes conversation content. Trace + Requests saves error captures that may contain prompts, messages and tool inputs, with credentials redacted. The trace links to each temporary capture.
                      </small>
                    </label>
                  </div>
                </section>
              </div>
            )}

            {view === 'personalization' && tuningDraft && (
              <div className="settings-tuning">
                <div className="maintenance-tabs" role="tablist" aria-label="Personalization">
                  {personalizationTabs.map(([tab, label], index) => (
                    <button
                      key={tab}
                      id={`personalization-tab-${tab}`}
                      type="button"
                      role="tab"
                      aria-selected={personalizationTab === tab}
                      aria-controls={`personalization-panel-${tab}`}
                      tabIndex={personalizationTab === tab ? 0 : -1}
                      onClick={() => setPersonalizationTab(tab)}
                      onKeyDown={(event) => {
                        const tabCount = personalizationTabs.length;
                        let nextIndex;
                        switch (event.key) {
                          case 'ArrowLeft': nextIndex = (index - 1 + tabCount) % tabCount; break;
                          case 'ArrowRight': nextIndex = (index + 1) % tabCount; break;
                          case 'Home': nextIndex = 0; break;
                          case 'End': nextIndex = tabCount - 1; break;
                          default: return;
                        }
                        event.preventDefault();
                        setPersonalizationTab(personalizationTabs[nextIndex][0]);
                        event.currentTarget.parentElement.children[nextIndex].focus();
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <section
                  className="settings-section"
                  role="tabpanel"
                  id="personalization-panel-personality"
                  aria-labelledby="personalization-tab-personality"
                  hidden={personalizationTab !== 'personality'}
                >
                  <div className="settings-section-heading">
                    <h3>Personality</h3>
                    <p>Choose Avi’s communication style, response detail, and optional user context. Use Save changes to apply them.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    <label className="settings-field settings-field-wide">
                      <span>Personality</span>
                      <select className="select"
                        value={tuningDraft.personality ?? 'none'}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            personality: event.target.value === 'none'
                              ? null
                              : event.target.value,
                          }));
                        }}
                      >
                        {personalities.map((personality) => (
                          <option key={personality.id} value={personality.id}>{personality.name}</option>
                        ))}
                      </select>
                      <small>{activePersonality.description}</small>
                    </label>
                    <label className="settings-field settings-field-wide">
                      <span>Verbosity</span>
                      <select className="select"
                        value={tuningDraft.verbosity ?? 'medium'}
                        onChange={(event) => {
                          setTuningSaved(false);
                          setTuningDraft((current) => ({
                            ...current,
                            verbosity: event.target.value,
                          }));
                        }}
                      >
                        {verbosityOptions.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                      <small>{activeVerbosity.description}</small>
                    </label>
                  </div>
                  <div className="settings-section-heading">
                    <h3>User</h3>
                    <p>Optional details that help Avi understand you. Use open values you are comfortable sharing with model providers; do not enter sensitive data. Empty fields are omitted from the system context.</p>
                  </div>
                  <div className="settings-section-card settings-form">
                    {userFields.map(({ key, label, example }) => (
                      <label className="settings-field settings-field-wide" key={key}>
                        <span>{label}</span>
                        <input className="input"
                          type="text"
                          value={tuningDraft[key] ?? ''}
                          placeholder={`e.g. ${example}`}
                          autoComplete="off"
                          onChange={(event) => {
                            setTuningSaved(false);
                            setTuningDraft((current) => ({
                              ...current,
                              [key]: event.target.value,
                            }));
                          }}
                        />
                      </label>
                    ))}
                  </div>
                </section>
                <div
                  className="settings-section"
                  role="tabpanel"
                  id="personalization-panel-theme"
                  aria-labelledby="personalization-tab-theme"
                  hidden={personalizationTab !== 'theme'}
                >
                  <ThemeSettings
                    appearance={appearance}
                    previewScheme={previewScheme}
                    themeCatalog={pluginCatalog.themes ?? []}
                    onCreateTheme={isWeb ? undefined : onCreateTheme}
                    desktop={desktop}
                    onDesktopChange={onDesktopChange}
                    onChange={(next) => {
                      setPreviewScheme(next.scheme);
                      onAppearanceChange(next);
                    }}
                  />
                </div>
                <div
                  className="settings-section"
                  role="tabpanel"
                  id="personalization-panel-background"
                  aria-labelledby="personalization-tab-background"
                  hidden={personalizationTab !== 'background'}
                >
                  <BackgroundSettings
                    appearance={appearance}
                    backgroundUrl={backgroundUrl}
                    onChange={onAppearanceChange}
                    onBackgroundSelect={onBackgroundSelect}
                    onBackgroundRemove={onBackgroundRemove}
                  />
                </div>
              </div>
            )}

            {view === 'type' && (
              <div className="provider-type-groups">
                {[
                  {
                    id: 'subscriptions',
                    title: 'Subscriptions',
                    description: 'Sign in with an existing consumer subscription. Models are managed by Avi.',
                    types: providerTypes.filter((type) => type.connection === 'managed'),
                  },
                  {
                    id: 'api',
                    title: 'API',
                    description: 'Connect any endpoint that implements a supported API with an API key.',
                    types: providerTypes.filter((type) => type.connection !== 'managed'),
                  },
                ].map((group) => ({
                  ...group,
                  types: group.types.filter((type) => type.creatable !== false),
                })).filter((group) => group.types.length > 0).map((group) => (
                  <section className="settings-section" key={group.id} aria-labelledby={`provider-types-${group.id}`}>
                    <div className="settings-section-heading">
                      <h3 id={`provider-types-${group.id}`}>{group.title}</h3>
                      <p>{group.description}</p>
                    </div>
                    <div className="provider-type-list">
                      {group.types.map((type) => (
                        <button
                          className="provider-type-card"
                          key={type.id}
                          type="button"
                          onClick={() => startProviderCreation(type.id)}
                        >
                          <span className="settings-entity-icon">
                            {type.icon === 'sparkles'
                              ? <Sparkles size={17} />
                              : <Server size={17} />}
                          </span>
                          <span>
                            <strong>{type.name}</strong>
                            <small>{type.description}</small>
                            <code>{type.endpoint}</code>
                          </span>
                          <ArrowRight size={16} />
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}

            {view === 'provider' && providerDraft && (
              <section className="settings-provider-detail">
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <h3>Connection</h3>
                    <p>Provider identity, endpoint, and credentials.</p>
                  </div>
                  <div className="settings-section-card">
                    <div className="settings-form">
                      <label className="settings-field">
                        <span>Name</span>
                        <input className="input"
                          disabled={selectedType?.creatable === false}
                          value={providerDraft.name}
                          onChange={(event) => setProviderDraft({
                            ...providerDraft,
                            name: event.target.value,
                          })}
                          placeholder="OpenRouter"
                        />
                      </label>
                      <label className="settings-field">
                        <span>Provider type</span>
                        <select className="select"
                          disabled={selectedType?.creatable === false}
                          value={providerDraft.interface}
                          onChange={(event) => {
                            const type = providerTypes.find(
                              (item) => item.id === event.target.value,
                            );
                            setProviderDraft({
                              ...providerDraft,
                              interface: event.target.value,
                              baseUrl: type?.connection === 'custom'
                                ? providerDraft.baseUrl
                                : '',
                              apiKey: type?.connection === 'custom' ? providerDraft.apiKey : '',
                              models: type?.models === 'custom' ? providerDraft.models : [],
                              ...Object.fromEntries((type?.fields ?? []).map((field) => [
                                field.id,
                                providerDraft[field.id] ?? field.default ?? '',
                              ])),
                            });
                          }}
                        >
                          {providerTypes.filter((type) => (
                            type.creatable !== false || type.id === providerDraft.interface
                          )).map((type) => (
                            <option value={type.id} key={type.id}>
                              {type.name} ({type.description})
                            </option>
                          ))}
                        </select>
                      </label>
                      {selectedType?.connection === 'managed' ? (
                        <div className="settings-field settings-field-wide subscription-auth">
                          <span>{providerState?.connection?.title ?? 'Managed connection'}</span>
                          <div className="subscription-auth-row">
                            <span className={classNames(
                              'settings-status',
                              providerState?.connection?.status === 'connected'
                                ? 'enabled'
                                : 'disabled',
                            )}>
                              {providerState?.connection?.statusLabel ?? 'Not connected'}
                            </span>
                            {selectedProvider ? (
                              providerState?.connection?.action && (
                                <button
                                  className="button"
                                  type="button"
                                  disabled={busy}
                                  onClick={() => runProviderAction(
                                    providerState.connection.action.id,
                                    providerState.connection.input ? {
                                      [providerState.connection.input.id]: providerAuthInput.sessionId === providerState.connection.input.sessionId
                                        ? providerAuthInput.value : '',
                                    } : undefined,
                                  )}
                                >
                                  {providerState.connection.action.label}
                                </button>
                              )
                            ) : (
                              <small>Save the provider before signing in.</small>
                            )}
                          </div>
                          {providerState?.connection?.input && (
                            <label className="settings-field settings-field-wide">
                              <span>{providerState.connection.input.label}</span>
                              <input className="input"
                                type="password"
                                autoComplete="off"
                                spellCheck={false}
                                disabled={busy}
                                value={providerAuthInput.sessionId === providerState.connection.input.sessionId
                                  ? providerAuthInput.value : ''}
                                onChange={(event) => setProviderAuthInput({
                                  sessionId: providerState.connection.input.sessionId,
                                  value: event.target.value,
                                })}
                              />
                              <small>{providerState.connection.input.description}</small>
                            </label>
                          )}
                          {providerState?.connection?.secondaryAction && selectedProvider && (
                            <button
                              className="button"
                              type="button"
                              disabled={busy}
                              onClick={() => runProviderAction(providerState.connection.secondaryAction.id)}
                            >
                              {providerState.connection.secondaryAction.label}
                            </button>
                          )}
                          {providerState?.connection?.verification && (
                            <div className="provider-security-code" aria-live="polite">
                              <span>{providerState.connection.verification.label}</span>
                              <code>{providerState.connection.verification.value}</code>
                              <button
                                className="button"
                                type="button"
                                onClick={async () => {
                                  const value = providerState.connection.verification.value;
                                  try {
                                    await navigator.clipboard.writeText(value);
                                    setCopiedProviderValue(value);
                                    setTimeout(() => setCopiedProviderValue((current) => (
                                      current === value ? '' : current
                                    )), 2_000);
                                  } catch (nextError) {
                                    setError(
                                      nextError instanceof Error
                                        ? nextError.message
                                        : String(nextError),
                                    );
                                  }
                                }}
                              >
                                {copiedProviderValue === providerState.connection.verification.value
                                  ? 'Copied'
                                  : providerState.connection.verification.copyLabel}
                              </button>
                              <small>{providerState.connection.verification.description}</small>
                            </div>
                          )}
                          {providerState?.connection?.description && (
                            <small>{providerState.connection.description}</small>
                          )}
                          {(selectedType?.fields ?? []).map((field) => (
                            <ProviderField
                              key={field.id}
                              field={field}
                              idPrefix="provider-field"
                              value={providerDraft[field.id]}
                              onChange={(value) => setProviderDraft({
                                ...providerDraft,
                                [field.id]: value,
                              })}
                            />
                          ))}
                        </div>
                      ) : (
                        <>
                          <label className="settings-field settings-field-wide">
                            <span>Base URL</span>
                            <input className="input"
                              value={providerDraft.baseUrl}
                              onChange={(event) => setProviderDraft({
                                ...providerDraft,
                                baseUrl: event.target.value,
                              })}
                              placeholder="https://openrouter.ai/api/v1"
                            />
                            <small>The interface path is appended when it is not already present.</small>
                          </label>
                          <label className="settings-field settings-field-wide">
                            <span>API key</span>
                            <input className="input"
                              type="password"
                              value={providerDraft.apiKey}
                              onChange={(event) => setProviderDraft({
                                ...providerDraft,
                                apiKey: event.target.value,
                              })}
                              placeholder="Optional for local providers"
                              autoComplete="off"
                            />
                          </label>
                          {(selectedType?.fields ?? []).map((field) => (
                            <ProviderField
                              key={field.id}
                              field={field}
                              idPrefix="provider-field"
                              value={providerDraft[field.id]}
                              onChange={(value) => setProviderDraft({
                                ...providerDraft,
                                [field.id]: value,
                              })}
                            />
                          ))}
                        </>
                      )}
                      <ProviderAdvancedSettings
                        fields={selectedType?.advancedSettings}
                        values={providerDraft.advancedSettings}
                        onChange={(advancedSettings) => setProviderDraft({ ...providerDraft, advancedSettings })}
                      />
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="models-editor-header">
                    <div>
                      <h3>Models</h3>
                      <p>
                        {selectedType?.models === 'managed'
                          ? 'Managed by the provider'
                          : selectedProvider
                            ? `${selectedProvider.models.length} ${selectedProvider.models.length === 1 ? 'model' : 'models'
                            }`
                            : 'Save this provider before adding models.'}
                      </p>
                    </div>
                    {selectedProvider && selectedType?.models === 'custom' && (
                      <div
                        className={classNames(selectedType.supportsModelListing && 'settings-add-provider-group')}
                        ref={modelMenuRef}
                      >
                        <span className="button-group">
                          <button
                            className="button"
                            type="button"
                            onClick={() => openNewModelEditor()}
                          >
                            <Plus size={14} />
                            Add model
                          </button>
                          {selectedType.supportsModelListing && (
                            <button
                              className="button"
                              type="button"
                              aria-label="More model actions"
                              aria-haspopup="menu"
                              aria-expanded={modelMenuOpen}
                              onClick={() => setModelMenuOpen((open) => !open)}
                            >
                              <ChevronDown size={14} />
                            </button>
                          )}
                        </span>
                        {selectedType.supportsModelListing && (
                          <Presence when={modelMenuOpen}>{() => (
                            <DropdownMenu className="settings-add-provider-menu" role="menu">
                              <DropdownMenuItem
                                icon={<ScanSearch size={14} />}
                                role="menuitem"
                                onClick={scanProviderModels}
                              >
                                Scan models
                              </DropdownMenuItem>
                            </DropdownMenu>
                          )}</Presence>
                        )}
                      </div>
                    )}
                  </div>
                  {selectedType?.models === 'managed' ? (
                    <div className="settings-models-locked subscription-models">
                      <Sparkles size={17} />
                      <span>{selectedType.modelsDescription}</span>
                    </div>
                  ) : selectedProvider ? (
                    <div className="settings-entity-list">
                      {selectedProvider.models.map((model, index) => {
                        const enabled = model.enabled !== false;
                        return (
                          <article
                            className={classNames('settings-entity-row', !enabled && 'disabled')}
                            key={model.instanceId ?? model.id}
                          >
                            <button
                              className="settings-entity-main"
                              type="button"
                              onClick={() => openModelEditor(index)}
                            >
                              <span className="settings-entity-icon"><Boxes size={16} /></span>
                              <span className="settings-entity-copy">
                                <strong>{model.name}</strong>
                                <small>{model.id}</small>
                              </span>
                              <span className={classNames(
                                'settings-status',
                                enabled ? 'enabled' : 'disabled',
                              )}>
                                {enabled ? 'Active' : 'Disabled'}
                              </span>
                              <ArrowRight className="settings-entity-arrow" size={15} />
                            </button>
                            <ActionMenu
                              disabled={busy}
                              label={`Actions for ${model.name}`}
                              items={[
                                {
                                  label: 'Edit',
                                  icon: <Pencil size={14} />,
                                  onClick: () => openModelEditor(index),
                                },
                                {
                                  label: 'Clone',
                                  icon: <Copy size={14} />,
                                  onClick: async () => {
                                    const nextProviders = await runProviderMutation(() => onSave({
                                      ...selectedProvider,
                                      models: [
                                        ...selectedProvider.models,
                                        {
                                          ...structuredClone(model),
                                          instanceId: crypto.randomUUID(),
                                          name: `${model.name} - Copy`,
                                        },
                                      ],
                                    }));
                                    const saved = nextProviders?.find(
                                      (provider) => provider.id === selectedProvider.id,
                                    );
                                    if (saved) setProviderDraft(structuredClone(saved));
                                  },
                                },
                                {
                                  label: enabled ? 'Disable' : 'Enable',
                                  icon: enabled
                                    ? <CircleOff size={14} />
                                    : <CheckCircle2 size={14} />,
                                  onClick: () => runProviderMutation(async () => {
                                    const nextProviders = await onSave({
                                      ...selectedProvider,
                                      models: selectedProvider.models.map((item, modelIndexValue) => (
                                        modelIndexValue === index
                                          ? { ...item, enabled: !enabled }
                                          : item
                                      )),
                                    });
                                    const saved = nextProviders.find(
                                      (provider) => provider.id === selectedProvider.id,
                                    );
                                    if (saved) setProviderDraft(structuredClone(saved));
                                  }),
                                },
                                {
                                  label: 'Delete',
                                  icon: <Trash2 size={14} />,
                                  danger: true,
                                  onClick: () => {
                                    if (!window.confirm(`Delete model "${model.name}"?`)) return;
                                    runProviderMutation(async () => {
                                      const nextProviders = await onSave({
                                        ...selectedProvider,
                                        models: selectedProvider.models.filter(
                                          (_item, modelIndexValue) => modelIndexValue !== index,
                                        ),
                                      });
                                      const saved = nextProviders.find(
                                        (provider) => provider.id === selectedProvider.id,
                                      );
                                      if (saved) setProviderDraft(structuredClone(saved));
                                    });
                                  },
                                },
                              ]}
                            />
                          </article>
                        );
                      })}
                      {selectedProvider.models.length === 0 && (
                        <div className="empty-list settings-models-empty">
                          This provider has no models yet.
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="settings-models-locked">
                      Save the provider connection to add its models.
                    </div>
                  )}
                </section>
              </section>
            )}

            {view === 'model' && modelDraft && selectedProvider && (
              <section className="settings-section">
                <div className="settings-section-heading">
                  <h3>Model details</h3>
                  <p>Identifier, display name, capabilities, and context limits.</p>
                </div>
                <div className="model-editor-card">
                  <div className="model-editor-grid">
                    <label className="settings-field">
                      <span>Model ID</span>
                      <div className="default-model-row">
                        <input className="input"
                          value={modelDraft.id}
                          onChange={(event) => updateModelDraft({ id: event.target.value })}
                          onBlur={() => {
                            if (modelAutoFillPending.current) autoFillModel(modelDraft.id);
                          }}
                          placeholder="openai/gpt-5"
                        />
                        {modelIdFields.map((field) => (
                          <select className="select"
                            key={field.id}
                            aria-label={field.label}
                            title={field.description}
                            value={modelDraft[field.id] ?? field.default ?? ''}
                            onChange={(event) => updateModelDraft({ [field.id]: event.target.value })}
                          >
                            {field.options.map((option) => (
                              <option value={option.value} key={option.value}>{option.label}</option>
                            ))}
                          </select>
                        ))}
                      </div>
                      <small>Sent to the provider API. Multiple configured variants can use the same Model ID.</small>
                    </label>
                    <label className="settings-field">
                      <span>Display name</span>
                      <input className="input"
                        value={modelDraft.name}
                        onChange={(event) => updateModelDraft({ name: event.target.value })}
                        placeholder="GPT-5"
                      />
                    </label>
                    <label className="settings-field">
                      <span>Media size limit</span>
                      <select className="select"
                        value={modelDraft.mediaSizeLimit === undefined
                          ? 'global'
                          : modelDraft.mediaSizeLimit ?? 'none'}
                        onChange={(event) => {
                          const { mediaSizeLimit: _mediaSizeLimit, ...current } = modelDraft;
                          setModelDraft(event.target.value === 'global'
                            ? current
                            : {
                                ...current,
                                mediaSizeLimit: event.target.value === 'none'
                                  ? null
                                  : Number(event.target.value),
                              });
                        }}
                      >
                        <option value="global">Use Tuning setting</option>
                        {mediaSizeLimitOptions.map((option) => (
                          <option key={option.label} value={option.value ?? 'none'}>{option.label}</option>
                        ))}
                      </select>
                      <small>Largest media file sent inline to this model.</small>
                    </label>
                    {(selectedType?.modelFields ?? [])
                      .filter((field) => !modelIdFields.includes(field))
                      .map((field) => (
                        <ProviderField
                          key={field.id}
                          field={field}
                          idPrefix="model-field"
                          value={modelDraft[field.id]}
                          onChange={(value) => updateModelDraft({ [field.id]: value })}
                        />
                      ))}
                  </div>
                  <div className="model-options-row">
                    <div className="model-option-row">
                      <span className="model-option-label">Capabilities</span>
                      <MultiSelect
                        label="Capabilities"
                        options={capabilityOptions}
                        values={capabilityOptions
                          .filter((option) => modelDraft.capabilities[option.value])
                          .map((option) => option.value)}
                        onChange={(values) => updateModelDraft({
                          capabilities: Object.fromEntries(capabilityOptions.map(
                            (option) => [option.value, values.includes(option.value)],
                          )),
                        })}
                      />
                    </div>
                    <div className="model-option-row">
                      <span className="model-option-label">Reasoning</span>
                      <MultiSelect
                        label="Reasoning"
                        options={modelReasoningOptions(selectedType?.id).map((effort) => ({
                          value: effort,
                          label: effort === 'persistent' ? titleCaseEffort(effort) : effort,
                        }))}
                        values={modelDraft.reasoning}
                        onChange={(reasoning) => updateModelDraft({ reasoning })}
                      />
                    </div>
                  </div>
                  <label className="settings-field settings-json-field" htmlFor="model-custom-json">
                    <span>Custom JSON</span>
                    <LongTextField
                      id="model-custom-json"
                      label="Custom JSON"
                      language="avi-json"
                      value={modelDraft.customJson ?? ''}
                      placeholder={'{\n  "reasoning": { "summary": "auto" }\n}'}
                      invalid={isInvalidJsonObject(modelDraft.customJson)}
                      describedBy="model-custom-json-help"
                      onChange={(customJson) => updateModelDraft({ customJson })}
                    />
                    <small id="model-custom-json-help">Object recursively merged into the request body after the provider custom JSON.</small>
                  </label>
                  <ProviderAdvancedSettings
                    fields={selectedType?.advancedSettings}
                    values={modelDraft.advancedSettings}
                    providerDefaults={selectedProvider.advancedSettings ?? {}}
                    onChange={(advancedSettings) => updateModelDraft({ advancedSettings })}
                  />
                </div>
                <div className="models-editor-header">
                  <div>
                    <h3>Context window</h3>
                    <p>Input context excludes the output reserve. Smaller values save context and reduce costs.</p>
                  </div>
                  <div className="settings-add-provider-group" ref={contextPresetRef}>
                    <button
                      className="button"
                      type="button"
                      disabled={!modelCatalogContext?.input}
                      title={modelCatalogContext?.input
                        ? undefined
                        : 'Available when the Model ID is found in the AIVAX model catalog.'}
                      aria-haspopup="menu"
                      aria-expanded={contextPresetOpen}
                      onClick={() => setContextPresetOpen((open) => !open)}
                    >
                      Preset
                      <ChevronDown size={14} />
                    </button>
                    <Presence when={contextPresetOpen && Boolean(modelCatalogContext?.input)}>{() => (
                      <DropdownMenu className="settings-add-provider-menu" role="menu">
                        {[0.25, 0.5, 0.75, 1]
                          .map((ratio) => ({
                            ratio,
                            input: ratio === 1
                              ? modelCatalogContext.input
                              : Math.min(
                                  modelCatalogContext.input,
                                  Math.max(128_000, Math.round(modelCatalogContext.input * ratio)),
                                ),
                          }))
                          .filter((preset, index, presets) => presets
                            .findLastIndex((item) => item.input === preset.input) === index)
                          .map((preset) => (
                            <DropdownMenuItem
                              key={preset.ratio}
                              active={Number(modelDraft.context.input) === preset.input}
                              role="menuitem"
                              onClick={() => {
                                setContextPresetOpen(false);
                                updateModelDraft({
                                  context: {
                                    input: preset.input,
                                    output: modelCatalogContext.output ?? modelDraft.context.output,
                                  },
                                });
                              }}
                            >
                              {`${preset.ratio * 100}% (${formatTokens(preset.input)})`}
                            </DropdownMenuItem>
                          ))}
                      </DropdownMenu>
                    )}</Presence>
                  </div>
                </div>
                <div className="model-editor-card">
                  <div className="model-editor-grid">
                    <label className="settings-field">
                      <span>Input context</span>
                      <input className="input"
                        type="number"
                        min="1"
                        step="1"
                        value={modelDraft.context.input ?? ''}
                        onChange={(event) => updateModelDraft({
                          context: { ...modelDraft.context, input: event.target.value },
                        })}
                        placeholder="128000"
                      />
                    </label>
                    <label className="settings-field">
                      <span>Output context</span>
                      <input className="input"
                        type="number"
                        min="1"
                        step="1"
                        value={modelDraft.context.output ?? ''}
                        onChange={(event) => updateModelDraft({
                          context: { ...modelDraft.context, output: event.target.value },
                        })}
                        placeholder="16384"
                      />
                    </label>
                  </div>
                </div>
                <div className="settings-section-heading">
                  <h3>Auto fill</h3>
                  <p>Fills the display name, context limits, capabilities, and reasoning efforts from the public AIVAX model catalog.</p>
                </div>
                <div className="settings-section-card settings-card-row">
                  <span role="status">
                    {modelAutoFill.message ?? 'Looks up the Model ID above. No AIVAX account is required.'}
                  </span>
                  <button
                    className="button"
                    type="button"
                    disabled={modelAutoFill.status === 'loading' || !modelDraft.id.trim()}
                    onClick={() => autoFillModel(modelDraft.id)}
                  >
                    <Sparkles size={14} />
                    {modelAutoFill.status === 'loading' ? 'Searching...' : 'Auto fill'}
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>

        {view === 'shortcuts' && <footer className="settings-actions" ref={setShortcutFooter} />}
        {view === 'bots' && <footer className="settings-actions" ref={setBotFooter} />}
        {(view === 'provider' || view === 'model' || view === 'router' || ['general', 'tuning', 'personalization'].includes(view) || view === 'default-models') && (
          <footer className="settings-actions">
            <span className="settings-error" role="alert">
              {view === 'default-models' && levelError ? `Model slider: ${levelError}` : error}
            </span>
            <div>
              <button
                className="button primary"
                type="button"
                disabled={busy || (
                  view === 'provider'
                    ? !providerDraft
                    : view === 'model'
                      ? !modelDraft
                      : view === 'router'
                        ? !routerDraft?.name.trim() || (routerDraft.mode === 'fusion'
                          ? routerDraft.models.length !== 2 || routerDraft.models.some((entry) => !entry)
                          : routerDraft.models.length === 0)
                        : view === 'default-models'
                          ? !defaultModelsDraft || invalidModelRules || Boolean(levelError)
                          || (defaultModelsDraft.subagents.enabled && [
                            defaultModelsDraft.subagents.small,
                            defaultModelsDraft.subagents.medium,
                            defaultModelsDraft.subagents.large,
                          ].some((selection) => !selection))
                          : !tuningDraft
                          || (view === 'general' && !selectedTerminalShell)
                          || !Number.isInteger(tuningDraft.terminalTimeoutSeconds)
                          || tuningDraft.terminalTimeoutSeconds < 5
                          || tuningDraft.terminalTimeoutSeconds > 300
                          || !Number.isInteger(tuningDraft.maxConcurrentSubagents)
                          || tuningDraft.maxConcurrentSubagents < 1
                          || tuningDraft.maxConcurrentSubagents > 128
                          || !Number.isInteger(tuningDraft.maxParallelThreads)
                          || tuningDraft.maxParallelThreads < 1
                          || tuningDraft.maxParallelThreads > 1024
                          || !Number.isInteger(tuningDraft.rubberDuckMaxTurns)
                          || tuningDraft.rubberDuckMaxTurns < 10
                          || tuningDraft.rubberDuckMaxTurns > 500
                          || (tuningDraft.quickChatInstructions ?? '').length > 20_000
                )}
                onClick={() => runProviderMutation(async () => {
                  if (view === 'default-models') {
                    const result = await onSaveDefaultModels(defaultModelsDraft);
                    setDefaultModelsDraft(result.settings);
                    setDefaultModelsSaved(true);
                    return;
                  }
                  if (['general', 'tuning', 'personalization'].includes(view)) {
                    const saved = await onSaveTuning(tuningDraft);
                    setTuningDraft(saved);
                    setTuningSaved(true);
                    return;
                  }
                  if (view === 'router') {
                    await window.chatApp.routers.save({
                      id: routerDraft.id,
                      name: routerDraft.name.trim(),
                      mode: routerDraft.mode,
                      models: routerDraft.models.map(({ modelId, reasoningEffort }) => (
                        routerDraft.mode === 'fusion' ? { modelId, reasoningEffort } : { modelId }
                      )),
                    });
                    setRouters(await window.chatApp.routers.list());
                    await onRoutersChange();
                    setRouterDraft(null);
                    setView('routers');
                    return;
                  }
                  if (view === 'provider') {
                    const nextProviders = await onSave(providerDraft);
                    const saved = nextProviders.find((provider) => provider.id === providerDraft.id);
                    if (saved) {
                      setSelectedId(saved.id);
                      setProviderDraft(structuredClone(saved));
                    }
                    return;
                  }

                  const nextModels = modelIndex < 0
                    ? [...selectedProvider.models, modelDraft]
                    : selectedProvider.models.map((model, index) => (
                      index === modelIndex ? modelDraft : model
                    ));
                  const nextProviders = await onSave({
                    ...selectedProvider,
                    models: nextModels,
                  });
                  const saved = nextProviders.find(
                    (provider) => provider.id === selectedProvider.id,
                  );
                  if (saved) {
                    setProviderDraft(structuredClone(saved));
                    setModelDraft(null);
                    setView('provider');
                  }
                })}
              >
                {(tuningSaved && ['general', 'tuning', 'personalization'].includes(view)) || (defaultModelsSaved && view === 'default-models')
                  ? <CheckCircle2 size={14} />
                  : <Save size={14} />}
                {busy
                  ? 'Saving...'
                  : view === 'provider'
                    ? 'Save provider'
                    : view === 'model'
                      ? 'Save model'
                      : view === 'router'
                        ? 'Save router'
                        : view === 'default-models'
                          ? defaultModelsSaved ? 'Saved' : 'Save default models'
                          : tuningSaved ? 'Saved' : 'Save changes'}
              </button>
            </div>
          </footer>
        )}
      </main>
      <Presence when={contextCreateDialog}>{(contextCreateDialog) => (
        <Overlay
          className="dialog-backdrop provider-import-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setContextCreateDialog(null);
          }}
        >
          <form
            className="provider-import-dialog context-create-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="context-create-dialog-title"
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || busy) return;
              event.preventDefault();
              setContextCreateDialog(null);
            }}
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy || !contextCreateDialog.name.trim()) return;
              setBusy(true);
              setError('');
              try {
                const created = await window.chatApp.context.create({
                  folderPath: contextFolder.groups[0].folderPath,
                  kind: contextCreateDialog.kind,
                  name: contextCreateDialog.name,
                });
                setContextCreateDialog(null);
                setContextEditor({
                  item: { path: created.path, title: contextCreateDialog.name.trim(), relativePath: created.path },
                  kind: contextCreateDialog.kind,
                });
                setContextReload((current) => current + 1);
              } catch (nextError) {
                setContextCreateDialog((current) => current && {
                  ...current,
                  error: nextError instanceof Error ? nextError.message : String(nextError),
                });
              } finally {
                setBusy(false);
              }
            }}
          >
            <header className="dialog-header">
              <div>
                <h2 id="context-create-dialog-title">New {contextCreateDialog.label}</h2>
                <p>
                  {{
                    instruction: 'Creates .agents/AGENTS.<Name>.md from an instruction template.',
                    skill: 'Creates .agents/skills/<name>/SKILL.md from a skill template.',
                    workflow: 'Creates .agents/workflows/<name>.md from a workflow template.',
                    agent: 'Creates .agents/agents/<name>.md from a specialized agent template.',
                  }[contextCreateDialog.kind]}
                </p>
              </div>
              <button
                className="icon-button"
                type="button"
                disabled={busy}
                aria-label="Close"
                onClick={() => setContextCreateDialog(null)}
              >
                <X size={16} />
              </button>
            </header>
            <label className="context-editor-field">
              <span>Name</span>
              <input className="input"
                type="text"
                autoFocus
                value={contextCreateDialog.name}
                placeholder={{ instruction: 'Frontend', agent: 'Code reviewer' }[contextCreateDialog.kind] ?? 'Review pull request'}
                aria-invalid={Boolean(contextCreateDialog.error)}
                onChange={(event) => setContextCreateDialog((current) => ({
                  ...current,
                  name: event.target.value,
                  error: '',
                }))}
              />
            </label>
            {contextCreateDialog.error && (
              <div className="context-editor-error" role="alert">{contextCreateDialog.error}</div>
            )}
            <footer className="dialog-footer">
              <button className="button" type="button" disabled={busy} onClick={() => setContextCreateDialog(null)}>
                Cancel
              </button>
              <div>
                <button className="button primary" type="submit" disabled={busy || !contextCreateDialog.name.trim()}>
                  {busy ? 'Creating...' : 'Create'}
                </button>
              </div>
            </footer>
          </form>
        </Overlay>
      )}</Presence>
      {contextEditor && (
        <ContextEditorDialog
          key={contextEditor.item.path}
          item={contextEditor.item}
          kind={contextEditor.kind}
          readOnly={contextFolder?.readOnly !== false}
          onClose={() => setContextEditor(null)}
          onSaved={() => setContextReload((current) => current + 1)}
        />
      )}
      <Presence when={contextRefine}>{(contextRefine) => (
        <ContextRefineDialog
          title={contextRefine.title}
          scope={contextRefine.scope}
          items={contextRefine.items}
          allItems={contextRefine.allItems}
          readOnly={contextFolder?.readOnly !== false}
          onStartThread={(prompt, conversationId) => onStartThread({
            text: prompt,
            conversationId,
            project: !folderMode && selectedContextFolder?.name === 'Global' ? homeFolder : selectedContextFolder,
          })}
          onOpenThread={onOpenThread}
          onSaved={() => setContextReload((current) => current + 1)}
          onClose={() => setContextRefine(null)}
        />
      )}</Presence>
      <Presence when={providerShareDialog}>{(providerShareDialog) => (
        <Overlay
          className="dialog-backdrop provider-import-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target !== event.currentTarget || busy) return;
            setProviderShareDialog(null);
            setError('');
          }}
        >
          <div
            className="provider-import-dialog provider-share-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="provider-share-dialog-title"
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || busy) return;
              event.preventDefault();
              setProviderShareDialog(null);
              setError('');
            }}
          >
            <header className="dialog-header">
              <div>
                <h2 id="provider-share-dialog-title">Share provider</h2>
                <p>Copy this provider’s endpoints, models, and settings as JSON.</p>
              </div>
              <button
                className="icon-button"
                type="button"
                disabled={busy}
                aria-label="Close provider share dialog"
                onClick={() => {
                  setProviderShareDialog(null);
                  setError('');
                }}
              >
                <X size={16} />
              </button>
            </header>

            <div className="provider-share-summary">
              <span className="provider-share-icon" aria-hidden="true">
                <Share2 size={17} />
              </span>
              <span>
                <strong>{providerShareDialog.name}</strong>
                <small>{providerShareDialog.models.length} {providerShareDialog.models.length === 1 ? 'model' : 'models'} included</small>
              </span>
            </div>

            {providerShareDialog.apiKey && (
              <div className="provider-share-warning">
                <Info size={16} aria-hidden="true" />
                <span>
                  <strong>API key detected</strong>
                  <small>Only include it when sharing with someone you trust.</small>
                </span>
              </div>
            )}

            <footer className="dialog-footer">
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => {
                  setProviderShareDialog(null);
                  setError('');
                }}
              >
                Cancel
              </button>
              <div>
                {providerShareDialog.apiKey && (
                  <button
                    className="button"
                    type="button"
                    disabled={busy}
                    onClick={() => runProviderMutation(() => shareProvider(true))}
                  >
                    Include API key
                  </button>
                )}
                <button
                  className="button primary"
                  type="button"
                  disabled={busy}
                  onClick={() => runProviderMutation(() => shareProvider(false))}
                >
                  {busy ? 'Copying...' : providerShareDialog.apiKey ? 'Copy without key' : 'Copy provider'}
                </button>
              </div>
            </footer>
          </div>
        </Overlay>
      )}</Presence>
      <Presence when={modelScanDialog}>{(modelScanDialog) => (
        <Overlay
          className="dialog-backdrop provider-import-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setModelScanDialog(null);
          }}
        >
          <div
            className="provider-import-dialog provider-model-scan-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="provider-model-scan-title"
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              setModelScanDialog(null);
            }}
          >
            <header className="dialog-header">
              <div>
                <h2 id="provider-model-scan-title">Scan models</h2>
                <p>Models reported by {selectedProvider?.name || 'this provider'}. Choose one to configure it.</p>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="Close model scan dialog"
                onClick={() => setModelScanDialog(null)}
              >
                <X size={16} />
              </button>
            </header>

            <label className="provider-import-url-field" htmlFor="provider-model-scan-filter">
              <span>Filter</span>
              <input className="input"
                id="provider-model-scan-filter"
                type="search"
                autoFocus
                placeholder="Search model IDs"
                value={modelScanDialog.filter}
                onChange={(event) => setModelScanDialog({
                  ...modelScanDialog,
                  filter: event.target.value,
                })}
              />
            </label>

            {modelScanDialog.status === 'loading' ? (
              <p className="provider-model-scan-status" role="status">Scanning models...</p>
            ) : modelScanDialog.status === 'error' ? (
              <div className="provider-import-error" role="alert">{modelScanDialog.error}</div>
            ) : (() => {
              const filter = modelScanDialog.filter.trim().toLowerCase();
              const visibleModels = modelScanDialog.models.filter((model) => (
                model.id.toLowerCase().includes(filter)
              ));
              return visibleModels.length ? (
                <ul className="provider-model-scan-list" aria-label="Available models">
                  {visibleModels.map((model) => (
                    <li key={model.id}>
                      <span>
                        <strong title={model.id}>{model.id}</strong>
                        {selectedProvider?.models.some((item) => item.id === model.id) && (
                          <small>Already configured</small>
                        )}
                      </span>
                      <button
                        className="button"
                        type="button"
                        onClick={() => {
                          setModelScanDialog(null);
                          openNewModelEditor(model.id);
                        }}
                      >
                        <Plus size={13} />
                        Add model
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="provider-model-scan-status" role="status">
                  {modelScanDialog.models.length ? 'No models match this filter.' : 'The provider reported no models.'}
                </p>
              );
            })()}

            <footer className="dialog-footer">
              <span>
                {modelScanDialog.status === 'ready'
                  ? `${modelScanDialog.models.length} ${modelScanDialog.models.length === 1 ? 'model' : 'models'} found`
                  : 'Uses the saved provider URL and API key.'}
              </span>
              <div>
                {modelScanDialog.status === 'error' && (
                  <button className="button" type="button" onClick={scanProviderModels}>Retry</button>
                )}
                <button className="button" type="button" onClick={() => setModelScanDialog(null)}>Close</button>
              </div>
            </footer>
          </div>
        </Overlay>
      )}</Presence>
      <Presence when={providerImportDialog}>{(providerImportDialog) => (
        <Overlay
          className="dialog-backdrop provider-import-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target !== event.currentTarget || busy) return;
            setProviderImportDialog(null);
            setError('');
          }}
        >
          <form
            className={classNames(
              'provider-import-dialog',
              providerImportDialog.mode !== 'review' && 'provider-import-source-dialog',
            )}
            role="dialog"
            aria-modal="true"
            aria-labelledby="provider-import-dialog-title"
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.key !== 'Escape' || busy) return;
              event.preventDefault();
              setProviderImportDialog(null);
              setError('');
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              if (providerImportDialog.mode === 'url') {
                runProviderMutation(async () => {
                  const url = providerImportDialog.url.trim();
                  if (!url) throw new Error('Enter a provider JSON URL.');
                  const json = await window.chatApp.providers.importFromUrl(url);
                  await reviewProviderImport(json, url);
                });
                return;
              }
              if (providerImportDialog.mode === 'json') {
                if (!providerImportDialog.json.trim()) return;
                runProviderMutation(() => reviewProviderImport(providerImportDialog.json, 'Pasted JSON'));
                return;
              }
              runProviderMutation(async () => {
                const nextProviders = await onSave(providerImportDialog.provider);
                const saved = nextProviders.find((provider) => provider.id === providerImportDialog.provider.id);
                setProviderImportDialog(null);
                setProviderListMessage(`Imported provider "${saved?.name ?? providerImportDialog.provider.name}".`);
              });
            }}
          >
            <header className="dialog-header">
              <div>
                <h2 id="provider-import-dialog-title">
                  {providerImportDialog.mode === 'url'
                    ? 'Import provider from URL'
                    : providerImportDialog.mode === 'json'
                      ? 'Import provider'
                      : 'Review provider import'}
                </h2>
                <p>
                  {providerImportDialog.mode === 'url'
                    ? 'Enter a direct HTTP or HTTPS link to a shared provider JSON file.'
                    : providerImportDialog.mode === 'json'
                      ? 'Paste a shared provider JSON to review it before importing.'
                      : 'Confirm these connection details before adding the provider to Avi.'}
                </p>
              </div>
              <button
                className="icon-button"
                type="button"
                disabled={busy}
                aria-label="Close provider import dialog"
                onClick={() => {
                  setProviderImportDialog(null);
                  setError('');
                }}
              >
                <X size={16} />
              </button>
            </header>

            {providerImportDialog.mode === 'url' ? (
              <label className="provider-import-url-field" htmlFor="provider-import-url">
                <span>JSON URL</span>
                <input className="input"
                  id="provider-import-url"
                  type="url"
                  autoFocus
                  required
                  disabled={busy}
                  placeholder="https://example.com/provider.json"
                  value={providerImportDialog.url}
                  onChange={(event) => setProviderImportDialog({
                    mode: 'url',
                    url: event.target.value,
                  })}
                />
                <small>The file is downloaded for review and is not imported automatically.</small>
              </label>
            ) : providerImportDialog.mode === 'json' ? (
              <label className="provider-import-json-field" htmlFor="provider-import-json">
                <span>Provider JSON</span>
                <LongTextField
                  id="provider-import-json"
                  label="Provider JSON"
                  language="avi-json"
                  autoFocus
                  disabled={busy}
                  placeholder={'{\n  "name": "Example provider",\n  ...\n}'}
                  value={providerImportDialog.json}
                  invalid={isInvalidJsonObject(providerImportDialog.json)}
                  describedBy="provider-import-json-help"
                  onChange={(json) => setProviderImportDialog({
                    mode: 'json',
                    json,
                  })}
                />
                <small id="provider-import-json-help">The provider will be validated and shown for confirmation before it is imported.</small>
              </label>
            ) : (
              <div className="provider-import-review">
                <dl>
                  <div>
                    <dt>Name</dt>
                    <dd>{providerImportDialog.provider.name}</dd>
                  </div>
                  <div>
                    <dt>Source</dt>
                    <dd title={providerImportDialog.source}>{providerImportDialog.source}</dd>
                  </div>
                  <div>
                    <dt>Interface</dt>
                    <dd>{providerImportDialog.providerType?.name ?? providerImportDialog.provider.interface}</dd>
                  </div>
                  <div>
                    <dt>Base URL</dt>
                    <dd>{providerImportDialog.provider.baseUrl || 'Managed by provider'}</dd>
                  </div>
                  <div>
                    <dt>API endpoint</dt>
                    <dd>{providerImportDialog.providerType?.endpoint || 'Managed by provider'}</dd>
                  </div>
                  <div>
                    <dt>API key</dt>
                    <dd>{providerImportDialog.provider.apiKey ? 'Included · ••••••••' : 'Not included'}</dd>
                  </div>
                  <div>
                    <dt>Status</dt>
                    <dd>{providerImportDialog.provider.enabled ? 'Active' : 'Disabled'}</dd>
                  </div>
                  {(providerImportDialog.providerType?.fields ?? []).map((field) => (
                    <div key={field.id}>
                      <dt>{field.label}</dt>
                      <dd>{providerImportDialog.provider[field.id] || 'Not set'}</dd>
                    </div>
                  ))}
                </dl>
                <section>
                  <strong>Models</strong>
                  {providerImportDialog.providerType?.models === 'managed' ? (
                    <p>Managed model catalog</p>
                  ) : providerImportDialog.provider.models.length ? (
                    <ul>
                      {providerImportDialog.provider.models.map((model) => (
                        <li key={model.id}>
                          <span>{model.name}</span>
                          <small>{model.id}{model.enabled ? '' : ' · Disabled'}</small>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No models included</p>
                  )}
                </section>
                {providerImportDialog.provider.apiKey && (
                  <p className="provider-import-warning">
                    This import includes a secret API key. Only continue if you trust the source.
                  </p>
                )}
              </div>
            )}

            {error && <div className="provider-import-error" role="alert">{error}</div>}
            <footer className="dialog-footer">
              <span>
                {providerImportDialog.mode === 'url'
                  ? 'The response is limited to 1 MB and must contain one provider.'
                  : providerImportDialog.mode === 'json'
                    ? 'The JSON must contain one shared provider.'
                    : 'A new provider ID will be generated; existing providers will not be overwritten.'}
              </span>
              <div>
                <button
                  className="button"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setProviderImportDialog(null);
                    setError('');
                  }}
                >
                  Cancel
                </button>
                <button
                  className="button primary"
                  type="submit"
                  disabled={busy
                    || (providerImportDialog.mode === 'url' && !providerImportDialog.url.trim())
                    || (providerImportDialog.mode === 'json' && !providerImportDialog.json.trim())}
                >
                  {busy
                    ? providerImportDialog.mode === 'url'
                      ? 'Loading...'
                      : providerImportDialog.mode === 'json' ? 'Validating...' : 'Importing...'
                    : ['url', 'json'].includes(providerImportDialog.mode)
                      ? 'Review provider'
                      : 'Import provider'}
                </button>
              </div>
            </footer>
          </form>
        </Overlay>
      )}</Presence>
    </section>
  );
}
