import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

// 2026-12-27: The composer saves on every debounced keystroke and can carry a multi-megabyte
// attachment payload. Every composer write runs here so the main process never blocks on SQLite.
// WAL bookkeeping (-shm/-wal) requires write access while the app runs.
const db = new DatabaseSync(workerData.databasePath);
db.exec('PRAGMA busy_timeout = 5000;');

const statements = {
  conversationState: db.prepare(`
    INSERT INTO conversation_composer_states (
      conversation_id, permission_mode, model, reasoning_effort, work_mode,
      ultra_mode, draft_text, delay_minutes, destination_path, updated_at
    ) VALUES (
      @conversationId, @permissionMode, @model, @reasoningEffort, @workMode,
      @ultraMode, @draftText, @delayMinutes, @destinationPath, @updatedAt
    )
    ON CONFLICT(conversation_id) DO UPDATE SET
      permission_mode = excluded.permission_mode,
      model = excluded.model,
      reasoning_effort = excluded.reasoning_effort,
      work_mode = excluded.work_mode,
      ultra_mode = excluded.ultra_mode,
      draft_text = excluded.draft_text,
      delay_minutes = excluded.delay_minutes,
      destination_path = excluded.destination_path,
      updated_at = excluded.updated_at
  `),
  conversationAttachments: db.prepare(`
    INSERT INTO conversation_composer_attachments (conversation_id, attachments, fingerprint, updated_at)
    VALUES (@conversationId, @attachments, @fingerprint, @updatedAt)
    ON CONFLICT(conversation_id) DO UPDATE SET
      attachments = excluded.attachments,
      fingerprint = excluded.fingerprint,
      updated_at = excluded.updated_at
  `),
  draftState: db.prepare(`
    INSERT INTO composer_drafts (draft_key, state, updated_at)
    VALUES (@draftKey, @state, @updatedAt)
    ON CONFLICT(draft_key) DO UPDATE SET
      state = excluded.state,
      updated_at = excluded.updated_at
  `),
  draftAttachments: db.prepare(`
    INSERT INTO composer_draft_attachments (draft_key, attachments, fingerprint, updated_at)
    VALUES (@draftKey, @attachments, @fingerprint, @updatedAt)
    ON CONFLICT(draft_key) DO UPDATE SET
      attachments = excluded.attachments,
      fingerprint = excluded.fingerprint,
      updated_at = excluded.updated_at
  `),
};

parentPort.on('message', ({ sequence, scope, key, state, attachments, writeAttachments, fingerprint, updatedAt }) => {
  try {
    db.exec('BEGIN');
    try {
      if (scope === 'conversation') {
        statements.conversationState.run({
          conversationId: key,
          ...state,
          ultraMode: state.ultraMode ? 1 : 0,
          updatedAt,
        });
        if (writeAttachments) {
          statements.conversationAttachments.run({
            conversationId: key,
            attachments: JSON.stringify(attachments),
            fingerprint,
            updatedAt,
          });
        }
      } else {
        statements.draftState.run({
          draftKey: key,
          state: JSON.stringify(state),
          updatedAt,
        });
        if (writeAttachments) {
          statements.draftAttachments.run({
            draftKey: key,
            attachments: JSON.stringify(attachments),
            fingerprint,
            updatedAt,
          });
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    parentPort.postMessage({ sequence });
  } catch (error) {
    parentPort.postMessage({ sequence, error: String(error?.message ?? error) });
  }
});
