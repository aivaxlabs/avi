import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  customThemeFonts,
  customThemeNameLimit,
  customThemeTokens,
  defaultCustomTheme,
  validateCustomTheme,
} from '../../shared/custom-theme.js';
import { Overlay } from './Overlay.jsx';

export function ThemeCreatorDialog({ initialScheme, onSave, onClose }) {
  const dialogRef = useRef(null);
  const nameRef = useRef(null);
  const [draft, setDraft] = useState(defaultCustomTheme);
  const [scheme, setScheme] = useState(initialScheme);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    dialog.showModal();
    nameRef.current.focus();
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  function updateDraft(key, value) {
    setDraft((current) => ({ ...current, [key]: value }));
    setError('');
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave(validateCustomTheme(draft));
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <Overlay
      as="dialog"
      ref={dialogRef}
      className="theme-creator-dialog"
      aria-labelledby="theme-creator-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={save}>
        <header className="dialog-header">
          <h2 id="theme-creator-title">Create theme</h2>
          <button className="icon-button tiny" type="button" aria-label="Close" disabled={busy} onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="theme-creator-body">
          <div className="theme-creator-fields">
            <label className="theme-creator-field">
              <span>Theme name</span>
              <input
                className="input"
                value={draft.name}
                maxLength={customThemeNameLimit}
                required
                ref={nameRef}
                disabled={busy}
                onChange={(event) => updateDraft('name', event.target.value)}
              />
            </label>
            <label className="theme-creator-field">
              <span>Interface font</span>
              <select className="select" value={draft.font} disabled={busy} onChange={(event) => updateDraft('font', event.target.value)}>
                {customThemeFonts.map((font) => <option key={font.id} value={font.id}>{font.label}</option>)}
              </select>
            </label>
            <label className="theme-creator-field">
              <span>Accent color</span>
              <span className="theme-creator-color">
                <input className="input" type="color" value={draft.accent} disabled={busy} onChange={(event) => updateDraft('accent', event.target.value)} />
                <code aria-hidden="true">{draft.accent}</code>
              </span>
            </label>
            <div className="theme-creator-field">
              <div className="theme-creator-contrast-label">
                <label htmlFor="theme-creator-contrast">Contrast</label>
                <span aria-hidden="true">{draft.contrast}%</span>
              </div>
              <input
                id="theme-creator-contrast"
                type="range"
                min="0"
                max="100"
                value={draft.contrast}
                aria-valuetext={`${draft.contrast}%`}
                disabled={busy}
                onChange={(event) => updateDraft('contrast', Number(event.target.value))}
              />
            </div>
          </div>
          <section className="theme-creator-sample" aria-labelledby="theme-creator-preview-title">
            <div className="theme-creator-sample-header">
              <h3 id="theme-creator-preview-title">Preview</h3>
              <div className="button-group" role="group" aria-label="Preview color mode">
                {['light', 'dark'].map((mode) => (
                  <button
                    key={mode}
                    className={scheme === mode ? 'button small primary' : 'button small'}
                    type="button"
                    aria-pressed={scheme === mode}
                    onClick={() => setScheme(mode)}
                  >
                    {mode === 'light' ? 'Light' : 'Dark'}
                  </button>
                ))}
              </div>
            </div>
            <div className="theme-creator-preview" style={customThemeTokens(draft, scheme)} aria-hidden="true">
              <div className="theme-creator-preview-sidebar">
                <strong>Avi</strong>
                <span>New conversation</span>
                <small>Previous chats</small>
              </div>
              <div className="theme-creator-preview-chat">
                <strong>Welcome to Avi</strong>
                <p>Your conversations, notes, and tools in one place.</p>
                <span className="theme-creator-preview-link">Open workspace</span>
                <div className="theme-creator-preview-composer">
                  <span>Write a message</span>
                  <span>Send</span>
                </div>
              </div>
            </div>
          </section>
        </div>
        <footer className="dialog-footer">
          {error ? <span className="theme-creator-error" role="alert">{error}</span> : <span>Saved as a local plugin.</span>}
          <div className="theme-creator-actions">
            <button type="button" className="button" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="submit" className="button primary" disabled={busy || !draft.name.trim()}>
              {busy ? 'Saving…' : 'Save and apply'}
            </button>
          </div>
        </footer>
      </form>
    </Overlay>,
    document.body,
  );
}
