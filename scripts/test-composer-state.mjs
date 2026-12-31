import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const timestamp = `${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}-UTC`;
const suiteDir = join(tmpdir(), '.avi', 'visualizations', timestamp, 'composer-state-test');
mkdirSync(suiteDir, { recursive: true });
const testProfile = mkdtempSync(join(suiteDir, 'profile-'));
assert.ok(resolve(testProfile).startsWith(resolve(tmpdir())));
process.env.USERPROFILE = testProfile;

let database;
try {
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const {
    closeDatabase,
    createConversation,
    forkConversation,
    getComposerState,
    getConversation,
    getMessage,
    getMessages,
    getPreferences,
    insertMessage,
    listRubberDucks,
    setComposerState,
  } = database;

  const defaultPermissionMode = getPreferences().tuning.defaultPermissionMode;
  let clock = Date.parse('2026-09-21T00:00:00.000Z');
  const nextCreatedAt = () => new Date(clock += 1000).toISOString();

  function newConversation(title) {
    return createConversation({
      title,
      titleStatus: 'generated',
      model: 'test:old-model',
      projectPath: process.cwd(),
    });
  }

  function addUser(conversationId, overrides = {}) {
    return insertMessage({
      conversationId,
      role: 'user',
      status: 'sent',
      content: 'hello',
      model: 'test:old-model',
      createdAt: nextCreatedAt(),
      ...overrides,
    });
  }

  // No state at all.
  {
    const conversation = newConversation('No composer state');
    assert.equal(getComposerState(conversation.id), null);
    assert.equal(getComposerState(conversation.id, { restoreLastMessage: true }), null);
  }

  // Draft only: saved state returned as-is with and without restore.
  {
    const conversation = newConversation('Draft only');
    setComposerState(conversation.id, {
      permissionMode: 'full_access',
      model: 'test:draft-model',
      reasoningEffort: 'high',
      workMode: 'plan',
      ultraMode: false,
      draftText: 'unsent draft',
      attachments: [{ name: 'a.txt' }],
    });
    for (const restoreLastMessage of [false, true]) {
      const state = getComposerState(conversation.id, { restoreLastMessage });
      assert.equal(state.model, 'test:draft-model');
      assert.equal(state.reasoningEffort, 'high');
      assert.equal(state.workMode, 'plan');
      assert.equal(state.ultraMode, false);
      assert.equal(state.draftText, 'unsent draft');
      assert.deepEqual(state.attachments, [{ name: 'a.txt' }]);
      assert.equal(state.permissionMode, 'full_access');
    }
  }

  // 2026-12-31: A pending destination follows the conversation, not its current folder.
  {
    const { id, projectPath } = newConversation('Draft destination');
    const destinationPath = join(testProfile, 'next folder');
    setComposerState(id, { destinationPath, draftText: 'next task' });
    assert.equal(getComposerState(id).destinationPath, destinationPath);
    await database.flushComposerStateWrites();
    assert.equal(getConversation(id).projectPath, projectPath);

    database.updateConversationProject(id, testProfile);
    addUser(id);
    assert.equal(getComposerState(id, { restoreLastMessage: true }).destinationPath, destinationPath);
    setComposerState(id, { draftText: '' });
    assert.equal(getComposerState(id).destinationPath, null);
    await database.flushComposerStateWrites();
    assert.equal(getComposerState(id).destinationPath, null);
    assert.equal(getConversation(id).projectPath, testProfile);
  }

  // Stale draft vs newest message: message params win, draft is preserved.
  {
    const conversation = newConversation('Stale draft');
    setComposerState(conversation.id, {
      model: 'test:stale-model',
      reasoningEffort: 'low',
      draftText: 'keep me',
    });
    addUser(conversation.id, { model: 'test:old', reasoningEffort: 'low', content: 'first' });
    const newest = addUser(conversation.id, {
      model: 'test:new',
      reasoningEffort: 'high',
      workMode: 'goal',
      ultraMode: true,
      content: 'second',
    });
    const plain = getComposerState(conversation.id);
    assert.equal(plain.model, 'test:stale-model');
    const restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:new');
    assert.equal(restored.reasoningEffort, 'high');
    assert.equal(restored.workMode, 'goal');
    assert.equal(restored.ultraMode, true);
    assert.equal(restored.draftText, 'keep me');
    assert.equal(restored.updatedAt, plain.updatedAt);
    assert.notEqual(restored.updatedAt, getMessage(newest.id).updatedAt);
  }

  // A plain newest message clears previously saved model params.
  {
    const conversation = newConversation('Normal clears');
    setComposerState(conversation.id, {
      model: 'test:saved',
      reasoningEffort: 'high',
      workMode: 'plan',
      ultraMode: false,
    });
    addUser(conversation.id, { model: 'test:plain', reasoningEffort: null, content: 'plain' });
    const restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:plain');
    assert.equal(restored.reasoningEffort, null);
    assert.equal(restored.workMode, null);
    assert.equal(restored.ultraMode, false);
  }

  // Hidden, from-agent, and assistant messages are ignored.
  {
    const conversation = newConversation('Ignored overlays');
    const visible = addUser(conversation.id, { model: 'test:visible', content: 'visible' });
    void visible;
    addUser(conversation.id, { model: 'test:hidden', hidden: true, content: 'hidden' });
    addUser(conversation.id, { model: 'test:agent', fromAgent: true, content: 'agent' });
    insertMessage({
      conversationId: conversation.id,
      role: 'assistant',
      status: 'completed',
      content: 'assistant reply',
      model: 'test:assistant-model',
      createdAt: nextCreatedAt(),
    });
    const restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:visible');
  }

  // Queued, steered, and legacy completed/aborted messages count; cancelled does not.
  {
    const conversation = newConversation('Queue statuses');
    addUser(conversation.id, { model: 'test:sent', content: 'sent' });
    addUser(conversation.id, { model: 'test:queued', status: 'queued', content: 'queued' });
    let restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:queued');
    addUser(conversation.id, { model: 'test:steered', status: 'steered', content: 'steered' });
    restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:steered');
    addUser(conversation.id, { model: 'test:completed', status: 'completed', content: 'completed' });
    restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:completed');
    addUser(conversation.id, { model: 'test:aborted', status: 'aborted', content: 'aborted' });
    restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:aborted');
    addUser(conversation.id, { model: 'test:cancelled', status: 'cancelled', content: 'cancelled' });
    restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:aborted');
  }

  // Equal timestamps fall back to rowid order.
  {
    const conversation = newConversation('Timestamp tie');
    const tiedAt = nextCreatedAt();
    addUser(conversation.id, { model: 'test:first', content: 'first', createdAt: tiedAt });
    addUser(conversation.id, { model: 'test:second', content: 'second', createdAt: tiedAt });
    const restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:second');
  }

  // waiting_mcp counts; message-only state uses defaults for draft fields.
  {
    const conversation = newConversation('Message only');
    addUser(conversation.id, {
      model: 'test:waiting',
      status: 'waiting_mcp',
      reasoningEffort: 'medium',
      content: 'waiting',
    });
    const restored = getComposerState(conversation.id, { restoreLastMessage: true });
    assert.equal(restored.model, 'test:waiting');
    assert.equal(restored.reasoningEffort, 'medium');
    assert.equal(restored.permissionMode, defaultPermissionMode);
    assert.equal(restored.draftText, '');
    assert.deepEqual(restored.attachments, []);
  }

  // replaceUserMessage persists changed model / reasoning / plan / ultra.
  {
    const model = (id) => ({
      id,
      modelId: id,
      providerId: 'test',
      providerName: 'Test',
      interface: 'responses',
      capabilities: {},
      reasoning: [],
      context: { input: 100_000, output: 10_000 },
    });
    const provider = {
      stream: async () => {
        throw new Error('Test must not reach a real provider.');
      },
    };
    const runner = new ChatRunner({
      registry: {
        resolve: (modelId) => ({ model: model(modelId), provider }),
        listModels: () => [],
      },
      getPreferences: () => ({
        defaultModels: {},
        tuning: { continuationRepliesEnabled: false },
      }),
      sendEvent: () => {},
      sendCompletionNotification: () => {},
    });
    const startCalls = [];
    runner.prepareInitialPrompt = async () => {};
    runner.start = async (args) => {
      startCalls.push(args);
    };

    const planConversation = newConversation('Replace with plan');
    const planTarget = addUser(planConversation.id, { model: 'test:old-model', content: 'original' });
    const planResult = await runner.replaceUserMessage({
      conversationId: planConversation.id,
      messageId: planTarget.id,
      model: 'test:new-model',
      text: 'edited plan prompt',
      reasoningEffort: 'high',
      workMode: 'plan',
      ultraMode: false,
    });
    assert.equal(getMessage(planTarget.id), null);
    assert.equal(planResult.message.model, 'test:new-model');
    assert.equal(planResult.message.reasoningEffort, 'high');
    assert.equal(planResult.message.workMode, 'plan');
    assert.equal(planResult.message.ultraMode, false);
    assert.equal(planResult.message.content, 'edited plan prompt');
    assert.deepEqual(
      getMessages(planConversation.id).map((message) => message.id),
      [planResult.message.id],
    );
    assert.equal(getConversation(planConversation.id).orchestrationMode, 'plan');
    assert.equal(startCalls.length, 1);
    assert.equal(startCalls[0].model, 'test:new-model');
    assert.equal(startCalls[0].reasoningEffort, 'high');
    assert.equal(startCalls[0].workMode, 'plan');

    const ultraConversation = newConversation('Replace with ultra');
    const ultraTarget = addUser(ultraConversation.id, { model: 'test:old-model', content: 'original' });
    const ultraResult = await runner.replaceUserMessage({
      conversationId: ultraConversation.id,
      messageId: ultraTarget.id,
      model: 'test:ultra-model',
      text: 'edited ultra prompt',
      reasoningEffort: null,
      workMode: null,
      ultraMode: true,
    });
    assert.equal(ultraResult.message.model, 'test:ultra-model');
    assert.equal(ultraResult.message.workMode, null);
    assert.equal(ultraResult.message.ultraMode, true);
    assert.equal(getConversation(ultraConversation.id).orchestrationMode, 'ultra');

    await runner.shutdown();
  }

  // Rubber Duck fork keeps subject and child identities distinct.
  {
    const subject = newConversation('Rubber Duck subject');
    addUser(subject.id, { model: 'test:old-model', content: 'subject work' });
    const result = forkConversation(subject.id, {
      rubberDuck: true,
      rubberDuckContext: 'judge this',
    });
    assert.ok(result);
    const rubberDuck = getConversation(result.conversation.id);
    assert.notEqual(rubberDuck.id, subject.id);
    assert.equal(rubberDuck.isRubberDuck, true);
    assert.equal(rubberDuck.parentConversationId, subject.id);
    assert.deepEqual(listRubberDucks(subject.id).map((entry) => entry.id), [rubberDuck.id]);
    const reloadedSubject = getConversation(subject.id);
    assert.equal(reloadedSubject.id, subject.id);
    assert.equal(reloadedSubject.isRubberDuck, false);
    assert.equal(reloadedSubject.conversationType, 'thread');
  }

  for (const scope of ['conversation', 'draft']) {
    const owner = scope === 'conversation'
      ? { conversationId: newConversation('Offline edits').id }
      : { projectPath: join(testProfile, 'offline') };
    const edit = (draftText, draftUpdatedAt) => database.saveComposerEdit(scope, {
      ...owner, draftText, draftUpdatedAt, attachments: draftText ? [{ name: 'offline.txt' }] : [],
    });
    const earlier = new Date(Date.now() - 3000).toISOString();
    const later = new Date(Date.now() - 2000).toISOString();
    const saving = edit('new', later);
    assert.equal((await edit('old', earlier)).draftText, 'new');
    assert.equal((await saving).updatedAt, later);
    assert.equal((await edit('tie', later)).draftText, 'new');
    await edit('', new Date().toISOString());
    assert.deepEqual((await edit('stale', later)).attachments, []);
    await assert.rejects(edit('bad', 'invalid'), /draftUpdatedAt/);
  }

  // New-thread drafts are scoped per folder and keep the full composer state.
  {
    const { getComposerDraft, setComposerDraft } = database;
    const { dropMissingAttachments } = await import('../src/main/files.js');
    const folderA = mkdtempSync(join(suiteDir, 'folder-a-'));
    const folderB = mkdtempSync(join(suiteDir, 'folder-b-'));
    const existingFile = join(folderA, 'image.png');
    writeFileSync(existingFile, 'png');
    const attachments = [
      { id: 'present', kind: 'image_url', name: 'image.png', path: existingFile },
      { id: 'missing', kind: 'file_reference', name: 'gone.pdf', path: join(folderA, 'gone.pdf') },
      { id: 'inline', kind: 'text_inline', name: 'pasted.txt', text: 'hello' },
    ];

    assert.equal(getComposerDraft(folderA), null);
    assert.throws(() => setComposerDraft('relative/path', {}), /absolute projectPath/);
    const saved = setComposerDraft(folderA, {
      permissionMode: 'full_access',
      model: 'test:draft-model',
      reasoningEffort: 'high',
      workMode: 'plan',
      ultraMode: true,
      draftText: 'folder A draft',
      attachments,
    });
    assert.equal(saved.projectPath, folderA);
    assert.equal(saved.permissionMode, 'full_access');
    assert.equal(saved.model, 'test:draft-model');
    assert.equal(saved.reasoningEffort, 'high');
    assert.equal(saved.workMode, 'plan');
    assert.equal(saved.ultraMode, false);
    assert.equal(saved.draftText, 'folder A draft');
    assert.deepEqual(saved.attachments, attachments);
    assert.equal(getComposerDraft(folderB), null);

    const kept = await dropMissingAttachments(saved.attachments);
    assert.deepEqual(kept.map((attachment) => attachment.id), ['present', 'inline']);
  }

  // 2026-12-27: Attachment payloads live apart from the composer state and are rewritten only when
  // they change, so typing never rewrites a multi-megabyte draft on every debounced save.
  {
    const { DatabaseSync } = await import('node:sqlite');
    const { flushComposerStateWrites, getComposerState, setComposerState } = database;
    const conversation = newConversation('Composer attachments');
    const attachment = {
      id: 'big-image',
      kind: 'image_url',
      name: 'big.png',
      mime: 'image/png',
      size: 12,
      dataUrl: `data:image/png;base64,${'A'.repeat(1024 * 1024)}`,
    };
    const inspection = new DatabaseSync(join(testProfile, '.aivax', 'aivax.sqlite'));
    const readAttachmentRow = () => inspection.prepare(
      'SELECT attachments, updated_at FROM conversation_composer_attachments WHERE conversation_id = ?',
    ).get(conversation.id);
    const readStateRow = () => inspection.prepare(
      'SELECT draft_text, updated_at FROM conversation_composer_states WHERE conversation_id = ?',
    ).get(conversation.id);

    setComposerState(conversation.id, { model: 'test:model', draftText: 'first', attachments: [attachment] });
    await flushComposerStateWrites();
    const firstAttachmentRow = readAttachmentRow();
    assert.match(firstAttachmentRow.attachments, /big-image/);
    assert.equal(readStateRow().draft_text, 'first');

    // Text-only saves update the state row and leave the stored attachment payload untouched.
    await new Promise((resolve) => setTimeout(resolve, 10));
    setComposerState(conversation.id, { model: 'test:model', draftText: 'second', attachments: [attachment] });
    await flushComposerStateWrites();
    assert.equal(readStateRow().draft_text, 'second');
    assert.notEqual(readStateRow().updated_at, firstAttachmentRow.updated_at);
    assert.equal(readAttachmentRow().updated_at, firstAttachmentRow.updated_at);
    assert.deepEqual(getComposerState(conversation.id).attachments, [attachment]);

    // A changed attachment is written and replaces the stored payload.
    const replaced = { ...attachment, id: 'other-image', dataUrl: 'data:image/png;base64,AAAA' };
    setComposerState(conversation.id, { model: 'test:model', draftText: 'third', attachments: [replaced] });
    await flushComposerStateWrites();
    assert.match(readAttachmentRow().attachments, /other-image/);
    assert.deepEqual(getComposerState(conversation.id).attachments, [replaced]);

    // Clearing the draft attachments removes the stored payload.
    setComposerState(conversation.id, { model: 'test:model', draftText: '', attachments: [] });
    await flushComposerStateWrites();
    assert.deepEqual(getComposerState(conversation.id).attachments, []);
    inspection.close();
  }

  // 2026-12-27: Folder drafts keep the same split between state and attachment payload.
  {
    const { DatabaseSync } = await import('node:sqlite');
    const { flushComposerStateWrites, getComposerDraft, setComposerDraft } = database;
    const folder = mkdtempSync(join(suiteDir, 'folder-attachments-'));
    const attachment = { id: 'draft-image', kind: 'image_url', name: 'draft.png', dataUrl: 'data:image/png;base64,AAAA' };
    const inspection = new DatabaseSync(join(testProfile, '.aivax', 'aivax.sqlite'));
    const readAttachments = () => inspection.prepare(
      'SELECT attachments, updated_at FROM composer_draft_attachments WHERE draft_key LIKE ?',
    ).get(`${folder}%`);

    setComposerDraft(folder, { model: 'test:model', draftText: 'draft one', attachments: [attachment] });
    await flushComposerStateWrites();
    const firstAttachmentRow = readAttachments();
    assert.match(firstAttachmentRow.attachments, /draft-image/);

    await new Promise((resolve) => setTimeout(resolve, 10));
    setComposerDraft(folder, { model: 'test:model', draftText: 'draft two', attachments: [attachment] });
    await flushComposerStateWrites();
    assert.equal(readAttachments().updated_at, firstAttachmentRow.updated_at);
    assert.equal(getComposerDraft(folder).draftText, 'draft two');
    assert.deepEqual(getComposerDraft(folder).attachments, [attachment]);
    inspection.close();
  }

  console.log('Composer state regression tests passed.');
  await database.flushComposerStateWrites();
  await database.closeComposerStateWorker();
  closeDatabase();
} finally {
  try {
    database?.closeDatabase();
  } catch {
  }
  rmSync(testProfile, { recursive: true, force: true });
}
process.exit(0);
