function openDatabase(scope) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`avi.desktop.drafts.${scope}`, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts');
      request.result.createObjectStore('attachments');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

function draftKey(state) {
  return state.conversationId ?? `draft:${state.projectPath}`;
}

export function createWebDrafts(api, scope) {
  const pending = new Map();
  const listeners = new Map();
  let disposed = false;
  let warned = false;
  function storageFailed() {
    if (!warned) console.warn('Draft backup unavailable. Unsynced edits will only survive in this tab.');
    warned = true;
  }
  const database = openDatabase(scope).catch(storageFailed);

  async function store(state, remove = false, rewriteFiles = true) {
    const db = await database;
    if (!db || disposed) return;
    const key = draftKey(state);
    const transaction = db.transaction(['drafts', 'attachments'], 'readwrite');
    transaction.onabort = storageFailed;
    const drafts = transaction.objectStore('drafts');
    const files = transaction.objectStore('attachments');
    // 2026-12-28: A delayed acknowledgement must not erase another tab's more recent edit.
    const request = drafts.get(key);
    request.onsuccess = () => {
      const previous = request.result;
      if (previous?.updatedAt > state.updatedAt) return;
      if (remove) {
        drafts.delete(key);
        files.delete(key);
        return;
      }
      const { attachments, ...draft } = state;
      drafts.put(draft, key);
      if (rewriteFiles || !previous) files.put(attachments, key);
    };
  }

  async function restore() {
    const db = await database;
    if (!db || disposed) return;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(['drafts', 'attachments']);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      const cursor = transaction.objectStore('drafts').openCursor();
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return;
        const { key, value } = item;
        const files = transaction.objectStore('attachments').get(key);
        files.onsuccess = () => {
          if (!pending.has(key)) pending.set(key, { ...value, attachments: files.result ?? [] });
        };
        item.continue();
      };
    });
  }

  async function flush(key) {
    const state = pending.get(key);
    if (!state || disposed) return;
    const remote = state.conversationId ? api.composerState : api.composerDraft;
    try {
      const { updatedAt, ...draft } = state;
      const saved = await remote.save({ ...draft, draftUpdatedAt: updatedAt });
      if (disposed || pending.get(key) !== state || !saved?.updatedAt) return;
      pending.delete(key);
      void store(state, true).catch(storageFailed);
      if (saved.updatedAt > updatedAt) listeners.get(key)?.(saved);
    } catch {
      // 2026-12-28: Keep both copies until Desktop acknowledges this revision or a newer one.
    }
  }

  async function syncPending() {
    for (const key of [...pending.keys()]) await flush(key);
  }
  const restored = restore().catch(storageFailed);
  void restored.then(syncPending);
  window.addEventListener('avi:reconnected', syncPending);

  return {
    async load(key, read) {
      await restored;
      const beforeRead = pending.get(key);
      const remote = await read().catch(() => null);
      const local = pending.get(key) ?? beforeRead;
      return local && (!remote?.updatedAt || local.updatedAt > remote.updatedAt) ? local : remote;
    },
    subscribe(key, callback) {
      listeners.set(key, callback);
      return () => listeners.delete(key);
    },
    edit(state) {
      if (disposed) return;
      const key = draftKey(state);
      const previous = pending.get(key);
      const updatedAt = new Date().toISOString();
      const draft = { ...state, updatedAt };
      pending.set(key, draft);
      const rewriteFiles = !previous || previous.attachments.length !== draft.attachments.length
        || draft.attachments.some((file, index) => previous.attachments[index] !== file);
      void store(draft, false, rewriteFiles).catch(storageFailed);
    },
    flush,
    dispose() {
      disposed = true;
      window.removeEventListener('avi:reconnected', syncPending);
      pending.clear();
      listeners.clear();
      void database.then((db) => {
        if (!db) return;
        db.close();
        indexedDB.deleteDatabase(db.name);
      });
    },
  };
}
