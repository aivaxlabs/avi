import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const snapshotRoot = join(tmpdir(), '.avi', 'chat-compaction');
const retentionDays = 7;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const filePattern = /^[a-f0-9-]{36}\.json$/;
let lastCleanupDate;

function oldestDate() {
  return new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
}

async function removeExpiredSnapshots() {
  const cutoff = oldestDate();
  const directories = await readdir(snapshotRoot, { withFileTypes: true });
  for (const directory of directories) {
    if (!directory.isDirectory() || !datePattern.test(directory.name) || directory.name >= cutoff) continue;
    const path = join(snapshotRoot, directory.name);
    for (const file of await readdir(path, { withFileTypes: true })) {
      if (file.isFile() && filePattern.test(file.name)) await unlink(join(path, file.name));
    }
  }
}

export function availableSnapshots(snapshots) {
  if (!Array.isArray(snapshots)) return [];
  const cutoff = oldestDate();
  return snapshots.filter((snapshot) => (
    datePattern.test(snapshot?.date) && snapshot.date >= cutoff
    && filePattern.test(snapshot.file)
    && existsSync(join(snapshotRoot, snapshot.date, snapshot.file))
  ));
}

function snapshotMessage(message) {
  const result = { ...message };
  if (message.tool_calls) {
    result.tool_calls = message.tool_calls.map((call) => {
      if (call.function.name !== 'secret_vault_put') return call;
      return {
        ...call,
        function: { name: call.function.name, arguments: '[redacted]' },
      };
    });
  }
  if (!Array.isArray(message.content)) return result;
  result.content = message.content.map((part) => {
    if (part.type === 'text') return part;
    const media = part[part.type];
    return {
      type: part.type,
      path: media?.path,
      filename: media?.filename,
      mime: media?.mime,
    };
  });
  return result;
}

export async function saveCompactionSnapshot(messages, inputTokens, outputTokens) {
  const createdAt = new Date().toISOString();
  const date = createdAt.slice(0, 10);
  const file = `${randomUUID()}.json`;
  const directory = join(snapshotRoot, date);
  const snapshot = { createdAt, inputTokens, outputTokens, messages: messages.map(snapshotMessage) };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const json = JSON.stringify(snapshot, null, 2).replace(/\{\{(?:[A-Za-z0-9_.@-]{1,128}:[A-Z0-9]{10}|secret:[a-f0-9]{16})\}\}/g, '[redacted]');
  await writeFile(join(directory, file), json, { flag: 'wx', mode: 0o600 });
  if (lastCleanupDate !== date) {
    lastCleanupDate = date;
    void removeExpiredSnapshots().catch(() => {});
  }
  return { date, file, inputTokens, outputTokens };
}

function tokenCount(tokens) {
  return tokens < 1000 ? String(tokens) : `${Math.round(tokens / 100) / 10}K`;
}

export function formatCheckpoint(summary, snapshots) {
  const lines = [
    '<conversation_checkpoint>',
    'Context compacted. Resume unfinished work from the summary below.',
  ];
  if (snapshots.length) {
    lines.push('Search previous snapshots for missing details if needed.', '', 'Snapshots:');
    for (const { date, file, inputTokens, outputTokens } of snapshots) {
      const path = join(snapshotRoot, date, file).replaceAll('\\', '/');
      lines.push(`- ${path} [${tokenCount(inputTokens)} → ${tokenCount(outputTokens)}]`);
    }
  }
  return [...lines, '', summary, '</conversation_checkpoint>'].join('\n');
}
