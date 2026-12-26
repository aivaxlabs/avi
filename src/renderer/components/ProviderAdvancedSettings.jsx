import { SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Overlay, Presence } from './Overlay.jsx';

export function ProviderAdvancedSettings({ fields, values = {}, providerDefaults, onChange }) {
  const [open, setOpen] = useState(false);
  if (!fields?.length) return null;

  const enabledCount = fields.filter(({ id }) => values[id] ?? providerDefaults?.[id] ?? false).length;

  return (
    <>
      <label className="settings-field settings-json-field" htmlFor="advanced-settings">
        <span>Advanced Settings</span>
        <button
          id="advanced-settings"
          className="long-text-button"
          type="button"
          aria-label="Edit Advanced Settings"
          aria-haspopup="dialog"
          aria-describedby="advanced-settings-help"
          onClick={() => setOpen(true)}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span>{enabledCount ? `${enabledCount} enabled` : 'Off'}</span>
        </button>
        <small id="advanced-settings-help">
          {providerDefaults
            ? "Model overrides for the provider's Advanced Settings. Unset options inherit the provider."
            : 'Response parsing safeguards for this provider.'}
        </small>
      </label>
      <Presence when={open}>{() => (
        <AdvancedSettingsDialog
          fields={fields}
          values={values}
          providerDefaults={providerDefaults}
          onApply={(advancedSettings) => {
            onChange(advancedSettings);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}</Presence>
    </>
  );
}

function AdvancedSettingsDialog({ fields, values, providerDefaults, onApply, onClose }) {
  const [draft, setDraft] = useState(() => ({ ...values }));
  const dirty = fields.some(({ id }) => (
    Object.hasOwn(draft, id) !== Object.hasOwn(values, id) || draft[id] !== values[id]
  ));

  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  function requestClose() {
    if (dirty && !window.confirm('Discard changes to "Advanced Settings"?')) return;
    onClose();
  }

  return (
    <Overlay
      className="dialog-backdrop advanced-settings-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        className="advanced-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="advanced-settings-dialog-title"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          requestClose();
        }}
      >
        <header className="dialog-header">
          <h2 id="advanced-settings-dialog-title">Advanced Settings</h2>
          <button className="icon-button tiny" type="button" aria-label="Close Advanced Settings" onClick={requestClose}>
            <X size={16} />
          </button>
        </header>
        <div className="settings-section-card settings-row-card advanced-settings-rows">
          {fields.map(({ id, label, description }, index) => {
            const inputId = `advanced-setting-${id}`;
            const inherited = providerDefaults?.[id] ?? false;
            const overridden = Object.hasOwn(draft, id);
            return (
              <div className="settings-toggle-row" key={id}>
                <span>
                  <strong><label htmlFor={inputId}>{label}</label></strong>
                  <small id={`${inputId}-help`}>
                    {description}
                    {providerDefaults && !overridden && ` Using provider default (${inherited ? 'on' : 'off'}).`}
                  </small>
                  {providerDefaults && overridden && (
                    <span>
                      <button
                        type="button"
                        className="button small"
                        onClick={() => {
                          const next = { ...draft };
                          delete next[id];
                          setDraft(next);
                        }}
                      >
                        Use provider default
                      </button>
                    </span>
                  )}
                </span>
                <input
                  id={inputId}
                  name={id}
                  type="checkbox"
                  className="toggle"
                  aria-describedby={`${inputId}-help`}
                  autoFocus={index === 0}
                  checked={draft[id] ?? inherited}
                  onChange={(event) => setDraft({ ...draft, [id]: event.target.checked })}
                />
              </div>
            );
          })}
        </div>
        <footer className="dialog-footer">
          <div>
            <button className="button" type="button" onClick={requestClose}>Cancel</button>
            <button className="button primary" type="button" disabled={!dirty} onClick={() => onApply(draft)}>Apply</button>
          </div>
        </footer>
      </section>
    </Overlay>
  );
}
