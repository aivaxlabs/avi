import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Overlay } from './Overlay.jsx';

export function AttachSecretDialog({ onClose, onAttach, opener }) {
  const dialogRef = useRef(null);
  const [rows, setRows] = useState(() => [crypto.randomUUID()]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => {
      dialog.close();
      opener?.focus();
    };
  }, [opener]);

  function attach(event) {
    event.preventDefault();
    const fields = event.currentTarget.elements;
    onAttach(rows.map((id) => ({
      label: fields.namedItem(`label-${id}`).value.trim(),
      value: fields.namedItem(`secret-${id}`).value,
    })));
    onClose();
  }

  return createPortal(
    <Overlay as="dialog" ref={dialogRef} className="attach-secret-dialog" aria-label="Attach Secret"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <form onSubmit={attach} autoComplete="off">
        <header className="dialog-header"><h2>Attach Secret</h2></header>
        <div className="attach-secret-fields">
          <p>Tools in this conversation can use these values. The model sees labels, length, whitespace hints and up to the last three characters.</p>
          {rows.map((id, index) => (
            <div key={id} className="attach-secret-row">
              <label>Label (optional)
                <input className="input" name={`label-${id}`} maxLength={128} placeholder="API key" />
              </label>
              <label>Secret
                <textarea className="input" name={`secret-${id}`} rows={2} required spellCheck={false} autoCapitalize="off" />
              </label>
              <button type="button" className="icon-button" aria-label={`Remove secret ${index + 1}`}
                title="Remove secret" onClick={() => setRows(rows.filter((row) => row !== id))}>
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          <button className="button" type="button" onClick={() => {
            const id = crypto.randomUUID();
            setRows([...rows, id]);
            requestAnimationFrame(() => dialogRef.current?.querySelector(`[name="label-${id}"]`)?.focus());
          }}><Plus size={14} />Add another</button>
        </div>
        <footer className="dialog-footer">
          <button className="button" type="button" onClick={onClose}>Cancel</button>
          <button className="button primary" type="submit" disabled={!rows.length}>Attach</button>
        </footer>
      </form>
    </Overlay>,
    document.body,
  );
}
