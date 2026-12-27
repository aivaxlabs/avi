import { ArrowLeft, Copy, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Overlay } from './Overlay.jsx';

const portablePrompt = 'Copy yourself into a portable prompt for a new bot to take over your functions. Include in your prompt a summary of your capabilities, routines, instructions, memories, and duties. Start the prompt by indicating who you are, what your role is, what you represent to the user, and configuration instructions.';

export function ImportBotDialog({ onImport, onClose }) {
  const dialogRef = useRef(null);
  const textareaRef = useRef(null);
  const busyRef = useRef(false);
  const [step, setStep] = useState(1);
  const [response, setResponse] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('idle');
  const [copyError, setCopyError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (step === 2) textareaRef.current?.focus();
  }, [step]);

  async function copyPrompt() {
    setCopyStatus('idle');
    setCopyError('');
    if (!navigator.clipboard?.writeText) {
      setCopyStatus('error');
      setCopyError('Clipboard is unavailable.');
      return;
    }
    try {
      await navigator.clipboard.writeText(portablePrompt);
      setCopyStatus('copied');
    } catch (failure) {
      setCopyStatus('error');
      setCopyError(failure?.message || 'Could not copy prompt.');
    }
  }

  async function submit(event) {
    event.preventDefault();
    const trimmed = response.trim();
    if (!trimmed || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await onImport(trimmed);
    } catch (failure) {
      busyRef.current = false;
      setBusy(false);
      setError(failure?.message || 'Could not import bot.');
      return;
    }
    busyRef.current = false;
    setBusy(false);
    onClose();
  }

  function goBack() {
    if (busy) return;
    setError('');
    setStep(1);
  }

  return createPortal(
    <Overlay
      as="dialog"
      ref={dialogRef}
      className="workspace-dialog import-bot-dialog"
      aria-labelledby="import-bot-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={submit} aria-busy={busy || undefined}>
        <div className="dialog-header">
          <div className="import-bot-heading">
            <h2 id="import-bot-title">Import bot</h2>
            <span className="import-bot-step" aria-live="polite">Step {step} of 2</span>
          </div>
          <button className="icon-button tiny" type="button" disabled={busy} onClick={onClose} aria-label="Close">
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="workspace-dialog-body">
          {step === 1 ? (
            <>
              <p>
                Copy the prompt below and send it to your current bot — for example ChatGPT Dot, Grokbot, or Muse — then bring its response back here.
              </p>
              <p className="import-bot-prompt">{portablePrompt}</p>
              <div className="import-bot-prompt-actions">
                <button className="button" type="button" onClick={copyPrompt}>
                  <Copy size={14} aria-hidden="true" />
                  Copy prompt
                </button>
                {copyStatus === 'copied' && <span className="import-bot-copy-status" role="status">Copied</span>}
                {copyStatus === 'error' && <span className="import-bot-copy-status error" role="alert">{copyError}</span>}
              </div>
            </>
          ) : (
            <>
              <label>
                Paste your bot’s response here
                <textarea
                  ref={textareaRef}
                  className="input import-bot-response"
                  rows={8}
                  value={response}
                  disabled={busy}
                  aria-describedby="import-bot-warning"
                  onChange={(event) => setResponse(event.target.value)}
                />
              </label>
              <p className="import-bot-warning" id="import-bot-warning">
                Remove secrets before importing. The response will be sent in a new chat in ~/ to create the bot.
              </p>
              {error && <p className="import-bot-error" role="alert">{error}</p>}
            </>
          )}
        </div>
        <div className="workspace-dialog-footer">
          {step === 1 ? (
            <>
              <button className="button" type="button" onClick={onClose}>
                Cancel
              </button>
              <button className="button primary" type="button" onClick={() => setStep(2)}>
                Next
              </button>
            </>
          ) : (
            <>
              <button className="button import-bot-back" type="button" disabled={busy} onClick={goBack}>
                <ArrowLeft size={14} aria-hidden="true" />
                Back
              </button>
              <button className="button" type="button" disabled={busy} onClick={onClose}>
                Cancel
              </button>
              <button className="button primary" type="submit" disabled={busy || !response.trim()}>
                {busy ? 'Starting chat…' : 'Import bot'}
              </button>
            </>
          )}
        </div>
      </form>
    </Overlay>,
    document.body,
  );
}
