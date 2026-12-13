import { Archive, ChevronLeft, ChevronRight, Database, HardDrive, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SemaphoreSettings } from './SemaphoreSettings.jsx';

const retentionOptions = [
  { value: '7', label: 'After 7 days' },
  { value: '30', label: 'After 30 days' },
  { value: 'never', label: 'Never' },
];
const archivedDeletionOptions = [
  { value: '30', label: 'After 30 days' },
  { value: '60', label: 'After 60 days' },
  { value: '120', label: 'After 120 days' },
  { value: 'never', label: 'Never' },
];
const disposableDeletionOptions = [
  { value: '1', label: 'After 1 day' },
  { value: '7', label: 'After 7 days' },
  { value: '30', label: 'After 30 days' },
  { value: 'never', label: 'Never' },
];
const botHistoryRetentionOptions = [
  { value: '3', label: 'Keep 3 days' },
  { value: '7', label: 'Keep 7 days' },
  { value: '30', label: 'Keep 30 days' },
];
const byteFormatter = new Intl.NumberFormat('en-US', {
  style: 'unit',
  unit: 'megabyte',
  maximumFractionDigits: 1,
});
const archivePageSize = 20;

export function MaintenanceSettings({ folderPath, archiveOnly = false, onThreadsChange }) {
  const [tab, setTab] = useState('archive');
  const scope = typeof folderPath === 'string' && folderPath ? folderPath : undefined;
  const [state, setState] = useState(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [listLoading, setListLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [temporaryStorage, setTemporaryStorage] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setListLoading(true);
    window.chatApp.archive
      .state({ query, page, pageSize: archivePageSize, ...(scope ? { folderPath: scope } : {}) })
      .then((next) => {
        if (active) setState(next);
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      })
      .finally(() => {
        if (active) setListLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, query, scope]);

  useEffect(() => {
    if (archiveOnly) return undefined;
    let active = true;
    window.chatApp.archive
      .temporaryStorage()
      .then((storage) => {
        if (active) setTemporaryStorage(storage);
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      });
    return () => {
      active = false;
    };
  }, [archiveOnly]);

  const conversations = state?.conversations ?? [];
  const archiveOptions = { query, page, pageSize: archivePageSize, ...(scope ? { folderPath: scope } : {}) };

  async function run(mutation) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await mutation();
      setState(next);
      setPage(next.pagination.page);
      await onThreadsChange?.();
      return next;
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return null;
    } finally {
      setBusy(false);
    }
  }

  const tabs = (
    <div className="maintenance-tabs" role="tablist" aria-label="Maintenance views">
      <button type="button" role="tab" aria-selected={tab === 'archive'} onClick={() => setTab('archive')}>
        Archive
      </button>
      <button type="button" role="tab" aria-selected={tab === 'semaphores'} onClick={() => setTab('semaphores')}>
        Semaphores
      </button>
    </div>
  );

  if (!state) {
    return (
      <div className="maintenance-settings">
        {!archiveOnly && tabs}
        {archiveOnly || tab === 'archive' ? (
          <section className="settings-section archive-settings">
            <div className="settings-empty">Loading archive...</div>
            {error && (
              <div className="settings-context-error" role="alert">
                {error}
              </div>
            )}
          </section>
        ) : (
          <SemaphoreSettings />
        )}
      </div>
    );
  }

  return (
    <div className="maintenance-settings">
      {!archiveOnly && tabs}
      {archiveOnly || tab === 'archive' ? (
        <div className="archive-settings">
          {!archiveOnly && (
            <section className="settings-section">
              <div className="settings-section-heading">
                <h3>Archive Settings</h3>
                <p>Keep the active thread list fast by moving old conversations out of the main view.</p>
              </div>
              <div className="settings-section-card settings-row-card">
                <label className="settings-field settings-field-wide">
                  <span>Automatically archive old conversations</span>
                  <select
                    className="select"
                    disabled={busy}
                    value={state.settings.archiveAfterDays ?? 'never'}
                    onChange={(event) =>
                      run(() =>
                        window.chatApp.archive.save(
                          {
                            ...state.settings,
                            archiveAfterDays: event.target.value === 'never' ? null : Number(event.target.value),
                          },
                          archiveOptions,
                        ),
                      )
                    }
                  >
                    {retentionOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="settings-field settings-field-wide">
                  <span>Automatically delete archived conversations</span>
                  <select
                    className="select"
                    disabled={busy}
                    value={state.settings.deleteArchivedAfterDays ?? 'never'}
                    onChange={(event) =>
                      run(() =>
                        window.chatApp.archive.save(
                          {
                            ...state.settings,
                            deleteArchivedAfterDays: event.target.value === 'never' ? null : Number(event.target.value),
                          },
                          archiveOptions,
                        ),
                      )
                    }
                  >
                    {archivedDeletionOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="settings-field settings-field-wide">
                  <span>Automatically delete disposable conversations</span>
                  <select
                    className="select"
                    disabled={busy}
                    value={state.settings.deleteDisposableAfterDays ?? 'never'}
                    onChange={(event) =>
                      run(() =>
                        window.chatApp.archive.save(
                          {
                            ...state.settings,
                            deleteDisposableAfterDays: event.target.value === 'never' ? null : Number(event.target.value),
                          },
                          archiveOptions,
                        ),
                      )
                    }
                  >
                    {disposableDeletionOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="settings-field settings-field-wide">
                  <span>Keep bot conversation history</span>
                  <select
                    className="select"
                    disabled={busy}
                    value={state.settings.botHistoryRetentionDays}
                    onChange={(event) =>
                      run(() =>
                        window.chatApp.archive.save(
                          {
                            ...state.settings,
                            botHistoryRetentionDays: Number(event.target.value),
                          },
                          archiveOptions,
                        ),
                      )
                    }
                  >
                    {botHistoryRetentionOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </section>
          )}

          <section className="settings-section">
            <div className="settings-section-heading">
              <h3>Archive List</h3>
              <p>Search, restore, or permanently delete archived conversation threads.</p>
            </div>
            <div className="archive-search">
              <Search size={14} />
              <input
                type="search"
                value={query}
                placeholder="Search archived conversations..."
                aria-label="Search archived conversations"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
              />
            </div>
            <div className={`settings-section-card archive-list${listLoading ? ' is-loading' : ''}`} aria-busy={listLoading}>
              {conversations.length ? (
                conversations.map((conversation) => (
                  <div className="archive-row" key={conversation.id}>
                    <span className="settings-entity-icon">
                      <Archive size={16} />
                    </span>
                    <span className="archive-copy">
                      <strong>{conversation.title || conversation.firstPrompt || 'Untitled conversation'}</strong>
                      <small>
                        Archived {new Date(conversation.archivedAt).toLocaleDateString()}
                        {' · '}
                        {conversation.projectDisplayPath}
                      </small>
                    </span>
                    <span className="archive-actions">
                      <button
                        className="button"
                        type="button"
                        disabled={busy}
                        title="Restore conversation"
                        onClick={() => run(() => window.chatApp.archive.restore(conversation.id, archiveOptions))}
                      >
                        <RotateCcw size={14} />
                        Restore
                      </button>
                      <button
                        className="button danger"
                        type="button"
                        disabled={busy}
                        title="Delete permanently"
                        onClick={() => {
                          if (!window.confirm('Permanently delete this conversation and all of its child conversations? This cannot be undone.')) return;
                          run(() => window.chatApp.archive.delete(conversation.id, archiveOptions));
                        }}
                      >
                        <Trash2 size={14} />
                        Delete
                      </button>
                    </span>
                  </div>
                ))
              ) : (
                <div className="settings-empty archive-empty">{query ? 'No archived conversations match your search.' : 'No archived conversations.'}</div>
              )}
            </div>
            {state.pagination.total > 0 && (
              <nav className="archive-pagination" aria-label="Archive pages">
                <span>
                  {state.pagination.total} archived conversation
                  {state.pagination.total === 1 ? '' : 's'}
                  {' · '}Page {state.pagination.page} of {state.pagination.totalPages}
                </span>
                <span>
                  <button
                    className="button"
                    type="button"
                    disabled={busy || listLoading || state.pagination.page === 1}
                    aria-label="Previous archive page"
                    onClick={() => setPage(state.pagination.page - 1)}
                  >
                    <ChevronLeft size={14} />
                    Previous
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy || listLoading || state.pagination.page === state.pagination.totalPages}
                    aria-label="Next archive page"
                    onClick={() => setPage(state.pagination.page + 1)}
                  >
                    Next
                    <ChevronRight size={14} />
                  </button>
                </span>
              </nav>
            )}
          </section>

          {!archiveOnly && (
            <section className="settings-section">
              <div className="settings-section-heading">
                <h3>Maintenance</h3>
                <p>Review storage usage or apply all archive policies immediately.</p>
              </div>
              <div className="archive-stats">
                <div>
                  <Database size={16} />
                  <span>
                    <strong>{state.stats.total}</strong>Total conversations
                  </span>
                </div>
                <div>
                  <Database size={16} />
                  <span>
                    <strong>{state.stats.active}</strong>Active conversations
                  </span>
                </div>
                <div>
                  <Archive size={16} />
                  <span>
                    <strong>{state.stats.archived}</strong>Archived conversations
                  </span>
                </div>
                <div>
                  <HardDrive size={16} />
                  <span>
                    <strong>{byteFormatter.format(state.stats.diskBytes / 1_048_576)}</strong>
                    Conversation storage
                  </span>
                </div>
              </div>
              <div className="settings-section-card archive-maintenance">
                <span>
                  <strong>Temporary storage</strong>
                  <small>
                    {temporaryStorage
                      ? `${byteFormatter.format(temporaryStorage.bytes / 1_048_576)} in ${temporaryStorage.path}`
                      : 'Calculating temporary storage...'}
                  </small>
                </span>
                <button
                  className="button danger"
                  type="button"
                  disabled={busy || !temporaryStorage?.bytes}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        'Delete all Avi temporary storage? Temporary attachments, tool outputs, logs, and cached media will be permanently removed.',
                      )
                    )
                      return;
                    setBusy(true);
                    setError('');
                    setNotice('');
                    try {
                      const storage = await window.chatApp.archive.clearTemporaryStorage();
                      setTemporaryStorage(storage);
                      setNotice('Temporary storage deleted.');
                    } catch (nextError) {
                      setError(nextError instanceof Error ? nextError.message : String(nextError));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Trash2 size={14} />
                  Delete temporary storage
                </button>
              </div>
              <div className="settings-section-card archive-maintenance">
                <span>
                  <strong>Forced cleanup</strong>
                  <small>Archives eligible old threads, permanently deletes the entire archive including archived side chats and sub-agents, then prunes old bot history.</small>
                </span>
                <button
                  className="button danger"
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      !window.confirm('Run forced cleanup now? This permanently deletes every archived conversation, including archived side chats and sub-agents, after archiving eligible old threads. Active side chats and sub-agents are preserved. Old bot history will also be pruned. This cannot be undone.')
                    )
                      return;
                    const next = await run(() => window.chatApp.archive.maintenance(archiveOptions));
                    if (next?.maintenance) {
                      setNotice(
                        `Cleanup complete: ${next.maintenance.archived} archived, ${next.maintenance.deletedArchived} archived threads deleted, ${next.maintenance.deletedDisposable} archived side chats and sub-agents deleted, ${next.maintenance.prunedBotMessages} old bot messages deleted.`,
                      );
                    }
                  }}
                >
                  <Trash2 size={14} />
                  Run forced cleanup
                </button>
              </div>
            </section>
          )}

          {notice && (
            <div className="settings-context-status" role="status">
              {notice}
            </div>
          )}
          {error && (
            <div className="settings-context-error" role="alert">
              {error}
            </div>
          )}
        </div>
      ) : (
        <SemaphoreSettings />
      )}
    </div>
  );
}
