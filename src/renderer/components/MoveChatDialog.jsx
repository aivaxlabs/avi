import { FolderOpen, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Overlay } from './Overlay.jsx';

function folderKey(path) {
  if (/^(?:[a-z]:[/\\]|[/\\]{2})/i.test(path)) {
    return path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  }
  return path.replace(/\/+$/, '') || '/';
}

export function MoveChatDialog({ conversation, homePath, recentProjects, running, onMove, onClose }) {
  const dialogRef = useRef(null);
  const destinationRef = useRef(null);
  const browseRef = useRef(null);
  const [destination, setDestination] = useState('');
  const [pending, setPending] = useState(null);
  const [error, setError] = useState('');
  const busy = pending !== null;
  const currentPath = conversation.projectPath || homePath;
  const title = conversation.title || conversation.firstPrompt || 'New chat';
  const currentKey = folderKey(currentPath);
  const destinationKey = destination && folderKey(destination);
  const folders = new Map();
  for (const path of [homePath, ...recentProjects.map((project) => project.path), destination]) {
    if (!path) continue;
    const key = folderKey(path);
    if (key !== currentKey && !folders.has(key)) folders.set(key, path);
  }
  const selectedPath = folders.get(destinationKey) ?? '';

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (previous?.isConnected) {
        previous.focus();
      } else {
        const selector = `[data-conversation-id="${CSS.escape(conversation.id)}"]:not(.sidebar-flip-ghost) > .icon-button`;
        document.querySelector(selector)?.focus();
      }
    };
  }, [conversation.id]);

  useEffect(() => {
    if (busy) return;
    const target = destinationRef.current.disabled ? browseRef.current : destinationRef.current;
    target.focus();
  }, [busy]);

  async function browse() {
    if (busy) return;
    setPending('browse');
    setError('');
    try {
      const selected = await window.chatApp.projects.select({ defaultPath: selectedPath || currentPath });
      if (!selected) return;
      const key = folderKey(selected.path);
      if (key === currentKey) {
        setDestination('');
        setError('This chat already uses that folder. Choose a different folder.');
        return;
      }
      setDestination(selected.path);
    } catch (failure) {
      setError(failure?.message || 'Could not select a folder.');
    } finally {
      setPending(null);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !selectedPath) return;
    setPending('move');
    setError('');
    try {
      await onMove(conversation.id, selectedPath);
      onClose();
    } catch (failure) {
      setPending(null);
      setError(failure?.message || 'Could not move the chat.');
    }
  }

  return createPortal(
    <Overlay
      as="dialog"
      ref={dialogRef}
      className="workspace-dialog move-chat-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="move-chat-title"
      aria-describedby="move-chat-source move-chat-note"
      closedby="any"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={submit} aria-busy={busy}>
        <div className="dialog-header">
          <h2 id="move-chat-title">Move chat</h2>
          <button className="icon-button tiny" type="button" disabled={busy} onClick={onClose} aria-label="Close" title="Close">
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="workspace-dialog-body">
          <div id="move-chat-source">
            <div className="move-chat-name" title={title}>{title}</div>
            <div>Current folder: {currentPath}</div>
          </div>
          <label>
            Destination folder
            <select
              ref={destinationRef}
              className="select"
              disabled={busy || !folders.size}
              value={selectedPath}
              onChange={(event) => {
                setDestination(event.target.value);
                setError('');
              }}
            >
              <option value="" disabled>{folders.size ? 'Choose a folder' : 'Browse for a folder'}</option>
              {[...folders.values()].map((path) => (
                <option key={path} value={path}>{path === homePath ? `Home · ${path}` : path}</option>
              ))}
            </select>
          </label>
          {error && <p role="alert">{error}</p>}
        </div>
        <p className="workspace-note" id="move-chat-note">
          This changes the chat’s working folder without moving any files.
          {running && ' The agent will use the new folder on its next step.'}
        </p>
        <div className="workspace-dialog-footer">
          <button ref={browseRef} className="button workspace-add" type="button" disabled={busy} onClick={browse}>
            <FolderOpen size={14} aria-hidden="true" /> Browse...
          </button>
          <button className="button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="button primary" type="submit" disabled={busy || !selectedPath}>
            {pending === 'move' ? 'Moving...' : 'Move'}
          </button>
        </div>
      </form>
    </Overlay>,
    document.body,
  );
}
