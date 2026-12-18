import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  BriefcaseBusiness,
  Clock3,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  FolderOpen,
  GripVertical,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserRound,
  Eye,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BLOB_COLORS, BLOB_SHAPES, botAvatarState } from '../lib/blob-avatar.js';
import { classNames } from '../lib/format.js';
import {
  cronToSchedule,
  defaultSchedule,
  findScheduleConflicts,
  formatCronPreview,
  minuteIntervals,
  scheduleModes,
  scheduleToCron,
  spreadConflictingSchedules,
  weekdayLabels,
} from '../lib/cron-schedule.js';
import { BlobAvatar } from './BlobAvatar.jsx';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { LongTextField } from './LongTextField.jsx';
import { McpSettings } from './McpSettings.jsx';
import { Overlay, Presence } from './Overlay.jsx';

const builtInPersonalities = ['candid', 'cynical', 'friendly', 'pragmatic', 'quirky'];
const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const tabs = [
  { id: 'profile', label: 'Profile', description: 'Identity and behavior', icon: UserRound },
  { id: 'work', label: 'Work', description: 'Purpose and workspace', icon: BriefcaseBusiness },
  { id: 'mcp', label: 'MCP servers', description: 'External tool servers', icon: Server },
  { id: 'model', label: 'Model', description: 'AI and context', icon: Cpu },
  { id: 'schedule', label: 'Schedule', description: 'Timing and autonomy', icon: Clock3 },
  { id: 'data', label: 'Data', description: 'Storage and conversation', icon: Database },
];

function minuteToTimeString(minute) {
  if (!Number.isInteger(minute)) return '';
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

function timeStringToMinute(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

const PRIORITY_KIND_LABELS = {
  activation: 'Explicit activation',
  mention: 'Mention',
  subagent: 'Sub-agent report',
  thread: 'Thread prompt',
};

export function BotSettingsDialog({
  bot,
  models,
  pluginPersonalities = [],
  onClose,
  onSave,
  onSaveInstructions,
  onSaveRoutines,
  onChooseFolder,
  onOpenFile,
  onClearThread,
  onFullReset,
  onRemovePriorityItem,
  onReorderPriorityQueue,
}) {
  const [tab, setTab] = useState('profile');
  const [priorityDrag, setPriorityDrag] = useState(null);
  const [priorityError, setPriorityError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [mcpNavigation, setMcpNavigation] = useState(null);
  const [openFileMenu, setOpenFileMenu] = useState(null);
  const fileMenuRef = useRef(null);
  // BOT.md and routines are edited as drafts and written only with the dialog's Save.
  const [originalInstructions, setOriginalInstructions] = useState(() => bot?.instructions ?? '');
  const [instructionsDraft, setInstructionsDraft] = useState(originalInstructions);
  const [originalRoutines] = useState(() => bot?.routines ?? []);
  const [originalDrafts] = useState(() => originalRoutines.map((routine) => ({
    key: crypto.randomUUID(),
    id: routine.id,
    name: routine.name,
    schedule: cronToSchedule(routine.cron),
    prompt: routine.prompt,
    enabled: routine.enabled !== false,
  })));
  const [routineDrafts, setRoutineDrafts] = useState(originalDrafts);
  const routinesChanged = routineDrafts !== originalDrafts;
  const instructionsChanged = instructionsDraft !== originalInstructions;
  const [queueDrag, setQueueDrag] = useState(null);
  const [scheduleWindowEnabled, setScheduleWindowEnabled] = useState(() => Boolean(
    bot?.activationWindow?.days?.length
    || Number.isInteger(bot?.activationWindow?.startMinute)
    || Number.isInteger(bot?.activationWindow?.endMinute),
  ));
  const [draft, setDraft] = useState(() => ({
    name: bot?.name ?? '',
    iconSeed: bot?.iconSeed ?? crypto.randomUUID(),
    avatarShape: bot?.avatarShape ?? null,
    avatarColor: bot?.avatarColor ?? null,
    personality: bot?.personality ?? '',
    workingFolder: bot?.workingFolder ?? '',
    model: bot?.model ?? models[0]?.id ?? '',
    reasoningEffort: bot?.reasoningEffort ?? '',
    contextSize: bot?.contextSize > 0 ? String(bot.contextSize) : '',
    executionMode: bot?.executionMode ?? '',
    permissionMode: ['read_only', 'full_access'].includes(bot?.permissionMode) ? bot.permissionMode : 'approve_for_me',
    enabled: bot?.enabled !== false,
    windowDays: bot?.activationWindow?.days ?? [],
    windowStart: minuteToTimeString(bot?.activationWindow?.startMinute),
    windowEnd: minuteToTimeString(bot?.activationWindow?.endMinute),
    priorityAutoContinue: bot?.priorityAutoContinue !== false,
  }));
  const priorityQueue = bot?.priorityQueue ?? [];
  const waitingPriorityIds = priorityQueue.filter((item) => !item.claimed).map((item) => item.id);

  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      if (openFileMenu) {
        setOpenFileMenu(null);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose, openFileMenu]);

  useEffect(() => {
    if (!openFileMenu) return undefined;
    const handlePointerDown = (event) => {
      if (fileMenuRef.current?.contains(event.target)) return;
      setOpenFileMenu(null);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [openFileMenu]);

  const dataFolder = bot?.resolvedDataFolder ?? '';
  const pathSeparator = dataFolder.includes('\\') ? '\\' : '/';
  const botMdPath = dataFolder ? `${dataFolder}${pathSeparator}BOT.md` : null;
  const routinesPath = dataFolder ? `${dataFolder}${pathSeparator}routines.json` : null;

  function copyFilePath(filePath) {
    setOpenFileMenu(null);
    if (!filePath) return;
    void navigator.clipboard?.writeText(filePath).catch(() => {});
  }

  const selectedModel = useMemo(
    () => models.find((model) => model.id === draft.model) ?? null,
    [draft.model, models],
  );
  const modelGroups = useMemo(() => {
    const groups = [];
    const byProvider = new Map();
    for (const model of models) {
      if (model.routerMode === 'fusion') continue;
      let group = byProvider.get(model.providerId);
      if (!group) {
        group = { id: model.providerId, name: model.providerName, models: [] };
        byProvider.set(model.providerId, group);
        groups.push(group);
      }
      group.models.push(model);
    }
    return groups;
  }, [models]);
  const personalityOptions = [
    { id: '', label: 'Default' },
    ...builtInPersonalities.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1) })),
    ...pluginPersonalities.map((personality) => ({ id: personality.id, label: personality.name ?? personality.id })),
  ];

  function update(changes) {
    setDraft((state) => ({ ...state, ...changes }));
  }

  async function changePriorityQueue(action) {
    setPriorityError('');
    try {
      await action();
    } catch (nextError) {
      setPriorityError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  function movePriorityItem(fromIndex, toIndex) {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= waitingPriorityIds.length) return;
    const itemIds = [...waitingPriorityIds];
    const [itemId] = itemIds.splice(fromIndex, 1);
    itemIds.splice(toIndex, 0, itemId);
    void changePriorityQueue(() => onReorderPriorityQueue?.(bot.id, itemIds));
  }

  function toggleDay(day) {
    update({
      windowDays: draft.windowDays.includes(day)
        ? draft.windowDays.filter((item) => item !== day)
        : [...draft.windowDays, day],
    });
  }

  function updateRoutine(key, changes) {
    setRoutineDrafts((current) => current.map((item) => (item.key === key ? { ...item, ...changes } : item)));
  }

  // Resolves a routine draft into the routines.json entry, or the reason it cannot be saved yet.
  function resolveRoutine(item, index) {
    let cron;
    try {
      cron = scheduleToCron(item.schedule);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    const name = item.name.trim();
    const prompt = item.prompt.trim();
    if (!name) return { error: 'Give the routine a name.' };
    if (!prompt) return { error: 'Describe what the bot should do.' };
    return {
      routine: {
        // The id is derived from the name for new routines and kept for existing ones.
        id: item.id ?? `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'routine'}-${index + 1}`,
        name,
        cron,
        prompt,
        enabled: item.enabled,
      },
    };
  }

  const resolvedRoutines = routineDrafts.map((item, index) => resolveRoutine(item, index));
  const routineErrors = resolvedRoutines.map((result) => result.error ?? '');
  const duplicateRoutineIds = new Set(
    resolvedRoutines.flatMap((result, index) => (
      result.routine && resolvedRoutines.some((other, otherIndex) => otherIndex !== index && other.routine?.id === result.routine.id)
        ? [result.routine.id]
        : []
    )),
  );
  const scheduleConflicts = useMemo(() => findScheduleConflicts(routineDrafts), [routineDrafts]);

  async function save() {
    if (!bot || saving) return;
    const workingFolder = draft.workingFolder.trim() || null;
    const folderChanged = workingFolder !== (bot.workingFolder || null);
    if (folderChanged && (instructionsChanged || routinesChanged)) {
      setError('Save Work edits in the original folder before switching folders.');
      return;
    }
    if (routinesChanged && (bot.routinesErrors ?? []).length > 0) {
      setError('routines.json has entries Avi could not read. Open the file and fix them before saving from this window, so they are not discarded.');
      return;
    }
    if (routinesChanged && (routineErrors.some(Boolean) || duplicateRoutineIds.size > 0)) {
      setError('Fix the highlighted routines before saving.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave?.({
        name: draft.name.trim() || 'New bot',
        iconSeed: draft.iconSeed,
        avatarShape: draft.avatarShape,
        avatarColor: draft.avatarColor,
        personality: draft.personality || null,
        ...(folderChanged ? { workingFolder } : {}),
        model: draft.model,
        reasoningEffort: draft.reasoningEffort || null,
        contextSize: draft.contextSize.trim() ? Number(draft.contextSize) : null,
        executionMode: draft.executionMode || null,
        permissionMode: draft.permissionMode,
        enabled: draft.enabled,
        activationWindow: scheduleWindowEnabled
          ? {
            days: draft.windowDays,
            startMinute: timeStringToMinute(draft.windowStart),
            endMinute: timeStringToMinute(draft.windowEnd),
          }
          : { days: [], startMinute: null, endMinute: null },
        priorityAutoContinue: draft.priorityAutoContinue,
      });
      if (instructionsChanged) {
        await onSaveInstructions(bot.id, instructionsDraft, originalInstructions);
        setOriginalInstructions(instructionsDraft);
      }
      if (routinesChanged) {
        const routines = resolvedRoutines.map((result) => result.routine);
        await onSaveRoutines(bot.id, routines, originalRoutines);
      }
      onClose();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setSaving(false);
    }
  }

  async function chooseFolder() {
    const folder = await onChooseFolder?.();
    if (folder) update({ workingFolder: folder });
  }

  function clearThread() {
    if (!window.confirm('Clear this bot conversation? Main-thread messages are removed. Memory and Activity are kept.')) return;
    onClearThread?.(bot?.id);
  }

  function fullReset() {
    const fileScope = bot?.workingFolder
      ? 'Only its isolated .avi-bots data folder will be deleted; project files stay untouched.'
      : 'Its dedicated working folder and all files inside it will be deleted.';
    if (!window.confirm(`Full reset "${bot?.name ?? 'this bot'}"? Conversation history, work threads, tasks, goals, memory, Activity, and bot-owned files are permanently deleted. ${fileScope} All bot and MCP settings are kept.`)) return;
    onFullReset?.(bot?.id);
  }

  return createPortal(
    <Overlay className="dialog-backdrop bot-settings-backdrop" onMouseDown={onClose}>
      <section
        className="bot-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bot-settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <span className="bot-settings-header-icon" aria-hidden="true">
            <Bot size={18} />
          </span>
          <div>
            <h2 id="bot-settings-title">{draft.name.trim() || 'New bot'}</h2>
            <p>Configure how this teammate works.</p>
          </div>
          <button className="icon-button tiny" type="button" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </header>

        <div className="bot-settings-workspace">
          <nav className="bot-settings-tabs" role="tablist" aria-label="Bot settings domains">
            {tabs.map((item, index) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  id={`bot-settings-tab-${item.id}`}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  aria-controls="bot-settings-panel"
                  tabIndex={tab === item.id ? 0 : -1}
                  className={classNames('bot-settings-tab', tab === item.id && 'active')}
                  onClick={() => setTab(item.id)}
                  onKeyDown={(event) => {
                    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    const direction = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1;
                    const nextIndex = event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? tabs.length - 1
                        : (index + direction + tabs.length) % tabs.length;
                    setTab(tabs[nextIndex].id);
                    document.getElementById(`bot-settings-tab-${tabs[nextIndex].id}`)?.focus();
                  }}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>
                    <span>{item.label}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          <div
            id="bot-settings-panel"
            className="bot-settings-body"
            role="tabpanel"
            aria-labelledby={`bot-settings-tab-${tab}`}
            tabIndex={0}
          >
            {tab === 'profile' && (
              <>
                <section className="bot-settings-section">
                  <header>
                    <h3>Who is this bot?</h3>
                    <p>Give it an identity that is easy to recognize in your workspace.</p>
                  </header>
                  <div className="bot-settings-profile">
                    <div className="bot-settings-avatar">
                      <span className="bot-avatar large" aria-hidden="true">
                        {bot?.id && (
                          <BlobAvatar
                            name={bot.id}
                            shape={draft.avatarShape}
                            color={draft.avatarColor}
                            state={botAvatarState(bot)}
                            size={48}
                            fps={24}
                            followPointer
                          />
                        )}
                      </span>
                    </div>
                    <label className="bot-settings-control grow">
                      <span>Name</span>
                      <input className="input"
                        type="text"
                        value={draft.name}
                        maxLength={60}
                        autoFocus
                        onChange={(event) => update({ name: event.target.value })}
                      />
                    </label>
                  </div>
                  <div className="bot-settings-appearance">
                    <span id="bot-settings-shape-label">Shape</span>
                    <div className="bot-settings-shapes" role="group" aria-labelledby="bot-settings-shape-label">
                      {[{ id: null, name: 'Automatic' }, ...BLOB_SHAPES].map((shape) => (
                        <button
                          key={shape.id ?? 'auto'}
                          type="button"
                          className={classNames('bot-settings-shape', draft.avatarShape === shape.id && 'active')}
                          aria-label={shape.name}
                          aria-pressed={draft.avatarShape === shape.id}
                          title={shape.name}
                          onClick={() => update({ avatarShape: shape.id })}
                        >
                          {shape.path ? (
                            <svg viewBox="-116 -116 232 232" width={18} height={18} aria-hidden="true">
                              <path d={shape.path} fill="currentColor" />
                            </svg>
                          ) : 'Auto'}
                        </button>
                      ))}
                    </div>
                    <span id="bot-settings-color-label">Color</span>
                    <div className="bot-settings-colors" role="group" aria-labelledby="bot-settings-color-label">
                      <button
                        type="button"
                        className={classNames('bot-settings-shape', draft.avatarColor === null && 'active')}
                        aria-label="Automatic"
                        aria-pressed={draft.avatarColor === null}
                        title="Automatic"
                        onClick={() => update({ avatarColor: null })}
                      >
                        Auto
                      </button>
                      {BLOB_COLORS.map((color) => (
                        <button
                          key={color.id}
                          type="button"
                          className={classNames('color-swatch', draft.avatarColor === color.id && 'active')}
                          style={{ backgroundColor: color.value }}
                          aria-label={color.name}
                          aria-pressed={draft.avatarColor === color.id}
                          title={color.name}
                          onClick={() => update({ avatarColor: color.id })}
                        />
                      ))}
                    </div>
                  </div>
                </section>
                <section className="bot-settings-section">
                  <header>
                    <h3>How should it communicate?</h3>
                    <p>Choose a personality for its tone and decision style.</p>
                  </header>
                  <label className="bot-settings-control">
                    <span>Personality</span>
                    <select className="select"
                      value={draft.personality}
                      onChange={(event) => update({ personality: event.target.value })}
                    >
                      {personalityOptions.map((option) => (
                        <option key={option.id} value={option.id}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                </section>
              </>
            )}

            {tab === 'work' && (
              <>
                <section className="bot-settings-section">
                  <header>
                    <h3>What should it work on?</h3>
                    <p>Its instructions and recurring routines live as files in its data folder and are reloaded automatically when edited.</p>
                  </header>
                  <div className="bot-settings-files">
                    <div className="bot-settings-file-row">
                      <div className="bot-settings-file-info">
                        <strong>BOT.md</strong>
                        <small>Responsibilities, priorities, and boundaries, included in every activation. The bot can edit this file itself.</small>
                        {bot?.instructionsError && (
                          <small className="bot-settings-error" role="alert">{bot.instructionsError}</small>
                        )}
                      </div>
                      <div className="bot-settings-file-actions" ref={openFileMenu === 'bot-md' ? fileMenuRef : null}>
                        <span className="button-group">
                          <LongTextField
                            label="BOT.md"
                            language="markdown"
                            value={instructionsDraft}
                            placeholder="Describe this bot's responsibilities, priorities, and boundaries"
                            disabled={Boolean(bot?.instructionsError)}
                            onChange={setInstructionsDraft}
                          />
                          <button
                            className="button"
                            type="button"
                            aria-label="BOT.md actions"
                            aria-haspopup="menu"
                            aria-expanded={openFileMenu === 'bot-md'}
                            disabled={!botMdPath}
                            onClick={() => setOpenFileMenu((current) => (current === 'bot-md' ? null : 'bot-md'))}
                          >
                            <MoreHorizontal size={14} aria-hidden="true" />
                          </button>
                        </span>
                        <Presence when={openFileMenu === 'bot-md'}>{() => (
                          <DropdownMenu className="bot-settings-file-menu" role="menu">
                            <DropdownMenuItem
                              icon={<ExternalLink size={14} aria-hidden="true" />}
                              role="menuitem"
                              onClick={() => {
                                setOpenFileMenu(null);
                                onOpenFile?.(botMdPath);
                              }}
                            >
                              Open file
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              icon={<Copy size={14} aria-hidden="true" />}
                              role="menuitem"
                              onClick={() => copyFilePath(botMdPath)}
                            >
                              Copy path
                            </DropdownMenuItem>
                          </DropdownMenu>
                        )}</Presence>
                      </div>
                    </div>
                    <div className="bot-settings-file-row">
                      <div className="bot-settings-file-info">
                        <strong>routines.json</strong>
                        <small>Recurring routines, each with its own schedule. You can edit them here or in the file; Avi validates and reloads it on save.</small>
                        {(bot?.routinesErrors ?? []).map((error, errorIndex) => (
                          <small key={errorIndex} className="bot-settings-error" role="alert">{error}</small>
                        ))}
                      </div>
                      <div className="bot-settings-file-actions" ref={openFileMenu === 'routines' ? fileMenuRef : null}>
                        <button
                          className="button bot-settings-file-menu-trigger"
                          type="button"
                          aria-label="routines.json actions"
                          aria-haspopup="menu"
                          aria-expanded={openFileMenu === 'routines'}
                          disabled={!routinesPath}
                          onClick={() => setOpenFileMenu((current) => (current === 'routines' ? null : 'routines'))}
                        >
                          <MoreHorizontal size={14} aria-hidden="true" />
                        </button>
                        <Presence when={openFileMenu === 'routines'}>{() => (
                          <DropdownMenu className="bot-settings-file-menu" role="menu">
                            <DropdownMenuItem
                              icon={<ExternalLink size={14} aria-hidden="true" />}
                              role="menuitem"
                              onClick={() => {
                                setOpenFileMenu(null);
                                onOpenFile?.(routinesPath);
                              }}
                            >
                              Open file
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              icon={<Copy size={14} aria-hidden="true" />}
                              role="menuitem"
                              onClick={() => copyFilePath(routinesPath)}
                            >
                              Copy path
                            </DropdownMenuItem>
                          </DropdownMenu>
                        )}</Presence>
                      </div>
                    </div>
                  </div>
                  {scheduleConflicts.keys.size > 0 && (
                    <div className="bot-settings-routine-conflict" role="status">
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>
                        {scheduleConflicts.keys.size} routines are scheduled for the same activation time.
                      </span>
                      <button
                        className="button small"
                        type="button"
                        onClick={() => setRoutineDrafts((current) => spreadConflictingSchedules(current))}
                      >
                        Spread schedules
                      </button>
                    </div>
                  )}
                  <ol className="bot-settings-routines">
                    {routineDrafts.map((item, index) => {
                      const error = routineErrors[index]
                        || (duplicateRoutineIds.has(resolvedRoutines[index].routine?.id) ? 'Two routines share the same name. Rename one of them.' : '');
                      const hasConflict = scheduleConflicts.keys.has(item.key);
                      const mode = item.schedule.mode;
                      return (
                        <li key={item.key} className={classNames('bot-settings-routine', hasConflict && 'conflict')}>
                          <div className="bot-settings-routine-head">
                            <label className="bot-settings-control grow">
                              <span>Name</span>
                              <input className="input"
                                type="text"
                                value={item.name}
                                maxLength={80}
                                aria-invalid={Boolean(error && !item.name.trim())}
                                aria-label={`Routine ${index + 1} name`}
                                placeholder="Triage inbox"
                                onChange={(event) => updateRoutine(item.key, { name: event.target.value })}
                              />
                            </label>
                            <label className="bot-settings-toggle bot-settings-routine-enabled">
                              <span>
                                <strong>Enabled</strong>
                              </span>
                              <input className="toggle"
                                type="checkbox"
                                checked={item.enabled}
                                aria-label={`Enable routine ${index + 1}`}
                                onChange={(event) => updateRoutine(item.key, { enabled: event.target.checked })}
                              />
                            </label>
                            <button
                              className="icon-button tiny"
                              type="button"
                              title="Remove routine"
                              aria-label={`Remove routine ${index + 1}`}
                              onClick={() => setRoutineDrafts((current) => current.filter((entry) => entry.key !== item.key))}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          </div>
                          <div className="bot-settings-routine-schedule">
                            <label className="bot-settings-control">
                              <span>Repeat</span>
                              <select className="select"
                                aria-label={`Routine ${index + 1} repeat`}
                                value={mode}
                                onChange={(event) => updateRoutine(item.key, {
                                  schedule: { ...item.schedule, mode: event.target.value },
                                })}
                              >
                                {scheduleModes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                              </select>
                            </label>
                            {mode === 'minutes' && (
                              <label className="bot-settings-control">
                                <span>Interval</span>
                                <select className="select"
                                  aria-label={`Routine ${index + 1} interval`}
                                  value={item.schedule.interval}
                                  onChange={(event) => updateRoutine(item.key, {
                                    schedule: { ...item.schedule, interval: Number(event.target.value) },
                                  })}
                                >
                                  {minuteIntervals.map((value) => <option key={value} value={value}>Every {value === 1 ? 'minute' : `${value} minutes`}</option>)}
                                </select>
                              </label>
                            )}
                            {mode === 'hourly' && (
                              <label className="bot-settings-control">
                                <span>Minute</span>
                                <input className="input" type="number" min={0} max={59}
                                  aria-label={`Routine ${index + 1} minute`}
                                  value={item.schedule.minute}
                                  onChange={(event) => updateRoutine(item.key, {
                                    schedule: { ...item.schedule, minute: event.target.value },
                                  })}
                                />
                              </label>
                            )}
                            {mode === 'weekly' && (
                              <div className="bot-settings-control bot-settings-routine-days">
                                <span>Days</span>
                                <div className="bot-settings-days" role="group" aria-label={`Routine ${index + 1} weekdays`}>
                                  {weekdayLabels.map((label, day) => (
                                    <button
                                      key={label}
                                      type="button"
                                      className={classNames('bot-settings-day', item.schedule.weekdays.includes(day) && 'active')}
                                      aria-pressed={item.schedule.weekdays.includes(day)}
                                      onClick={() => updateRoutine(item.key, {
                                        schedule: {
                                          ...item.schedule,
                                          weekdays: item.schedule.weekdays.includes(day)
                                            ? item.schedule.weekdays.filter((value) => value !== day)
                                            : [...item.schedule.weekdays, day],
                                        },
                                      })}
                                    >
                                      {label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                            {mode === 'monthly' && (
                              <label className="bot-settings-control">
                                <span>Day of month</span>
                                <input className="input" type="number" min={1} max={31}
                                  aria-label={`Routine ${index + 1} day of month`}
                                  value={item.schedule.day}
                                  onChange={(event) => updateRoutine(item.key, {
                                    schedule: { ...item.schedule, day: event.target.value },
                                  })}
                                />
                              </label>
                            )}
                            {['daily', 'weekly', 'monthly'].includes(mode) && (
                              <label className="bot-settings-control">
                                <span>Time</span>
                                <input className="input" type="time"
                                  aria-label={`Routine ${index + 1} time`}
                                  value={item.schedule.time}
                                  onChange={(event) => updateRoutine(item.key, {
                                    schedule: { ...item.schedule, time: event.target.value },
                                  })}
                                />
                              </label>
                            )}
                            {mode === 'advanced' && (() => {
                              const cronPreview = formatCronPreview(item.schedule.cron);
                              return (
                                <label className="bot-settings-control grow">
                                  <span className="bot-settings-control-label">
                                    <span>Cron expression</span>
                                    {cronPreview && (
                                      <small className={classNames('bot-settings-cron-preview', !cronPreview.valid && 'invalid')}>
                                        {cronPreview.text}
                                      </small>
                                    )}
                                  </span>
                                  <input className="input" type="text" spellCheck={false} placeholder="0 9 * * 1-5"
                                    aria-invalid={Boolean((error && mode === 'advanced') || (cronPreview && !cronPreview.valid))}
                                    aria-label={`Routine ${index + 1} cron expression`}
                                    value={item.schedule.cron}
                                    onChange={(event) => updateRoutine(item.key, {
                                      schedule: { ...item.schedule, cron: event.target.value },
                                    })}
                                  />
                                </label>
                              );
                            })()}
                          </div>
                          <label className="bot-settings-control">
                            <span>Prompt</span>
                            <LongTextField
                              label={`Routine ${index + 1} prompt`}
                              language="plaintext"
                              value={item.prompt}
                              placeholder="Describe what the bot should do when this routine runs"
                              onChange={(prompt) => updateRoutine(item.key, { prompt })}
                            />
                          </label>
                          {error && <small className="bot-settings-error" role="alert">{error}</small>}
                        </li>
                      );
                    })}
                  </ol>
                  <button
                    className="button"
                    type="button"
                    onClick={() => setRoutineDrafts((current) => [...current, {
                      key: crypto.randomUUID(),
                      id: null,
                      name: '',
                      schedule: { ...defaultSchedule, weekdays: [...defaultSchedule.weekdays] },
                      prompt: '',
                      enabled: true,
                    }])}
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add routine
                  </button>
                  <small className="bot-settings-hint">Routines are saved to routines.json when you save this bot. They run in your local time.</small>
                </section>
                <section className="bot-settings-section">
                  <header>
                    <h3>Priority queue</h3>
                    <p>Filled automatically by mentions, sub-agent reports, prompts from other threads, and explicit activations. Priority items run at the next activation, whichever schedule triggers it.</p>
                  </header>
                  {priorityQueue.length > 0 ? (
                    <ol className="bot-settings-work-queue">
                      {priorityQueue.map((item) => {
                        const waitingIndex = waitingPriorityIds.indexOf(item.id);
                        const label = item.title || PRIORITY_KIND_LABELS[item.kind] || item.kind;
                        return (
                          <li
                            key={item.id}
                            className={classNames(
                              'bot-settings-work-queue-item',
                              'bot-settings-priority-item',
                              priorityDrag?.id === item.id && 'dragging',
                              priorityDrag?.overId === item.id && (priorityDrag.after ? 'drop-after' : 'drop-before'),
                            )}
                            onDragOver={(event) => {
                              if (!priorityDrag || priorityDrag.id === item.id || item.claimed) return;
                              event.preventDefault();
                              event.dataTransfer.dropEffect = 'move';
                              const rect = event.currentTarget.getBoundingClientRect();
                              const after = event.clientY > rect.top + rect.height / 2;
                              if (priorityDrag.overId !== item.id || priorityDrag.after !== after) {
                                setPriorityDrag({ ...priorityDrag, overId: item.id, after });
                              }
                            }}
                            onDrop={(event) => {
                              event.preventDefault();
                              if (!priorityDrag || priorityDrag.id === item.id || item.claimed) return;
                              const fromIndex = waitingPriorityIds.indexOf(priorityDrag.id);
                              const targetIndex = waitingIndex + (priorityDrag.after ? 1 : 0);
                              movePriorityItem(fromIndex, fromIndex < targetIndex ? targetIndex - 1 : targetIndex);
                              setPriorityDrag(null);
                            }}
                          >
                            <button
                              className="bot-settings-work-queue-grip"
                              type="button"
                              draggable={!item.claimed}
                              disabled={item.claimed}
                              title="Drag or use the arrow keys to reorder"
                              aria-label={`Reorder priority item ${label}`}
                              onKeyDown={(event) => {
                                if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                                event.preventDefault();
                                movePriorityItem(waitingIndex, waitingIndex + (event.key === 'ArrowUp' ? -1 : 1));
                              }}
                              onDragStart={(event) => {
                                const row = event.currentTarget.closest('li');
                                event.dataTransfer.effectAllowed = 'move';
                                event.dataTransfer.setData('text/plain', item.id);
                                event.dataTransfer.setDragImage(row, 16, 16);
                                setPriorityDrag({ id: item.id, overId: null, after: false });
                              }}
                              onDragEnd={() => setPriorityDrag(null)}
                            >
                              <GripVertical size={14} aria-hidden="true" />
                            </button>
                            <span className="bot-settings-work-queue-index" aria-hidden="true">
                              {item.claimed ? '•' : waitingIndex + 1}
                            </span>
                            <span className="bot-settings-priority-item-content">
                              <strong title={label}>{label}</strong>
                              <small>
                                {item.claimed
                                  ? 'Starting now'
                                  : `${PRIORITY_KIND_LABELS[item.kind] ?? item.kind}${item.messageCount > 1 ? ` · ${item.messageCount} messages` : ''}`}
                              </small>
                            </span>
                            <button
                              className="bot-settings-work-queue-remove"
                              type="button"
                              disabled={item.claimed}
                              title="Remove from queue"
                              aria-label={`Remove priority item ${label}`}
                              onClick={() => changePriorityQueue(() => onRemovePriorityItem?.(bot.id, item.id))}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  ) : (
                    <p className="bot-settings-work-queue-empty">No pending priority items.</p>
                  )}
                  {priorityError && <p className="bot-settings-error" role="alert">{priorityError}</p>}
                  <small className="bot-settings-hint">Removing or reordering applies immediately. Removed items will not be delivered to the bot.</small>
                  <label className="bot-settings-toggle">
                    <span>
                      <strong>Continue with priority items</strong>
                      <small>After each finished run, start the next priority item right away. When off, priority items run only at scheduled activations.</small>
                    </span>
                    <input className="toggle"
                      type="checkbox"
                      checked={draft.priorityAutoContinue}
                      onChange={(event) => update({ priorityAutoContinue: event.target.checked })}
                    />
                  </label>
                </section>
                <section className="bot-settings-section">
                  <header>
                    <h3>Where does it work?</h3>
                    <p>Its workspace provides project instructions, context, and MCP servers.</p>
                  </header>
                  <div className="bot-settings-control">
                    <span>Working folder</span>
                    <div className="bot-settings-folder">
                      <input className="input"
                        type="text"
                        value={draft.workingFolder}
                        placeholder="Dedicated bot folder"
                        readOnly
                        aria-label="Working folder"
                      />
                      <button className="button" type="button" onClick={chooseFolder}>
                        <FolderOpen size={14} aria-hidden="true" />
                        Choose
                      </button>
                      {draft.workingFolder && (
                        <button
                          className="button"
                          type="button"
                          title="Use the dedicated folder in ~/.aivax/bots"
                          onClick={() => update({ workingFolder: '' })}
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                          Reset
                        </button>
                      )}
                    </div>
                    <small>Without a selection, Avi creates a dedicated folder in ~/.aivax/bots.</small>
                  </div>
                </section>
              </>
            )}

            {tab === 'mcp' && (
              <section className="bot-settings-section bot-settings-mcp">
                <header>
                  <h3>Which external tools can it use?</h3>
                  <p>Workspace servers are inherited. Bot servers are exclusive to this bot.</p>
                </header>
                {bot?.resolvedWorkingFolder ? (
                  <>
                    <div className="bot-settings-mcp-toolbar">
                      {mcpNavigation?.backLabel === 'Back to servers' && (
                        <button className="button" type="button" autoFocus onClick={mcpNavigation.onBack}>
                          <ArrowLeft size={14} aria-hidden="true" />
                          {mcpNavigation.backLabel}
                        </button>
                      )}
                      <span className="bot-settings-mcp-path" title={mcpNavigation?.description}>
                        {mcpNavigation?.description}
                      </span>
                      {mcpNavigation?.onAction && (
                        <button
                          className="button"
                          type="button"
                          onClick={mcpNavigation.onAction}
                        >
                          <Plus size={14} aria-hidden="true" />
                          {mcpNavigation.actionLabel}
                        </button>
                      )}
                    </div>
                    <div
                      className="settings-page bot-settings-mcp-scope"
                      key={bot.resolvedWorkingFolder}
                    >
                      <McpSettings
                        initialFolder={{ path: bot.resolvedWorkingFolder, name: 'Bot servers' }}
                        botId={bot.id}
                        onNavigationChange={setMcpNavigation}
                      />
                    </div>
                  </>
                ) : (
                  <p className="bot-settings-mcp-empty">
                    Save this bot first to configure its MCP servers.
                  </p>
                )}
              </section>
            )}

            {tab === 'model' && (
              <>
                <section className="bot-settings-section">
                  <header>
                    <h3>Which model powers this bot?</h3>
                    <p>This model and reasoning level are used for every activation.</p>
                  </header>
                  <div className="bot-settings-grid">
                    <label className="bot-settings-control">
                      <span>Model</span>
                      <select className="select"
                        value={draft.model}
                        onChange={(event) => update({ model: event.target.value, reasoningEffort: '' })}
                      >
                        {modelGroups.map((group) => (
                          <optgroup key={group.id} label={group.name}>
                            {group.models.map((model) => (
                              <option key={model.id} value={model.id}>
                                {model.name || model.id}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                    <label className="bot-settings-control">
                      <span>Reasoning</span>
                      <select className="select"
                        value={draft.reasoningEffort}
                        onChange={(event) => update({ reasoningEffort: event.target.value })}
                      >
                        <option value="">Default</option>
                        {(selectedModel?.reasoning ?? []).map((effort) => (
                          <option key={effort} value={effort}>{effort}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>
                <section className="bot-settings-section">
                  <header>
                    <h3>Does it need a custom context limit?</h3>
                    <p>Most bots should inherit the context window from their model.</p>
                  </header>
                  <label className="bot-settings-control bot-settings-context-size">
                    <span>Context size</span>
                    <input className="input"
                      type="number"
                      min={1000}
                      step={1000}
                      value={draft.contextSize}
                      placeholder="Use model default"
                      onChange={(event) => update({ contextSize: event.target.value })}
                    />
                    <small>Only set this when you need to override the model value.</small>
                  </label>
                </section>
              </>
            )}

            {tab === 'schedule' && (
              <>
                <section className="bot-settings-section">
                  <label className="bot-settings-toggle">
                    <span>
                      <strong>Enable bot</strong>
                      <small>Allow scheduled and manual activations.</small>
                    </span>
                    <input className="toggle"
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={(event) => update({ enabled: event.target.checked })}
                    />
                  </label>
                </section>

                <section className="bot-settings-section">
                  <header>
                    <h3>Tool permissions</h3>
                    <p>Read-only blocks every change and allows only reads and searches. Full access skips tool approvals, including destructive actions. Changes apply to new turns after saving.</p>
                  </header>
                  <fieldset className="bot-settings-choices" disabled={saving}>
                    <legend className="sr-only">Permission mode</legend>
                    {[
                      { id: 'read_only', label: 'Read-only', description: 'Only read and search; never modify', icon: Eye },
                      { id: 'approve_for_me', label: 'Approve for me', description: 'Allow safe writes; ask before risky actions', icon: ShieldCheck },
                      { id: 'full_access', label: 'Full access', description: 'Run tool calls without approval', icon: ShieldOff },
                    ].map(({ id, label, description, icon: Icon }) => (
                      <label key={id} className={classNames('bot-settings-choice', draft.permissionMode === id && 'active')}>
                        <input
                          type="radio"
                          name="bot-permission-mode"
                          checked={draft.permissionMode === id}
                          onChange={() => update({ permissionMode: id })}
                        />
                        <Icon size={16} aria-hidden="true" />
                        <span>
                          <strong>{label}</strong>
                          <small>{description}</small>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                </section>

                <section className="bot-settings-section">
                  <header>
                    <h3>How should it run?</h3>
                    <p>Routines in routines.json decide when the bot activates. Execution mode still controls how it works while running.</p>
                  </header>
                  <label className="settings-field settings-field-wide">
                    <span>Execution mode</span>
                    <select className="select" value={draft.executionMode} onChange={(event) => update({ executionMode: event.target.value })}>
                      <option value="">Use global default</option>
                      <option value="orchestrator">Orchestrator</option>
                      <option value="direct">Direct</option>
                    </select>
                  </label>
                </section>

                <section className="bot-settings-section">
                  <header>
                    <h3>When may it run?</h3>
                    <p>Keep it available at all times, or restrict it to a weekly window.</p>
                  </header>
                  <label className="bot-settings-toggle">
                    <span>
                      <strong>Use a schedule window</strong>
                      <small>Restrict activations by day and time.</small>
                    </span>
                    <input className="toggle"
                      type="checkbox"
                      checked={scheduleWindowEnabled}
                      onChange={(event) => setScheduleWindowEnabled(event.target.checked)}
                    />
                  </label>
                  {scheduleWindowEnabled && (
                    <div className="bot-settings-window">
                      <div className="bot-settings-control">
                        <span>Active days</span>
                        <div className="bot-settings-days" role="group" aria-label="Active days">
                          {dayLabels.map((day, index) => (
                            <button
                              key={day}
                              type="button"
                              className={classNames(
                                'bot-settings-day',
                                draft.windowDays.includes(index) && 'active',
                              )}
                              aria-pressed={draft.windowDays.includes(index)}
                              onClick={() => toggleDay(index)}
                            >
                              {day}
                            </button>
                          ))}
                        </div>
                        <small>No selected days means every day.</small>
                      </div>
                      <div className="bot-settings-grid">
                        <label className="bot-settings-control">
                          <span>From</span>
                          <input className="input"
                            type="time"
                            value={draft.windowStart}
                            onChange={(event) => update({ windowStart: event.target.value })}
                          />
                        </label>
                        <label className="bot-settings-control">
                          <span>To</span>
                          <input className="input"
                            type="time"
                            value={draft.windowEnd}
                            onChange={(event) => update({ windowEnd: event.target.value })}
                          />
                        </label>
                      </div>
                      <small>Leave both times empty for the full day. Overnight ranges are supported.</small>
                    </div>
                  )}
                </section>
              </>
            )}

            {tab === 'data' && (
              <>
                <section className="bot-settings-section">
                  <header>
                    <h3>Where is its internal data?</h3>
                    <p>Memory and daily JSON logs live in the bot's isolated data folder.</p>
                  </header>
                  <label className="bot-settings-control">
                    <span>Bot data folder</span>
                    <input
                      className="input"
                      type="text"
                      value={bot?.resolvedDataFolder ?? ''}
                      readOnly
                    />
                    <small>These files are preserved when the conversation is cleared.</small>
                  </label>
                </section>
                <section className="bot-settings-section bot-settings-danger-zone">
                  <header>
                    <h3>What can be reset?</h3>
                    <p>Clear main-thread history without deleting memory or Activity.</p>
                  </header>
                  <div className="bot-settings-danger-action">
                    <span>
                      <strong>Bot conversation</strong>
                      <small>Messages are removed permanently. Its working state is kept.</small>
                    </span>
                    <button className="button danger" type="button" onClick={clearThread}>
                      <Trash2 size={14} aria-hidden="true" />
                      Clear conversation
                    </button>
                  </div>
                  <div className="bot-settings-danger-action">
                    <span>
                      <strong>Full reset</strong>
                      <small>Deletes all bot-owned history, tracking, memory, Activity, and files while keeping its settings.</small>
                    </span>
                    <button className="button danger" type="button" onClick={fullReset}>
                      <RotateCcw size={14} aria-hidden="true" />
                      Full reset
                    </button>
                  </div>
                </section>
              </>
            )}
          </div>
        </div>

        {error && <p className="bot-settings-error" role="alert">{error}</p>}
        <footer className="dialog-footer">
          <div>
            <button className="button" type="button" onClick={onClose}>Cancel</button>
            <button className="button primary" type="button" disabled={saving} onClick={save}>
              <Save size={14} aria-hidden="true" />
              {saving ? 'Saving' : 'Save bot'}
            </button>
          </div>
        </footer>
      </section>
    </Overlay>,
    document.body,
  );
}
