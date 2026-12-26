import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { buildOrchestrationOverview, resolveOverviewRange } from '../src/main/overview-core.js';

const timestamp = (() => {
  const iso = new Date().toISOString();
  return `${iso.slice(0, 10)}-${iso.slice(11, 13)}-${iso.slice(14, 16)}-UTC`;
})();
const runParent = join(tmpdir(), '.avi', 'visualizations', timestamp, 'overview-worker');
mkdirSync(runParent, { recursive: true });
const tempDirectory = mkdtempSync(join(runParent, 'run-'));
const databasePath = join(tempDirectory, 'overview.sqlite');
const db = new DatabaseSync(databasePath);
const CONVERSATIONS = 60;
const MESSAGES_PER_CONVERSATION = 40;

function usage(index) {
  return JSON.stringify({
    inputTokens: 100 + index,
    cachedInputTokens: 10,
    outputTokens: 50 + index,
    totalTokens: 150 + index * 2,
    durationMs: 12,
  });
}

try {
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      model TEXT NOT NULL,
      title_status TEXT NOT NULL DEFAULT 'pending',
      project_path TEXT,
      git_branch TEXT,
      conversation_type TEXT NOT NULL DEFAULT 'thread',
      created_by TEXT NOT NULL DEFAULT 'user',
      parent_conversation_id TEXT,
      initial_prompt TEXT,
      orchestration_mode TEXT,
      auto_forward_to_parent INTEGER NOT NULL DEFAULT 0,
      next_subagent_name_index INTEGER NOT NULL DEFAULT 0,
      context_checkpoint TEXT NOT NULL DEFAULT '',
      checkpoint_message_id TEXT,
      context_tokens INTEGER NOT NULL DEFAULT 0,
      tasks TEXT NOT NULL DEFAULT '[]',
      tags TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      attention_seen_at TEXT,
      archived_at TEXT,
      deleted_at TEXT
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      model TEXT,
      reasoning_effort TEXT,
      permission_mode TEXT,
      work_mode TEXT,
      ultra_mode INTEGER NOT NULL DEFAULT 0,
      goal_id TEXT,
      hidden INTEGER NOT NULL DEFAULT 0,
      from_agent INTEGER NOT NULL DEFAULT 0,
      queue_priority INTEGER NOT NULL DEFAULT 0,
      queue_position INTEGER,
      stopped_by_user INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      segments TEXT NOT NULL DEFAULT '[]',
      edits TEXT NOT NULL DEFAULT '[]',
      attachments TEXT NOT NULL DEFAULT '[]',
      continuations TEXT NOT NULL DEFAULT '[]',
      usage TEXT NOT NULL DEFAULT '{}',
      created_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE inference_usage (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      type TEXT NOT NULL,
      model TEXT NOT NULL,
      project_path TEXT,
      usage TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE goals (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      specification TEXT NOT NULL,
      status TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      model TEXT NOT NULL,
      reasoning_effort TEXT,
      permission_mode TEXT NOT NULL,
      active_elapsed_ms INTEGER NOT NULL DEFAULT 0,
      resumed_at TEXT,
      result_summary TEXT,
      tokens_transacted INTEGER,
      token_limit INTEGER,
      time_limit_ms INTEGER,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT
    );
  `);
  const insertConversation = db.prepare(`
    INSERT INTO conversations (id, title, model, project_path, conversation_type, created_by, created_at, updated_at)
    VALUES (?, ?, 'providerA:model-x', ?, 'thread', 'user', ?, ?)
  `);
  const insertMessage = db.prepare(`
    INSERT INTO messages (id, conversation_id, role, model, status, content, usage, created_at, updated_at, hidden)
    VALUES (?, ?, ?, 'providerA:model-x', ?, ?, ?, ?, ?, ?)
  `);
  const now = Date.now();
  const createdAt = new Date(now - 3_600_000).toISOString();
  let messageIndex = 0;
  for (let conversation = 0; conversation < CONVERSATIONS; conversation += 1) {
    const id = `conversation-${conversation}`;
    const title = `Conversation ${conversation}`;
    const projectPath = `/tmp/project-${conversation % 5}`;
    insertConversation.run(id, title, projectPath, createdAt, new Date(now - conversation * 60_000).toISOString());
    for (let message = 0; message < MESSAGES_PER_CONVERSATION; message += 1) {
      const role = message % 2 === 0 ? 'user' : 'assistant';
      const status = role === 'user' ? 'sent' : 'completed';
      insertMessage.run(
        `message-${messageIndex}`,
        id,
        role,
        status,
        `content ${messageIndex}`,
        role === 'assistant' ? usage(messageIndex) : '{}',
        createdAt,
        createdAt,
        messageIndex % 37 === 0 ? 1 : 0,
      );
      messageIndex += 1;
    }
  }
  db.prepare(`
    INSERT INTO conversations (id, title, model, project_path, conversation_type, created_by, created_at, updated_at, archived_at)
    VALUES ('archived-1', 'Archived', 'providerA:model-x', '/tmp/project-archived', 'thread', 'user', ?, ?, ?)
  `).run(createdAt, createdAt, createdAt);
  db.prepare(`
    INSERT INTO messages (id, conversation_id, role, status, content, usage, created_at, updated_at)
    VALUES ('archived-message-1', 'archived-1', 'assistant', 'completed', 'archived content', ?, ?, ?)
  `).run(usage(9999), createdAt, createdAt);
  db.prepare(`
    INSERT INTO goals (id, conversation_id, specification, status, model, permission_mode, started_at, updated_at)
    VALUES ('goal-1', 'conversation-0', 'spec', 'completed', 'providerA:model-x', 'approve_for_me', ?, ?)
  `).run(createdAt, createdAt);
  db.prepare(`
    INSERT INTO inference_usage (id, type, model, project_path, usage, created_at)
    VALUES ('usage-1', 'auxiliary', 'providerA:model-x', '/tmp/project-extra', ?, ?)
  `).run(usage(4242), createdAt);
  const hiddenCount = db.prepare('SELECT COUNT(*) AS total FROM messages WHERE hidden = 1').get().total;
  assert.ok(hiddenCount > 0, 'fixture has hidden messages excluded from aggregation');
  const outOfRangeAt = new Date(now - 30 * 86_400_000).toISOString();
  db.prepare(`
    INSERT INTO messages (id, conversation_id, role, status, content, usage, created_at, updated_at)
    VALUES ('out-of-range-1', 'conversation-1', 'assistant', 'completed', 'stale content', ?, ?, ?)
  `).run(usage(7777), outOfRangeAt, outOfRangeAt);
  db.close();

  const configuredModels = {
    'providerA:model-x': { id: 'providerA:model-x', modelId: 'model-x', providerId: 'providerA' },
  };
  const modelCatalog = [{
    name: 'providerA/model-x',
    pricing: [{ tokenThreshold: 0, inputPerMillionTokens: 1, cachedInputPerMillionTokens: 0.5, outputPerMillionTokens: 2 }],
  }];
  const range = { from: new Date(now - 86_400_000).toISOString(), to: new Date(now).toISOString() };
  const { from, to } = resolveOverviewRange(range, now);
  assert.ok(from < to, 'range resolves to a bounded date scope');

  const worker = new Worker(new URL('../src/main/overview-worker.js', import.meta.url));
  worker.unref();
  let ticks = 0;
  try {
    const pending = new Map();
  let sequence = 0;
  worker.on('message', ({ id, overview, error }) => {
    const settle = pending.get(id);
    if (!settle) return;
    pending.delete(id);
    if (error) settle.reject(new Error(error));
    else settle.resolve(overview);
  });
  worker.on('error', (error) => {
    for (const settle of pending.values()) settle.reject(error);
    pending.clear();
  });
  worker.on('exit', (code) => {
    if (code !== 0) {
      const error = new Error(`Overview worker exited with code ${code}.`);
      for (const settle of pending.values()) settle.reject(error);
      pending.clear();
    }
  });
  const runOverview = (payload) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, payload });
  });

  const heartbeat = setInterval(() => {
    ticks += 1;
  }, 5);
  const [first, second] = await Promise.all([
    runOverview({ databasePath, range, configuredModels, modelCatalog, now }),
    runOverview({ databasePath, range, configuredModels, modelCatalog, now }),
  ]);
  clearInterval(heartbeat);
  assert.ok(ticks > 0, 'main thread stayed responsive during worker aggregation');
  assert.deepEqual(first, second);

  const readDb = new DatabaseSync(databasePath, { readOnly: true });
  const conversations = readDb.prepare('SELECT COUNT(*) AS total FROM conversations WHERE deleted_at IS NULL AND archived_at IS NULL').get();
  assert.equal(conversations.total, CONVERSATIONS);
  const messages = readDb.prepare(`
    SELECT COUNT(*) AS total
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND m.hidden = 0
      AND m.role = 'assistant'
      AND m.created_at >= ? AND m.created_at <= ?
  `).get(new Date(now - 86_400_000).toISOString(), new Date(now).toISOString());
  assert.ok(messages.total > 0, 'fixture has active visible messages');
  readDb.close();
  const expected = messages.total;

  assert.ok(Array.isArray(first.ongoing), 'overview has ongoing list');
  assert.ok(Array.isArray(first.requiresAttention), 'overview has requiresAttention list');
  assert.ok(Array.isArray(first.recentlyCompleted), 'overview has recentlyCompleted list');
  assert.equal(first.metrics.responses, expected + 1);
  assert.equal(first.metrics.usageByType.find((entry) => entry.id === 'auxiliary')?.responses, 1);
  assert.equal(first.metrics.usageByType.find((entry) => entry.id === 'inference')?.responses, expected);
  assert.ok(
    first.ongoing.every((task) => !('messages' in task || 'latestMessage' in task || 'latestAssistant' in task)),
    'task rows omit transient aggregation fields',
  );
  const archivedLeak = [
    ...first.ongoing,
    ...first.requiresAttention,
    ...first.recentlyCompleted,
  ].some((task) => task.id === 'archived-1');
  assert.equal(archivedLeak, false);
  assert.ok(
    first.metrics.topModels.some((model) => model.id === 'providerA:model-x' && model.cost > 0),
    'pricing behavior preserved through catalog match',
  );
  const completedGoalTask = first.recentlyCompleted.find((task) => task.id === 'conversation-0');
  assert.ok(completedGoalTask, 'goal mapping preserved for completed conversation');
  assert.equal(completedGoalTask.goal?.status, 'completed');
  const direct = buildOrchestrationOverview({
    allConversations: [],
    messagesByConversation: {},
    extraInferenceUsage: [],
    configuredModels: {},
    modelCatalog: [],
    range,
    now,
  });
  assert.deepEqual(Object.keys(direct).sort(), ['metrics', 'ongoing', 'recentlyCompleted', 'requiresAttention']);

  const fixtureDb = new DatabaseSync(databasePath);
  try {
    const recent = new Date(Date.now() - 60_000).toISOString();
    const older = new Date(Date.now() - 3 * 86_400_000).toISOString();
    fixtureDb.exec(`
      CREATE TABLE bots (conversation_id TEXT PRIMARY KEY);
      INSERT INTO bots VALUES ('bot-root');
    `);
    const insertBotConversation = fixtureDb.prepare(`
      INSERT INTO conversations (id, title, model, parent_conversation_id, created_at, updated_at)
      VALUES (?, ?, 'providerA:model-x', ?, ?, ?)
    `);
    for (const [id, parent] of [['bot-root', null], ['bot-child', 'bot-root'], ['other-root', null]]) {
      insertBotConversation.run(id, id, parent, recent, recent);
    }
    const insertBotMessage = fixtureDb.prepare(`
      INSERT INTO messages (id, conversation_id, role, model, hidden, status, usage, created_at, updated_at)
      VALUES (?, ?, ?, 'providerA:model-x', ?, 'completed', ?, ?, ?)
    `);
    for (const [id, conversationId, role, hidden, date] of [
      ['bot-recent', 'bot-root', 'assistant', 0, recent],
      ['bot-child-recent', 'bot-child', 'assistant', 0, recent],
      ['bot-older', 'bot-root', 'assistant', 0, older],
      ['bot-hidden', 'bot-root', 'assistant', 1, recent],
      ['bot-user', 'bot-root', 'user', 0, recent],
      ['other-message', 'other-root', 'assistant', 0, recent],
    ]) {
      insertBotMessage.run(id, conversationId, role, hidden, usage(0), date, date);
    }
    fixtureDb.exec("UPDATE conversations SET conversation_type = 'subagent' WHERE id = 'bot-child'");
    for (const [id, parent, type] of [
      ['side', 'other-root', 'side'],
      ['review', 'other-root', 'rubber_duck'],
      ['subject', 'review', 'rubber_duck_subject'],
    ]) {
      insertBotConversation.run(id, id, parent, recent, recent);
      fixtureDb.prepare('UPDATE conversations SET conversation_type = ? WHERE id = ?').run(type, id);
      insertBotMessage.run(`${id}-copy`, id, 'assistant', 0, usage(0), recent, recent);
      insertBotMessage.run(`${id}-marker`, id, 'user', Number(id !== 'subject'), '{}', recent, recent);
      const marker = {
        side: '<side-chat-instructions>',
        review: '<rubber-duck-source-end />',
        subject: '<rubber_duck_question>',
      }[id];
      fixtureDb.prepare('UPDATE messages SET content = ? WHERE id = ?').run(marker, `${id}-marker`);
      insertBotMessage.run(`${id}-answer`, id, 'assistant', 0, usage(0), recent, recent);
    }
    fixtureDb.prepare(`
      INSERT INTO inference_usage (id, conversation_id, type, model, usage, created_at)
      VALUES ('review-call', 'subject', 'supervision', 'providerA:model-x', ?, ?)
    `).run(usage(0), recent);
  } finally {
    fixtureDb.close();
  }

  const payload = { kind: 'thread-statistics', databasePath, configuredModels, modelCatalog };
  const thread = await runOverview({ ...payload, conversationId: 'other-root' });
  const hover = await runOverview({ ...payload, conversationId: 'other-root', costOnly: true });
  assert.deepEqual(hover, { cost: thread.cost });
  assert.equal(thread.tokens.total, 150);
  assert.equal(thread.cost.pricedResponses, 5);
  assert.equal(thread.cost.categories.mainThread.responses, 1);
  assert.equal(thread.cost.categories.subAgents.responses, 3);
  assert.equal(thread.cost.categories.harness.responses, 1);
  assert.equal(thread.cost.total, thread.cost.categories.mainThread.total * 5);
  const botThread = await runOverview({ ...payload, conversationId: 'bot-root' });
  assert.equal(botThread.cost.categories.subAgents.responses, 1);
  assert.equal(botThread.cost.categories.harness.total, null);

  const bots = [{ id: 'bot-a', name: 'Alpha', conversationId: 'bot-root' }];
  const models = [{
    id: 'providerA:model-x',
    pricing: [{ tokenThreshold: 0, inputPerMillionTokens: 1, cachedInputPerMillionTokens: 0.5, outputPerMillionTokens: 2 }],
  }];
  const [oneDay, sevenDays] = await Promise.all([1, 7].map((days) => runOverview({
    kind: 'bot-statistics', databasePath, bots, models, days,
  })));
  assert.equal(oneDay.days, 1);
  assert.equal(oneDay.bots.length, 1);
  assert.equal(oneDay.bots[0].id, 'bot-a');
  assert.equal(oneDay.bots[0].descendants, 2);
  assert.equal(oneDay.totals.responses, 2);
  assert.equal(oneDay.totals.tokens, 300);
  assert.equal(oneDay.totals.pricedResponses, 2);
  assert.equal(sevenDays.days, 7);
  assert.equal(sevenDays.totals.responses, 3);
  assert.equal(sevenDays.totals.tokens, 450);
  assert.equal(sevenDays.bots[0].totals.responses, 3);
  assert.equal(sevenDays.timeline.reduce((sum, bucket) => sum + bucket.tokens, 0), 450);
  } finally {
    await worker.terminate();
  }
  console.log(`overview worker test passed (${CONVERSATIONS} conversations, main-thread ticks=${ticks})`);
} finally {
  rmSync(tempDirectory, { recursive: true, force: true });
}
