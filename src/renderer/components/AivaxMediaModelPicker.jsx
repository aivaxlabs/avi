import { AlertTriangle, ChevronDown, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Overlay, Presence } from './Overlay.jsx';

function groupMediaModels(models) {
  const groups = new Map();

  for (const model of models) {
    const [, providerSlug = '', slug = model.name] = model.name.match(/^@([^/]+)\/(.+)$/) ?? [];
    const group = groups.get(providerSlug) ?? { slug: providerSlug, label: '', models: [] };
    const prefixed = model.displayName.includes(': ');

    if (prefixed && !group.label) group.label = model.displayName.split(': ')[0];
    group.models.push({
      ...model,
      shortName: prefixed ? model.displayName.split(': ').slice(1).join(': ') : (model.displayName === model.name ? slug : model.displayName),
    });
    groups.set(providerSlug, group);
  }

  const releasedAt = (model) => model.releaseDate ?? '';
  return [...groups.values()]
    .map((group) => ({
      ...group,
      label: group.label || group.slug.replace(/(^|-)(\w)/g, (_, dash, letter) => `${dash && ' '}${letter.toUpperCase()}`),
      models: group.models.sort((a, b) => releasedAt(b).localeCompare(releasedAt(a)) || a.shortName.localeCompare(b.shortName)),
    }))
    .sort((a, b) => releasedAt(b.models[0]).localeCompare(releasedAt(a.models[0])) || a.label.localeCompare(b.label));
}

export function AivaxMediaModelPicker({
  kind,
  title,
  description,
  models,
  selectedModelIds,
  loading,
  error,
  busy,
  onSave,
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => [...(selectedModelIds ?? [])]);
  const [filter, setFilter] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const triggerRef = useRef(null);
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const dialogTitleId = `aivax-media-model-dialog-title-${kind}`;
  const dialogDescriptionId = `aivax-media-model-dialog-description-${kind}`;

  const selectedModels = (models ?? []).filter((model) => (selectedModelIds ?? []).includes(model.name));
  const missingSelectedIds = (selectedModelIds ?? []).filter(
    (id) => !(models ?? []).some((model) => model.name === id),
  );
  const missingDraftIds = missingSelectedIds.filter((id) => draft.includes(id));
  const isSaving = saving || busy;
  const savedCount = selectedModelIds?.length ?? 0;
  const triggerSummary = savedCount === 0
    ? 'Select models'
    : savedCount === 1
      ? missingSelectedIds.length === 1 ? missingSelectedIds[0] : selectedModels[0]?.displayName ?? '1 model selected'
      : `${savedCount} models selected`;
  const missingSummary = missingSelectedIds.length === 0
    ? null
    : missingSelectedIds.length === 1
      ? `${missingSelectedIds[0]} is no longer listed`
      : `${missingSelectedIds.length} selected models are no longer listed`;

  const groups = useMemo(() => {
    const normalizedFilter = filter.trim().toLowerCase();
    const filtered = (models ?? []).filter((model) => !normalizedFilter
      || [model.name, model.displayName, model.description]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(normalizedFilter)));
    return groupMediaModels(filtered);
  }, [models, filter]);

  useEffect(() => {
    if (!open) return undefined;

    const previous = triggerRef.current ?? document.activeElement;
    dialogRef.current?.showModal?.();
    searchRef.current?.focus({ preventScroll: true });

    return () => {
      try {
        dialogRef.current?.close?.();
      } catch {
        // The native dialog may already be closed during Presence teardown.
      }
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  const openPicker = () => {
    if (busy) return;
    setDraft([...(selectedModelIds ?? [])]);
    setFilter('');
    setSaveError('');
    setOpen(true);
  };

  const closePicker = () => {
    if (isSaving) return;
    setOpen(false);
  };

  const toggleDraft = (modelId, checked) => {
    if (isSaving) return;
    setDraft((current) => checked
      ? current.includes(modelId) ? current : [...current, modelId]
      : current.filter((id) => id !== modelId));
  };

  const canSave = !isSaving && !loading && !error;
  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError('');
    try {
      await onSave(draft);
      setOpen(false);
    } catch (nextError) {
      setSaveError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setSaving(false);
    }
  };

  const capabilitySummary = kind === 'audio'
    ? 'MP3, WAV or OGG. Voice selection depends on the model.'
    : 'Models may adjust the requested image size.';

  const capabilityLine = (model) => {
    if (kind === 'audio') return null;
    const limit = Number(model.maxReferenceImages ?? 0);
    return model.referenceImages && limit > 0
      ? `Supports image references (up to ${limit})`
      : 'No image references';
  };

  return (
    <>
      <button
        ref={triggerRef}
        className="button aivax-media-model-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={busy}
        onClick={openPicker}
      >
        <span className="aivax-media-model-trigger-copy">
          <span className="aivax-media-model-trigger-label">{triggerSummary}</span>
          {missingSummary && <small className="aivax-media-model-trigger-missing">{missingSummary}</small>}
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <Presence when={open}>
        {(isOpen) => createPortal(
          <Overlay
            as="dialog"
            ref={dialogRef}
            className="aivax-media-model-dialog"
            aria-labelledby={dialogTitleId}
            aria-describedby={dialogDescriptionId}
            onCancel={(event) => {
              event.preventDefault();
              if (!isSaving) closePicker();
            }}
          >
            <form
              className="aivax-media-model-form"
              onSubmit={(event) => {
                event.preventDefault();
                handleSave();
              }}
            >
              <div className="dialog-header">
                <div>
                  <h2 id={dialogTitleId}>Select {title.toLowerCase()} models</h2>
                  <p id={dialogDescriptionId}>{description}</p>
                  <p className="aivax-media-model-global-capability">{capabilitySummary}</p>
                </div>
                <button
                  className="icon-button tiny"
                  type="button"
                  aria-label={`Close ${title.toLowerCase()} model picker`}
                  disabled={isSaving}
                  onClick={closePicker}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>

              <div className="aivax-media-model-search">
                <Search size={15} aria-hidden="true" />
                <input
                  ref={searchRef}
                  id={`aivax-media-model-search-${kind}`}
                  className="input"
                  type="search"
                  aria-label={`Filter ${title.toLowerCase()} models`}
                  placeholder="Filter by model or provider"
                  value={filter}
                  disabled={isSaving || loading || Boolean(error)}
                  onChange={(event) => setFilter(event.target.value)}
                />
              </div>

              {loading ? (
                <div className="aivax-media-model-status" role="status">
                  <span className="aivax-spinner" aria-hidden="true" />
                  Loading models…
                </div>
              ) : error ? (
                <div className="aivax-media-model-error" role="alert">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>{error}</span>
                </div>
              ) : (
                <div className="aivax-media-model-list" aria-label={`${title} models`}>
                  {missingDraftIds.length > 0 && (
                    <div className="aivax-media-model-missing" role="note">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>
                        No longer listed: {missingDraftIds.join(', ')}. These models stay selected until removed.
                      </span>
                      <button
                        className="button"
                        type="button"
                        disabled={isSaving}
                        onClick={() => setDraft((current) => current.filter((id) => !missingSelectedIds.includes(id)))}
                      >
                        Remove unavailable
                      </button>
                    </div>
                  )}
                  {groups.map((group) => (
                    <fieldset className="aivax-media-model-group" key={group.slug}>
                      <legend>{group.label}</legend>
                      <div className="aivax-media-model-rows">
                        {group.models.map((model) => {
                          const checked = draft.includes(model.name);
                          return (
                            <label className="aivax-media-model-row" key={model.name}>
                              <span className="aivax-media-model-copy">
                                <strong>{model.shortName}</strong>
                                <small className="aivax-media-model-id">{model.name}</small>
                                {model.description && <small className="aivax-media-model-description">{model.description}</small>}
                                <small className="aivax-media-model-capabilities">
                                  {[model.pricingDescription || 'Pricing not listed', capabilityLine(model)]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </small>
                                {model.releaseDate && <small className="aivax-media-model-release">Released {model.releaseDate}</small>}
                              </span>
                              {checked && <span className="aivax-media-model-state">Selected</span>}
                              <input
                                className="toggle"
                                type="checkbox"
                                checked={checked}
                                disabled={isSaving}
                                aria-label={model.displayName}
                                onChange={(event) => toggleDraft(model.name, event.target.checked)}
                              />
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>
                  ))}
                  {groups.length === 0 && filter.trim() && (
                    <p className="aivax-media-model-empty" role="status">No models match your filter.</p>
                  )}
                  {groups.length === 0 && !filter.trim() && missingSelectedIds.length === 0 && (
                    <p className="aivax-media-model-empty">No models are available yet.</p>
                  )}
                </div>
              )}

              <footer className="aivax-media-model-footer">
                <p className="aivax-media-model-summary" role="status">
                  {draft.length === 0
                    ? 'No models selected. Saving will disable this tool.'
                    : draft.length === 1
                      ? '1 model selected'
                      : `${draft.length} models selected`}
                </p>
                <div className="aivax-media-model-actions">
                  <button className="button" type="button" disabled={isSaving} onClick={closePicker}>Cancel</button>
                  <button className="button primary" type="submit" disabled={!canSave}>
                    {saving ? 'Saving…' : 'Save models'}
                  </button>
                </div>
              </footer>
              {saveError && <p className="aivax-media-model-save-error" role="alert">{saveError}</p>}
            </form>
          </Overlay>,
          document.body,
        )}
      </Presence>
    </>
  );
}
