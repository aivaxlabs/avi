import { nextCronOccurrence, parseCron } from '../shared/cron.js';
import { isWithinActivationWindow } from './bot-scheduling.js';

export const ROUTINES_FILE = 'routines.json';
export const MAX_ROUTINE_NAME_LENGTH = 80;
export const MAX_ROUTINE_PROMPT_LENGTH = 20_000;

function fail(field, message) {
  throw new Error(`routines.json: ${field}: ${message}`);
}

function readString(value, field, { maxLength }) {
  if (typeof value !== 'string') fail(field, 'expected a string.');
  const trimmed = value.trim();
  if (!trimmed) fail(field, 'expected a non-empty string.');
  if (trimmed.length > maxLength) fail(field, `must be at most ${maxLength} characters.`);
  return trimmed;
}

function validateRoutine(input, index, ids) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    fail(`routines[${index}]`, 'expected an object.');
  }
  const id = readString(input.id, `routines[${index}].id`, { maxLength: 80 });
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(id)) {
    fail(`routines[${index}].id`, 'must use only letters, digits, hyphens, and underscores.');
  }
  if (ids.has(id)) fail(`routines[${index}].id`, `duplicate id "${id}".`);
  ids.add(id);
  const name = readString(input.name, `routines[${index}].name`, { maxLength: MAX_ROUTINE_NAME_LENGTH });
  const cron = readString(input.cron, `routines[${index}].cron`, { maxLength: 120 });
  try {
    parseCron(cron);
  } catch (error) {
    fail(`routines[${index}].cron`, String(error?.message ?? error));
  }
  const prompt = readString(input.prompt, `routines[${index}].prompt`, { maxLength: MAX_ROUTINE_PROMPT_LENGTH });
  const enabled = input.enabled === undefined ? true : input.enabled;
  if (typeof enabled !== 'boolean') fail(`routines[${index}].enabled`, 'expected true or false.');
  return { id, name, cron, prompt, enabled };
}

// Returns { routines, errors }. Entries that fail validation are reported individually and skipped,
// so one bad routine never disables the others; a broken document yields no routines at all.
export function parseRoutines(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !Array.isArray(raw.routines)) {
    return { routines: [], errors: ['routines.json: expected an object with a "routines" array.'] };
  }
  if (raw.version !== undefined && raw.version !== 1) {
    return { routines: [], errors: ['routines.json: unsupported version. Expected 1.'] };
  }
  const ids = new Set();
  const errors = [];
  const routines = raw.routines.flatMap((input, index) => {
    try {
      return [validateRoutine(input, index, ids)]
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      return [];
    }
  });
  return { routines, errors };
}

export function parseRoutinesFile(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { routines: [], errors: ['routines.json: invalid JSON.'] };
  }
  return parseRoutines(parsed);
}

// The document keeps room for future top-level fields beside the routine list.
export function emptyRoutinesDocument() {
  return { version: 1, routines: [] };
}

export function serializeRoutines(document) {
  return `${JSON.stringify(document, null, 2)}\n`;
}

// The first occurrence strictly after `from`, or null when the cron has no further occurrence.
export function routineNextRunAt(routine, from = new Date()) {
  if (!routine.enabled) return null;
  return nextCronOccurrence(routine.cron, from);
}

// 2026-12-11: Keep observation separate from delivery so admitted work can survive a restart
// without treating occurrences outside the activation windows as pending work.
export function observeRoutineSchedule(routines, {
  state = {}, routineRuns = {}, windows = [], now, catchUp, maxTickGapMs, eligible,
}) {
  const nowTime = now.getTime();
  const windowKey = JSON.stringify(windows);
  const validObservation = Number.isFinite(state.observedAt) && state.observedAt <= nowTime;
  const previous = validObservation ? state.routines ?? {} : {};
  const sameWindows = state.windowKey === windowKey;
  const observedAt = validObservation && sameWindows ? state.observedAt : nowTime;
  const recovering = nowTime - observedAt > maxTickGapMs;
  const currentMinute = Math.floor(nowTime / 60_000) * 60_000;
  const from = (!catchUp && recovering) || state.eligible === false
    ? Math.max(observedAt, currentMinute - 1)
    : observedAt;
  const due = [];
  const entries = [];
  let windowConstraints;

  for (const routine of routines) {
    if (!routine.enabled) continue;
    const entry = Object.hasOwn(previous, routine.id) ? previous[routine.id] : null;
    const covered = Date.parse(Object.hasOwn(routineRuns, routine.id) ? routineRuns[routine.id] : '') || 0;
    const sameSchedule = entry?.cron === routine.cron;
    let pending = sameSchedule && entry.pending > covered && (!entry.recovered || catchUp)
      ? entry.pending
      : null;
    if (pending !== null && !sameWindows && !windows.every((window) => isWithinActivationWindow(window, new Date(pending)))) {
      pending = null;
    }
    let recovered = pending !== null && entry.recovered === true;
    if (eligible && pending === null && sameSchedule && from < nowTime) {
      const boundary = new Date(Math.max(from, covered));
      let occurrence = nextCronOccurrence(routine.cron, boundary, { through: now });
      if (occurrence && !windows.every((window) => isWithinActivationWindow(window, occurrence))) {
        windowConstraints ??= getRoutineWindowConstraints(windows);
        if (windowConstraints.weekdays.size > 0 && windowConstraints.minutesByHour.size > 0) {
          occurrence = nextCronOccurrence(routine.cron, boundary, { ...windowConstraints, through: now });
        } else {
          occurrence = null;
        }
      }
      pending = occurrence?.getTime() ?? null;
      recovered = recovering && pending !== null && pending < currentMinute;
    }
    entries.push([routine.id, { cron: routine.cron, pending, recovered }]);
    if (eligible && pending !== null) due.push({ routine, scheduledFor: new Date(pending).toISOString(), recovered });
  }

  return {
    state: { observedAt: nowTime, windowKey, eligible, routines: Object.fromEntries(entries) },
    due: due.sort((left, right) => left.scheduledFor.localeCompare(right.scheduledFor)),
  };
}

function getRoutineWindowConstraints(windows) {
  const weekdays = new Set();
  const minutesByHour = new Map();
  for (let day = 0; day < 7; day += 1) {
    if (windows.every((window) => !window?.days?.length || window.days.includes(day))) weekdays.add(day);
  }
  const daylessWindows = windows.map((window) => ({ ...window, days: [] }));
  for (let hour = 0; hour < 24; hour += 1) {
    const minutes = new Set();
    for (let minute = 0; minute < 60; minute += 1) {
      const date = new Date(2026, 0, 1, hour, minute);
      if (daylessWindows.every((window) => isWithinActivationWindow(window, date))) minutes.add(minute);
    }
    if (minutes.size > 0) minutesByHour.set(hour, minutes);
  }
  return { weekdays, minutesByHour };
}
