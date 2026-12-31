import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const timestamp = `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`;
const root = join(tmpdir(), '.avi', 'visualizations', timestamp, 'bot-queue-migration');
mkdirSync(root, { recursive: true });
process.env.USERPROFILE = mkdtempSync(join(root, 'profile-'));
process.env.HOME = process.env.USERPROFILE;
const database = await import('../src/main/database.js');
const model = 'test:model';
const conversation = database.createConversation({ model, conversationType: 'bot' });
const bot = database.createBot({
  name: 'Queue migration',
  conversationId: conversation.id,
  iconSeed: 'test',
  model,
  permissionMode: 'read_only',
  reasoningEffort: 'high',
});
database.insertMessage({
  conversationId: conversation.id,
  role: 'user',
  status: 'queued',
  content: 'Existing',
  queuePosition: 0,
  createdAt: null,
});
database.insertMessage({
  conversationId: conversation.id,
  role: 'user',
  fromAgent: true,
  status: 'sent',
  content: '<bot-activation kind="priority" queue-item-id="delivered">Done</bot-activation>',
});
database.closeDatabase();

const sqlite = new DatabaseSync(join(process.env.USERPROFILE, '.aivax', 'aivax.sqlite'));
sqlite.exec(`
  ALTER TABLE bots ADD COLUMN priority_auto_continue INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE bot_priority_queue (
    id TEXT PRIMARY KEY, bot_id TEXT REFERENCES bots(id) ON DELETE CASCADE,
    position INTEGER, kind TEXT, entries TEXT, claimed_by TEXT, created_at TEXT
  );
`);
const add = sqlite.prepare('INSERT INTO bot_priority_queue VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)');
const attachments = [{ kind: 'file', name: 'report.txt' }];
add.run('last', bot.id, 4, 'thread', JSON.stringify([{ text: 'Third' }]), 'interrupted');
add.run('manual', bot.id, 0, 'activation', '[]', null);
add.run('first', bot.id, 1, 'thread', JSON.stringify([{ text: 'First', attachments }, { text: 'Second' }]), null);
add.run('delivered', bot.id, 2, 'mention', JSON.stringify([{ text: 'Done' }]), 'interrupted');
add.run('invalid', bot.id, 5, 'thread', '{', null);

const failed = await import('../src/main/database.js?rollback');
assert.equal(failed.getPendingMessages(conversation.id).length, 1, 'no partial inserts');
assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM bot_priority_queue').get().count, 5);
failed.closeDatabase();

sqlite.prepare('UPDATE bot_priority_queue SET entries = ? WHERE id = ?').run('[{"text":"Fourth"}]', 'invalid');
const upgraded = await import('../src/main/database.js?upgrade');
assert.equal(sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'bot_priority_queue'").get(), undefined);
assert.equal(sqlite.prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name = 'priority_auto_continue'").get(), undefined);
const queued = upgraded.getPendingMessages(conversation.id);
assert.deepEqual(queued.map((message) => message.content), ['Existing', 'First', 'Second', 'Third', 'Fourth']);
assert.deepEqual(queued[1].attachments, attachments);
for (const message of queued.slice(1)) {
  assert.equal(message.status, 'queued');
  assert.equal(message.fromAgent, true);
  assert.equal(message.permissionMode, 'read_only');
  assert.equal(message.model, model);
  assert.equal(message.reasoningEffort, 'high');
  assert.equal(message.queuePriority, false);
}
upgraded.closeDatabase();
sqlite.close();
const reopened = await import('../src/main/database.js?reopened');
assert.deepEqual(reopened.getPendingMessages(conversation.id).map(({ id }) => id), queued.map(({ id }) => id));
reopened.closeDatabase();
console.log('Bot queue migration passed.');
process.exit(0);
