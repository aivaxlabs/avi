import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const BOT_ACTIVITY_CATEGORIES = new Set(['progress', 'discovery', 'decision', 'completed', 'failure']);
export const BOT_WORK_STATE_FILES = Object.freeze({
  activity: 'diary.json',
});

const locks = new Map();
// Cached values are shared by every cached reader, so they must never be mutated.
const parsedFiles = new Map();

export function mutateBotWorkState(lockKey, operation) {
  const previous = locks.get(lockKey) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  locks.set(lockKey, current);
  return current.finally(() => {
    if (locks.get(lockKey) === current) locks.delete(lockKey);
  });
}

async function atomicWrite(filePath, contents) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = join(dirname(filePath), `.tmp-${randomUUID()}`);
  await writeFile(tmpPath, contents, 'utf8');
  await rename(tmpPath, filePath);
}

function requireString(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid ${name}: expected non-empty string`);
  }
}

function validateActivityEntry(entry) {
  if (typeof entry !== 'object' || entry === null) throw new Error('Invalid activity entry: expected object');
  requireString(entry.id, 'activity.id');
  requireString(entry.title, 'activity.title');
  if (typeof entry.description !== 'string') throw new Error('Invalid activity.description: expected string');
  if (!BOT_ACTIVITY_CATEGORIES.has(entry.category)) throw new Error(`Invalid activity category: ${entry.category}`);
  requireString(entry.createdAt, 'activity.createdAt');
}

function validateActivityPayload(entries) {
  if (!Array.isArray(entries)) throw new Error('Invalid diary.json: expected array');
  const ids = new Set();
  for (const entry of entries) {
    validateActivityEntry(entry);
    if (ids.has(entry.id)) throw new Error(`Duplicate activity id: ${entry.id}`);
    ids.add(entry.id);
  }
  return entries;
}

async function readJsonFile(filePath, validator, fallback, { cached = false } = {}) {
  try {
    const stats = cached ? await stat(filePath) : null;
    const entry = parsedFiles.get(filePath);
    if (
      stats
      && entry?.mtimeMs === stats.mtimeMs
      && entry.size === stats.size
      && entry.ino === stats.ino
    ) return entry.value;
    const raw = await readFile(filePath, 'utf8');
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error(`Invalid JSON in ${filePath}`); }
    const value = validator(parsed);
    if (stats) parsedFiles.set(filePath, { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino, value });
    return value;
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback();
    throw error;
  }
}

export async function readActivityFile(dataFolder, options) {
  return readJsonFile(join(dataFolder, BOT_WORK_STATE_FILES.activity), validateActivityPayload, () => [], options);
}

async function writeActivityFile(dataFolder, entries) {
  validateActivityPayload(entries);
  await atomicWrite(join(dataFolder, BOT_WORK_STATE_FILES.activity), `${JSON.stringify(entries, null, 2)}\n`);
}

export async function ensureBotWorkStateFiles(dataFolder) {
  await mkdir(dataFolder, { recursive: true });
  try {
    await writeFile(join(dataFolder, BOT_WORK_STATE_FILES.activity), '[]\n', { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
}

export async function readBotWorkState(dataFolder) {
  return { activity: await readActivityFile(dataFolder) };
}

export async function appendBotActivity(dataFolder, input, now) {
  const { title, description, category } = input;
  requireString(title, 'title');
  requireString(description, 'description');
  if (!BOT_ACTIVITY_CATEGORIES.has(category)) throw new Error(`Invalid activity category: ${category}`);

  const ts = now ?? new Date().toISOString();
  const entry = { id: randomUUID(), title, description, category, createdAt: ts };

  return mutateBotWorkState(dataFolder, async () => {
    const activity = await readActivityFile(dataFolder);
    activity.push(entry);
    await writeActivityFile(dataFolder, activity);
    return entry;
  });
}
