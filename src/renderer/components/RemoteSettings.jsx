import {
  AlertTriangle,
  Copy,
  KeyRound,
  MoreVertical,
  Plus,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { Presence } from './Overlay.jsx';

const REMOTE_MCP_PUBLIC_URL = 'https://avi-relay.projpw.workers.dev/mcp';
const REMOTE_TABS = [
  ['local', 'Local'],
  ['keys', 'Manage Keys'],
  ['workspace', 'AIVAX Workspace'],
];

export function RemoteSettings() {
  const [state, setState] = useState(null);
  const [port, setPort] = useState('18992');
  const [tab, setTab] = useState('local');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(null);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [revealedKey, setRevealedKey] = useState(null);
  const [openMenuId, setOpenMenuId] = useState(null);
  const keyMenuRef = useRef(null);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyExpires, setNewKeyExpires] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    window.chatApp.remote.state()
      .then((value) => {
        if (!active) return;
        setState(value);
        setPort(String(value.port));
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (busy) return undefined;
    let active = true;
    const timer = setInterval(() => {
      window.chatApp.remote.state()
        .then((value) => {
          if (active) setState(value);
        })
        .catch((nextError) => {
          if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
        });
    }, 2_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [busy]);

  useEffect(() => {
    if (!openMenuId) return undefined;
    const close = (event) => {
      if (!keyMenuRef.current?.contains(event.target)) setOpenMenuId(null);
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [openMenuId]);

  async function mutate(action) {
    setBusy(true);
    setCopied(null);
    setRevealedKey(null);
    setOpenMenuId(null);
    setError('');
    try {
      const value = await action();
      const next = await window.chatApp.remote.state();
      setState(next);
      setPort(String(next.port));
      return value;
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return (
      <section className="settings-section remote-settings">
        <div className="settings-empty">Loading Remote settings...</div>
        {error && <div className="settings-context-error" role="alert">{error}</div>}
      </section>
    );
  }

  return (
    <section className="settings-section remote-settings">
      <div className="maintenance-tabs" role="tablist" aria-label="Remote control">
        {REMOTE_TABS.map(([id, label], index) => (
          <button
            key={id}
            id={`remote-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`remote-panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? REMOTE_TABS.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : -1) + REMOTE_TABS.length) % REMOTE_TABS.length;
              setTab(REMOTE_TABS[next][0]);
              document.getElementById(`remote-tab-${REMOTE_TABS[next][0]}`)?.focus();
            }}
          >{label}</button>
        ))}
      </div>

      <section
        role="tabpanel"
        id="remote-panel-local"
        aria-labelledby="remote-tab-local"
        hidden={tab !== 'local'}
      >
      <div className="settings-section-card settings-row-card">
        <div className="settings-card-row remote-header">
          <div className="remote-heading">
            <h3>Local MCP and RPC</h3>
            <p>Connect MCP and RPC clients on this computer.</p>
          </div>
          <label className="remote-switch">
            <input
              className="toggle"
              type="checkbox"
              checked={state.enabled}
              disabled={busy}
              onChange={(event) => mutate(() => window.chatApp.remote.save({
                enabled: event.target.checked,
                port: Number(port),
              }))}
            />
            <strong>{state.enabled ? 'On' : 'Off'}</strong>
          </label>
        </div>

        {state.startError && (
          <div className="remote-start-warning" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{state.startError}</span>
          </div>
        )}

        <div className="settings-card-row">
          <div className="remote-row-copy">
            <strong>Port</strong>
            <span>Changes are applied when you leave the field.</span>
          </div>
          <input
            className="input remote-port-input"
            type="number"
            min="1"
            max="65535"
            aria-label="Remote MCP and RPC port"
            value={port}
            disabled={busy}
            onChange={(event) => setPort(event.target.value)}
            onBlur={() => {
              if (port !== String(state.port)) {
                mutate(() => window.chatApp.remote.save({
                  enabled: state.enabled,
                  port: Number(port),
                }));
              }
            }}
          />
        </div>

        <div className="settings-card-row">
          <div className="remote-row-copy">
            <strong>Server status</strong>
            <span className={state.running ? 'remote-status running' : 'remote-status'}>
              <i aria-hidden="true" />
              {state.running ? 'Listening' : 'Not listening'}
            </span>
          </div>
        </div>

      </div>
      </section>

      <section
        role="tabpanel"
        id="remote-panel-workspace"
        aria-labelledby="remote-tab-workspace"
        hidden={tab !== 'workspace'}
      >
      <section className="settings-section-card settings-row-card" aria-labelledby="aivax-remote-heading">
        <div className="settings-card-row remote-header">
          <div className="remote-heading">
            <h3 id="aivax-remote-heading">AIVAX Remote</h3>
            <p>Access this device through your AIVAX account.</p>
          </div>
          <label className="remote-switch">
            <input
              className="toggle"
              type="checkbox"
              aria-label="AIVAX Remote MCP and RPC bridge"
              checked={state.relayEnabled}
              disabled={busy}
              onChange={(event) => mutate(() => window.chatApp.remote.save({
                relayEnabled: event.target.checked,
              }))}
            />
            <strong>{state.relayEnabled ? 'On' : 'Off'}</strong>
          </label>
        </div>
        <div className="settings-card-row">
          <div className="remote-row-copy">
            <span role="status">
              {{
                stopped: 'Inactive',
                unauthorized: 'Unavailable',
                connecting: 'Connecting...',
                connected: 'Connected',
                reconnecting: 'Connecting...',
                error: 'Unavailable',
              }[state.relay?.status ?? 'stopped']}
            </span>
            <span>Device ID: {state.relayDeviceId}</span>
          </div>
        </div>
        <div className="settings-card-row">
            <div className="remote-row-copy" aria-labelledby="remote-connect-heading">
              <strong id="remote-connect-heading">How to connect</strong>
              <div className="remote-row-copy">
                <strong>With an AIVAX API key</strong>
                {state.relay?.mcpUrl && <span>MCP URL: {state.relay.mcpUrl}</span>}
                <span>Authenticate with your AIVAX bearer token.</span>
                <strong>With an MCP instance key</strong>
                <span>Public MCP URL: {REMOTE_MCP_PUBLIC_URL}</span>
                <span>Manage MCP instance keys in Manage Keys.</span>
                <span>Pass instanceKey with every tool call: instanceId@key.</span>
                <span>Instance ID: {state.instanceId}</span>
                {state.relay?.status === 'unauthorized' && <span>Reconnect your AIVAX account.</span>}
                {state.relay?.error && <span>Diagnostic: {state.relay.error}</span>}
              </div>
            </div>
        </div>
      </section>
      </section>

      <section
        role="tabpanel"
        id="remote-panel-keys"
        aria-labelledby="remote-tab-keys"
        hidden={tab !== 'keys'}
      >
      <div className="settings-section-card settings-row-card">
        <div className="settings-card-row">
          <div className="remote-row-copy">
            <strong>API keys</strong>
            <span>Keys authenticate local MCP and RPC clients; the public MCP URL uses their MCP instance keys.</span>
          </div>
        </div>

        {state.apiKeys.map((key) => (
          <div className="settings-card-row" key={key.id}>
            <div className="remote-row-copy">
              <strong>
                {key.label || 'API key'}
                {key.expired && <span className="remote-key-expired">Expired</span>}
              </strong>
              <span>
                Created {new Date(key.createdAt).toLocaleString()}
                {' · '}
                {key.expiresAt ? `Expires ${new Date(key.expiresAt).toLocaleString()}` : 'No expiration'}
              </span>
              {copied?.id === key.id && (
                <span role="status">Copied {copied.kind === 'instance' ? 'MCP instance key' : 'API key'}</span>
              )}
            </div>
            <div
              className="remote-key-menu"
              ref={openMenuId === key.id ? keyMenuRef : undefined}
            >
              <button
                className="icon-button tiny"
                type="button"
                aria-haspopup="menu"
                aria-expanded={openMenuId === key.id}
                aria-label={`API key actions for ${key.label || 'API key'}`}
                disabled={busy}
                onClick={() => setOpenMenuId(openMenuId === key.id ? null : key.id)}
              >
                <MoreVertical size={14} />
              </button>
              <Presence when={openMenuId === key.id}>{() => (
                <DropdownMenu role="menu" aria-label="API key actions">
                  <DropdownMenuItem
                    icon={<Copy size={14} />}
                    role="menuitem"
                    onClick={async () => {
                      const result = await mutate(() => window.chatApp.remote.copyKey(key.id));
                      if (result?.copied) setCopied({ id: key.id, kind: 'api' });
                    }}
                  >
                    Copy API key
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    icon={<KeyRound size={14} />}
                    role="menuitem"
                    onClick={async () => {
                      const result = await mutate(() => window.chatApp.remote.copyInstanceKey(key.id));
                      if (result?.copied) setCopied({ id: key.id, kind: 'instance' });
                    }}
                  >
                    Copy MCP instance key
                  </DropdownMenuItem>
                  <hr className="dropdown-menu-divider" />
                  <DropdownMenuItem
                    icon={<Trash2 size={14} />}
                    role="menuitem"
                    className="danger"
                    onClick={() => mutate(() => window.chatApp.remote.removeKey(key.id))}
                  >
                    Delete
                  </DropdownMenuItem>
                </DropdownMenu>
              )}</Presence>
            </div>
          </div>
        ))}

        {state.apiKeys.length === 0 && (
          <div className="remote-keys-empty">No API keys yet.</div>
        )}

        <form
          className="settings-card-row remote-key-create"
          onSubmit={async (event) => {
            event.preventDefault();
            const label = newKeyLabel.trim();
            if (!label) {
              setError('Enter a name for the new API key.');
              return;
            }
            const expiresAt = newKeyExpires ? new Date(newKeyExpires).toISOString() : null;
            const created = await mutate(() => window.chatApp.remote.createKey({ label, expiresAt }));
            if (created !== null) {
              setNewKeyLabel('');
              setNewKeyExpires('');
            }
          }}
        >
          <div className="remote-row-copy">
            <strong>New API key</strong>
            <span>Expiration is optional. New keys are 6 characters (a–z, 0–9); existing keys keep working.</span>
          </div>
          <div className="remote-create-inputs">
            <input
              className="input remote-create-input"
              type="text"
              placeholder="Key name"
              aria-label="API key name"
              value={newKeyLabel}
              disabled={busy}
              onChange={(event) => setNewKeyLabel(event.target.value)}
            />
            <input
              className="input remote-create-input"
              type="datetime-local"
              aria-label="API key expiration (optional)"
              value={newKeyExpires}
              disabled={busy}
              onChange={(event) => setNewKeyExpires(event.target.value)}
            />
            <button className="button primary" type="submit" disabled={busy}>
              <Plus size={14} />
              Create API key
            </button>
          </div>
        </form>
      </div>

      <div className="settings-section-card settings-row-card">
        <div className="settings-card-row">
          <div className="remote-row-copy">
            <strong>Instance keys · Reserved credentials</strong>
            <span>These secrets allow remote control of Avi. Share only with trusted clients.</span>
          </div>
          <button
            className="button"
            type="button"
            aria-expanded={credentialsOpen}
            aria-controls="remote-instance-credentials"
            disabled={busy}
            onClick={() => {
              setCredentialsOpen(!credentialsOpen);
              setRevealedKey(null);
            }}
          >
            {credentialsOpen ? 'Hide credentials' : 'Manage credentials'}
          </button>
        </div>
        {credentialsOpen && (
          <div id="remote-instance-credentials">
            {state.apiKeys.map((key) => (
              <div className="settings-card-row" key={key.id}>
                <div className="remote-row-copy">
                  <strong>{key.label || 'API key'}</strong>
                  <span>{revealedKey?.id === key.id ? revealedKey.value : '••••••••••••••••'}</span>
                </div>
                <div className="remote-create-inputs">
                  <button
                    className="button"
                    type="button"
                    disabled={busy}
                    aria-label={`${revealedKey?.id === key.id ? 'Hide' : 'Show'} instance key for ${key.label || 'API key'}`}
                    onClick={async () => {
                      if (revealedKey?.id === key.id) {
                        setRevealedKey(null);
                        return;
                      }
                      const result = await mutate(() => window.chatApp.remote.revealInstanceKey(key.id));
                      if (result) setRevealedKey({ id: key.id, value: result.value });
                    }}
                  >
                    {revealedKey?.id === key.id ? 'Hide' : 'Show'}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy}
                    aria-label={`Rotate instance key for ${key.label || 'API key'}`}
                    onClick={() => {
                      if (!window.confirm('Rotate this instance key? The old instance key and its local API key will stop authenticating new requests. Update every client using them. Existing connections and running actions are not cancelled.')) return;
                      mutate(() => window.chatApp.remote.rotateKey(key.id));
                    }}
                  >
                    Rotate
                  </button>
                </div>
              </div>
            ))}
            {state.apiKeys.length === 0 && <div className="remote-keys-empty">Create an API key above to obtain an instance key.</div>}
          </div>
        )}
      </div>

      <p className="remote-footnote">
        Instance keys stay hidden until explicitly revealed. Rotation preserves the key name and expiration.
      </p>
      </section>
      {error && <div className="settings-context-error" role="alert">{error}</div>}
    </section>
  );
}
