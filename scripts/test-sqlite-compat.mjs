import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from '../src/main/sqlite.js';
import { searchChatsIn } from '../src/main/search-core.js';

const directory = mkdtempSync(join(tmpdir(), 'avi-sqlite-compat-'));
const path = join(directory, 'fixture.sqlite');
const db = new DatabaseSync(path);
try {
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY, title TEXT, project_path TEXT, updated_at TEXT,
      archived_at TEXT, deleted_at TEXT, conversation_type TEXT
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, conversation_id TEXT, role TEXT, content TEXT,
      created_at TEXT, updated_at TEXT, hidden INTEGER
    );
  `);
  db.exec('BEGIN');
  db.prepare(`
    INSERT INTO conversations VALUES (@id, @title, NULL, @updated, NULL, NULL, 'thread')
  `).run({ id: 'one', title: 'Example', updated: '2026-01-01' });
  db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('message', 'one', 'user', '100%_done second', '2026-01-01', '2026-01-01', 0);
  db.exec('COMMIT');

  assert.equal(db.prepare('SELECT id FROM conversations WHERE id = ?').get('missing'), undefined);
  assert.equal(db.prepare('UPDATE conversations SET title = @title WHERE id = @id')
    .run({ title: 'Example', id: 'one' }).changes, 1);
  assert.equal(searchChatsIn(db, '100%_done second')[0]?.conversationId, 'one');
  assert.equal(searchChatsIn(db, '100X_done').length, 0);
  assert.equal(searchChatsIn(db, '')[0]?.conversationId, 'one');

  const readOnlyDb = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(readOnlyDb.prepare('SELECT count(*) AS count FROM messages').get().count, 1);
    assert.throws(() => readOnlyDb.exec('DELETE FROM messages'));
  } finally {
    readOnlyDb.close();
  }
  console.log('SQLite compatibility and lexical search passed.');
} finally {
  db.close();
  rmSync(directory, { recursive: true, force: true });
}
