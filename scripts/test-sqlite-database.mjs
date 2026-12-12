import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv.includes('--child')) {
  const database = await import('../src/main/database.js');
  try {
    const conversation = database.createConversation({ title: 'SQLite compatibility' });
    const message = database.insertMessage({
      conversationId: conversation.id,
      role: 'user',
      content: 'portable database search',
    });
    assert.equal(database.getMessage(message.id).content, 'portable database search');
    assert.equal(database.searchChats('portable database')[0]?.conversationId, conversation.id);
    database.updateConversation(conversation.id, { title: 'Updated' });
    assert.equal(database.getConversation(conversation.id).title, 'Updated');
    assert.ok(database.listConversations().some((item) => item.id === conversation.id));
  } finally {
    database.closeDatabase();
  }
  console.log('Isolated real-schema SQLite operations passed.');
} else {
  const home = mkdtempSync(join(tmpdir(), 'avi-sqlite-home-'));
  try {
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child'], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    assert.equal(result.status, 0, `database fixture failed: ${result.error ?? result.signal ?? result.status}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
