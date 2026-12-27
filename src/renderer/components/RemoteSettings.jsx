import {
  AlertTriangle,
  Copy,
  KeyRound,
  MoreVertical,
  Plus,
  QrCode,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { browserSessionDays } from '../../shared/browser-session.js';
import { encodeQrSvg } from '../lib/qr-code.js';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { Presence } from './Overlay.jsx';

const OPENCODE_CUSTOM_URL_KEY = 'avi.remote.opencodeCustomUrl';
const REMOTE_TABS = [
  ['local', 'Local'],
  ['browser', 'Browser'],
  ['keys', 'Manage Keys'],
  ['avi-app', 'Avi App'],
  ['opencode', 'OpenCode'],
];

function normalizeOpenCodeUrl(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function formatCountdown(seconds) {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function PairingQr({ image, label }) {
  return (
    <div className="remote-opencode-qr-box">
      <svg
        className="remote-opencode-qr-svg"
        viewBox={`0 0 ${image.size} ${image.size}`}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges"
      >
        <rect width={image.size} height={image.size} fill="#ffffff" />
        <path d={image.path} fill="#000000" />
      </svg>
    </div>
  );
}

const AVI_ORIGIN_KEY = 'avi.remote.aviAppOrigin';

function AviAppCode({ pairing, origin }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= pairing.expiresAt) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [pairing]);

  const remaining = Math.ceil((pairing.expiresAt - now) / 1000);
  return (
    <div className="settings-card-row remote-opencode-qr-row">
      {remaining > 0 && <PairingQr image={pairing.image} label="Avi App pairing QR code" />}
      <div className="remote-opencode-qr-details">
        <strong role="timer" aria-live="off">
          {remaining > 0 ? `Expires in ${formatCountdown(remaining)}` : 'Code expired'}
        </strong>
        <span>Scan with Avi App. Generate a new code for each phone.</span>
        <span className="remote-opencode-code">{origin}</span>
      </div>
    </div>
  );
}

function aviAppOrigin(address) {
  const trimmed = address.trim();
  if (!/^https:\/\/[^/?#@\\\s]+\/?$/i.test(trimmed)) return null;
  return URL.parse(trimmed)?.origin;
}

function AviAppPairing({ state }) {
  const [address, setAddress] = useState(() => {
    try {
      return window.localStorage.getItem(AVI_ORIGIN_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const keys = state.apiKeys.filter((key) => !key.expired);
  const [keyId, setKeyId] = useState(keys[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pairing, setPairing] = useState(null);
  const origin = aviAppOrigin(address);

  async function generate() {
    setBusy(true);
    setError('');
    setPairing(null);
    try {
      const { code, expiresAt } = await window.chatApp.remote.createAviAppPairing(keyId);
      const payload = JSON.stringify({ type: 'avi-app', version: 1, origin, code });
      const image = encodeQrSvg(payload, 4);
      setPairing({ image, expiresAt });
      try {
        window.localStorage.setItem(AVI_ORIGIN_KEY, origin);
      } catch {
        setError('Could not remember this tunnel. You can still scan the QR code.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-section-card settings-row-card">
      <div className="settings-card-row remote-header">
        <div className="remote-heading">
          <h3>Pair Avi App</h3>
          <p>Forward /rpc and /rpc/*, including WebSockets, to 127.0.0.1:{state.port}. Set the upstream Host to 127.0.0.1.</p>
        </div>
      </div>
      <div className="settings-card-row">
        <div className="remote-row-copy">
          <strong>HTTPS tunnel</strong>
          <span>Enter the origin without a path, credentials or query.</span>
        </div>
        <input
          className="input remote-opencode-url-input"
          type="url"
          aria-label="Avi App HTTPS tunnel"
          placeholder="https://your-tunnel.example"
          aria-invalid={Boolean(address.trim() && !origin)}
          value={address}
          disabled={busy}
          onChange={(event) => {
            setAddress(event.target.value);
            setError('');
            setPairing(null);
          }}
        />
      </div>
      <div className="settings-card-row">
        <div className="remote-row-copy">
          <strong>Remote API key</strong>
          <span>Rotate or delete this key to disconnect linked phones. The key stays on this desktop.</span>
        </div>
        <select
          className="select"
          aria-label="Avi App Remote API key"
          disabled={busy || !keys.length}
          value={keyId}
          onChange={(event) => {
            setKeyId(event.target.value);
            setPairing(null);
            setError('');
          }}
        >
          {!keys.length && <option value="">No active key</option>}
          {keys.map((key) => <option key={key.id} value={key.id}>{key.label}</option>)}
        </select>
      </div>
      <div className="settings-card-row remote-opencode-pair-row">
        <div className="remote-row-copy">
          <strong>QR code pairing</strong>
          {!state.running ? <span>Turn on Remote Control in Local first.</span>
            : <span>Single use within 5 minutes. RPC access lasts up to 30 days.</span>}
        </div>
        <button className="button" type="button" disabled={busy || !origin || !keyId || !state.running} onClick={generate}>
          <QrCode size={14} aria-hidden="true" />
          {busy ? 'Generating...' : pairing ? 'Refresh pairing code' : 'Generate pairing code'}
        </button>
      </div>
      {error && <div className="remote-start-warning" role="alert">{error}</div>}
      {pairing && <AviAppCode key={pairing.expiresAt} pairing={pairing} origin={origin} />}
    </div>
  );
}

function BrowserSessions({ browser, busy, onRevoke }) {
  return (
    <div className="settings-card-row">
      <span>Paired sessions: {browser?.sessions ?? 0}</span>
      <button type="button" className="button danger" disabled={busy || !(browser?.sessions || browser?.pendingUntil)}
        onClick={onRevoke}>Revoke all browser access</button>
    </div>
  );
}

function BrowserPairing({ state, onState }) {
  const [address, setAddress] = useState('');
  const [pairing, setPairing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const origin = address.trim() ? aviAppOrigin(address) : `http://127.0.0.1:${state.port}`;
  const url = origin && `${origin}/desktop/`;
  async function perform(action) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-section-card settings-row-card">
      <div className="settings-card-row remote-header">
        <div className="remote-heading">
          <h3>Use Avi in a browser</h3>
          {state.browserFullAccess && <p role="alert">Dangerous full access is enabled. Browsers paired in this mode can read saved credentials, install plugins and grant remote access.</p>}
          <p>Pair only your own trusted browser. It can read chats and files, run tools and approve changes on this computer for up to {browserSessionDays} days, even after restarting Avi.</p>
        </div>
      </div>
      <div className="settings-card-row">
        <label className="remote-row-copy" htmlFor="browser-origin">
          <strong>HTTPS tunnel (optional)</strong>
          <span>Leave blank for this computer. For remote access, forward /desktop/* including WebSockets.</span>
        </label>
        <input className="input remote-opencode-url-input" type="url" id="browser-origin"
          placeholder="https://your-tunnel.example" value={address} disabled={busy}
          aria-invalid={!origin} onChange={(event) => { setAddress(event.target.value); setPairing(null); }} />
      </div>
      <div className="settings-card-row">
        <div className="remote-row-copy">
          <strong>Browser address</strong>
          <span>{!state.running ? 'Turn on Remote Control in Local first.' : url || 'Enter an HTTPS origin without a path.'}</span>
        </div>
        <button type="button" className="button" disabled={!state.running || busy || !url}
          onClick={() => perform(() => window.chatApp.app.openExternal(url))}>Open in browser</button>
      </div>
      <div className="settings-card-row">
        <div className="remote-row-copy">
          <strong>Pairing code</strong>
          <span>Single use, valid for five minutes. Generating another code replaces the last one.</span>
        </div>
        <button type="button" className="button primary" disabled={busy || !state.running || !origin}
          onClick={() => perform(async () => {
            const next = await window.chatApp.remote.pairBrowser(origin);
            setPairing(next);
            setCopied(false);
            onState(await window.chatApp.remote.state());
          })}>Generate code</button>
      </div>
      {pairing && state.browser?.pendingUntil === pairing.expiresAt && (
        <div className="settings-card-row">
          <input className="input" aria-label="One-time pairing code" readOnly value={pairing.code} />
          <button type="button" className="button" disabled={busy} onClick={() => perform(async () => {
            await navigator.clipboard.writeText(pairing.code);
            setCopied(true);
          })}>{copied ? 'Copied' : 'Copy code'}</button>
        </div>
      )}
      <BrowserSessions browser={state.browser} busy={busy} onRevoke={() => perform(async () => {
        onState(await window.chatApp.remote.revokeBrowsers());
        setPairing(null);
      })} />
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function RemoteSettings() {
  if (!window.chatApp.isWeb) return <DesktopRemoteSettings />;
  return (
    <>
      <div className="settings-section-card settings-row-card">
        <div className="settings-card-row">
          <span>{window.chatApp.browserFullAccess ? 'Full administrator access. This browser can manage credentials and remote access.' : 'Connected to Avi Desktop. Manage access on the computer running Avi.'}</span>
          <button className="button" type="button" onClick={() => window.chatApp.remote.disconnect()}>Disconnect</button>
        </div>
      </div>
      {window.chatApp.browserFullAccess && <DesktopRemoteSettings />}
    </>
  );
}

function DesktopRemoteSettings() {
  const [state, setState] = useState(null);
  const [port, setPort] = useState('18992');
  const [tab, setTab] = useState('local');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(null);
  const [openMenuId, setOpenMenuId] = useState(null);
  const keyMenuRef = useRef(null);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyExpires, setNewKeyExpires] = useState('');
  const [error, setError] = useState('');
  const [openCodeCustomUrl, setOpenCodeCustomUrl] = useState(() => {
    try {
      return window.localStorage.getItem(OPENCODE_CUSTOM_URL_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [openCodeTarget, setOpenCodeTarget] = useState(() => {
    try {
      return window.localStorage.getItem(OPENCODE_CUSTOM_URL_KEY) ? 'tunnel' : 'local';
    } catch {
      return 'local';
    }
  });
  const [pairing, setPairing] = useState(null);
  const [pairingNow, setPairingNow] = useState(() => Date.now());
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState('');
  const [pairingCopied, setPairingCopied] = useState('');

  const pairingExpiresAt = pairing?.expiresAt ?? 0;
  useEffect(() => {
    if (!pairingExpiresAt) return undefined;
    const timer = setInterval(() => {
      const now = Date.now();
      setPairingNow(now);
      if (now >= pairingExpiresAt) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [pairingExpiresAt]);

  const openCodeLocalUrl = state ? `http://127.0.0.1:${state.port}` : '';
  const normalizedCustomUrl = normalizeOpenCodeUrl(openCodeCustomUrl);
  const tunnelUrl = normalizedCustomUrl ? new URL(normalizedCustomUrl) : null;
  const tunnelOrigin = tunnelUrl?.pathname === '/' ? tunnelUrl.origin : null;
  const activeOpenCodeUrl = openCodeTarget === 'local'
    ? openCodeLocalUrl
    : tunnelOrigin ?? normalizedCustomUrl;
  const pairingOrigin = openCodeTarget === 'tunnel' && tunnelUrl?.protocol === 'https:' ? tunnelOrigin : null;
  const pairingRemainingSeconds = pairing
    ? Math.max(0, Math.ceil((pairing.expiresAt - pairingNow) / 1000))
    : 0;
  const pairingExpired = Boolean(pairing && pairingRemainingSeconds <= 0);
  const openCodeQrPayload = pairing && !pairingExpired && pairingOrigin
    ? JSON.stringify({ code: pairing.code, urls: [pairingOrigin], name: 'Avi' })
    : '';
  const openCodePairingLink = pairing && !pairingExpired && pairingOrigin
    ? `${pairingOrigin}/auth/connect/${pairing.code}`
    : '';
  const openCodeQrSvg = useMemo(() => {
    if (!openCodeQrPayload) return null;
    try {
      return encodeQrSvg(openCodeQrPayload, 4);
    } catch {
      return null;
    }
  }, [openCodeQrPayload]);

  async function generateOpenCodePairing() {
    setPairingBusy(true);
    setPairingError('');
    setPairingCopied('');
    try {
      const result = await window.chatApp.remote.createOpenCodePairing();
      setPairing(result);
      setPairingNow(Date.now());
    } catch (nextError) {
      setPairingError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setPairingBusy(false);
    }
  }

  async function copyOpenCodeText(kind, value) {
    if (!value) return;
    setPairingError('');
    try {
      await navigator.clipboard.writeText(value);
      setPairingCopied(kind);
    } catch {
      setPairingError('Could not copy to clipboard.');
    }
  }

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
            <p>{state.enabledOverridden ? 'Remote Control is set by a startup flag for this launch.' : 'Connect MCP and RPC clients on this computer.'}</p>
          </div>
          <label className="remote-switch">
            <input
              className="toggle"
              type="checkbox"
              checked={state.enabled}
              disabled={busy || state.enabledOverridden}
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
            <span>{state.portOverridden ? 'The port is set by a startup flag for this launch.' : 'Changes are applied when you leave the field.'}</span>
          </div>
          <input
            className="input remote-port-input"
            type="number"
            min="1"
            max="65535"
            aria-label="Remote MCP and RPC port"
            value={port}
            disabled={busy || state.portOverridden}
            onChange={(event) => setPort(event.target.value)}
            onBlur={() => {
              if (port !== String(state.port)) {
                mutate(() => window.chatApp.remote.save({ port: Number(port) }));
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
        id="remote-panel-keys"
        aria-labelledby="remote-tab-keys"
        hidden={tab !== 'keys'}
      >
      <div className="settings-section-card settings-row-card">
        <div className="settings-card-row">
          <div className="remote-row-copy">
            <strong>API keys</strong>
            <span>Keys authenticate local MCP and RPC clients.</span>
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
                <span role="status">Copied API key</span>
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
                      const result = await mutate(() => window.chatApp.remote.rotateKey(key.id));
                      if (result) setCopied(null);
                    }}
                  >
                    Rotate API key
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

      <p className="remote-footnote">
        API keys are shown only when copied. Rotation preserves the key name and expiration.
      </p>
      </section>
      <section
        role="tabpanel"
        id="remote-panel-browser"
        aria-labelledby="remote-tab-browser"
        hidden={tab !== 'browser'}
      >
        {state.browserEnabled === false ? <p>Disabled by --no-remote-browser.</p> : tab === 'browser' && <BrowserPairing state={state} onState={setState} />}
      </section>
      <section
        role="tabpanel"
        id="remote-panel-avi-app"
        aria-labelledby="remote-tab-avi-app"
        hidden={tab !== 'avi-app'}
      >
        {tab === 'avi-app' && <AviAppPairing state={state} />}
      </section>
      {tab === 'opencode' && state.openCodeEnabled === false && <p>Disabled by --no-remote-opencode.</p>}
      <section
        role="tabpanel"
        id="remote-panel-opencode"
        aria-labelledby="remote-tab-opencode"
        hidden={tab !== 'opencode' || state.openCodeEnabled === false}
      >
        <div className="settings-section-card settings-row-card">
          <div className="settings-card-row remote-header">
            <div className="remote-heading">
              <h3>OpenCode V2 transport</h3>
              <p>Pair OpenCode V2 clients via QR code or connect manually using Basic Auth.</p>
            </div>
          </div>

          <div className="settings-card-row">
            <div className="remote-row-copy">
              <strong>Connection address</strong>
              <span>Choose the URL that your phone or OpenCode client can reach.</span>
            </div>
            <select
              className="select"
              aria-label="OpenCode connection address type"
              value={openCodeTarget}
              disabled={pairingBusy}
              onChange={(event) => {
                setOpenCodeTarget(event.target.value);
                setPairing(null);
                setPairingError('');
                setPairingCopied('');
              }}
            >
              <option value="tunnel">Custom URL / Tunnel</option>
              <option value="local">Local loopback</option>
            </select>
          </div>

          {openCodeTarget === 'tunnel' && (
            <div className="settings-card-row">
              <div className="remote-row-copy">
                <strong>Tunnel or proxy URL</strong>
                <span>For phone pairing, enter only the HTTPS origin with no path; the tunnel must forward root /api and /auth routes to Avi.</span>
              </div>
              <input
                className="input remote-opencode-url-input"
                type="url"
                placeholder="https://your-tunnel.example"
                aria-label="OpenCode tunnel or proxy URL"
                aria-invalid={Boolean(openCodeCustomUrl.trim() && !normalizedCustomUrl)}
                value={openCodeCustomUrl}
                disabled={pairingBusy}
                onChange={(event) => {
                  const next = event.target.value;
                  setOpenCodeCustomUrl(next);
                  setPairing(null);
                  setPairingError('');
                  setPairingCopied('');
                  try {
                    window.localStorage.setItem(OPENCODE_CUSTOM_URL_KEY, next);
                  } catch {}
                }}
              />
            </div>
          )}

          {!state.running && (
            <div className="remote-start-warning" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>Local Remote Control is not listening. Turn it on under Local before connecting.</span>
            </div>
          )}

          <div className="settings-card-row remote-opencode-pair-row">
            <div className="remote-row-copy">
              <strong>QR code pairing</strong>
              <span>{pairingOrigin ? 'Single use · Expires after 5 minutes'
                : 'Phone pairing requires an HTTPS tunnel at the origin.'}</span>
              {pairingOrigin && <span className="remote-opencode-code">{pairingOrigin}</span>}
            </div>
            <button
              className="button primary"
              type="button"
              disabled={
                pairingBusy || !pairingOrigin || !state.running ||
                !state.apiKeys.some((key) => !key.expired)
              }
              onClick={generateOpenCodePairing}
            >
              {pairing ? <RefreshCw size={14} aria-hidden="true" /> : <QrCode size={14} aria-hidden="true" />}
              {pairingBusy ? 'Generating...' : pairing ? 'Refresh pairing code' : 'Generate pairing code'}
            </button>
          </div>

          {!state.apiKeys.some((key) => !key.expired) && (
            <div className="remote-keys-empty">No active Remote API key.</div>
          )}

          {pairingError && (
            <div className="remote-start-warning" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{pairingError}</span>
            </div>
          )}

          {pairing && pairingOrigin && (
            <div className="settings-card-row remote-opencode-qr-row">
              {openCodeQrSvg ? (
                <PairingQr image={openCodeQrSvg} label="OpenCode V2 pairing QR code" />
              ) : (
                <div className="remote-opencode-qr-expired">
                  <span>Pairing code expired. Generate a new QR code to pair another device.</span>
                </div>
              )}

              <div className="remote-opencode-qr-details">
                <strong role="timer" aria-live="off">
                  {pairingExpired
                    ? 'Code expired'
                    : `Expires in ${formatCountdown(pairingRemainingSeconds)}`}
                </strong>
                <span>Single-use code · Direct tunnels return a 30-day session token.</span>
                <div className="remote-create-inputs">
                  <button
                    className="button"
                    type="button"
                    disabled={!openCodeQrPayload}
                    onClick={() => copyOpenCodeText('payload', openCodeQrPayload)}
                  >
                    <Copy size={14} aria-hidden="true" />
                    Copy QR JSON
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={!openCodePairingLink}
                    onClick={() => copyOpenCodeText('link', openCodePairingLink)}
                  >
                    <Copy size={14} aria-hidden="true" />
                    Copy pairing link
                  </button>
                </div>
                {pairingCopied && (
                  <span role="status">
                    {pairingCopied === 'payload'
                      ? 'Copied OpenCode QR payload'
                      : pairingCopied === 'link'
                        ? 'Copied one-time pairing link'
                        : 'Copied server URL'}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="settings-section-card settings-row-card">
          <div className="settings-card-row">
            <div className="remote-row-copy">
              <strong>Manual connection (Basic Auth)</strong>
              <span>Server URL: {activeOpenCodeUrl || 'Enter a valid http(s) URL above'}</span>
              <span>Username: opencode</span>
              <span>
                Password: Remote API key from Manage Keys
              </span>
            </div>
            <button
              className="button"
              type="button"
              disabled={!activeOpenCodeUrl}
              onClick={() => copyOpenCodeText('url', activeOpenCodeUrl)}
            >
              <Copy size={14} aria-hidden="true" />
              Copy URL
            </button>
          </div>
        </div>

        <p className="remote-footnote">
          Compatible with OpenCode V2 clients (official OpenCode app and V2 clients with QR pairing or Basic Auth). Unofficial V1-only clients without authentication will not prompt for credentials.
        </p>
      </section>
      {error && <div className="settings-context-error" role="alert">{error}</div>}
    </section>
  );
}
