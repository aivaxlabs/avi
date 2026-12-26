import { ArrowLeft, FolderOpen, GripVertical, MoreHorizontal, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { parseCron } from '../../shared/cron.js';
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
import { DefaultModelField, SettingsTabs } from './SettingsPage.jsx';

const builtInPersonalities = ['candid', 'cynical', 'friendly', 'pragmatic', 'quirky'];
const botTabs = [
  ['profile', 'Profile'],
  ['model', 'Model'],
  ['schedule', 'Schedule'],
  ['instructions', 'Instructions'],
  ['mcp', 'MCP servers'],
  ['advanced', 'Advanced'],
];
const routineTabs = [
  ['instructions', 'Instructions'],
  ['interval', 'Interval'],
];

function BotEditor({ id, title, tabs, tab, onTabChange, children, error, busy, notice, action, onApply, onClose }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    dialog.showModal();
    dialog.querySelector('[aria-selected="true"]')?.focus();
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return createPortal(
    <Overlay as="dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
      className="workspace-dialog bot-settings-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (event.target === dialogRef.current && !busy) onClose();
      }}
    >
      <header className="dialog-header">
        <h2 id={`${id}-title`}>{title}</h2>
        <button className="icon-button" type="button" aria-label="Close" title="Close" disabled={busy} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="settings-page bot-settings-content" inert={busy}>
        <SettingsTabs id={id} label={title} tabs={tabs} value={tab} onChange={onTabChange} />
        {tabs.map(([key]) => (
          <section key={key} id={`${id}-panel-${key}`} role="tabpanel" aria-labelledby={`${id}-tab-${key}`}
            className="bot-settings-body" hidden={tab !== key}>
            {tab === key && children}
          </section>
        ))}
      </div>
      <footer className="dialog-footer">
        {error && <span className="bot-settings-error" role="alert">{error}</span>}
        {!error && notice && <span role="status">{notice}</span>}
        <button className="button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button primary" type="button" disabled={busy} onClick={onApply}>{action}</button>
      </footer>
    </Overlay>,
    document.body,
  );
}

function NameAndStatus({ label, draft, update }) {
  return (
    <div className="bot-settings-name">
      <label className="bot-settings-field">
        {label}
        <input className="input" type="text" value={draft.name} onChange={(event) => update({ name: event.target.value })} />
      </label>
      <label className="bot-settings-enabled">
        <input type="checkbox" className="toggle" checked={draft.enabled} onChange={(event) => update({ enabled: event.target.checked })} />
        Enabled
      </label>
    </div>
  );
}

function Profile({ bot, draft, update }) {
  function changeDescription(event) {
    const [first, ...rest] = event.target.value.split('\n');
    update({ description: rest.length ? `${first}\n${rest.join(' ')}` : first });
  }

  return (
    <>
      <NameAndStatus label="Bot name" draft={draft} update={update} />
      <label className="bot-settings-field">
        Description
        <textarea className="input" rows={2} maxLength={160} value={draft.description} onChange={changeDescription} />
      </label>
      <div className="bot-settings-appearance">
        <BlobAvatar name={bot.id} shape={draft.avatarShape} color={draft.avatarColor} state={botAvatarState(bot)} size={54} fps={24} followPointer />
        <label className="bot-settings-field">
          Shape
          <select className="select" value={draft.avatarShape ?? ''} onChange={(event) => update({ avatarShape: event.target.value || null })}>
            <option value="">Automatic</option>
            {BLOB_SHAPES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="bot-settings-field">
          Color
          <select className="select" value={draft.avatarColor ?? ''} onChange={(event) => update({ avatarColor: event.target.value || null })}>
            <option value="">Automatic</option>
            {BLOB_COLORS.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
    </>
  );
}

function ModelSettings({ models, pluginPersonalities, draft, update }) {
  return (
    <>
      <DefaultModelField label="Model" required models={models.filter((model) => model.routerMode !== 'fusion')}
        value={{ modelId: draft.model, reasoningEffort: draft.reasoningEffort }}
        onChange={(value) => update({ model: value?.modelId ?? '', reasoningEffort: value?.reasoningEffort ?? '' })} />
      <label className="settings-field">
        <span>Personality</span>
        <select className="select" value={draft.personality} onChange={(event) => update({ personality: event.target.value })}>
          <option value="">Default</option>
          {builtInPersonalities.map((id) => <option key={id} value={id}>{id[0].toUpperCase() + id.slice(1)}</option>)}
          {pluginPersonalities.map(({ id, name }) => <option key={id} value={id}>{name ?? id}</option>)}
        </select>
      </label>
      <label className="settings-field">
        <span>Permission mode</span>
        <select className="select" value={draft.permissionMode} onChange={(event) => update({ permissionMode: event.target.value })}>
          <option value="read_only">Read-only</option>
          <option value="approve_for_me">Approve for me</option>
          <option value="full_access">Full access</option>
        </select>
        {draft.permissionMode === 'full_access' && <small>Tools run without approval.</small>}
      </label>
      <label className="settings-field">
        <span>Execution mode</span>
        <select className="select" value={draft.executionMode} onChange={(event) => update({ executionMode: event.target.value })}>
          <option value="">Use global default</option>
          <option value="orchestrator">Orchestrator</option>
          <option value="direct">Direct</option>
        </select>
      </label>
    </>
  );
}

function Days({ days, onChange }) {
  const selectedDays = new Set(days);
  return (
    <div className="bot-settings-days" role="group" aria-label="Days">
      {weekdayLabels.map((label, day) => {
        const selected = selectedDays.has(day);
        return (
          <button key={label} type="button" className="button small"
            aria-pressed={selected} onClick={() => onChange(selected ? days.filter((value) => value !== day) : [...days, day])}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

function minuteToTimeString(minute) {
  if (!Number.isInteger(minute)) return '';
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

function timeStringToMinute(value) {
  if (!value) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function ScheduleWindow({ draft, update }) {
  return (
    <>
      <label className="settings-field">
        <span>Schedule window</span>
        <input className="toggle" type="checkbox" checked={draft.windowEnabled} onChange={(event) => update({ windowEnabled: event.target.checked })} />
      </label>
      {draft.windowEnabled && (
        <>
          <div className="bot-settings-field">
            Active days
            <Days days={draft.windowDays} onChange={(windowDays) => update({ windowDays })} />
            <small>Leave all days unselected for every day.</small>
          </div>
          <div className="bot-settings-times">
            <label className="bot-settings-field">
              From
              <input className="input" type="time" value={draft.windowStart} onChange={(event) => update({ windowStart: event.target.value })} />
            </label>
            <label className="bot-settings-field">
              To
              <input className="input" type="time" value={draft.windowEnd} onChange={(event) => update({ windowEnd: event.target.value })} />
            </label>
          </div>
          <small>Times are local and can cross midnight. Leave both blank for the full day.</small>
        </>
      )}
    </>
  );
}

function RoutineInterval({ schedule, onChange }) {
  const { mode } = schedule;
  const preview = mode === 'advanced' ? formatCronPreview(schedule.cron) : null;
  return (
    <>
      <label className="settings-field">
        <span>Repeat</span>
        <select className="select" value={mode} onChange={(event) => onChange({ mode: event.target.value })}>
          {scheduleModes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {mode === 'minutes' && (
        <label className="settings-field">
          <span>Interval</span>
          <select className="select" value={schedule.interval} onChange={(event) => onChange({ interval: Number(event.target.value) })}>
            {minuteIntervals.map((value) => <option key={value} value={value}>Every {value === 1 ? 'minute' : `${value} minutes`}</option>)}
          </select>
        </label>
      )}
      {mode === 'hourly' && (
        <label className="settings-field">
          <span>Minute</span>
          <input className="input" type="number" min={0} max={59} value={schedule.minute} onChange={(event) => onChange({ minute: event.target.value })} />
        </label>
      )}
      {mode === 'weekly' && <Days days={schedule.weekdays} onChange={(weekdays) => onChange({ weekdays })} />}
      {mode === 'monthly' && (
        <label className="settings-field">
          <span>Day of month</span>
          <input className="input" type="number" min={1} max={31} value={schedule.day} onChange={(event) => onChange({ day: event.target.value })} />
        </label>
      )}
      {['daily', 'weekly', 'monthly'].includes(mode) && (
        <label className="settings-field">
          <span>Time</span>
          <input className="input" type="time" value={schedule.time} onChange={(event) => onChange({ time: event.target.value })} />
        </label>
      )}
      {mode === 'advanced' && (
        <label className="bot-settings-field">
          Cron expression
          <input className="input" type="text" spellCheck={false} placeholder="0 9 * * 1-5" aria-invalid={preview?.valid === false}
            value={schedule.cron} onChange={(event) => onChange({ cron: event.target.value })} />
          {preview && <small className={!preview.valid ? 'bot-settings-error' : undefined}>{preview.text}</small>}
        </label>
      )}
    </>
  );
}

function RoutineDialog({ routine, onApply, onClose }) {
  const [tab, setTab] = useState('instructions');
  const [draft, setDraft] = useState(routine);
  const [error, setError] = useState('');

  function update(changes) {
    setError('');
    setDraft((current) => ({ ...current, ...changes }));
  }

  function apply() {
    const name = draft.name.trim();
    const prompt = draft.prompt.trim();
    if (!name || !prompt) {
      setTab('instructions');
      setError(!name ? 'Enter a routine name.' : 'Enter instructions for this routine.');
      return;
    }
    if (name.length > 80 || prompt.length > 20_000) {
      setTab('instructions');
      setError(name.length > 80 ? 'Use up to 80 characters for the name.' : 'Use up to 20,000 characters for instructions.');
      return;
    }
    try {
      const cron = scheduleToCron(draft.schedule);
      if (cron.length > 120) throw new Error('Use up to 120 characters for the cron expression.');
      parseCron(cron);
    } catch (failure) {
      setTab('interval');
      setError(failure.message);
      return;
    }
    onApply({ ...draft, name, prompt });
  }

  return (
    <BotEditor id="bot-routine" title={routine.name ? 'Edit routine' : 'Add routine'} tabs={routineTabs}
      tab={tab} onTabChange={setTab} error={error} action="Apply" onApply={apply} onClose={onClose}>
      {tab === 'instructions' ? (
        <>
          <NameAndStatus label="Routine name" draft={draft} update={update} />
          <label className="settings-field" htmlFor="routine-instructions">
            <span>Instructions</span>
            <LongTextField id="routine-instructions" label="routine instructions" value={draft.prompt} onChange={(prompt) => update({ prompt })} />
          </label>
        </>
      ) : (
        <RoutineInterval schedule={draft.schedule} onChange={(changes) => update({ schedule: { ...draft.schedule, ...changes } })} />
      )}
    </BotEditor>
  );
}

function RoutineActions({ routine, onDelete }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const menu = useRef(null);

  useEffect(() => {
    if (!open) return;
    const element = menu.current;
    const button = trigger.current;
    const panel = button.closest('[role="tabpanel"]');
    if (element.getBoundingClientRect().bottom > panel.getBoundingClientRect().bottom) {
      element.classList.add('above');
    }
    element.querySelector('button').focus({ preventScroll: true });
    const dismiss = (event) => {
      if (!element.contains(event.target) && !button.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);

  return (
    <div className="bot-routine-actions" onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current.focus();
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setOpen(true);
      }
    }}>
      <button type="button" ref={trigger} className="icon-button" title="Routine actions" aria-label={`Actions for ${routine.name}`}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
      <Presence when={open}>{() => (
        <DropdownMenu ref={menu} role="menu" aria-label={routine.name}>
          <DropdownMenuItem role="menuitem" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => {
            setOpen(false);
            trigger.current.focus();
            if (window.confirm(`Delete routine “${routine.name}”?`)) onDelete();
          }}>Delete routine</DropdownMenuItem>
        </DropdownMenu>
      )}</Presence>
    </div>
  );
}

function Instructions({ instructions, onChange, routines, setRoutines, hasErrors }) {
  const [editing, setEditing] = useState(null);
  const conflicts = useMemo(() => findScheduleConflicts(routines), [routines]);
  const addButton = useRef(null);

  function applyRoutine(routine) {
    setRoutines((current) => current.includes(editing)
      ? current.map((item) => item === editing ? routine : item)
      : [...current, routine]);
    setEditing(null);
  }

  return (
    <>
      <label className="settings-field" htmlFor="bot-instructions">
        <span>Instructions</span>
        <LongTextField id="bot-instructions" label="instructions" language="markdown" value={instructions} onChange={onChange} />
      </label>
      <div className="bot-settings-row">
        <h3>Routines</h3>
        <button className="button small" ref={addButton} type="button" disabled={hasErrors} onClick={() => setEditing({
          key: crypto.randomUUID(),
          name: '',
          prompt: '',
          enabled: true,
          schedule: defaultSchedule,
        })}>
          <Plus size={14} aria-hidden="true" />Add routine
        </button>
      </div>
      {hasErrors && <span className="bot-settings-error" role="alert">Some routines could not load. Check the files in the bot directory before editing routines.</span>}
      {conflicts.keys.size > 0 && (
        <div className="bot-settings-row" role="status">
          <span>{conflicts.keys.size} routines overlap.</span>
          <button className="button small" type="button" disabled={hasErrors} onClick={() => setRoutines(spreadConflictingSchedules(routines))}>
            Spread schedules
          </button>
        </div>
      )}
      {routines.length > 0 ? (
        <ul className="bot-routines" aria-label="Routines">
          {routines.map((routine) => (
            <li key={routine.key} className="bot-settings-row">
              <span title={routine.name}>{routine.name}{!routine.enabled && <small> (disabled)</small>}</span>
              <button className="button small" type="button" aria-label={`Edit ${routine.name}`} disabled={hasErrors} onClick={() => setEditing(routine)}>Edit</button>
              {!hasErrors && <RoutineActions routine={routine} onDelete={() => {
                setRoutines(routines.filter((item) => item !== routine));
                addButton.current.focus();
              }} />}
            </li>
          ))}
        </ul>
      ) : !hasErrors && <small>No routines yet.</small>}
      <Presence when={editing}>{(routine) => (
        <RoutineDialog key={routine.key} routine={routine} onClose={() => setEditing(null)} onApply={applyRoutine} />
      )}</Presence>
    </>
  );
}

function BotServers({ bot }) {
  const [navigation, setNavigation] = useState(null);
  if (!bot.resolvedWorkingFolder) return <small>Save the bot before adding MCP servers.</small>;
  return (
    <>
      {navigation?.onBack && (
        <div className="bot-settings-row">
          <button className="button" type="button" onClick={navigation.onBack}>
            <ArrowLeft size={14} aria-hidden="true" />{navigation.backLabel}
          </button>
          <span>{navigation.title}</span>
        </div>
      )}
      {navigation?.onAction && (
        <button className="button" type="button" onClick={navigation.onAction}>
          <Plus size={14} aria-hidden="true" />{navigation.actionLabel}
        </button>
      )}
      <div className="bot-settings-mcp-scope">
        <McpSettings initialFolder={{ path: bot.resolvedWorkingFolder, name: 'Bot servers' }}
          botId={bot.id} lockFolder onNavigationChange={setNavigation} />
      </div>
    </>
  );
}

const PRIORITY_KIND_LABELS = {
  activation: 'Explicit activation',
  mention: 'Mention',
  subagent: 'Sub-agent report',
  thread: 'Thread prompt',
};

function PriorityQueue({ bot, onRemovePriorityItem, onReorderPriorityQueue }) {
  const [priorityDrag, setPriorityDrag] = useState(null);
  const [priorityError, setPriorityError] = useState('');
  const priorityQueue = bot.priorityQueue ?? [];
  const waitingPriorityIds = priorityQueue.filter((item) => !item.claimed).map((item) => item.id);

  async function changePriorityQueue(action) {
    setPriorityError('');
    try {
      await action();
    } catch (failure) {
      setPriorityError(failure.message);
    }
  }

  function movePriorityItem(fromIndex, toIndex) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || toIndex >= waitingPriorityIds.length) return;
    const itemIds = [...waitingPriorityIds];
    const [itemId] = itemIds.splice(fromIndex, 1);
    itemIds.splice(toIndex, 0, itemId);
    void changePriorityQueue(() => onReorderPriorityQueue(bot.id, itemIds));
  }

  return (
    <div className="bot-settings-field">
      <h3>Bot priority queue</h3>
      {priorityQueue.length > 0 && <small>Removing or reordering items takes effect immediately.</small>}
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
    </div>
  );
}

function Advanced({ bot, draft, update, onRemovePriorityItem, onReorderPriorityQueue, onOpenDirectory, onClearThread, onFullReset, runAction, onClose }) {
  function resetBot() {
    const fileScope = bot.workingFolder
      ? 'Project files outside the bot directory stay intact.'
      : 'This also deletes the dedicated working folder and all its files.';
    if (!window.confirm(`Reset “${bot.name}”? This permanently deletes conversations, work threads, tasks, goals, memory, Activity and bot files. ${fileScope} Saved bot and MCP settings stay intact. Unsaved changes will be lost.`)) return;
    void runAction(async () => {
      await onFullReset(bot.id);
      onClose();
    });
  }

  return (
    <>
      <label className="settings-field">
        <span>Context size</span>
        <input className="input" type="number" min={1000} step={1000} value={draft.contextSize} placeholder="Model default"
          onChange={(event) => update({ contextSize: event.target.value })} />
      </label>
      <PriorityQueue bot={bot} onRemovePriorityItem={onRemovePriorityItem} onReorderPriorityQueue={onReorderPriorityQueue} />
      <label className="settings-field">
        <span>Continue with priority items</span>
        <small>When off, queued items wait for the next activation.</small>
        <input type="checkbox" className="toggle" checked={draft.priorityAutoContinue}
          onChange={(event) => update({ priorityAutoContinue: event.target.checked })} />
      </label>
      <div className="bot-settings-actions">
        <button className="button" type="button" disabled={!bot.resolvedDataFolder} onClick={() => runAction(() => onOpenDirectory(bot.resolvedDataFolder))}>
          <FolderOpen size={14} aria-hidden="true" />Open bot directory
        </button>
        <button className="button danger" type="button" onClick={() => {
          if (window.confirm('Permanently clear this conversation? Memory and Activity stay intact.')) {
            void runAction(() => onClearThread(bot.id), 'Conversation cleared.');
          }
        }}>
          <Trash2 size={14} aria-hidden="true" />Clear conversation
        </button>
        <button className="button danger" type="button" onClick={resetBot}>
          <RotateCcw size={14} aria-hidden="true" />Reset bot
        </button>
      </div>
    </>
  );
}

export function BotSettingsDialog({
  bot,
  models,
  pluginPersonalities = [],
  onClose,
  onSave,
  onSaveInstructions,
  onSaveRoutines,
  ...advancedActions
}) {
  const [tab, setTab] = useState('profile');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [originalInstructions, setOriginalInstructions] = useState(() => bot?.instructions ?? '');
  const [instructions, setInstructions] = useState(originalInstructions);
  const [originalRoutines] = useState(() => bot?.routines ?? []);
  const [originalDrafts] = useState(() => originalRoutines.map((routine) => ({
    key: routine.id,
    name: routine.name,
    schedule: cronToSchedule(routine.cron),
    prompt: routine.prompt,
    enabled: routine.enabled !== false,
  })));
  const [routines, setRoutines] = useState(originalDrafts);
  const [draft, setDraft] = useState(() => ({
    name: bot?.name ?? '',
    description: bot?.description ?? '',
    avatarShape: bot?.avatarShape ?? null,
    avatarColor: bot?.avatarColor ?? null,
    personality: bot?.personality ?? '',
    model: bot?.model ?? models.find((model) => model.routerMode !== 'fusion')?.id ?? '',
    reasoningEffort: bot?.reasoningEffort ?? '',
    contextSize: bot?.contextSize > 0 ? String(bot.contextSize) : '',
    executionMode: bot?.executionMode ?? '',
    permissionMode: ['read_only', 'full_access'].includes(bot?.permissionMode) ? bot.permissionMode : 'approve_for_me',
    enabled: bot?.enabled !== false,
    windowEnabled: Boolean(bot?.activationWindow?.days?.length
      || Number.isInteger(bot?.activationWindow?.startMinute)
      || Number.isInteger(bot?.activationWindow?.endMinute)),
    windowDays: bot?.activationWindow?.days ?? [],
    windowStart: minuteToTimeString(bot?.activationWindow?.startMinute),
    windowEnd: minuteToTimeString(bot?.activationWindow?.endMinute),
    priorityAutoContinue: bot?.priorityAutoContinue !== false,
  }));
  if (!bot) return null;
  const hasErrors = Boolean(bot.routinesErrors?.length);

  function update(changes) {
    setError('');
    setDraft((current) => ({ ...current, ...changes }));
  }

  async function runAction(action, success) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      if (success) setNotice(success);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft.model) {
      setTab('model');
      setError('Choose a model.');
      return;
    }
    if (routines !== originalDrafts && hasErrors) {
      setTab('instructions');
      setError('Fix unreadable routines before saving.');
      return;
    }
    await onSave({
      name: draft.name.trim() || 'New bot',
      description: draft.description.trim(),
      avatarShape: draft.avatarShape,
      avatarColor: draft.avatarColor,
      personality: draft.personality || null,
      model: draft.model,
      reasoningEffort: draft.reasoningEffort || null,
      contextSize: draft.contextSize.trim() ? Number(draft.contextSize) : null,
      executionMode: draft.executionMode || null,
      permissionMode: draft.permissionMode,
      enabled: draft.enabled,
      activationWindow: draft.windowEnabled ? {
        days: draft.windowDays,
        startMinute: timeStringToMinute(draft.windowStart),
        endMinute: timeStringToMinute(draft.windowEnd),
      } : { days: [], startMinute: null, endMinute: null },
      priorityAutoContinue: draft.priorityAutoContinue,
    });
    if (instructions !== originalInstructions) {
      await onSaveInstructions(bot.id, instructions, originalInstructions);
      setOriginalInstructions(instructions);
    }
    if (routines !== originalDrafts) {
      const entries = routines.map(({ key, name, schedule, prompt, enabled }) => ({
        id: key,
        name,
        cron: scheduleToCron(schedule),
        prompt,
        enabled,
      }));
      await onSaveRoutines(bot.id, entries, originalRoutines);
    }
    onClose();
  }

  return (
    <BotEditor id="bot-settings" title="Edit bot" tabs={botTabs} tab={tab} onTabChange={setTab}
      busy={busy} error={error} notice={notice} action={busy ? 'Working…' : 'Save bot'} onApply={() => runAction(save)} onClose={onClose}>
      {tab === 'profile' && <Profile bot={bot} draft={draft} update={update} />}
      {tab === 'model' && <ModelSettings models={models} pluginPersonalities={pluginPersonalities} draft={draft} update={update} />}
      {tab === 'schedule' && <ScheduleWindow draft={draft} update={update} />}
      {tab === 'instructions' && (
        <Instructions instructions={instructions} onChange={setInstructions} routines={routines} setRoutines={setRoutines} hasErrors={hasErrors} />
      )}
      {tab === 'mcp' && <BotServers bot={bot} />}
      {tab === 'advanced' && <Advanced bot={bot} draft={draft} update={update} runAction={runAction} onClose={onClose} {...advancedActions} />}
    </BotEditor>
  );
}
