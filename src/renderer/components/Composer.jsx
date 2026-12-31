import {
  ArrowUp,
  Bot,
  BotMessageSquare,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  CornerDownLeft,
  Copy,
  Crosshair,
  Eye,
  FileDiff,
  FileText,
  FolderOpen,
  Gauge,
  GitBranch,
  GripVertical,
  HardDrive,
  KeyRound,
  Image as ImageIcon,
  ListChecks,
  LoaderCircle,
  Network,
  LockKeyhole,
  Mic,
  MoreHorizontal,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  ShieldCheck,
  ShieldOff,
  ShieldQuestion,
  Sparkles,
  SquareTerminal,
  Square,
  Target,
  TextCursorInput,
  Trash2,
  Video,
  Workflow,
  Reply,
  X,
  Zap,
  Ellipsis,
} from 'lucide-react';
import {
  Children,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { composerCommands, delayOptions, snoozeMinutes } from '../../shared/composer-commands.js';
import { persistentDeadlineFor, persistentDeadlines } from '../../shared/model-reasoning.js';
import { createMp3Attachment } from '../lib/audio.js';
import { isInlineContext } from '../../shared/attachments.js';
import { findComposerInvocation, rebaseInlineContext } from '../lib/composer-invocation.js';
import { fileToAttachment, formatBytes, textToAttachment } from '../lib/files.js';
import {
  intelligenceLevelLimits,
  splitFastModelName,
  titleCaseEffort,
} from '../lib/models.js';
import { AttachmentVideo } from './AttachmentVideo.jsx';
import { AttachmentLightbox, attachmentOpenProps } from './Message.jsx';
import { ContextUsageDialog } from './ContextUsageDialog.jsx';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { ModelPicker } from './ModelPicker.jsx';
import { WorkspaceDialog } from './WorkspaceDialog.jsx';
import { ProviderUsages } from './ProviderUsages.jsx';
import { AttachSecretDialog } from './AttachSecretDialog.jsx';
import { Overlay, Presence, usePresence } from './Overlay.jsx';
import { formatGoalDuration, goalLimitDraft, parseGoalLimit, timeUnits, tokenUnits } from '../lib/goal-limits.js';

const modelMenuBottomMargin = 40;
const commandResultLimit = 30;
const largeExpandedTextLength = 20_000;
const emptyIntelligenceLevels = Object.freeze([]);
const composerReasoningEffortsKey = 'aivax.composer.reasoning-efforts';

function GoalLimitField({ id, label, value, units, onChange, disabled }) {
  const invalid = Number.isNaN(parseGoalLimit(value, units));
  return (
    <div className="goal-limit-field">
      <label htmlFor={id}>{label}</label>
      <input
        className="input"
        id={id}
        inputMode="decimal"
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        value={value.amount}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, amount: event.target.value })}
        placeholder="Unlimited"
      />
      <select
        className="select"
        aria-label={`${label} unit`}
        value={value.unit}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, unit: event.target.value })}
      >
        {Object.keys(units).map((unit) => <option key={unit}>{unit}</option>)}
      </select>
      {invalid && <small id={`${id}-error`} role="alert">Enter a positive amount in the selected unit.</small>}
    </div>
  );
}

function readPersistedReasoningEfforts() {
  try {
    const raw = window.localStorage.getItem(composerReasoningEffortsKey);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readPersistedReasoningEffort(modelId) {
  if (!modelId) return null;
  const value = readPersistedReasoningEfforts()[modelId];
  return typeof value === 'string' ? value : null;
}

function writePersistedReasoningEffort(modelId, effort) {
  if (!modelId) return;
  const map = readPersistedReasoningEfforts();
  if (effort) map[modelId] = effort;
  else delete map[modelId];
  try {
    window.localStorage.setItem(composerReasoningEffortsKey, JSON.stringify(map));
  } catch {}
}

const permissionModes = [
  {
    id: 'read_only',
    label: 'Read-only',
    description: 'Only read and search; never modify',
  },
  {
    id: 'ask_for_approval',
    label: 'Ask for approval',
    description: 'Ask before writes, not reads',
  },
  {
    id: 'approve_for_me',
    label: 'Approve for me',
    description: 'Allow safe writes; ask before risky actions',
  },
  {
    id: 'full_access',
    label: 'Full access',
    description: 'Run tool calls without approval',
  },
];

function shouldSteerMessage(messageDeliveryMode, isRunning, modifierPressed) {
  return isRunning && (
    (messageDeliveryMode === 'steer') !== modifierPressed
  );
}

const queuedAttachmentIconLimit = 3;
// 2026-12-19: Keep values off serializable draft chips until explicit submission.
const pendingSecrets = new WeakMap();

const queuedAttachmentIcons = {
  secret: KeyRound,
  image_url: ImageIcon,
  video_url: Video,
  input_audio: Mic,
  text_inline: FileText,
  context_marker: Sparkles,
};

function QueuedSettingChanges({ previous, message, modelsById }) {
  if (!previous) return null;

  const changes = [];
  if (message.model && message.model !== previous.model) {
    const model = modelsById.get(message.model);
    changes.push(`Model: ${model?.name ?? message.model}`);
  }
  if (message.reasoningEffort !== previous.reasoningEffort) {
    changes.push(`Effort: ${titleCaseEffort(message.reasoningEffort) || 'Default'}`);
  }
  if (message.workMode !== previous.workMode || Boolean(message.ultraMode) !== Boolean(previous.ultraMode)) {
    const mode = message.ultraMode
      ? message.workMode === 'goal' ? 'Pursuit' : 'Ultra'
      : { plan: 'Plan', goal: 'Goal' }[message.workMode] ?? 'Chat';
    changes.push(`Mode: ${mode}`);
  }
  if (message.permissionMode && message.permissionMode !== previous.permissionMode) {
    const permission = permissionModes.find((mode) => mode.id === message.permissionMode);
    changes.push(`Permission: ${permission?.label ?? message.permissionMode}`);
  }
  if (!changes.length) return null;

  return (
    <span className="queued-setting-changes">
      {changes.map((change) => <span key={change} title={change}>{change}</span>)}
    </span>
  );
}

function SnoozeMenu({ disabled, onSelect }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);

  return (
    <div className="snooze-menu-holder">
      <DropdownMenuItem
        role="menuitem"
        icon={<Clock3 size={14} />}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight') return;
          event.preventDefault();
          setOpen(true);
          queueMicrotask(() => menuRef.current?.querySelector('button')?.focus());
        }}
      >
        Snooze <ChevronRight size={13} aria-hidden="true" />
      </DropdownMenuItem>
      <Presence when={open}>{() => (
        <DropdownMenu
          ref={menuRef}
          submenu
          role="menu"
          aria-label="Snooze"
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'Escape'].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            event.currentTarget.previousElementSibling?.focus();
          }}
        >
          {snoozeMinutes.map((minutes) => (
            <DropdownMenuItem
              key={minutes}
              role="menuitem"
              disabled={disabled}
              onClick={() => onSelect(minutes)}
            >
              {minutes}min
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
      )}</Presence>
    </div>
  );
}

function DeliveryCountdown({ deliverAt }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const remaining = Math.ceil((Date.parse(deliverAt) - now) / 1000);
  const parts = [Math.floor(remaining / 60) % 60, remaining % 60];
  if (remaining >= 3600) parts.unshift(Math.floor(remaining / 3600));
  return (
    <time dateTime={deliverAt} title={new Date(deliverAt).toLocaleString()}>
      {remaining > 0 ? parts.map((part) => String(part).padStart(2, '0')).join(':') : 'Waiting'}
    </time>
  );
}

function QueuedMessageCopy({ content, attachments: items = [] }) {
  const attachments = items.filter((item) => !isInlineContext(item));
  const names = attachments.map((attachment) => attachment.name).join(', ');
  const text = content || names || 'Message with attachments';

  return (
    <span className="queued-message-copy" title={text}>
      {attachments.length > 0 && (
        <span
          className="queued-message-attachments"
          role="img"
          aria-label={attachments.length === 1 ? '1 attachment' : `${attachments.length} attachments`}
          title={names}
        >
          {attachments.slice(0, queuedAttachmentIconLimit).map((attachment) => {
            const Icon = queuedAttachmentIcons[attachment.kind] ?? Paperclip;
            return <Icon key={attachment.id} size={13} aria-hidden="true" />;
          })}
          {attachments.length > queuedAttachmentIconLimit && <Ellipsis size={13} aria-hidden="true" />}
        </span>
      )}
      {text}
    </span>
  );
}

function ComposerChip({ as: Component = 'div', children, className = '', icon: Icon, ...props }) {
  return (
    <Component className={`composer-chip${className ? ` ${className}` : ''}`} {...props}>
      <Icon size={14} aria-hidden="true" />
      {children}
    </Component>
  );
}

function PersistentDeadlineMenu({ efforts, selected, onSelect }) {
  const supported = new Set(efforts);
  const active = Boolean(persistentDeadlineFor(selected));
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  const check = <span className="model-reasoning-check">{active && <Check size={13} />}</span>;

  return (
    <div
      className="model-reasoning-submenu-holder"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onBlur={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
          queueMicrotask(() => menuRef.current?.querySelector('button')?.focus());
        } else if (open && (event.key === 'Escape' || event.key === 'ArrowLeft')) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          event.currentTarget.querySelector('button')?.focus();
        }
      }}
    >
      <DropdownMenuItem
        className="model-reasoning-trigger"
        aria-label="Persistent"
        aria-haspopup="menu"
        aria-expanded={open}
        active={active}
        icon={check}
        onClick={() => setOpen(true)}
      >
        <span>Persistent</span>
        <ChevronRight size={13} />
      </DropdownMenuItem>
      <Presence when={open}>{() => (
        <DropdownMenu
          ref={menuRef}
          className="model-reasoning-submenu"
          role="menu"
          aria-label="Persistent deadline"
          submenu
          bottomMargin={modelMenuBottomMargin}
        >
          {persistentDeadlines.filter(({ effort }) => supported.has(effort)).map(({ effort, label }) => (
            <DropdownMenuItem
              key={effort}
              role="menuitemradio"
              aria-checked={selected === effort}
              active={selected === effort}
              icon={<span className="model-reasoning-check">{selected === effort && <Check size={13} />}</span>}
              onClick={() => onSelect(effort)}
            >
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
      )}</Presence>
    </div>
  );
}

export function Composer({
  containerRef,
  conversationId,
  isRunning,
  onSend,
  onExpandPrompt,
  onTranslatePrompt,
  onStop,
  onQuickCompress,
  onCompress,
  onCreateSideChat,
  subagents = [],
  tasks = [],
  onOpenTasks,
  onOpenSubagents,
  editStats = null,
  queueBaseline,
  steeredMessages = [],
  queuedMessages: pendingQueue = [],
  onCancelQueued,
  onReorderQueued,
  onSteerQueued,
  droppedFiles,
  modelName,
  recentProjects = [],
  models,
  favorites,
  intelligenceLevels = emptyIntelligenceLevels,
  currentModel: initialModel,
  contextUsage,
  onChooseModel,
  project: currentProject,
  projectLocked,
  projectSelectable = false,
  changeProjectOnSend = false,
  showProject = true,
  onChooseProject,
  onUseHome,
  onToggleFavorite,
  workMode: initialWorkMode = null,
  onWorkModeChange,
  ultraMode: initialUltraMode = false,
  onUltraModeChange,
  goal = null,
  goalPreparation = null,
  onGoalAction,
  onGoalProgress,
  pendingAttachment,
  onPendingAttachmentConsumed,
  messageDeliveryMode = 'queue',
  autoFocus = false,
  defaultPermissionMode = 'approve_for_me',
  initialState = null,
  persistState = true,
  inline = false,
  botMode = false,
  onShowBotInPanel,
  onCancel,
  floatActions = null,
}) {
  const [text, setText] = useState(initialState?.text ?? '');
  const [attachments, setAttachments] = useState(() => initialState?.attachments ?? []);
  const [currentModel, setCurrentModel] = useState(initialState?.model ?? initialModel);
  const [workMode, setWorkMode] = useState(initialState?.workMode ?? initialWorkMode);
  const [ultraMode, setUltraMode] = useState(initialState?.ultraMode ?? initialUltraMode);
  const [plusOpen, setPlusOpen] = useState(false);
  const [secretDialog, setSecretDialog] = useState(null);
  const [promptExpanding, setPromptExpanding] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [permissionMode, setPermissionMode] = useState(
    initialState?.permissionMode ?? defaultPermissionMode,
  );
  const [advancedPickerOpen, setAdvancedPickerOpen] = useState(false);
  const [advancedModelSubmenuOpen, setAdvancedModelSubmenuOpen] = useState(false);
  const [advancedEffortSubmenuOpen, setAdvancedEffortSubmenuOpen] = useState(false);
  const [intelligencePreviewIndex, setIntelligencePreviewIndex] = useState(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [delayMinutes, setDelayMinutes] = useState(null);
  const delay = delayOptions.find((option) => option.value === delayMinutes);
  const [commandStage, setCommandStage] = useState(null);
  const [commandDraft, setCommandDraft] = useState(null);
  const [commandIndex, setCommandIndex] = useState(0);
  const [debouncedCommand, setDebouncedCommand] = useState({ mode: null, query: '' });
  const [cursorPosition, setCursorPosition] = useState(text.length);
  const [contextCommands, setContextCommands] = useState([]);
  const [contextCommandsRevision, setContextCommandsRevision] = useState(0);
  const [mentionCandidates, setMentionCandidates] = useState({ paths: [], servers: [] });
  const [mentionsLoading, setMentionsLoading] = useState(false);
  const [mentionsError, setMentionsError] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState(null);
  const [reasoningEffort, setReasoningEffort] = useState(() => initialState?.reasoningEffort ?? readPersistedReasoningEffort(initialModel) ?? null);
  const [recording, setRecording] = useState(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [workspaceCreating, setWorkspaceCreating] = useState(false);
  const [projectSelecting, setProjectSelecting] = useState(false);
  const [destination, setDestination] = useState(null);
  const destinationPath = changeProjectOnSend && destination?.conversationId === conversationId
    ? destination?.path : null;
  const changingProject = Boolean(destinationPath && destinationPath !== currentProject?.path);
  const project = changingProject
    ? recentProjects.find((item) => item.path === destinationPath) ?? destination
    : currentProject;

  function restoreDestination(path) {
    setDestination(path ? { conversationId, path, displayPath: path } : null);
  }
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState('');
  const [draggedPendingMessage, setDraggedPendingMessage] = useState(null);
  const [queueMutationPending, setQueueMutationPending] = useState(false);
  const [queuedMenu, setQueuedMenu] = useState(null);
  const [attachmentMenu, setAttachmentMenu] = useState(null);
  const attachmentMenuRef = useRef(null);
  const [editingQueuedMessageId, setEditingQueuedMessageId] = useState(null);
  const [goalDialogOpen, setGoalDialogOpen] = useState(false);
  const [goalBudgetOpen, setGoalBudgetOpen] = useState(false);
  const [goalBudgetIdentity, setGoalBudgetIdentity] = useState(null);
  const [goalTokenLimit, setGoalTokenLimit] = useState(null);
  const [goalTimeLimit, setGoalTimeLimit] = useState(null);
  const [goalBudgetError, setGoalBudgetError] = useState('');
  const originalGoalBudgetRef = useRef(null);
  const [providerUsageProviders, setProviderUsageProviders] = useState([]);
  const [providerUsagesOpen, setProviderUsagesOpen] = useState(false);
  const [contextUsageOpen, setContextUsageOpen] = useState(false);
  const [goalSpecification, setGoalSpecification] = useState('');
  const [goalAction, setGoalAction] = useState(null);
  const [goalNow, setGoalNow] = useState(Date.now());
  const plusHolderRef = useRef(null);
  const permissionMenuRef = useRef(null);
  const modelMenuRef = useRef(null);
  const intelligencePreviewIndexRef = useRef(null);
  const projectMenuRef = useRef(null);
  const projectSearchRef = useRef(null);
  const textAreaRef = useRef(null);
  const commandListRef = useRef(null);
  const textRef = useRef(text);
  const conversationIdRef = useRef(conversationId);
  const promptExpandingRef = useRef(false);
  const composerStatesRef = useRef(new Map());
  const hydratedScopeRef = useRef(null);
  const restoringDraftRef = useRef(false);
  const draftRevisionRef = useRef(0);
  const editedAtRef = useRef(null);
  const webDrafts = window.chatApp.webDrafts;
  const moveDraftRef = useRef(false);
  const movedDraftRef = useRef(null);
  textRef.current = text;
  conversationIdRef.current = conversationId;
  const draftProjectPath = conversationId ? null : project?.path ?? null;
  const persistenceScope = persistState
    ? conversationId ?? (draftProjectPath ? `draft:${draftProjectPath}` : null)
    : null;
  if (persistenceScope) {
    composerStatesRef.current.set(persistenceScope, {
      ...(conversationId ? { conversationId } : { projectPath: draftProjectPath }),
      permissionMode,
      model: currentModel,
      reasoningEffort,
      workMode,
      ultraMode,
      draftText: commandDraft?.text ?? text,
      ...(destinationPath && { destinationPath }),
      delayMinutes,
      attachments,
    });
  }

  const highlightsRef = useRef(null);
  const inlineMarkers = commandStage ? [] : attachments
    .filter((item) => isInlineContext(item) && text.startsWith(item.name, item.inlineStart))
    .sort((left, right) => left.inlineStart - right.inlineStart);
  const commandInvocation = commandStage
    ? null
    : findComposerInvocation(text, cursorPosition, inlineMarkers);
  const commandStart = commandInvocation?.start ?? -1;
  const commandMode = commandStage
    ?? (commandInvocation ? commandInvocation.prefix === '@' ? 'mentions' : 'commands' : null);
  const commandPrefix = commandInvocation?.prefix ?? '/';
  const commandQuery = ['commands', 'mentions'].includes(commandMode)
    ? commandInvocation?.query ?? ''
    : commandMode
      ? text
      : '';
  const debouncedCommandQuery = debouncedCommand.mode === commandMode
    ? debouncedCommand.query
    : '';
  const commandQueryReady = debouncedCommand.mode === commandMode
    && debouncedCommand.query === commandQuery;
  const { modelsById, currentModelConfig, favoriteModels } = useMemo(() => {
    const modelsById = new Map(models.map((model) => [model.id, model]));
    const nextFavoriteModels = favorites
      .map((modelId) => modelsById.get(modelId))
      .filter(Boolean);

    return {
      modelsById,
      currentModelConfig: modelsById.get(currentModel) ?? null,
      favoriteModels: nextFavoriteModels,
    };
  }, [currentModel, favorites, models]);
  const currentModelDefaultReasoningEffort = currentModelConfig?.reasoning.includes('medium')
    ? 'medium'
    : currentModelConfig?.reasoning[0] ?? null;
  const activeReasoningEffort = currentModelConfig?.reasoning.includes(reasoningEffort)
    ? reasoningEffort
    : currentModelDefaultReasoningEffort;
  const usableIntelligenceLevels = useMemo(() => {
    const modelsById = new Map(models.map((model) => [model.id, model]));
    return intelligenceLevels.filter((level) => level?.modelId && modelsById.has(level.modelId));
  }, [intelligenceLevels, models]);
  const hasIntelligenceSlider = usableIntelligenceLevels.length >= intelligenceLevelLimits.min;
  const activeIntelligenceIndex = usableIntelligenceLevels.findIndex((level) => (
    level.modelId === currentModel
    && (level.reasoningEffort ?? currentModelDefaultReasoningEffort) === activeReasoningEffort
  ));
  const maxIntelligenceIndex = Math.max(usableIntelligenceLevels.length - 1, 0);
  const committedIntelligenceIndex = Math.min(
    Math.max(activeIntelligenceIndex, 0),
    maxIntelligenceIndex,
  );
  const intelligenceLevelIndex = intelligencePreviewIndex ?? committedIntelligenceIndex;
  const activeSliderLevel = usableIntelligenceLevels[intelligenceLevelIndex] ?? null;
  const activeSliderModel = models.find((model) => model.id === activeSliderLevel?.modelId) ?? null;
  const activeSliderEffort = activeSliderLevel?.reasoningEffort
    ?? (activeSliderModel?.reasoning.includes('medium')
      ? 'medium'
      : activeSliderModel?.reasoning[0] ?? null);
  const activeSliderValue = activeSliderModel
    ? `${splitFastModelName(activeSliderModel.name).name} - ${titleCaseEffort(activeSliderEffort) || 'Default'}`
    : undefined;
  const sliderFillPercent = maxIntelligenceIndex > 0
    ? (committedIntelligenceIndex / maxIntelligenceIndex) * 100
    : 100;
  const sliderThumbOffset = maxIntelligenceIndex > 0
    ? 13 - ((committedIntelligenceIndex / maxIntelligenceIndex) * 26)
    : 0;
  const previewingIntelligence = modelMenuOpen
    && hasIntelligenceSlider
    && !advancedPickerOpen
    && intelligencePreviewIndex !== null;
  const chipModel = splitFastModelName(
    previewingIntelligence
      ? activeSliderModel?.name ?? ''
      : currentModelConfig?.name ?? modelName ?? '',
  );
  const chipEffortLabel = titleCaseEffort(
    previewingIntelligence ? activeSliderEffort : activeReasoningEffort,
  ) || null;
  const activePermissionMode = permissionModes.find((mode) => mode.id === permissionMode);
  const commandOptions = useMemo(() => {
    const normalized = debouncedCommandQuery.trim().toLowerCase();

    if (commandMode === 'commands') {
      const builtInCommands = commandPrefix === '/'
        ? composerCommands.flatMap((command) => (
          (!botMode || command.availableInBot !== false)
          && (command.id !== 'delay' || !inline)
          && (command.id !== 'compress' || projectLocked)
          && (command.id !== 'side' || onCreateSideChat)
          && (command.id !== 'usage' || providerUsageProviders.length > 0)
            ? [{
                ...command,
                label: `/${command.name}`,
              }]
            : []
        ))
        : [];
      const markerCommands = contextCommands
        .filter(({ type }) => (commandPrefix === '/' ? ['workflow', 'agent'] : ['skill']).includes(type))
        .filter((command) => command.name !== 'side' || onCreateSideChat)
        .map((command) => ({
          ...command,
          kind: 'context_marker',
          label: `${commandPrefix}${command.name}`,
        }));
      const names = new Set();

      return [...builtInCommands, ...markerCommands]
        .filter((command) => command.name.includes(normalized))
        .sort((left, right) => (
          Number(right.name === normalized) - Number(left.name === normalized)
        ))
        .filter((command) => {
          if (names.has(command.name)) return false;
          names.add(command.name);
          return true;
        });
    }

    if (commandMode === 'mentions') {
      const optionalContexts = [
        {
          id: 'context:thread',
          kind: 'optional_context',
          contextType: 'thread',
          label: '@thread',
          description: 'Current thread and related conversation context',
        },
        {
          id: 'context:memory',
          kind: 'optional_context',
          contextType: 'memory',
          label: '@memory',
          description: 'Relevant persistent memory',
        },
      ].filter((option) => option.label.slice(1).includes(normalized));
      const servers = mentionCandidates.servers
        .filter((server) => `${server.name} ${server.scope}`.toLowerCase().includes(normalized))
        .map((server) => ({
          id: `mcp:${server.key}`,
          kind: 'mcp_server',
          label: `@${server.name}`,
          description: `${server.scope === 'folder' ? 'Project' : 'Global'} MCP server`,
          server,
        }));
      const paths = mentionCandidates.paths.map((item) => ({
        id: `${item.type}:${item.path}`,
        kind: item.type,
        label: `@${item.path}`,
        description: item.type === 'directory'
          ? 'Directory'
          : item.text ? 'Text file' : 'File',
        path: item.path,
      }));
      return [...optionalContexts, ...servers, ...paths];
    }

    if (commandMode === 'models') {
      return models
        .filter((model) => (
          `${model.name} ${model.modelId} ${model.providerName}`.toLowerCase().includes(normalized)
        ))
        .map((model) => ({
          id: model.id,
          label: model.name,
          description: `${model.providerName} · ${model.modelId}`,
          value: model.id,
          selected: model.id === currentModel,
        }));
    }

    if (commandMode === 'delay') {
      return delayOptions.filter((option) => option.label.includes(normalized));
    }
    if (commandMode === 'efforts') {
      return (currentModelConfig?.reasoning ?? [])
        .filter((effort) => effort.includes(normalized))
        .map((effort) => ({
          id: effort,
          label: titleCaseEffort(effort),
          description: {
            max: 'Maximum reasoning depth',
            persistent: 'Work until done or the deadline. May use substantially more tokens.',
          }[effort] ?? `${titleCaseEffort(effort)} reasoning effort`,
          value: effort,
          selected: effort === activeReasoningEffort,
        }));
    }

    return [];
  }, [
    activeReasoningEffort,
    botMode,
    commandMode,
    commandPrefix,
    inline,
    contextCommands,
    debouncedCommandQuery,
    currentModel,
    currentModelConfig,
    mentionCandidates,
    models,
    onCreateSideChat,
    projectLocked,
    providerUsageProviders.length,
  ]);
  const visibleCommandOptions = commandOptions.slice(0, commandResultLimit);
  const activeCommandOption = commandQueryReady
    ? visibleCommandOptions[commandIndex] ?? visibleCommandOptions[0] ?? null
    : null;
  const activeGoal = goal && ['active', 'paused'].includes(goal.status) ? goal : null;
  const finishedGoal = goal && ['completed', 'blocked', 'cancelled'].includes(goal.status) ? goal : null;
  const visibleGoal = activeGoal ?? finishedGoal;
  const effectiveWorkMode = botMode ? null : workMode === 'plan' ? 'plan' : activeGoal ? 'goal' : workMode;
  const effectiveUltraMode = botMode ? false : ultraMode;
  const pursuitMode = effectiveWorkMode === 'goal' && effectiveUltraMode;
  const canSend = !goalPreparation && !promptExpanding && !commandMode && (
    effectiveWorkMode === 'goal' && !activeGoal
      ? Boolean(text.trim())
      : Boolean(text.trim() || attachments.length > 0)
  );
  const queuedMessages = pendingQueue.filter((message) => !message.deliverAt);
  const delayedMessages = pendingQueue.filter((message) => message.deliverAt)
    .sort((a, b) => Date.parse(a.deliverAt) - Date.parse(b.deliverAt));
  const pendingMessages = [...steeredMessages, ...pendingQueue];
  const delayedMenu = delayedMessages.some(({ id }) => id === queuedMenu?.messageId);
  const canResumeQueue = !isRunning && (steeredMessages.length > 0 || queuedMessages.length > 0);
  const workingSubagents = subagents.filter((subagent) => subagent.status === 'working').length;
  const finishedSubagents = subagents.filter((subagent) => subagent.status === 'finished').length;
  const failedSubagents = subagents.filter((subagent) => subagent.status === 'failed').length;
  const contextPercent = contextUsage?.limit
    ? Math.min(100, Math.max(0, Math.round((contextUsage.tokens / contextUsage.limit) * 100)))
    : null;
  const goalElapsedMs = visibleGoal
    ? visibleGoal.activeElapsedMs + (
        visibleGoal.status === 'active' && visibleGoal.resumedAt
          ? Math.max(0, goalNow - new Date(visibleGoal.resumedAt).getTime())
          : 0
      )
    : 0;
  const goalElapsedSeconds = Math.floor(goalElapsedMs / 1000);
  const goalElapsedLabel = [
    Math.floor(goalElapsedSeconds / 3600),
    Math.floor((goalElapsedSeconds % 3600) / 60),
    goalElapsedSeconds % 60,
  ].map((part) => String(part).padStart(2, '0')).join(':');
  const goalStatusLabel = activeGoal
    ? activeGoal.status === 'paused' ? 'Paused' : 'Working'
    : finishedGoal?.status === 'completed'
      ? 'Completed'
      : finishedGoal?.status === 'blocked'
        ? 'Blocked'
        : 'Stopped';
  const goalTokens = visibleGoal?.tokensTransacted ?? 0;
  const goalTokenLimitReached = activeGoal?.tokenLimit != null && goalTokens >= activeGoal.tokenLimit;
  const goalTimeLimitReached = activeGoal?.timeLimitMs != null && goalElapsedMs >= activeGoal.timeLimitMs;
  const goalBudgetReached = goalTokenLimitReached || goalTimeLimitReached;
  const goalTokenLabel = goalTokens > 0
    ? goalTokens >= 1_000_000
      ? `${(goalTokens / 1_000_000).toFixed(goalTokens >= 10_000_000 ? 0 : 1)}M`
      : goalTokens >= 1_000
        ? `${Math.round(goalTokens / 1_000)}K`
        : String(goalTokens)
    : null;
  const filteredRecentProjects = useMemo(() => {
    const query = projectQuery.trim().toLowerCase();
    if (!query) return recentProjects;
    return recentProjects.filter((recentProject) => (
      `${recentProject.name} ${recentProject.displayPath} ${recentProject.gitBranch ?? ''}`
        .toLowerCase()
        .includes(query)
    ));
  }, [projectQuery, recentProjects]);

  useEffect(() => {
    let active = true;
    hydratedScopeRef.current = null;
    editedAtRef.current = null;
    restoringDraftRef.current = false;
    const movedDraft = movedDraftRef.current;
    movedDraftRef.current = null;
    if (!persistState) return () => { active = false; };
    setText(movedDraft?.draftText ?? '');
    setDelayMinutes(movedDraft?.delayMinutes ?? null);
    setCommandStage(null);
    setCommandDraft(null);
    setAttachments(movedDraft?.attachments ?? []);
    setPermissionMode(defaultPermissionMode);
    setCurrentModel(initialModel);
    setReasoningEffort(initialState?.reasoningEffort ?? readPersistedReasoningEffort(initialModel) ?? null);
    setWorkMode(initialWorkMode);
    setUltraMode(initialUltraMode);

    if (!persistenceScope) return () => { active = false; };

    const read = () => conversationId
      ? window.chatApp.composerState.get(conversationId)
      : window.chatApp.composerDraft.get(draftProjectPath);
    const applyRemote = (state) => {
      if (!active || !state) return;
      restoringDraftRef.current = true;
      setText(state.draftText ?? '');
      restoreDestination(state.destinationPath);
      setDelayMinutes(state.delayMinutes ?? null);
      setAttachments(state.attachments ?? []);
      setCommandDraft(null);
      setCommandStage(null);
    };
    const refresh = async () => {
      const revision = draftRevisionRef.current;
      const state = await webDrafts.load(persistenceScope, read);
      if (revision === draftRevisionRef.current) applyRemote(state);
    };
    const unsubscribe = webDrafts?.subscribe(persistenceScope, applyRemote);
    if (webDrafts) window.addEventListener('avi:reconnected', refresh);
    const initialRevision = draftRevisionRef.current;
    (webDrafts ? webDrafts.load(persistenceScope, read) : read())
      .then((state) => {
        if (!active || initialRevision !== draftRevisionRef.current) return;
        restoringDraftRef.current = !movedDraft;
        const savedModel = models.some((model) => model.id === state?.model) ? state.model : null;
        const movedText = movedDraft?.draftText ?? '';
        const mergedText = [state?.draftText, movedText].filter(Boolean).join('\n\n');
        setText(mergedText);
        restoreDestination(state?.destinationPath);
        setDelayMinutes(movedDraft?.delayMinutes ?? state?.delayMinutes ?? null);
        setAttachments((items) => [
          ...(state?.attachments ?? []),
          ...rebaseInlineContext(items, movedText, mergedText, 0).filter((item) => !(state?.attachments ?? []).some(
            (attachment) => attachment.id === item.id,
          )),
        ]);
        setPermissionMode(state?.permissionMode ?? defaultPermissionMode);
        setCurrentModel(botMode ? initialModel : savedModel || initialModel);
        setReasoningEffort(state?.reasoningEffort ?? null);
        setWorkMode(botMode || !state ? initialWorkMode : state.workMode);
        setUltraMode(botMode || !state ? initialUltraMode : state.ultraMode);
        if (!conversationId && state) {
          if (savedModel && savedModel !== initialModel) onChooseModel(savedModel);
          onWorkModeChange?.(state.workMode);
          onUltraModeChange?.(state.ultraMode, state.workMode);
        }
        hydratedScopeRef.current = persistenceScope;
      })
      .catch(() => {
        if (active) hydratedScopeRef.current = persistenceScope;
      });

    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener('avi:reconnected', refresh);
      const moving = moveDraftRef.current;
      moveDraftRef.current = false;
      const state = composerStatesRef.current.get(persistenceScope);
      if (hydratedScopeRef.current !== persistenceScope || !state) return;
      if (moving) movedDraftRef.current = state;
      if (moving) saveComposerSnapshot({ ...state, draftText: '', delayMinutes: null, attachments: [] }, true);
      else if (editedAtRef.current) saveComposerSnapshot({ ...state, draftUpdatedAt: editedAtRef.current });
    };
  }, [persistenceScope]);

  useEffect(() => {
    if (!persistState) return;
    // 2026-12-16: A thread stores Plan or Ultra, not a pending Goal selected in its composer.
    setWorkMode((current) => conversationId && !initialWorkMode && current === 'goal' ? current : initialWorkMode);
    setUltraMode(initialUltraMode);
  }, [conversationId, initialUltraMode, initialWorkMode, persistState]);

  useEffect(() => {
    if (!persistState || initialModel === currentModel) return;
    setCurrentModel(initialModel);
    setReasoningEffort(readPersistedReasoningEffort(initialModel) ?? null);
  }, [initialModel, persistState]);

  useEffect(() => {
    if (!persistState || !currentModel || !reasoningEffort) return;
    if (!currentModelConfig?.reasoning?.includes(reasoningEffort)) return;
    writePersistedReasoningEffort(currentModel, reasoningEffort);
  }, [currentModel, currentModelConfig, persistState, reasoningEffort]);

  useEffect(() => {
    if (!persistenceScope) return undefined;
    const snapshot = composerStatesRef.current.get(persistenceScope);
    if (hydratedScopeRef.current !== persistenceScope) return undefined;
    if (restoringDraftRef.current) {
      restoringDraftRef.current = false;
      return undefined;
    }
    draftRevisionRef.current++;
    editedAtRef.current = new Date().toISOString();
    webDrafts?.edit(persistableComposerState(snapshot));
    const timer = window.setTimeout(() => {
      const state = composerStatesRef.current.get(persistenceScope);
      if (state) saveComposerSnapshot({ ...state, draftUpdatedAt: editedAtRef.current });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    attachments,
    currentModel,
    delayMinutes,
    destinationPath,
    permissionMode,
    persistenceScope,
    reasoningEffort,
    text,
    ultraMode,
    webDrafts,
    workMode,
  ]);

  useEffect(() => {
    if (!persistenceScope) return undefined;
    const saveOnClose = () => {
      const state = composerStatesRef.current.get(persistenceScope);
      if (state && hydratedScopeRef.current === persistenceScope && editedAtRef.current) {
        saveComposerSnapshot({ ...state, draftUpdatedAt: editedAtRef.current });
      }
    };
    window.addEventListener('beforeunload', saveOnClose);
    return () => window.removeEventListener('beforeunload', saveOnClose);
  }, [persistenceScope]);

  useEffect(() => {
    setGoalNow(Date.now());
    if (activeGoal?.status !== 'active') return undefined;
    const timer = window.setInterval(() => setGoalNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeGoal?.id, activeGoal?.status, activeGoal?.resumedAt]);

  useEffect(() => {
    if (!commandMode) {
      setDebouncedCommand({ mode: null, query: '' });
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setDebouncedCommand({ mode: commandMode, query: commandQuery });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [commandMode, commandQuery]);

  useEffect(() => {
    setCommandIndex(0);
  }, [commandMode, currentModel, debouncedCommandQuery]);

  useLayoutEffect(() => {
    commandListRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
        container: 'nearest',
        behavior: 'instant',
      });
  }, [commandIndex, commandOptions]);

  useEffect(() => {
    let active = true;
    window.chatApp.providers.usages()
      .then((items) => {
        if (active) setProviderUsageProviders(Array.isArray(items) ? items : []);
      })
      .catch(() => {
        if (active) setProviderUsageProviders([]);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    window.chatApp.context.commands(project?.path)
      .then((commands) => {
        if (active) setContextCommands(commands);
      })
      .catch(() => {
        if (active) setContextCommands([]);
      });

    return () => {
      active = false;
    };
  }, [project?.path, contextCommandsRevision]);

  useEffect(() => {
    if (commandMode !== 'mentions' || !project?.path) {
      setMentionsLoading(false);
      setMentionsError(false);
      if (commandMode !== 'mentions') setMentionCandidates({ paths: [], servers: [] });
      return undefined;
    }
    if (!commandQueryReady) {
      setMentionCandidates({ paths: [], servers: [] });
      setMentionsLoading(true);
      setMentionsError(false);
      return undefined;
    }

    let active = true;
    setMentionsLoading(true);
    setMentionsError(false);
    window.chatApp.mentions.list({ folderPath: project.path, query: debouncedCommandQuery })
      .then((candidates) => {
        if (!active) return;
        setMentionCandidates(candidates);
        setMentionsLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setMentionCandidates({ paths: [], servers: [] });
        setMentionsLoading(false);
        setMentionsError(true);
      });

    return () => {
      active = false;
    };
  }, [commandMode, commandQueryReady, debouncedCommandQuery, project?.path]);

  useEffect(() => {
    if (!droppedFiles?.files.length) return;

    Promise.all(droppedFiles.files.map(fileToAttachment))
      .then((next) => setAttachments((items) => [...items, ...next]))
      .catch(() => {});
  }, [droppedFiles]);

  useEffect(() => {
    if (!pendingAttachment) return;

    setAttachments((items) => (
      items.some((item) => item.id === pendingAttachment.id)
        ? items
        : [...items, pendingAttachment]
    ));
    onPendingAttachmentConsumed?.(pendingAttachment.id);
    queueMicrotask(() => textAreaRef.current?.focus());
  }, [onPendingAttachmentConsumed, pendingAttachment]);

  useEffect(() => {
    if (!plusOpen) return undefined;
    const close = (event) => {
      if (plusHolderRef.current?.contains(event.target)) return;
      setPlusOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [plusOpen]);

  useEffect(() => {
    if (!modelMenuOpen) return undefined;
    const close = (event) => {
      if (modelMenuRef.current?.contains(event.target)) return;
      closeModelMenu();
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [modelMenuOpen]);

  useEffect(() => {
    if (!permissionMenuOpen) return undefined;
    const close = (event) => {
      if (permissionMenuRef.current?.contains(event.target)) return;
      setPermissionMenuOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [permissionMenuOpen]);

  useEffect(() => {
    if (!projectMenuOpen) return undefined;
    setProjectQuery('');
    queueMicrotask(() => projectSearchRef.current?.focus());

    const close = (event) => {
      if (projectMenuRef.current?.contains(event.target)) return;
      setProjectMenuOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [projectMenuOpen]);

  useEffect(() => {
    if (!queuedMenu) return undefined;
    const close = (event) => {
      if (event.target.closest?.('.queued-message-actions-menu')) return;
      if (event.target.closest?.('[data-queue-menu-trigger]')) return;
      setQueuedMenu(null);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [queuedMenu]);

  useEffect(() => {
    if (!attachmentMenu) return undefined;
    const controller = new AbortController();
    window.addEventListener('pointerdown', (event) => {
      if (!attachmentMenuRef.current?.contains(event.target)) setAttachmentMenu(null);
    }, { signal: controller.signal, capture: true });
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.stopImmediatePropagation();
      setAttachmentMenu(null);
      attachmentMenu.target.focus();
    }, { signal: controller.signal, capture: true });
    window.addEventListener('resize', () => setAttachmentMenu(null), { signal: controller.signal });
    attachmentMenuRef.current?.querySelector('[role="menuitem"]:not(:disabled)')?.focus();
    return () => controller.abort();
  }, [attachmentMenu]);

  useEffect(() => {
    if (attachmentMenu && !attachments.some((item) => item.id === attachmentMenu.attachment.id)) {
      setAttachmentMenu(null);
    }
  }, [attachmentMenu, attachments]);

  useEffect(() => {
    if (queuedMenu && !pendingMessages.some((message) => message.id === queuedMenu.messageId)) {
      setQueuedMenu(null);
    }
  }, [queuedMenu, pendingMessages]);

  useEffect(() => {
    if (!recording?.analyser || recording.paused || recording.stopping || recording.error) {
      setAudioLevel(0);
      return undefined;
    }

    const samples = new Uint8Array(recording.analyser.fftSize);
    let frameId = 0;
    const updateLevel = () => {
      recording.analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) {
        const centered = (sample - 128) / 128;
        sum += centered * centered;
      }
      setAudioLevel(Math.min(1, Math.sqrt(sum / samples.length) * 5));
      frameId = window.requestAnimationFrame(updateLevel);
    };
    updateLevel();

    return () => window.cancelAnimationFrame(frameId);
  }, [recording]);

  async function changeWorkMode(nextWorkMode) {
    const normalizedWorkMode = ['plan', 'goal'].includes(nextWorkMode)
      ? nextWorkMode
      : null;
    const accepted = await onWorkModeChange?.(normalizedWorkMode);
    if (accepted === false) return;
    setWorkMode(normalizedWorkMode);
    if (normalizedWorkMode === 'plan') setUltraMode(false);
  }

  async function changeUltraMode(enabled, nextWorkMode = workMode === 'goal' ? 'goal' : null) {
    const accepted = await onUltraModeChange?.(enabled, nextWorkMode);
    if (accepted === false) return;
    setWorkMode(nextWorkMode);
    setUltraMode(enabled);
  }

  function changePursuitMode(enabled) {
    return changeUltraMode(enabled, enabled && !activeGoal ? 'goal' : null);
  }

  async function updateDelivery(messageId, minutes = null) {
    setQueueMutationPending(true);
    setQueuedMenu(null);
    try {
      if (minutes === null) {
        await window.chatApp.chat.sendQueuedImmediately({ conversationId, messageId });
      } else {
        await window.chatApp.chat.snoozeDelayed({ conversationId, messageId, minutes });
      }
      textAreaRef.current?.focus();
    } catch (error) {
      window.alert(error.message);
    } finally {
      setQueueMutationPending(false);
    }
  }

  async function sendToProject(payload) {
    if (!destinationPath) return onSend(payload);
    const result = await onSend({ ...payload, changeDirectory: true, project });
    if (result) setDestination((value) => value === destination ? null : value);
    return result;
  }

  async function submit({ steer = false } = {}) {
    if (!canSend) return;
    const payload = {
      text,
      attachments: attachments.map((item) => pendingSecrets.get(item) ?? item),
      steer: inline || delay ? false : steer,
      ...(delay && { delayMinutes }),
      model: currentModel,
      reasoningEffort: activeReasoningEffort,
      permissionMode,
      workMode: effectiveWorkMode,
      ultraMode: effectiveUltraMode,
    };
    if (inline) {
      await onSend(payload);
      return;
    }
    const rect = textAreaRef.current?.getBoundingClientRect();
    const sendOrigin = rect && { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    setText('');
    setCursorPosition(0);
    setAttachments([]);
    setDelayMinutes(null);
    const state = composerStatesRef.current.get(persistenceScope);
    if (state) {
      const cleared = { ...state, draftText: '', delayMinutes: null, attachments: [] };
      delete cleared.destinationPath;
      composerStatesRef.current.set(persistenceScope, cleared);
      saveComposerSnapshot(cleared, true);
    }
    if (await sendToProject({ ...payload, sendOrigin }) === false) {
      setText(payload.text);
      setDelayMinutes(delayMinutes);
      setAttachments(attachments);
    }
  }

  async function switchProjectWithDraft(switchProject) {
    if (conversationId) {
      const selected = await switchProject();
      if (selected && changeProjectOnSend) {
        setDestination(selected.path === currentProject.path ? null : { ...selected, conversationId });
      }
      return;
    }
    moveDraftRef.current = true;
    const nextProject = await switchProject();
    if (!nextProject || nextProject.path === project?.path) moveDraftRef.current = false;
  }

  function closeModelMenu() {
    setModelMenuOpen(false);
    setAdvancedPickerOpen(false);
    setAdvancedModelSubmenuOpen(false);
    setAdvancedEffortSubmenuOpen(false);
    intelligencePreviewIndexRef.current = null;
    setIntelligencePreviewIndex(null);
  }

  function chooseEffort(effort) {
    setReasoningEffort(effort);
    if (persistState) writePersistedReasoningEffort(currentModel, effort);
    closeModelMenu();
  }

  function chooseModel(modelId) {
    setCurrentModel(modelId);
    onChooseModel(modelId);
    setReasoningEffort(readPersistedReasoningEffort(modelId) ?? null);
    closeModelMenu();
    setModelPickerOpen(false);
  }

  function updateIntelligenceSliderPosition(input, position) {
    const ratio = maxIntelligenceIndex > 0 ? position / maxIntelligenceIndex : 1;
    const slider = input.parentElement;
    input.value = String(position);
    slider.style.setProperty('--intelligence-fill', `${ratio * 100}%`);
    slider.style.setProperty('--intelligence-thumb-offset', `${13 - (ratio * 26)}px`);
    slider.toggleAttribute('data-max', position === maxIntelligenceIndex);
  }

  useEffect(() => {
    const onShortcut = ({ detail: id }) => {
      if (!id.startsWith('model.') && !id.startsWith('reasoning.')) return;
      const container = textAreaRef.current?.closest('.composer-wrap');
      const focused = document.activeElement?.closest('.composer-wrap');
      const target = focused ?? document.querySelector('.chat-area:not(.auxiliary-chat-view) .composer-wrap, .quick-chat-window .composer-wrap');
      if (!container || container !== target || document.querySelector(':is([role="dialog"], .dialog-backdrop):not([data-closing], [data-closing] *)')) return;
      const direction = id.endsWith('.next') ? 1 : -1;
      if (id.startsWith('model.')) {
        if (hasIntelligenceSlider) commitIntelligencePreview(Math.max(0, Math.min(maxIntelligenceIndex, committedIntelligenceIndex + direction)));
      } else {
        const efforts = currentModelConfig?.reasoning ?? [];
        const index = efforts.indexOf(activeReasoningEffort);
        const effort = efforts[Math.max(0, Math.min(efforts.length - 1, index + direction))];
        if (effort) setReasoningEffort(effort);
      }
    };
    window.addEventListener('avi:shortcut', onShortcut);
    return () => window.removeEventListener('avi:shortcut', onShortcut);
  });

  function commitIntelligencePreview(position) {
    const snappedIndex = Math.round(position);
    const level = usableIntelligenceLevels[snappedIndex];
    intelligencePreviewIndexRef.current = snappedIndex;
    setIntelligencePreviewIndex(snappedIndex);
    if (!level) return;
    setCurrentModel(level.modelId);
    onChooseModel(level.modelId);
    setReasoningEffort(level.reasoningEffort ?? null);
    // Persist before the initial-model resync effect reads the stored effort,
    // otherwise it restores a stale effort and the committed level is lost.
    if (persistState) writePersistedReasoningEffort(level.modelId, level.reasoningEffort ?? null);
    setModelPickerOpen(false);
  }

  function exitCommandMode() {
    const nextText = commandStage && commandDraft
      ? commandDraft.text
      : commandStart >= 0
        ? `${text.slice(0, commandStart)}${text.slice(cursorPosition)}`
        : text;
    const nextCursorPosition = commandStage && commandDraft
      ? commandDraft.cursorPosition
      : commandStart >= 0
        ? commandStart
        : cursorPosition;
    setCommandStage(null);
    setCommandDraft(null);
    setCommandIndex(0);
    editDraft(nextText, nextCursorPosition);
    queueMicrotask(() => {
      textAreaRef.current?.focus();
      textAreaRef.current?.setSelectionRange(nextCursorPosition, nextCursorPosition);
    });
  }

  async function rewritePrompt(sourcePrompt, { mode = 'optimize', replaceDraft = false } = {}) {
    if (promptExpandingRef.current) return;

    const sourceConversationId = conversationId;
    if (replaceDraft) {
      setCommandStage(null);
      setCommandDraft(null);
      setCommandIndex(0);
      editDraft(sourcePrompt, commandStart);
      textRef.current = sourcePrompt;
      setCursorPosition(sourcePrompt.length);
      queueMicrotask(() => {
        textAreaRef.current?.focus();
        textAreaRef.current?.setSelectionRange(sourcePrompt.length, sourcePrompt.length);
      });
    }
    if (!sourcePrompt.trim()) return;

    setPlusOpen(false);
    promptExpandingRef.current = true;
    setPromptExpanding(mode);
    try {
      const expandedPrompt = await (mode === 'translate' ? onTranslatePrompt : onExpandPrompt)?.({
        conversationId: sourceConversationId,
        prompt: sourcePrompt,
        model: currentModel,
      });
      if (
        typeof expandedPrompt !== 'string'
        || !expandedPrompt.trim()
        || textRef.current !== sourcePrompt
        || conversationIdRef.current !== sourceConversationId
      ) return;
      setAttachments((items) => items.filter((item) => (
        !isInlineContext(item) || expandedPrompt.startsWith(item.name, item.inlineStart)
      )));
      setText(expandedPrompt);
      setCursorPosition(expandedPrompt.length);
      queueMicrotask(() => {
        textAreaRef.current?.focus();
        textAreaRef.current?.setSelectionRange(expandedPrompt.length, expandedPrompt.length);
      });
    } finally {
      promptExpandingRef.current = false;
      setPromptExpanding(false);
    }
  }

  function editDraft(nextText, cursor) {
    setText(nextText);
    setCursorPosition(cursor);
    if (!commandStage) setAttachments((items) => rebaseInlineContext(items, text, nextText, cursor));
  }

  function insertContext(option, marker) {
    const suffix = text.slice(cursorPosition);
    const separator = /^\s/.test(suffix) ? '' : ' ';
    const prefix = text.slice(0, commandStart) + option.label + separator;
    const attachment = {
      id: crypto.randomUUID(),
      kind: 'context_marker',
      inlineStart: commandStart,
      name: option.label,
      size: 0,
      ...marker,
    };
    editDraft(prefix + suffix, prefix.length);
    setAttachments((items) => [...items, attachment]);
    setCommandIndex(0);
    queueMicrotask(() => {
      textAreaRef.current?.focus();
      textAreaRef.current?.setSelectionRange(prefix.length, prefix.length);
    });
  }

  function activateCommandOption(option) {
    if (!option) return;

    if (commandMode === 'commands') {
      if (botMode && option.availableInBot === false) {
        exitCommandMode();
        return;
      }
      if (option.kind === 'context_marker') {
        const type = option.type === 'skill' ? 'Skill' : 'Workflow';
        insertContext(option, {
          markerType: option.type,
          commandName: option.name,
          text: option.type === 'agent'
            ? `Delegate this request to the ${option.name} specialized agent with invoke_specialized_agent.`
            : `${type} ${option.label}: ${option.path}`,
        });
        return;
      }
      if (option.id === 'compress') {
        exitCommandMode();
        onCompress();
        return;
      }
      if (option.id === 'quick-compress') {
        exitCommandMode();
        onQuickCompress();
        return;
      }
      if (option.id === 'optimize-prompt' || option.id === 'translate-prompt') {
        rewritePrompt(`${text.slice(0, commandStart)}${text.slice(cursorPosition)}`, {
          mode: option.id === 'translate-prompt' ? 'translate' : 'optimize',
          replaceDraft: true,
        });
        return;
      }
      if (option.id === 'side') {
        exitCommandMode();
        onCreateSideChat();
        return;
      }
      if (option.id === 'plan') {
        exitCommandMode();
        changeWorkMode('plan');
        return;
      }
      if (option.id === 'pursuit') {
        exitCommandMode();
        if (!pursuitMode) changePursuitMode(true);
        return;
      }
      if (option.id === 'ultra') {
        exitCommandMode();
        changeUltraMode(!ultraMode);
        return;
      }
      if (option.id === 'goal') {
        exitCommandMode();
        if (activeGoal) {
          setGoalSpecification(activeGoal.specification);
          setGoalDialogOpen(true);
        } else {
          changeWorkMode('goal');
        }
        return;
      }
      if (option.id === 'usage') {
        exitCommandMode();
        setProviderUsagesOpen(true);
        return;
      }
      if (option.id === 'mcp' || option.id === 'reset-context') {
        exitCommandMode();
        Promise.resolve(sendToProject({
          text: `/${option.name}`,
          attachments: [],
          reasoningEffort: activeReasoningEffort,
          permissionMode,
          workMode: effectiveWorkMode,
          ultraMode: effectiveUltraMode,
        })).then(() => {
          if (option.id === 'reset-context') setContextCommandsRevision((revision) => revision + 1);
        });
        return;
      }
      const draftText = text.slice(0, commandStart) + text.slice(cursorPosition);
      setAttachments((items) => rebaseInlineContext(items, text, draftText, commandStart));
      setCommandDraft({
        text: draftText,
        cursorPosition: commandStart,
      });
      setCommandStage(option.id);
      if (option.id === 'delay') setDebouncedCommand({ mode: 'delay', query: '' });
      setCommandIndex(0);
      setText('');
      setCursorPosition(0);
      queueMicrotask(() => textAreaRef.current?.focus());
      return;
    }

    if (commandMode === 'mentions') {
      const markerType = option.kind === 'optional_context'
        ? option.contextType
        : option.kind === 'mcp_server'
          ? 'mcp_server'
          : option.type === 'directory' || option.kind === 'directory'
            ? 'directory_reference'
            : 'file_reference';
      const markerKey = option.server?.key ?? option.path ?? option.contextType;
      const markerText = option.kind === 'optional_context'
        ? option.contextType === 'thread'
          ? 'The user explicitly mentioned @thread. Inspect the current thread context and related work threads when relevant to this request.'
          : 'The user explicitly mentioned @memory. Search persistent memory for context relevant to this request before answering.'
        : option.kind === 'mcp_server'
          ? `The user explicitly mentioned the ${option.server.name} MCP server (${option.server.scope} scope, key: ${option.server.key}). Prefer this server when its tools are relevant to the request.`
          : `${option.kind === 'directory' ? 'Directory' : 'File'} ${option.label}: ${project.path.replaceAll('\\', '/').replace(/\/$/, '')}/${option.path}`;
      insertContext(option, { markerType, markerKey, path: option.path, text: markerText });
      return;
    }

    if (commandMode === 'models') {
      chooseModel(option.value);
    } else if (commandMode === 'delay') {
      setDelayMinutes(option.value);
    } else if (commandMode === 'efforts') {
      setReasoningEffort(option.value);
      if (persistState) writePersistedReasoningEffort(currentModel, option.value);
    }
    exitCommandMode();
  }

  async function attachFromComputer() {
    const selected = await window.chatApp.files.select();
    setAttachments((items) => [...items, ...selected]);
    setPlusOpen(false);
  }

  async function handlePaste(event) {
    const files = Array.from(event.clipboardData.files ?? []);
    if (files.length > 0) {
      event.preventDefault();
      const next = await Promise.all(files.map((file) => fileToAttachment(file, 'clipboard')));
      setAttachments((items) => [...items, ...next]);
      return;
    }

    const pastedText = event.clipboardData.getData('text');
    if (pastedText && pastedText.length > 2048) {
      event.preventDefault();
      setAttachments((items) => [...items, textToAttachment(pastedText)]);
    }
  }

  function openAttachmentMenu(event, attachment) {
    if (attachment.kind === 'context_marker' || attachment.kind === 'secret') return;
    event.preventDefault();
    event.stopPropagation();
    setAttachmentMenu({
      attachment,
      target: event.currentTarget,
      left: Math.max(8, Math.min(event.clientX, window.innerWidth - 198)),
      top: Math.max(8, Math.min(event.clientY, window.innerHeight - 96)),
    });
  }

  function expandAttachment(attachment) {
    if (
      attachment.text.length > largeExpandedTextLength
      && !window.confirm(
        `"${attachment.name}" has ${attachment.text.length.toLocaleString()} characters. `
          + 'Expanding it in the composer may make editing slow and use a lot of context. Continue?',
      )
    ) return;

    const nextText = [text, attachment.text].filter(Boolean).join('\n\n');
    setText(nextText);
    setCursorPosition(nextText.length);
    setAttachments((items) => items.filter((item) => item.id !== attachment.id));
    queueMicrotask(() => {
      textAreaRef.current?.focus();
      textAreaRef.current?.setSelectionRange(nextText.length, nextText.length);
    });
  }

  function handleKeyDown(event) {
    if (event.nativeEvent.isComposing) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    if (event.key === 'Backspace' && selectionStart === selectionEnd) {
      const marker = inlineMarkers.find(({ inlineStart, name }) => {
        const end = inlineStart + name.length;
        return selectionStart > inlineStart && (
          selectionStart <= end || (selectionStart === end + 1 && text[end] === ' ')
        );
      });
      if (marker) {
        event.preventDefault();
        const start = marker.inlineStart;
        const end = Math.max(selectionStart, start + marker.name.length);
        editDraft(text.slice(0, start) + text.slice(end), start);
        queueMicrotask(() => textAreaRef.current?.setSelectionRange(start, start));
        return;
      }
    }
    if (commandMode) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (visibleCommandOptions.length === 0) return;
        setCommandIndex((current) => (
          event.key === 'ArrowDown'
            ? (current + 1) % visibleCommandOptions.length
            : (current - 1 + visibleCommandOptions.length) % visibleCommandOptions.length
        ));
        return;
      }

      if (event.key === 'Tab' || event.key === 'Enter') {
        event.preventDefault();
        activateCommandOption(activeCommandOption);
        return;
      }

      if (event.key === 'Escape' || (event.key === 'Backspace' && commandStage && text.length === 0)) {
        event.preventDefault();
        exitCommandMode();
      }
      return;
    }

    if (
      event.key !== 'Enter'
      || (window.chatApp.isPhone && !event.ctrlKey)
      || event.shiftKey
      || event.altKey
      || event.metaKey
      || event.isComposing
    ) return;

    event.preventDefault();
    submit({
      steer: inline
        ? false
        : shouldSteerMessage(messageDeliveryMode, isRunning, event.ctrlKey),
    });
  }

  async function startRecording() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mediaRecorder = new MediaRecorder(stream);
    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 64;
    source.connect(analyser);
    const chunks = [];
    mediaRecorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    mediaRecorder.start();
    setRecording({ mediaRecorder, chunks, paused: false, stream, audioContext, source, analyser });
  }

  function pauseRecording() {
    if (!recording || recording.stopping || recording.mediaRecorder.state !== 'recording') return;
    recording.mediaRecorder.pause();
    setRecording({ ...recording, paused: true });
  }

  function resumeRecording() {
    if (!recording || recording.stopping || recording.mediaRecorder.state !== 'paused') return;
    recording.mediaRecorder.resume();
    setRecording({ ...recording, paused: false });
  }

  async function sendRecording() {
    const current = recording;
    if (!current || current.stopping || current.mediaRecorder.state === 'inactive') return;
    setRecording({ ...current, stopping: true, progress: 0 });

    let attachment;
    try {
      attachment = await stopRecording(current, (progress) => {
        setRecording((value) => value && { ...value, progress });
      });
    } catch (error) {
      setRecording({ ...current, stopping: false, error: error?.message || 'Unknown error.' });
      return;
    }

    setRecording(null);
    if (delay) {
      setAttachments((items) => [...items, attachment]);
      return;
    }
    await sendToProject({
      text: '',
      attachments: [attachment],
      reasoningEffort: activeReasoningEffort,
      permissionMode,
      workMode: effectiveWorkMode,
      ultraMode: effectiveUltraMode,
    });
  }

  async function cancelRecording() {
    if (!recording || recording.stopping) return;
    if (recording.mediaRecorder.state !== 'inactive') {
      recording.mediaRecorder.stop();
    }
    cleanupRecording(recording);
    setRecording(null);
  }

  const visibleAttachments = attachments.filter((item) => !isInlineContext(item));

  return (
    <section
      ref={containerRef}
      className={`composer-wrap${inline ? ' inline-composer-wrap' : ''}`}
    >
      {floatActions}
      <Presence when={previewAttachment}>{(attachment) => (
        <AttachmentLightbox attachment={attachment} onClose={() => setPreviewAttachment(null)} />
      )}</Presence>
      <Presence when={workspaceCreating}>{() => <WorkspaceDialog onClose={() => setWorkspaceCreating(false)} onSave={(workspace) => switchProjectWithDraft(() => onChooseProject(workspace))} />}</Presence>
      {delay && (
        <ComposerChip
          as="button"
          icon={Clock3}
          type="button"
          className="delay-chip"
          title="Remove delay"
          onClick={() => {
            setDelayMinutes(null);
            textAreaRef.current?.focus();
          }}
        >
          <span>Send in {delay.label}</span>
          <X size={13} aria-label="Remove delay" />
        </ComposerChip>
      )}
      {botMode && onShowBotInPanel && (
        <ComposerChip
          as="button"
          className="bot-panel-chip"
          icon={Bot}
          type="button"
          onClick={onShowBotInPanel}
        >
          <span>Show in bots panel</span>
        </ComposerChip>
      )}
      {editStats?.files > 0 && (
        <ComposerChip
          className="edit-counter-pill"
          icon={FileDiff}
          role="status"
          aria-live="polite"
          aria-label={`${editStats.files} ${editStats.files === 1 ? 'file' : 'files'} touched, ${editStats.additions} lines added, ${editStats.deletions} lines removed`}
        >
          <span>{editStats.files} {editStats.files === 1 ? 'file' : 'files'}</span>
          <span className="edit-counter-additions">+{editStats.additions}</span>
          <span className="edit-counter-deletions">-{editStats.deletions}</span>
        </ComposerChip>
      )}
      {recording?.stopping && (
        <div className="recording-bar processing" role="status" aria-live="polite">
          <LoaderCircle className="recording-spinner" size={15} aria-hidden="true" />
          <span>Processing audio... {Math.round(recording.progress * 100)}%</span>
          <span className="recording-progress" aria-hidden="true">
            <span style={{ width: `${recording.progress * 100}%` }} />
          </span>
        </div>
      )}
      {recording?.error && (
        <div className="recording-bar failed" role="alert">
          <span>Could not process the audio: {recording.error}</span>
          <button type="button" aria-label="Discard recording" onClick={cancelRecording}>
            <Trash2 size={15} />
          </button>
        </div>
      )}
      {recording && !recording.stopping && !recording.error && (
        <div className="recording-bar">
          <span className="record-dot" />
          <span>Recording audio</span>
          <AudioWave level={audioLevel} paused={recording.paused} />
          <button type="button" onClick={recording.paused ? resumeRecording : pauseRecording}>
            {recording.paused ? <Play size={15} /> : <Pause size={15} />}
          </button>
          <button type="button" onClick={cancelRecording}>
            <Trash2 size={15} />
          </button>
          <button type="button" className="primary-mini" onClick={sendRecording}>
            Send
          </button>
        </div>
      )}
      <div className="composer-stack">
        {commandMode && (
          <section
            className="command-picker"
            aria-label={commandMode === 'commands'
              ? commandPrefix === '/'
                ? 'Action commands'
                : 'Skills'
              : commandMode === 'mentions'
                ? 'Mentions'
                : 'Composer options'}
          >
            <header className="command-picker-header">
              <span>
                {commandMode === 'commands' && (
                  commandPrefix === '/' ? 'Action commands' : 'Skills'
                )}
                {commandMode === 'mentions' && 'Mentions'}
                {commandMode === 'models' && 'Choose model'}
                {commandMode === 'delay' && 'Send after'}
                {commandMode === 'efforts' && `Reasoning · ${currentModelConfig?.name ?? 'No model'}`}
              </span>
              <small><kbd>↑↓</kbd> Navigate <kbd>Tab</kbd> Select</small>
            </header>
            <div ref={commandListRef} id="composer-command-list" className="command-picker-list" role="listbox">
              {visibleCommandOptions.map((option, index) => (
                <button
                  id={`composer-command-option-${index}`}
                  key={option.id}
                  className={index === commandIndex ? 'active' : ''}
                  type="button"
                  role="option"
                  aria-selected={index === commandIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => activateCommandOption(option)}
                  onMouseMove={() => setCommandIndex(index)}
                >
                  <span className="command-picker-icon">
                    {commandMode === 'commands' && (
                      option.kind === 'context_marker'
                        ? option.type === 'workflow'
                          ? <Workflow size={16} />
                          : option.type === 'agent'
                            ? <BotMessageSquare size={16} />
                            : <Sparkles size={16} />
                        : <SquareTerminal size={16} />
                    )}
                    {commandMode === 'mentions' && (
                      option.kind === 'mcp_server'
                        ? <Network size={16} />
                        : option.kind === 'directory'
                          ? <FolderOpen size={16} />
                          : option.kind === 'file'
                            ? <FileText size={16} />
                            : option.contextType === 'thread'
                              ? <GitBranch size={16} />
                              : <Brain size={16} />
                    )}
                    {commandMode === 'delay' && <Clock3 size={16} />}
                    {commandMode === 'models' && <Bot size={16} />}
                    {commandMode === 'efforts' && <Brain size={16} />}
                  </span>
                  <span className="command-picker-copy">
                    <strong>{option.label}</strong>
                    <small>{option.description}</small>
                  </span>
                  {option.selected && <Check size={15} aria-label="Selected" />}
                </button>
              ))}
              {visibleCommandOptions.length === 0 && (
                <div className="command-picker-empty" role={mentionsError ? 'alert' : 'status'}>
                  {commandMode === 'mentions' && mentionsLoading
                    ? 'Indexing workspace files...'
                    : commandMode === 'mentions' && mentionsError
                      ? 'Could not load workspace mentions.'
                      : commandMode === 'efforts'
                        ? 'The selected model has no matching reasoning effort.'
                        : 'No matching results.'}
                </div>
              )}
            </div>
          </section>
        )}
        <div className="composer-frame">
          <ComposerStripSlots key={conversationId ?? 'draft'}>
          {goalPreparation && !activeGoal && (
            <ComposerStrip
              className="goal-strip preparing"
              aria-label="Defining Goal criteria"
              aria-live="polite"
            >
              <LoaderCircle className="goal-strip-spinner" size={15} aria-hidden="true" />
              <span className="goal-strip-copy">
                <strong title={goalPreparation.specification}>{goalPreparation.specification}</strong>
                <small>Defining Goal criteria...</small>
              </span>
            </ComposerStrip>
          )}
          {visibleGoal && (
            <ComposerStrip
              className={`goal-strip${activeGoal?.status === 'paused' ? ' paused' : ''}${finishedGoal ? ` ${finishedGoal.status}` : ''}`}
              motionKey={`${visibleGoal.status}:${visibleGoal.specification}`}
              aria-label={`Goal ${visibleGoal.status}`}
            >
              {finishedGoal ? (
                finishedGoal.status === 'completed'
                  ? <Check size={15} aria-hidden="true" />
                  : finishedGoal.status === 'blocked'
                    ? <ShieldQuestion size={15} aria-hidden="true" />
                    : <X size={15} aria-hidden="true" />
              ) : (
                <Target size={15} aria-hidden="true" />
              )}
              <span className="goal-strip-copy">
                <strong title={visibleGoal.specification}>{visibleGoal.specification}</strong>
                <small style={{ flexWrap: 'wrap' }}>
                  {goalTokenLabel && (
                    <>
                      <span title={`${goalTokens.toLocaleString()} tokens`}>{goalTokenLabel} tokens</span>
                      <span aria-hidden="true">·</span>
                    </>
                  )}
                  <Clock3 size={12} aria-hidden="true" />
                  <span>{goalElapsedLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{goalStatusLabel}</span>
                  {activeGoal?.tokenLimit != null && (
                    <><span aria-hidden="true">·</span><span>Token limit: {activeGoal.tokenLimit.toLocaleString()}{goalTokenLimitReached ? ' (reached)' : ''}</span></>
                  )}
                  {activeGoal?.timeLimitMs != null && (
                    <><span aria-hidden="true">·</span><span>Time limit: {formatGoalDuration(activeGoal.timeLimitMs)}{goalTimeLimitReached ? ' (reached)' : ''}</span></>
                  )}
                </small>
              </span>
              {activeGoal && (
              <span className="goal-strip-actions">
                {onGoalProgress && (
                  <button
                    type="button"
                    title="Ask about Goal progress"
                    aria-label="Ask about Goal progress"
                    onClick={(event) => onGoalProgress(event.currentTarget.getBoundingClientRect())}
                  >
                    <Gauge size={14} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={Boolean(goalAction) || (activeGoal.status === 'paused' && goalBudgetReached)}
                  title={activeGoal.status === 'paused' && goalBudgetReached ? 'Increase or clear the reached limit to resume' : activeGoal.status === 'paused' ? 'Resume Goal' : 'Pause Goal'}
                  aria-label={activeGoal.status === 'paused' ? 'Resume Goal' : 'Pause Goal'}
                  onClick={async () => {
                    const action = activeGoal.status === 'paused' ? 'resume' : 'pause';
                    setGoalAction(action);
                    await onGoalAction?.(action);
                    setGoalAction(null);
                  }}
                >
                  {activeGoal.status === 'paused'
                    ? <Play size={14} aria-hidden="true" />
                    : <Pause size={14} aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  disabled={Boolean(goalAction)}
                  title="Edit Goal limits"
                  aria-label="Edit Goal limits"
                  onClick={() => {
                    setGoalTokenLimit(goalLimitDraft(activeGoal.tokenLimit, tokenUnits, 'Tokens'));
                    setGoalTimeLimit(goalLimitDraft(activeGoal.timeLimitMs, timeUnits, 'Minutes'));
                    originalGoalBudgetRef.current = {
                      conversationId,
                      goalId: activeGoal.id,
                      tokenLimit: activeGoal.tokenLimit ?? null,
                      timeLimitMs: activeGoal.timeLimitMs ?? null,
                    };
                    setGoalBudgetError('');
                    setGoalBudgetIdentity({ conversationId, goalId: activeGoal.id });
                    setGoalBudgetOpen(true);
                  }}
                >
                  <Clock3 size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={Boolean(goalAction)}
                  title="Edit Goal"
                  aria-label="Edit Goal"
                  onClick={() => {
                    setGoalSpecification(activeGoal.specification);
                    setGoalDialogOpen(true);
                  }}
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={Boolean(goalAction)}
                  title="Stop Goal"
                  aria-label="Stop Goal"
                  onClick={async () => {
                    setGoalAction('stop');
                    await onGoalAction?.('stop');
                    setGoalAction(null);
                  }}
                >
                  <Square size={13} aria-hidden="true" />
                </button>
              </span>
              )}
              {finishedGoal && (
                <span className="goal-strip-actions">
                  <button
                    type="button"
                    disabled={Boolean(goalAction)}
                    title="Discard Goal"
                    aria-label="Discard Goal"
                    onClick={async () => {
                      setGoalAction('discard');
                      await onGoalAction?.('discard');
                      setGoalAction(null);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </span>
              )}
            </ComposerStrip>
          )}
          {tasks.length > 0 && (
            <ComposerStrip motionKey={`${tasks.length}:${tasks.filter((task) => task.done).length}`} as="button" className="tasks-strip" type="button" aria-label="Open thread tasks" onClick={onOpenTasks}>
              <ListChecks size={15} aria-hidden="true" />
              <span aria-live="polite">{tasks.filter((task) => task.done).length}/{tasks.length} tasks completed</span>
              <ChevronRight size={15} aria-hidden="true" />
            </ComposerStrip>
          )}
          {subagents.length > 0 && (
            <ComposerStrip
              as="button"
              motionKey={`${workingSubagents}:${finishedSubagents}:${failedSubagents}`}
              className="subagent-strip"
              type="button"
              aria-label="Open sub-agents panel"
              onClick={onOpenSubagents}
            >
              <Network size={15} aria-hidden="true" />
              <span aria-live="polite">
                {workingSubagents} sub-agent{workingSubagents === 1 ? '' : 's'} working,{' '}
                {finishedSubagents} finished
                {failedSubagents > 0 ? `, ${failedSubagents} failed` : ''}
              </span>
              <ChevronRight size={15} aria-hidden="true" />
            </ComposerStrip>
          )}
          {[
            {
              queueType: 'steer',
              label: 'Steer',
              description: 'Applied after the current assistant turn',
              baseline: queueBaseline,
              messages: steeredMessages,
            },
            {
              queueType: 'queue',
              label: 'Queue',
              description: 'Sent after the assistant finishes',
              baseline: steeredMessages.at(-1) ?? queueBaseline,
              messages: queuedMessages,
            },
            {
              queueType: 'delayed',
              label: 'Delayed',
              description: 'Sent when the timer ends',
              baseline: queueBaseline,
              messages: delayedMessages,
            },
          ].map((section) => section.messages.length > 0 && (
            <ComposerStrip
              key={section.queueType}
              motionKey={section.messages.map(({ id }) => id).join(':')}
              as="section"
              className={`pending-messages-section ${section.queueType}-messages-section`}
              aria-label={`${section.label} messages`}
            >
              <header className="pending-messages-header">
                <span className="pending-messages-title">
                  {section.queueType === 'steer'
                    ? <CornerDownLeft size={13} aria-hidden="true" />
                    : <Clock3 size={13} aria-hidden="true" />}
                  <strong>{section.label}</strong>
                  <span>{section.messages.length}</span>
                </span>
                <span>{section.description}</span>
              </header>
              <ol className="queued-messages">
                {section.messages.map((message, index) => (
                  <li
                    key={message.id}
                    className={[
                      section.queueType === 'steer' && 'steered',
                      draggedPendingMessage?.queueType === section.queueType
                        && draggedPendingMessage?.messageId === message.id
                        && 'dragging',
                      queuedMenu?.messageId === message.id && 'menu-open',
                    ].filter(Boolean).join(' ')}
                    onDragOver={(event) => {
                      if (
                        queueMutationPending
                        || draggedPendingMessage?.queueType !== section.queueType
                        || draggedPendingMessage.messageId === message.id
                      ) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (
                        queueMutationPending
                        || draggedPendingMessage?.queueType !== section.queueType
                        || draggedPendingMessage.messageId === message.id
                      ) return;
                      const messageIds = section.messages
                        .map((item) => item.id)
                        .filter((messageId) => messageId !== draggedPendingMessage.messageId);
                      messageIds.splice(index, 0, draggedPendingMessage.messageId);
                      setDraggedPendingMessage(null);
                      setQueueMutationPending(true);
                      Promise.resolve(onReorderQueued(section.queueType, messageIds))
                        .finally(() => setQueueMutationPending(false));
                    }}
                  >
                    {message.deliverAt ? <DeliveryCountdown deliverAt={message.deliverAt} /> : <button
                      className="queued-message-grip"
                      type="button"
                      draggable={!queueMutationPending}
                      disabled={queueMutationPending}
                      title="Drag or use the arrow keys to reorder"
                      aria-label={`Reorder ${section.label.toLowerCase()} message ${index + 1}`}
                      onKeyDown={(event) => {
                        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                        event.preventDefault();
                        const nextIndex = event.key === 'ArrowUp' ? index - 1 : index + 1;
                        if (nextIndex < 0 || nextIndex >= section.messages.length) return;
                        const messageIds = section.messages.map((item) => item.id);
                        [messageIds[index], messageIds[nextIndex]] = [
                          messageIds[nextIndex],
                          messageIds[index],
                        ];
                        setQueueMutationPending(true);
                        Promise.resolve(onReorderQueued(section.queueType, messageIds))
                          .finally(() => setQueueMutationPending(false));
                      }}
                      onDragStart={(event) => {
                        setDraggedPendingMessage({
                          queueType: section.queueType,
                          messageId: message.id,
                        });
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', message.id);
                      }}
                      onDragEnd={() => setDraggedPendingMessage(null)}
                    >
                      <GripVertical size={14} />
                    </button>}
                    {!message.deliverAt && <span className="queued-message-position" aria-hidden="true">{index + 1}</span>}
                    <div className="queued-message-body">
                      {message.directoryChange && (
                        <small title={message.directoryChange.to}>Move to {message.directoryChange.to}</small>
                      )}
                      <QueuedMessageCopy content={message.content} attachments={message.attachments} />
                      <QueuedSettingChanges
                        previous={section.messages[index - 1] ?? section.baseline}
                        message={message}
                        modelsById={modelsById}
                      />
                    </div>
                    <div className="queued-message-actions">
                      {section.queueType === 'queue' && (
                        <button
                          type="button"
                          className="queued-message-steer"
                          title="Prioritize after the current assistant turn"
                          disabled={queueMutationPending}
                          onClick={() => {
                            setQueueMutationPending(true);
                            Promise.resolve(onSteerQueued(
                              message.id,
                              section.messages.map((item) => item.id),
                            )).finally(() => setQueueMutationPending(false));
                          }}
                        >
                          <CornerDownLeft size={13} />
                          <span>Steer</span>
                        </button>
                      )}
                      <button
                        type="button"
                        title={`Remove from ${section.label.toLowerCase()}`}
                        aria-label={`Remove from ${section.label.toLowerCase()}`}
                        disabled={queueMutationPending}
                        onClick={() => {
                          setQueueMutationPending(true);
                          Promise.resolve(onCancelQueued(message.id))
                            .finally(() => setQueueMutationPending(false));
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                      <button
                        type="button"
                        title="More actions"
                        aria-label="More queued message actions"
                        aria-haspopup="menu"
                        aria-expanded={queuedMenu?.messageId === message.id}
                        disabled={queueMutationPending}
                        data-queue-menu-trigger={message.id}
                        className={queuedMenu?.messageId === message.id ? 'active' : ''}
                        onClick={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect();
                          setQueuedMenu((current) => (
                            current?.messageId === message.id
                              ? null
                              : {
                                  messageId: message.id,
                                  top: Math.min(rect.bottom + 6, window.innerHeight - (message.deliverAt ? 120 : 88)),
                                  left: Math.max(8, rect.right - 180),
                                }
                          ));
                        }}
                      >
                        <Ellipsis size={14} />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </ComposerStrip>
          ))}
          </ComposerStripSlots>
          <Presence when={queuedMenu}>{(queuedMenu) => createPortal(
            <DropdownMenu
              className="queued-message-actions-menu"
              fixed
              role="menu"
              aria-label="Queued message actions"
              style={{ top: queuedMenu.top, left: queuedMenu.left }}
              onKeyDown={(event) => {
                if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
                  event.preventDefault();
                  const menu = event.target.closest('[role="menu"]');
                  const items = [...menu.querySelectorAll('button:not(:disabled)')]
                    .filter((item) => item.closest('[role="menu"]') === menu);
                  const direction = event.key === 'ArrowDown' ? 1 : -1;
                  items[(items.indexOf(event.target) + direction + items.length) % items.length]?.focus();
                  return;
                }
                if (event.key !== 'Escape') return;
                event.preventDefault();
                const messageId = queuedMenu.messageId;
                setQueuedMenu(null);
                queueMicrotask(() => (
                  document.querySelector(`[data-queue-menu-trigger="${messageId}"]`)?.focus()
                ));
              }}
            >
              <DropdownMenuItem
                icon={<Zap size={14} />}
                role="menuitem"
                title="Interrupt the current turn and send only this message"
                disabled={queueMutationPending || Boolean(editingQueuedMessageId)}
                onClick={() => updateDelivery(queuedMenu.messageId)}
              >
                {delayedMenu ? 'Send now' : 'Send immediately'}
              </DropdownMenuItem>
              {delayedMenu && (
                <SnoozeMenu
                  key={queuedMenu.messageId}
                  disabled={queueMutationPending || Boolean(editingQueuedMessageId)}
                  onSelect={(minutes) => updateDelivery(queuedMenu.messageId, minutes)}
                />
              )}
              <DropdownMenuItem
                icon={<Pencil size={14} />}
                role="menuitem"
                disabled={queueMutationPending || editingQueuedMessageId === queuedMenu.messageId}
                onClick={async () => {
                  const message = pendingMessages.find((item) => item.id === queuedMenu.messageId);
                  if (!message) return;
                  setEditingQueuedMessageId(message.id);
                  try {
                    if (!await onCancelQueued(message.id)) return;
                    const messageText = message.content ?? '';
                    restoreDestination(message.directoryChange?.to);
                    setText(messageText);
                    setDelayMinutes(null);
                    setCursorPosition(messageText.length);
                    setAttachments(message.attachments ?? []);
                    setCommandStage(null);
                    setCommandDraft(null);
                    setCommandIndex(0);
                    setQueuedMenu(null);
                    queueMicrotask(() => textAreaRef.current?.focus());
                  } finally {
                    setEditingQueuedMessageId(null);
                  }
                }}
              >
                {editingQueuedMessageId === queuedMenu.messageId ? 'Opening...' : 'Edit message'}
              </DropdownMenuItem>
            </DropdownMenu>,
            document.body,
          )}</Presence>
          <Presence when={attachmentMenu}>{(attachmentMenu) => createPortal(
            <DropdownMenu
              ref={attachmentMenuRef}
              className="attachment-context-menu"
              fixed
              role="menu"
              aria-label={`Actions for ${attachmentMenu.attachment.name}`}
              style={{ left: attachmentMenu.left, top: attachmentMenu.top }}
              onKeyDown={(event) => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const items = [...event.currentTarget.querySelectorAll('[role="menuitem"]:not(:disabled)')];
                const index = items.indexOf(document.activeElement);
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                  : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                items[next]?.focus();
              }}
            >
              <DropdownMenuItem
                icon={<Copy size={14} />}
                role="menuitem"
                onClick={() => {
                  const { attachment, target } = attachmentMenu;
                  setAttachmentMenu(null);
                  target.focus();
                  window.chatApp.attachments.copyFile(attachment).catch((error) => {
                    window.alert(`Could not copy "${attachment.name}": ${error?.message || 'Unknown error.'}`);
                  });
                }}
              >
                Copy file
              </DropdownMenuItem>
              {attachmentMenu.attachment.kind === 'text_inline' && typeof attachmentMenu.attachment.text === 'string' && (
                <DropdownMenuItem
                  icon={<TextCursorInput size={14} />}
                  role="menuitem"
                  onClick={() => {
                    const { attachment } = attachmentMenu;
                    setAttachmentMenu(null);
                    expandAttachment(attachment);
                  }}
                >
                  Expand in composer
                </DropdownMenuItem>
              )}
            </DropdownMenu>,
            document.body,
          )}</Presence>
          <div className={`composer${promptExpanding ? ' prompt-optimizing' : ''}`} aria-busy={Boolean(promptExpanding)}>
            {visibleAttachments.length > 0 && (
              <div className="attachment-strip">
                {visibleAttachments.map((attachment) => (
                  attachment.kind === 'image_url' && attachment.dataUrl ? (
                    <figure
                      key={attachment.id}
                      className="attachment-image"
                      {...attachmentOpenProps(attachment, setPreviewAttachment)}
                      onContextMenu={(event) => openAttachmentMenu(event, attachment)}
                    >
                      <img src={attachment.dataUrl} alt={attachment.name} draggable="false" />
                      <figcaption>
                        <span title={attachment.name}>{attachment.name}</span>
                        <small>{formatBytes(attachment.size)}</small>
                      </figcaption>
                      <button
                        type="button"
                        aria-label={`Remove ${attachment.name}`}
                        title={`Remove ${attachment.name}`}
                        onClick={() => setAttachments((items) => items.filter((item) => item.id !== attachment.id))}
                      >
                        <X size={13} />
                      </button>
                    </figure>
                  ) : attachment.kind === 'video_url' && (attachment.path || attachment.dataUrl) ? (
                    <figure
                      key={attachment.id}
                      className="attachment-image attachment-video"
                      {...attachmentOpenProps(attachment, setPreviewAttachment)}
                      onContextMenu={(event) => openAttachmentMenu(event, attachment)}
                    >
                      <AttachmentVideo attachment={attachment} controls muted preload="metadata" />
                      <figcaption>
                        <span title={attachment.name}>{attachment.name}</span>
                        <small>{formatBytes(attachment.size)}</small>
                      </figcaption>
                      <button
                        type="button"
                        aria-label={`Remove ${attachment.name}`}
                        title={`Remove ${attachment.name}`}
                        onClick={() => setAttachments((items) => items.filter((item) => item.id !== attachment.id))}
                      >
                        <X size={13} />
                      </button>
                    </figure>
                  ) : (
                    <span
                      key={attachment.id}
                      className={`attachment-chip${attachment.kind === 'context_marker' ? ' context-marker' : ''}`}
                      {...attachmentOpenProps(attachment, setPreviewAttachment)}
                      onContextMenu={(event) => openAttachmentMenu(event, attachment)}
                    >
                      {attachment.kind === 'context_marker'
                        ? attachment.markerType === 'reply'
                          ? <Reply size={13} />
                        : attachment.markerType === 'workflow'
                          ? <Workflow size={13} />
                          : attachment.markerType === 'agent'
                            ? <BotMessageSquare size={13} />
                          : attachment.markerType === 'work_item'
                            ? <ListChecks size={13} />
                            : attachment.markerType === 'directory_reference'
                              ? <FolderOpen size={13} />
                              : attachment.markerType?.startsWith('file_')
                                ? <FileText size={13} />
                                : <Sparkles size={13} />
                        : attachment.kind === 'secret' ? <KeyRound size={13} /> : <Paperclip size={13} />}
                      <span className="attachment-name" title={attachment.name}>{attachment.name}</span>
                      {!['context_marker', 'secret'].includes(attachment.kind) && <small>{formatBytes(attachment.size)}</small>}
                      <button
                        type="button"
                        aria-label={`Remove ${attachment.name}`}
                        title={`Remove ${attachment.name}`}
                        onClick={() => setAttachments((items) => items.filter((item) => item.id !== attachment.id))}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )
                ))}
              </div>
            )}
            {promptExpanding && (
              <div className="prompt-optimization-status" role="status" aria-live="polite">
                <LoaderCircle size={14} />
                <span>{promptExpanding === 'translate' ? 'Translating prompt...' : 'Optimizing prompt...'}</span>
              </div>
            )}
            <div className="composer-main">
              {inlineMarkers.length > 0 && (
                <div className="composer-highlights" aria-hidden="true" ref={highlightsRef}>
                  {inlineMarkers.map(({ id, name, inlineStart }, index) => {
                    const previous = inlineMarkers[index - 1];
                    const from = previous ? previous.inlineStart + previous.name.length : 0;
                    return (
                      <span key={id}>
                        {text.slice(from, inlineStart)}
                        <span className="composer-context-highlight">{name}</span>
                      </span>
                    );
                  })}
                  {text.slice(inlineMarkers.at(-1).inlineStart + inlineMarkers.at(-1).name.length)}
                  {text.endsWith('\n') && '\u200b'}
                </div>
              )}
              <textarea
                ref={textAreaRef}
                onScroll={(event) => {
                  if (highlightsRef.current) highlightsRef.current.scrollTop = event.currentTarget.scrollTop;
                }}
                value={text}
                autoFocus={!window.chatApp.isPhone && autoFocus}
                enterKeyHint={window.chatApp.isPhone ? 'enter' : undefined}
                onChange={(event) => {
                  // 2026-12-28: Typing can beat the initial draft read over a slow connection.
                  if (webDrafts && hydratedScopeRef.current !== persistenceScope) {
                    hydratedScopeRef.current = persistenceScope;
                    draftRevisionRef.current++;
                  }
                  editDraft(event.target.value, event.target.selectionStart);
                }}
                onSelect={(event) => {
                  setCursorPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
                }}
                onPaste={handlePaste}
                onKeyDown={handleKeyDown}
                rows={1}
                placeholder={commandMode === 'models'
                  ? 'Filter models...'
                  : commandMode === 'efforts'
                    ? 'Filter reasoning efforts...'
                    : effectiveWorkMode === 'plan'
                      ? 'Describe your task to generate a plan...'
                      : activeGoal?.status === 'paused'
                        ? 'Goal paused...'
                        : activeGoal
                          ? 'Guide the active Goal...'
                          : effectiveWorkMode === 'goal'
                            ? pursuitMode ? 'Describe the objective for Pursuit...' : 'Describe the Goal...'
                            : effectiveUltraMode
                              ? 'Describe the objective for the Ultra team...'
                              : `Message ${modelName || 'model'}`}
                aria-expanded={Boolean(commandMode)}
                aria-controls={commandMode ? 'composer-command-list' : undefined}
                aria-activedescendant={activeCommandOption ? `composer-command-option-${commandIndex}` : undefined}
              />
              <div className="plus-holder" ref={plusHolderRef}>
                <button
                  className="round-button"
                  type="button"
                  title="Composer actions"
                  aria-label="Open composer actions"
                  aria-haspopup="menu"
                  aria-expanded={plusOpen}
                  onClick={() => setPlusOpen((value) => !value)}
                >
                  <Plus size={18} />
                </button>
                <Presence when={plusOpen}>{() => (
                  <DropdownMenu className="attachment-dropdown-menu" role="menu">
                    {!botMode && (
                      <>
                        <DropdownMenuItem
                          active={pursuitMode}
                          icon={<Crosshair size={14} />}
                          role="menuitemcheckbox"
                          aria-checked={pursuitMode}
                          onClick={() => {
                            changePursuitMode(!pursuitMode);
                            setPlusOpen(false);
                          }}
                        >
                          Pursuit
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          active={ultraMode && !pursuitMode}
                          icon={<Zap size={14} />}
                          role="menuitemcheckbox"
                          aria-checked={ultraMode && !pursuitMode}
                          onClick={() => {
                            if (pursuitMode && !activeGoal) changeWorkMode(null);
                            else changeUltraMode(!ultraMode);
                            setPlusOpen(false);
                          }}
                        >
                          Ultra
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          active={effectiveWorkMode === 'goal' && !pursuitMode}
                          icon={<Target size={14} />}
                          role="menuitemcheckbox"
                          aria-checked={effectiveWorkMode === 'goal' && !pursuitMode}
                          onClick={() => {
                            if (pursuitMode) {
                              changeUltraMode(false, 'goal');
                            } else if (activeGoal) {
                              setGoalSpecification(activeGoal.specification);
                              setGoalDialogOpen(true);
                            } else {
                              changeWorkMode(workMode === 'goal' ? null : 'goal');
                            }
                            setPlusOpen(false);
                          }}
                        >
                          Goal
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          active={workMode === 'plan'}
                          icon={<ListChecks size={14} />}
                          role="menuitemcheckbox"
                          aria-checked={workMode === 'plan'}
                          onClick={() => {
                            changeWorkMode(workMode === 'plan' ? null : 'plan');
                            setPlusOpen(false);
                          }}
                        >
                          Plan
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuItem
                      icon={promptExpanding
                        ? <LoaderCircle className="goal-strip-spinner" size={14} />
                        : <Sparkles size={14} />}
                      disabled={promptExpanding || !text.trim()}
                      onClick={() => rewritePrompt(text)}
                    >
                      {promptExpanding === 'optimize' ? 'Optimizing prompt...' : 'Expand prompt'}
                    </DropdownMenuItem>
                    <DropdownMenuItem icon={<KeyRound size={14} />} onClick={() => {
                      setPlusOpen(false);
                      setSecretDialog({ scope: persistenceScope, opener: plusHolderRef.current.querySelector('button') });
                    }}>
                      Attach Secret
                    </DropdownMenuItem>
                    <DropdownMenuItem icon={<HardDrive size={14} />} onClick={attachFromComputer}>
                      {window.chatApp.isPhone ? 'Attach from phone' : 'Attach from computer'}
                    </DropdownMenuItem>
                  </DropdownMenu>
                )}</Presence>
              </div>
              {!botMode && (
              <div className="composer-mode-controls">
                <div className="permission-mode-holder" ref={permissionMenuRef}>
                  <button
                    className="permission-mode-trigger"
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={permissionMenuOpen}
                    title={activePermissionMode?.description}
                    aria-label={window.chatApp.isPhone ? `Permissions: ${activePermissionMode?.label}` : undefined}
                    onClick={() => setPermissionMenuOpen((value) => !value)}
                  >
                    {permissionMode === 'read_only' && <Eye size={14} />}
                    {permissionMode === 'ask_for_approval' && <ShieldQuestion size={14} />}
                    {permissionMode === 'approve_for_me' && <ShieldCheck size={14} />}
                    {permissionMode === 'full_access' && <ShieldOff size={14} />}
                    <span>{activePermissionMode?.label}</span>
                    <ChevronDown size={13} />
                  </button>
                  <Presence when={permissionMenuOpen}>{() => (
                    <DropdownMenu className="permission-mode-menu" role="menu">
                      {permissionModes.map((mode) => (
                        <DropdownMenuItem
                          key={mode.id}
                          active={mode.id === permissionMode}
                          icon={{
                            read_only: <Eye size={14} />,
                            ask_for_approval: <ShieldQuestion size={14} />,
                            approve_for_me: <ShieldCheck size={14} />,
                          }[mode.id] ?? <ShieldOff size={14} />}
                          role="menuitemradio"
                          aria-checked={mode.id === permissionMode}
                          onClick={() => {
                            setPermissionMode(mode.id);
                            setPermissionMenuOpen(false);
                          }}
                        >
                          <span className="permission-mode-copy">
                            <strong>{mode.label}</strong>
                            <small>{mode.description}</small>
                          </span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenu>
                  )}</Presence>
                </div>
                {pursuitMode && (
                  <button
                    className="work-mode-chip"
                    type="button"
                    title={activeGoal ? 'Exit Pursuit and keep the Goal' : 'Exit Pursuit mode'}
                    aria-label={activeGoal ? 'Exit Pursuit and keep the Goal' : 'Exit Pursuit mode'}
                    onClick={() => changePursuitMode(false)}
                  >
                    <Crosshair size={12} aria-hidden="true" />
                    <span>Pursuit</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
                {!pursuitMode && (workMode === 'plan' || (workMode && !activeGoal)) && (
                  <button
                    className="work-mode-chip"
                    type="button"
                    title={`Exit ${workMode === 'goal' ? 'Goal' : 'Plan'} mode`}
                    aria-label={`Exit ${workMode === 'goal' ? 'Goal' : 'Plan'} mode`}
                    onClick={() => changeWorkMode(null)}
                  >
                    {workMode === 'goal'
                      ? <Target size={12} aria-hidden="true" />
                      : <ListChecks size={12} aria-hidden="true" />}
                    <span>{workMode === 'goal' ? 'Goal' : 'Plan'}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
                {ultraMode && !pursuitMode && (
                  <button
                    className="work-mode-chip"
                    type="button"
                    title="Exit Ultra mode"
                    aria-label="Exit Ultra mode"
                    onClick={() => changeUltraMode(false)}
                  >
                    <Zap size={12} aria-hidden="true" />
                    <span>Ultra</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
              )}
              <div className="model-input-holder" ref={modelMenuRef}>
                {botMode ? (
                  <span
                    className="model-input-label bot-model-label"
                    title="The model is configured in the bot settings"
                  >
                    {chipModel.name || 'Model'}
                    {chipModel.isFast && <Zap size={12} fill="currentColor" aria-hidden="true" />}
                    {chipEffortLabel && (
                      <span className="model-input-effort"> - {chipEffortLabel}</span>
                    )}
                  </span>
                ) : (
                <button
                  className="model-input-trigger"
                  type="button"
                  title={currentModelConfig || modelName
                    ? `${chipModel.name}${chipEffortLabel ? ` - ${chipEffortLabel}` : ''}`
                    : undefined}
                  onClick={() => {
                    setAdvancedPickerOpen(activeIntelligenceIndex < 0);
                    setAdvancedModelSubmenuOpen(false);
                    setAdvancedEffortSubmenuOpen(false);
                    intelligencePreviewIndexRef.current = null;
                    setIntelligencePreviewIndex(null);
                    setModelMenuOpen((value) => !value);
                  }}
                >
                  <span
                    className="model-input-label"
                    title={currentModelConfig || modelName
                      ? `${chipModel.name}${chipEffortLabel ? ` - ${chipEffortLabel}` : ''}`
                      : undefined}
                  >
                    <span className="model-input-name">
                      {chipModel.name || 'Choose model'}
                      {chipModel.isFast && <Zap size={12} fill="currentColor" aria-hidden="true" />}
                      {chipEffortLabel && (
                        <span className="model-input-effort"> - {chipEffortLabel}</span>
                      )}
                    </span>
                  </span>
                  <ChevronDown size={14} />
                </button>
                )}
                <Presence when={modelMenuOpen && (!hasIntelligenceSlider || advancedPickerOpen)}>{() => (
                  <DropdownMenu
                    className="model-input-menu"
                    role="menu"
                    aria-label="Model and reasoning"
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') return;
                      event.preventDefault();
                      closeModelMenu();
                    }}
                  >
                    {hasIntelligenceSlider && (
                      <DropdownMenuItem
                        className="model-reasoning-trigger"
                        onClick={() => {
                          setAdvancedPickerOpen(false);
                          setAdvancedModelSubmenuOpen(false);
                          setAdvancedEffortSubmenuOpen(false);
                        }}
                      >
                        <>
                          <span>Advanced</span>
                          <ChevronDown size={13} />
                        </>
                      </DropdownMenuItem>
                    )}
                    <div
                      className="model-reasoning-submenu-holder"
                      onMouseEnter={() => {
                        if (window.chatApp.isPhone) return;
                        setAdvancedModelSubmenuOpen(true);
                        setAdvancedEffortSubmenuOpen(false);
                      }}
                      onMouseLeave={(event) => {
                        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                          setAdvancedModelSubmenuOpen(false);
                        }
                      }}
                      onFocus={() => {
                        if (window.chatApp.isPhone) return;
                        setAdvancedModelSubmenuOpen(true);
                        setAdvancedEffortSubmenuOpen(false);
                      }}
                      onBlur={(event) => {
                        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                          setAdvancedModelSubmenuOpen(false);
                        }
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' || event.key === 'ArrowLeft') {
                          event.preventDefault();
                          setAdvancedModelSubmenuOpen(false);
                          event.currentTarget.querySelector('.model-reasoning-trigger')?.focus();
                        } else if (event.key === 'ArrowRight') {
                          event.preventDefault();
                          const holder = event.currentTarget;
                          setAdvancedModelSubmenuOpen(true);
                          queueMicrotask(() => (
                            holder.querySelector('.model-reasoning-submenu button')?.focus()
                          ));
                        }
                      }}
                    >
                      <DropdownMenuItem
                        className="model-reasoning-trigger"
                        aria-haspopup="menu"
                        aria-expanded={advancedModelSubmenuOpen}
                        onClick={() => {
                          setAdvancedModelSubmenuOpen((open) => !open);
                          setAdvancedEffortSubmenuOpen(false);
                        }}
                      >
                        <>
                          <span>Model</span>
                          <span>
                            <span className="model-reasoning-name">{chipModel.name || 'Choose model'}</span>
                            {chipModel.isFast && <Zap size={12} fill="currentColor" aria-hidden="true" />}
                            <ChevronRight size={13} />
                          </span>
                        </>
                      </DropdownMenuItem>
                      <Presence when={advancedModelSubmenuOpen}>{() => (
                        <DropdownMenu className="model-reasoning-submenu" submenu bottomMargin={modelMenuBottomMargin}>
                          {favoriteModels.slice(0, 5).map((model) => {
                            const { name, isFast } = splitFastModelName(model.name || model.id);
                            return (
                              <DropdownMenuItem
                                key={model.id}
                                active={model.id === currentModel}
                                aria-label={`${model.name || model.id}, ${model.providerName}`}
                                onClick={() => chooseModel(model.id)}
                              >
                                <span className="model-reasoning-model">
                                  <span>{name}</span>
                                  {isFast && <Zap size={12} fill="currentColor" aria-hidden="true" />}
                                </span>
                              </DropdownMenuItem>
                            );
                          })}
                          {favoriteModels.length === 0 && (
                            <span className="dropdown-menu-empty">No favorite models</span>
                          )}
                          <div className="dropdown-menu-divider" />
                          <DropdownMenuItem
                            icon={<Search size={14} />}
                            onClick={() => {
                              closeModelMenu();
                              setModelPickerOpen(true);
                            }}
                          >
                            Explore models
                          </DropdownMenuItem>
                        </DropdownMenu>
                      )}</Presence>
                    </div>
                    {currentModelConfig?.reasoning.length > 0 && (
                      <div
                        className="model-reasoning-submenu-holder"
                        onMouseEnter={() => {
                          if (window.chatApp.isPhone) return;
                          setAdvancedEffortSubmenuOpen(true);
                          setAdvancedModelSubmenuOpen(false);
                        }}
                        onMouseLeave={(event) => {
                          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                            setAdvancedEffortSubmenuOpen(false);
                          }
                        }}
                        onFocus={() => {
                          if (window.chatApp.isPhone) return;
                          setAdvancedEffortSubmenuOpen(true);
                          setAdvancedModelSubmenuOpen(false);
                        }}
                        onBlur={(event) => {
                          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                            setAdvancedEffortSubmenuOpen(false);
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' || event.key === 'ArrowLeft') {
                            event.preventDefault();
                            setAdvancedEffortSubmenuOpen(false);
                            event.currentTarget.querySelector('.model-reasoning-trigger')?.focus();
                          } else if (event.key === 'ArrowRight') {
                            event.preventDefault();
                            const holder = event.currentTarget;
                            setAdvancedEffortSubmenuOpen(true);
                            queueMicrotask(() => (
                              holder.querySelector('.model-reasoning-submenu button')?.focus()
                            ));
                          }
                        }}
                      >
                        <DropdownMenuItem
                          className="model-reasoning-trigger"
                          aria-haspopup="menu"
                          aria-expanded={advancedEffortSubmenuOpen}
                          onClick={() => {
                            setAdvancedEffortSubmenuOpen((open) => !open);
                            setAdvancedModelSubmenuOpen(false);
                          }}
                        >
                          <>
                            <span>Effort</span>
                            <span>
                              {chipEffortLabel ?? 'Default'}
                              <ChevronRight size={13} />
                            </span>
                          </>
                        </DropdownMenuItem>
                        <Presence when={advancedEffortSubmenuOpen}>{() => (
                          <DropdownMenu className="model-reasoning-submenu" submenu bottomMargin={modelMenuBottomMargin}>
                            {currentModelConfig.reasoning.filter((effort) => (
                              effort === 'persistent' || !persistentDeadlineFor(effort)
                            )).map((effort) => effort === 'persistent' ? (
                              <PersistentDeadlineMenu
                                key={effort}
                                efforts={currentModelConfig.reasoning}
                                selected={activeReasoningEffort}
                                onSelect={chooseEffort}
                              />
                            ) : (
                              <DropdownMenuItem
                                key={effort}
                                active={effort === activeReasoningEffort}
                                icon={(
                                  <span className="model-reasoning-check">
                                    {effort === activeReasoningEffort && <Check size={13} />}
                                  </span>
                                )}
                                onClick={() => chooseEffort(effort)}
                              >
                                {titleCaseEffort(effort)}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenu>
                        )}</Presence>
                      </div>
                    )}
                  </DropdownMenu>
                )}</Presence>
                <Presence when={modelMenuOpen && hasIntelligenceSlider && !advancedPickerOpen}>{() => (
                  <DropdownMenu
                    className="intelligence-menu"
                    role="dialog"
                    aria-label="Choose intelligence level"
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') return;
                      event.preventDefault();
                      closeModelMenu();
                    }}
                  >
                    <div
                      className="intelligence-slider"
                      data-max={committedIntelligenceIndex === maxIntelligenceIndex || undefined}
                      style={{
                        '--intelligence-fill': `${sliderFillPercent}%`,
                        '--intelligence-thumb-offset': `${sliderThumbOffset}px`,
                      }}
                    >
                      <span className="intelligence-slider-track" aria-hidden="true" />
                      <input
                        className="intelligence-slider-input"
                        type="range"
                        min={0}
                        max={maxIntelligenceIndex}
                        step={0.01}
                        defaultValue={committedIntelligenceIndex}
                        aria-label="Intelligence level"
                        aria-valuetext={activeSliderValue}
                        onChange={(event) => {
                          const position = Number(event.currentTarget.value);
                          updateIntelligenceSliderPosition(event.currentTarget, position);
                          const nextIndex = Math.round(position);
                          if (intelligencePreviewIndexRef.current !== nextIndex) {
                            intelligencePreviewIndexRef.current = nextIndex;
                            setIntelligencePreviewIndex(nextIndex);
                          }
                        }}
                        onPointerUp={(event) => {
                          const snappedIndex = Math.round(Number(event.currentTarget.value));
                          updateIntelligenceSliderPosition(event.currentTarget, snappedIndex);
                          commitIntelligencePreview(snappedIndex);
                        }}
                        onPointerCancel={(event) => {
                          updateIntelligenceSliderPosition(
                            event.currentTarget,
                            committedIntelligenceIndex,
                          );
                          intelligencePreviewIndexRef.current = null;
                          setIntelligencePreviewIndex(null);
                        }}
                        onKeyDown={(event) => {
                          const currentIndex = Math.round(Number(event.currentTarget.value));
                          const nextIndex = event.key === 'Home'
                            ? 0
                            : event.key === 'End'
                              ? maxIntelligenceIndex
                              : ['ArrowRight', 'ArrowUp', 'PageUp'].includes(event.key)
                                ? Math.min(currentIndex + 1, maxIntelligenceIndex)
                                : ['ArrowLeft', 'ArrowDown', 'PageDown'].includes(event.key)
                                  ? Math.max(currentIndex - 1, 0)
                                  : null;
                          if (nextIndex === null) return;
                          event.preventDefault();
                          updateIntelligenceSliderPosition(event.currentTarget, nextIndex);
                          commitIntelligencePreview(nextIndex);
                        }}
                        onBlur={() => {
                          intelligencePreviewIndexRef.current = null;
                          setIntelligencePreviewIndex(null);
                        }}
                      />
                      <div className="intelligence-slider-dots" aria-hidden="true">
                        {usableIntelligenceLevels.map((level, index) => (
                          <span
                            key={level.id}
                            className={index <= intelligenceLevelIndex ? 'filled' : ''}
                            style={{ left: `${usableIntelligenceLevels.length > 1
                              ? (index / (usableIntelligenceLevels.length - 1)) * 100
                              : 50}%` }}
                          />
                        ))}
                      </div>
                      <span className="intelligence-slider-thumb" aria-hidden="true" />
                    </div>
                    <DropdownMenuItem
                      className="model-reasoning-trigger"
                      onClick={() => {
                        setAdvancedPickerOpen(true);
                        setAdvancedModelSubmenuOpen(false);
                        setAdvancedEffortSubmenuOpen(false);
                      }}
                    >
                      <>
                        <span>Advanced</span>
                        <ChevronRight size={13} />
                      </>
                    </DropdownMenuItem>
                  </DropdownMenu>
                )}</Presence>
              </div>
              {inline && (
                <button
                  className="round-button composer-cancel-button"
                  type="button"
                  onClick={onCancel}
                  aria-label="Cancel editing"
                  title="Cancel editing"
                >
                  <X size={16} />
                </button>
              )}
              {goalPreparation ? (
                <button
                  className="round-button send-button"
                  type="button"
                  disabled
                  aria-label="Defining Goal criteria"
                >
                  <LoaderCircle className="goal-strip-spinner" size={16} aria-hidden="true" />
                </button>
              ) : !inline && !canSend && isRunning ? (
                <button
                  className="round-button send-button"
                  type="button"
                  onClick={() => onStop()}
                  aria-label="Stop"
                >
                  <Square size={15} />
                </button>
              ) : canSend || (!inline && canResumeQueue) ? (
                <button
                  className="round-button send-button"
                  type="button"
                  onClick={(event) => {
                    if (!canSend) {
                      const next = steeredMessages[0] ?? queuedMessages[0];
                      onReorderQueued(
                        next.status === 'steered' ? 'steer' : 'queue',
                        (next.status === 'steered' ? steeredMessages : queuedMessages)
                          .map((message) => message.id),
                        null,
                        true,
                      );
                      return;
                    }
                    submit({
                      steer: inline
                        ? false
                        : shouldSteerMessage(messageDeliveryMode, isRunning, event.ctrlKey),
                    });
                  }}
                  aria-label={canSend ? 'Send' : 'Resume queue'}
                >
                  <ArrowUp size={18} />
                </button>
              ) : (
                <button className="round-button" type="button" onClick={startRecording} aria-label="Record">
                  <Mic size={18} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="project-picker-row">
        {showProject && <div className="project-picker-holder" ref={projectMenuRef}>
          <button
          className="project-picker"
          type="button"
          disabled={(projectLocked && !projectSelectable) || projectSelecting}
          title={projectLocked && !projectSelectable
            ? `Project folder: ${project?.displayPath ?? '~/'}`
            : `Choose project folder · ${project?.displayPath ?? '~/'}`}
          aria-label={projectLocked && !projectSelectable
            ? `Project folder: ${project?.displayPath ?? '~/'}`
            : `Choose project folder. ${changingProject ? 'Move on delivery' : 'Current folder'}: ${project?.displayPath ?? '~/'}`}
            aria-expanded={projectMenuOpen}
            aria-haspopup="dialog"
            onClick={() => setProjectMenuOpen((value) => !value)}
          >
          {projectSelecting ? (
            <LoaderCircle className="project-picker-spinner" size={14} />
          ) : (
            <FolderOpen size={14} />
          )}
          <span className="project-picker-path">{changingProject && 'Move on delivery · '}{project?.displayPath ?? '~/'}</span>
          {project?.gitBranch && (
            <span className="project-picker-branch">
              <GitBranch size={12} />
              <span>{project.gitBranch}</span>
            </span>
          )}
          {projectLocked && !projectSelectable && <LockKeyhole className="project-picker-lock" size={12} />}
          </button>
          <Presence when={projectMenuOpen && (!projectLocked || projectSelectable)}>{() => (
            <Overlay
              className="project-picker-menu"
              role="dialog"
              aria-label="Choose project folder"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setProjectMenuOpen(false);
                }
              }}
            >
              <label className="project-picker-search">
                <Search size={13} aria-hidden="true" />
                <input
                  ref={projectSearchRef}
                  value={projectQuery}
                  onChange={(event) => setProjectQuery(event.target.value)}
                  placeholder="Search projects"
                  aria-label="Search recent projects"
                />
              </label>
              <div className="project-picker-list">
                {filteredRecentProjects.map((recentProject) => (
                  <button
                    key={recentProject.path}
                    type="button"
                    className={recentProject.path === project?.path ? 'active' : ''}
                    title={recentProject.displayPath}
                    onClick={() => {
                      switchProjectWithDraft(() => onChooseProject(recentProject));
                      setProjectMenuOpen(false);
                    }}
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    <span>{recentProject.name}</span>
                    {recentProject.gitBranch && <small>{recentProject.gitBranch}</small>}
                    {recentProject.path === project?.path && <Check size={14} aria-label="Selected" />}
                  </button>
                ))}
                {filteredRecentProjects.length === 0 && (
                  <span className="project-picker-empty">
                    {recentProjects.length === 0 ? 'No recent projects' : 'No matching projects'}
                  </span>
                )}
              </div>
              <div className="project-picker-divider" />
              <button
                className="project-picker-action"
                type="button"
                onClick={async () => {
                  setProjectMenuOpen(false);
                  setProjectSelecting(true);
                  try {
                    await switchProjectWithDraft(() => onChooseProject());
                  } finally {
                    setProjectSelecting(false);
                  }
                }}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Select a folder</span>
              </button>
              <button className="project-picker-action" type="button" onClick={() => {
                setProjectMenuOpen(false);
                setWorkspaceCreating(true);
              }}>
                <Network size={14} aria-hidden="true" />
                <span>Create workspace</span>
              </button>
              <button
                className={`project-picker-action${project?.displayPath === '~/' ? ' active' : ''}`}
                type="button"
                onClick={() => {
                  switchProjectWithDraft(onUseHome);
                  setProjectMenuOpen(false);
                }}
              >
                <X size={14} aria-hidden="true" />
                <span>Don't use a project</span>
                {project?.displayPath === '~/' && <Check size={14} aria-label="Selected" />}
              </button>
            </Overlay>
          )}</Presence>
        </div>}
        <div className="composer-usage-indicators">
          <ProviderUsages
            providers={providerUsageProviders}
            open={providerUsagesOpen}
            onOpenChange={setProviderUsagesOpen}
          />
          <button
            className="context-usage"
            type="button"
            title={contextPercent === null
              ? 'Context limit is not configured for this model.'
              : `${contextUsage.tokens.toLocaleString()} of ${contextUsage.limit.toLocaleString()} input tokens used`}
            aria-label="Open Context usage"
            aria-haspopup="dialog"
            aria-expanded={contextUsageOpen}
            onClick={() => setContextUsageOpen(true)}
          >
            <span
              className="context-usage-ring"
              style={{ '--context-progress': `${(contextPercent ?? 0) * 3.6}deg` }}
              aria-hidden="true"
            />
            <span>{contextPercent === null ? '—' : contextPercent}%</span>
          </button>
        </div>
      </div>
      <ContextUsageDialog
        key={conversationId}
        conversationId={conversationId}
        model={currentModel}
        contextUsage={contextUsage}
        open={contextUsageOpen}
        onOpenChange={setContextUsageOpen}
        onCompress={onCompress}
      />
      <Presence when={secretDialog && secretDialog.scope === persistenceScope && secretDialog}>{(dialog) => (
        <AttachSecretDialog
          opener={dialog.opener}
          onClose={() => setSecretDialog(null)}
          onAttach={(rows) => {
            const chips = rows.map(({ label, value }) => {
              const chip = { kind: 'secret', id: crypto.randomUUID(), name: label || 'Secret' };
              pendingSecrets.set(chip, { kind: 'secret', label, value });
              return chip;
            });
            setAttachments((items) => [...items, ...chips]);
          }}
        />
      )}</Presence>
      <Presence when={goalBudgetOpen && goalBudgetIdentity?.conversationId === conversationId && goalBudgetIdentity?.goalId === activeGoal?.id}>{() => createPortal(
        <Overlay
          className="dialog-backdrop goal-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !goalAction) setGoalBudgetOpen(false);
          }}
        >
          <form
            className="goal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="goal-budget-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !goalAction) {
                event.preventDefault();
                setGoalBudgetOpen(false);
              }
            }}
            onSubmit={async (event) => {
              event.preventDefault();
              if (goalAction) return;
              const tokenLimit = parseGoalLimit(goalTokenLimit, tokenUnits);
              const timeLimitMs = parseGoalLimit(goalTimeLimit, timeUnits);
              if (Number.isNaN(tokenLimit) || Number.isNaN(timeLimitMs)) {
                event.currentTarget.querySelector('[aria-invalid="true"]')?.focus();
                return;
              }
              const budget = {};
              if (tokenLimit !== originalGoalBudgetRef.current?.tokenLimit) budget.tokenLimit = tokenLimit;
              if (timeLimitMs !== originalGoalBudgetRef.current?.timeLimitMs) budget.timeLimitMs = timeLimitMs;
              if (Object.keys(budget).length === 0) {
                setGoalBudgetOpen(false);
                return;
              }
              setGoalBudgetError('');
              setGoalAction('budget');
              try {
                const saved = await onGoalAction?.('budget', budget);
                if (saved === false) {
                  setGoalBudgetError('Could not save Goal limits. Please try again.');
                  return;
                }
                setGoalBudgetOpen(false);
                queueMicrotask(() => textAreaRef.current?.focus());
              } catch (error) {
                setGoalBudgetError(error instanceof Error ? error.message : String(error));
              } finally {
                setGoalAction(null);
              }
            }}
          >
            <header className="dialog-header">
              <div>
                <h2 id="goal-budget-title">Goal limits</h2>
                <p>Leave a field empty for unlimited. The Goal pauses when a limit is reached.</p>
              </div>
              <button className="icon-button" type="button" disabled={Boolean(goalAction)} aria-label="Close Goal limits" onClick={() => setGoalBudgetOpen(false)}>
                <X size={16} />
              </button>
            </header>
            <GoalLimitField
              id="goal-token-limit"
              label="Token limit"
              units={tokenUnits}
              value={goalTokenLimit}
              onChange={setGoalTokenLimit}
              disabled={Boolean(goalAction)}
            />
            <GoalLimitField
              id="goal-time-limit"
              label="Active time limit"
              units={timeUnits}
              value={goalTimeLimit}
              onChange={setGoalTimeLimit}
              disabled={Boolean(goalAction)}
            />
            {goalBudgetError && <span role="alert">{goalBudgetError}</span>}
            <footer className="dialog-footer">
              <div>
                <button type="button" disabled={Boolean(goalAction)} onClick={() => setGoalBudgetOpen(false)}>Cancel</button>
                <button className="primary-mini" type="submit" disabled={Boolean(goalAction)}>{goalAction ? 'Saving...' : 'Save limits'}</button>
              </div>
            </footer>
          </form>
        </Overlay>,
        document.body,
      )}</Presence>
      <Presence when={goalDialogOpen}>{() => createPortal(
        <Overlay
          className="dialog-backdrop goal-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target !== event.currentTarget || goalAction) return;
            setGoalDialogOpen(false);
            queueMicrotask(() => textAreaRef.current?.focus());
          }}
        >
          <form
            className="goal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="goal-dialog-title"
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || goalAction) return;
              event.preventDefault();
              setGoalDialogOpen(false);
              queueMicrotask(() => textAreaRef.current?.focus());
            }}
            onSubmit={async (event) => {
              event.preventDefault();
              const specification = goalSpecification.trim();
              if (!specification || goalAction) return;
              setGoalAction('edit');
              const saved = await onGoalAction?.('edit', specification);
              setGoalAction(null);
              if (saved === false) return;
              setGoalDialogOpen(false);
              queueMicrotask(() => textAreaRef.current?.focus());
            }}
          >
            <header className="dialog-header">
              <div>
                <h2 id="goal-dialog-title">Edit Goal</h2>
                <p>
                  Define the objective, acceptance terms, constraints, and the conditions for
                  authentic completion.
                </p>
              </div>
              <button
                className="icon-button"
                type="button"
                disabled={Boolean(goalAction)}
                aria-label="Close Goal dialog"
                onClick={() => {
                  setGoalDialogOpen(false);
                  queueMicrotask(() => textAreaRef.current?.focus());
                }}
              >
                <X size={16} />
              </button>
            </header>
            <label htmlFor="goal-specification">Goal specification</label>
            <textarea
              id="goal-specification"
              autoFocus
              rows={9}
              value={goalSpecification}
              disabled={Boolean(goalAction)}
              placeholder="Describe the objective, what must be true at the end, and any constraints the agent must respect."
              onChange={(event) => setGoalSpecification(event.target.value)}
            />
            <footer className="dialog-footer">
              <span>The agent will keep iterating until it completes or blocks this Goal.</span>
              <div>
                <button
                  type="button"
                  disabled={Boolean(goalAction)}
                  onClick={() => {
                    setGoalDialogOpen(false);
                    queueMicrotask(() => textAreaRef.current?.focus());
                  }}
                >
                  Cancel
                </button>
                <button
                  className="primary-mini"
                  type="submit"
                  disabled={Boolean(goalAction) || !goalSpecification.trim()}
                >
                  {goalAction
                    ? 'Saving...'
                    : 'Save changes'}
                </button>
              </div>
            </footer>
          </form>
        </Overlay>,
        document.body,
      )}</Presence>
      <Presence when={modelPickerOpen}>{() => (
        <ModelPicker
          models={models}
          favorites={favorites}
          currentModel={currentModel}
          onClose={() => setModelPickerOpen(false)}
          onChoose={chooseModel}
          onToggleFavorite={onToggleFavorite}
        />
      )}</Presence>
    </section>
  );
}

function ComposerStripSlots({ children }) {
  const slots = [];
  Children.forEach(children, (content) => {
    slots.push(<StripSlot key={slots.length} content={content} />);
  });
  return slots;
}

function StripSlot({ content }) {
  const [retained, closing] = usePresence(content, 180);
  return retained ? (
    <div className="composer-strip-slot" data-closing={closing || undefined} inert={closing || undefined}>
      {retained}
    </div>
  ) : null;
}

function ComposerStrip({
  as: Root = 'div',
  motionKey,
  className = '',
  children,
  ...props
}) {
  const ref = useRef(null);
  const previous = useRef(motionKey);
  useLayoutEffect(() => {
    if (previous.current === motionKey) return;
    previous.current = motionKey;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = ref.current.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 180 });
    return () => animation.cancel();
  }, [motionKey]);
  return (
    <Root ref={ref} className={`composer-wrap-strip ${className}`.trim()} {...props}>
      {children}
    </Root>
  );
}

function persistableComposerState(state) {
  return { ...state, attachments: state.attachments.filter((item) => !pendingSecrets.has(item)) };
}

function saveComposerSnapshot(state, explicitEdit = false) {
  state = persistableComposerState(state);
  const drafts = window.chatApp.webDrafts;
  if (drafts) {
    if (explicitEdit) drafts.edit(state);
    void drafts.flush(state.conversationId ?? `draft:${state.projectPath}`);
    return;
  }
  (state.conversationId
    ? window.chatApp.composerState.save(state)
    : window.chatApp.composerDraft.save(state)).catch(() => {});
}

function AudioWave({ level, paused }) {
  const bars = [0.28, 0.56, 0.82, 0.48, 0.7, 0.36, 0.62];

  return (
    <div className={`audio-wave${paused ? ' paused' : ''}`} style={{ '--audio-level': level }}>
      {bars.map((base, index) => (
        <span
          key={base}
          style={{
            '--bar-base': base,
            '--bar-index': index,
          }}
        />
      ))}
    </div>
  );
}

function stopRecording(recording, onProgress) {
  return new Promise((resolve, reject) => {
    recording.mediaRecorder.addEventListener('stop', async () => {
      try {
        cleanupRecording(recording);
        resolve(await createMp3Attachment(recording.chunks, onProgress));
      } catch (error) {
        reject(error);
      }
    }, { once: true });
    recording.mediaRecorder.stop();
  });
}

function cleanupRecording(recording) {
  recording.stream.getTracks().forEach((track) => track.stop());
  recording.source?.disconnect();
  if (recording.audioContext?.state !== 'closed') {
    recording.audioContext?.close();
  }
}
