export const tokenUnits = { Tokens: 1, Thousands: 1000, Millions: 1_000_000 };
export const timeUnits = { Seconds: 1000, Minutes: 60_000, Hours: 3_600_000 };

export function goalLimitDraft(limit, units, defaultUnit) {
  if (limit == null) return { amount: '', unit: defaultUnit };
  const unit = Object.keys(units).findLast((name) => limit % units[name] === 0);
  if (unit) return { amount: String(limit / units[unit]), unit };

  const fraction = String(limit % 1000).padStart(3, '0').replace(/0+$/, '');
  return { amount: `${Math.floor(limit / 1000)}.${fraction}`, unit: 'Seconds' };
}

export function parseGoalLimit({ amount, unit }, units) {
  const text = amount.trim();
  if (!text) return null;
  const match = /^(\d{1,16})(?:[.,](\d{1,6}))?$/.exec(text);
  if (!match || !Object.hasOwn(units, unit)) return NaN;

  const [, whole, fraction = ''] = match;
  const scaled = BigInt(whole + fraction) * BigInt(units[unit]);
  const divisor = 10n ** BigInt(fraction.length);
  if (scaled % divisor !== 0n) return NaN;
  const value = Number(scaled / divisor);
  return Number.isSafeInteger(value) && value > 0 ? value : NaN;
}

export function formatGoalDuration(milliseconds) {
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor(milliseconds % 3_600_000 / 60_000);
  const seconds = milliseconds % 60_000 / 1000;
  return [hours && `${hours}h`, minutes && `${minutes}m`, seconds && `${seconds}s`].filter(Boolean).join(' ');
}
