import { nextCronOccurrence, parseCron } from '../../shared/cron.js';

export const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const minuteIntervals = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30];
export const scheduleModes = [
  ['minutes', 'Every N minutes'],
  ['hourly', 'Hourly'],
  ['daily', 'Daily'],
  ['weekly', 'Weekly'],
  ['monthly', 'Monthly'],
  ['advanced', 'Advanced (cron)'],
];

export const defaultSchedule = Object.freeze({
  mode: 'daily',
  interval: 15,
  minute: 0,
  time: '09:00',
  weekdays: [1],
  day: 1,
  cron: '0 9 * * *',
});

const pad = (value) => String(value).padStart(2, '0');
const isNumber = (value, min, max) => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max;

function readTime(time) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(time ?? ''));
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error('Choose a valid time.');
  return [Number(match[1]), Number(match[2])];
}

export function scheduleToCron(schedule) {
  if (schedule.mode === 'advanced') return String(schedule.cron ?? '').trim().replace(/\s+/g, ' ');
  if (schedule.mode === 'minutes') {
    if (!minuteIntervals.includes(Number(schedule.interval))) throw new Error('Choose a supported minute interval.');
    return Number(schedule.interval) === 1 ? '* * * * *' : `*/${Number(schedule.interval)} * * * *`;
  }
  if (schedule.mode === 'hourly') {
    if (!isNumber(String(schedule.minute), 0, 59)) throw new Error('Choose a minute between 0 and 59.');
    return `${Number(schedule.minute)} * * * *`;
  }
  const [hour, minute] = readTime(schedule.time);
  if (schedule.mode === 'daily') return `${minute} ${hour} * * *`;
  if (schedule.mode === 'weekly') {
    if (!schedule.weekdays?.length) throw new Error('Select at least one weekday.');
    return `${minute} ${hour} * * ${[...new Set(schedule.weekdays)].sort((a, b) => a - b).join(',')}`;
  }
  if (schedule.mode === 'monthly') {
    if (!isNumber(String(schedule.day), 1, 31)) throw new Error('Choose a day between 1 and 31.');
    return `${minute} ${hour} ${Number(schedule.day)} * *`;
  }
  throw new Error(`Unknown schedule type "${schedule.mode}".`);
}

// Maps a cron expression back to the friendly preset that generates it; anything else opens in advanced mode.
export function cronToSchedule(expression) {
  const cron = String(expression ?? '').trim().replace(/\s+/g, ' ');
  const base = { ...defaultSchedule, weekdays: [...defaultSchedule.weekdays], mode: 'advanced', cron };
  const fields = cron.split(' ');
  if (fields.length !== 5) return base;
  const [minute, hour, day, month, weekday] = fields;
  if (month !== '*') return base;

  if (hour === '*' && day === '*' && weekday === '*') {
    const step = /^\*\/(\d+)$/.exec(minute);
    if (minute === '*') return { ...base, mode: 'minutes', interval: 1 };
    if (step && minuteIntervals.includes(Number(step[1]))) return { ...base, mode: 'minutes', interval: Number(step[1]) };
    if (isNumber(minute, 0, 59)) return { ...base, mode: 'hourly', minute: Number(minute) };
    return base;
  }

  if (!isNumber(minute, 0, 59) || !isNumber(hour, 0, 23)) return base;
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
  if (day === '*' && weekday === '*') return { ...base, mode: 'daily', time };
  if (day === '*' && /^[0-7](,[0-7])*$/.test(weekday)) {
    const weekdays = [...new Set(weekday.split(',').map((value) => Number(value) % 7))].sort((a, b) => a - b);
    return { ...base, mode: 'weekly', time, weekdays };
  }
  if (isNumber(day, 1, 31) && weekday === '*') return { ...base, mode: 'monthly', time, day: Number(day) };
  return base;
}

export function describeCron(expression) {
  const schedule = cronToSchedule(expression);
  if (schedule.mode === 'minutes') return schedule.interval === 1 ? 'Every minute' : `Every ${schedule.interval} minutes`;
  if (schedule.mode === 'hourly') return `Hourly at :${pad(schedule.minute)}`;
  if (schedule.mode === 'daily') return `Daily at ${schedule.time}`;
  if (schedule.mode === 'weekly') {
    return `Weekly on ${schedule.weekdays.map((day) => weekdayLabels[day]).join(', ')} at ${schedule.time}`;
  }
  if (schedule.mode === 'monthly') return `Monthly on day ${schedule.day} at ${schedule.time}`;
  return `Custom (${schedule.cron})`;
}

function summarizeCronForPreview(expression) {
  const schedule = cronToSchedule(expression);
  if (schedule.mode !== 'advanced') return describeCron(expression);

  const fields = schedule.cron.split(' ');
  if (fields.length !== 5) return '';
  const [minute, hour, day, month, weekday] = fields;
  if (month !== '*') return '';

  if (hour === '*' && day === '*' && weekday === '*') {
    const minuteStep = /^(?:\*|(\d+)-59)\/(\d+)$/.exec(minute);
    if (minuteStep) {
      const interval = Number(minuteStep[2]);
      return interval === 1 ? 'Every minute' : `Every ${interval} minutes`;
    }
  }

  if (day === '*' && weekday === '*') {
    const hourStep = /^(?:\*|(\d+)-23)\/(\d+)$/.exec(hour);
    if (hourStep && isNumber(minute, 0, 59)) {
      const interval = Number(hourStep[2]);
      const minuteValue = Number(minute);
      const unit = interval === 1 ? 'Every hour' : `Every ${interval} hours`;
      return minuteValue === 0 ? unit : `${unit} at :${pad(minuteValue)}`;
    }
  }

  if (day === '*' && isNumber(minute, 0, 59) && isNumber(hour, 0, 23)) {
    const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
    if (weekday === '1-5') return `Weekdays at ${time}`;
    const weekdayRange = /^([0-7])-([0-7])$/.exec(weekday);
    if (weekdayRange) {
      const start = Number(weekdayRange[1]) % 7;
      const end = Number(weekdayRange[2]) % 7;
      return `${weekdayLabels[start]}–${weekdayLabels[end]} at ${time}`;
    }
  }

  return '';
}

function formatActivationTime(date) {
  const datePart = date.toLocaleDateString(undefined, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timePart = date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart} ${timePart}`;
}

export function formatCronPreview(expression, now = new Date()) {
  const trimmed = String(expression ?? '').trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = parseCron(trimmed);
  } catch (error) {
    return { valid: false, text: error instanceof Error ? error.message : String(error) };
  }

  const next = nextCronOccurrence(parsed, now);
  const nextText = next ? `Next activation ${formatActivationTime(next)}` : 'No upcoming activation';
  const summary = summarizeCronForPreview(trimmed);
  return {
    valid: true,
    text: summary ? `${summary} - ${nextText}` : nextText,
  };
}

export function findScheduleConflicts(items, now = new Date()) {
  const byTime = new Map();
  for (const item of items) {
    if (item.enabled === false) continue;
    let cron;
    try {
      cron = item.cron ?? scheduleToCron(item.schedule);
      const next = nextCronOccurrence(cron, now);
      if (!next) continue;
      const bucket = byTime.get(next.getTime()) ?? [];
      bucket.push(item.key);
      byTime.set(next.getTime(), bucket);
    } catch {
      continue;
    }
  }
  const groups = [...byTime.values()].filter((group) => group.length > 1);
  return {
    keys: new Set(groups.flat()),
    groups,
  };
}

function buildSpreadCrons(crons) {
  const count = crons.length;
  if (count < 2) return crons;
  const firstFields = crons[0].trim().split(/\s+/);
  if (firstFields.length !== 5) return crons;
  const [minuteField, hourField, dayField, monthField, weekdayField] = firstFields;

  // Hourly step (e.g. "30 */4 * * *" or "30 1-23/4 * * *")
  const hourStepMatch = /^(?:\*|(\d+)-23)\/(\d+)$/.exec(hourField);
  if (
    dayField === '*'
    && monthField === '*'
    && weekdayField === '*'
    && isNumber(minuteField, 0, 59)
    && hourStepMatch
  ) {
    const baseHour = hourStepMatch[1] ? Number(hourStepMatch[1]) : 0;
    const intervalHours = Number(hourStepMatch[2]);
    const baseMinute = Number(minuteField);
    const periodMinutes = intervalHours * 60;
    const stagger = Math.max(1, Math.floor(periodMinutes / count));
    return crons.map((_, index) => {
      const total = (baseHour * 60 + baseMinute + index * stagger) % periodMinutes;
      const hourOffset = Math.floor(total / 60) % intervalHours;
      const minute = total % 60;
      return hourOffset === 0
        ? `${minute} */${intervalHours} * * *`
        : `${minute} ${hourOffset}-23/${intervalHours} * * *`;
    });
  }

  // Minute step (e.g. "*/12 * * * *" or "2-59/12 * * * *")
  const minuteStepMatch = /^(?:\*|(\d+)-59)\/(\d+)$/.exec(minuteField);
  if (
    hourField === '*'
    && dayField === '*'
    && monthField === '*'
    && weekdayField === '*'
    && minuteStepMatch
  ) {
    const baseMinute = minuteStepMatch[1] ? Number(minuteStepMatch[1]) : 0;
    const intervalMinutes = Number(minuteStepMatch[2]);
    const stagger = Math.max(1, Math.floor(intervalMinutes / count));
    return crons.map((_, index) => {
      const minuteOffset = (baseMinute + index * stagger) % intervalMinutes;
      return minuteOffset === 0
        ? `*/${intervalMinutes} * * * *`
        : `${minuteOffset}-59/${intervalMinutes} * * * *`;
    });
  }

  // Hourly (e.g. "15 * * * *")
  if (
    hourField === '*'
    && dayField === '*'
    && monthField === '*'
    && weekdayField === '*'
    && isNumber(minuteField, 0, 59)
  ) {
    const baseMinute = Number(minuteField);
    const stagger = Math.max(1, Math.floor(60 / count));
    return crons.map((_, index) => `${(baseMinute + index * stagger) % 60} * * * *`);
  }

  // Fixed hour & minute (daily, weekly, monthly, weekdays): offset each subsequent routine by 15 minutes.
  if (isNumber(minuteField, 0, 59) && isNumber(hourField, 0, 23)) {
    const baseTotal = Number(hourField) * 60 + Number(minuteField);
    return crons.map((expression, index) => {
      if (index === 0) return expression;
      const fields = expression.trim().split(/\s+/);
      if (fields.length !== 5 || !isNumber(fields[0], 0, 59) || !isNumber(fields[1], 0, 23)) {
        return expression;
      }
      const total = (baseTotal + index * 15) % 1_440;
      return `${total % 60} ${Math.floor(total / 60)} ${fields[2]} ${fields[3]} ${fields[4]}`;
    });
  }

  return crons;
}

export function spreadConflictingSchedules(items, now = new Date()) {
  const { groups } = findScheduleConflicts(items, now);
  if (groups.length === 0) return items;

  const updates = new Map();
  const byKey = new Map(items.map((item) => [item.key, item]));
  for (const groupKeys of groups) {
    const groupCrons = groupKeys.map((key) => scheduleToCron(byKey.get(key).schedule));
    const spread = buildSpreadCrons(groupCrons);
    groupKeys.forEach((key, index) => {
      if (spread[index] && spread[index] !== groupCrons[index]) {
        updates.set(key, cronToSchedule(spread[index]));
      }
    });
  }

  if (updates.size === 0) return items;
  return items.map((item) => (
    updates.has(item.key) ? { ...item, schedule: updates.get(item.key) } : item
  ));
}
