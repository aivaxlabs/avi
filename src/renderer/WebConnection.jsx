import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browserSessionDays } from '../shared/browser-session.js';
import { applyTheme, readAppearance } from './lib/apply-theme.js';
import { openDesktop } from './lib/web-transport.js';
import './styles.css';

const sessionKey = 'avi.desktop.session';
const phone = document.documentElement.hasAttribute('data-phone');
const installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function readSession() {
  try {
    const saved = localStorage.getItem(sessionKey);
    if (saved === null) return null;
    let session;
    try {
      session = JSON.parse(saved);
    } catch {
      localStorage.removeItem(sessionKey);
      return null;
    }
    if (typeof session?.token !== 'string' || !/^[\w-]{43}$/.test(session.token)
      || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now()) {
      localStorage.removeItem(sessionKey);
      return null;
    }
    return session;
  } catch {
    // 2026-12-26: Blocked site storage must not prevent pairing for the current page.
    return null;
  }
}

function forgetSession(token) {
  // 2026-12-26: Another tab may already have paired with a new session.
  if (readSession()?.token !== token) return;
  try {
    localStorage.removeItem(sessionKey);
  } catch {
    console.warn('Avi could not clear site storage. Clear this site’s data in your browser.');
  }
}

function PhoneMark() {
  return <img className="phone-mark" width="68" height="68" src="/desktop/assets/avi-192.png" alt="" />;
}

function ConnectionForm({ connect, initialError }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  async function submit(event) {
    event.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/desktop/pair', {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim() }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error('Check the address and code, or generate a new code in Avi Desktop.');
      const { token, expiresAt } = await response.json();
      setCode('');
      try {
        localStorage.setItem(sessionKey, JSON.stringify({ token, expiresAt }));
      } catch {
        console.warn('Avi cannot remember this session. Allow site storage to stay paired.');
      }
      await connect({ token, expiresAt });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }
  return (
    <main className="web-connection">
      <form onSubmit={submit} aria-busy={busy}>
        {phone && <PhoneMark />}
        <h1>{phone ? 'Connect to Avi' : 'Connect to Avi Desktop'}</h1>
        <p>{phone ? 'On your computer, go to Settings → Remote control → Browser and generate a code for this address.' : 'In Avi Desktop, open Settings → Remote control → Browser and generate a pairing code for this address.'}</p>
        <p>Only pair a trusted device. This browser stays paired for up to {browserSessionDays} days, even after you restart Avi.</p>
        <label htmlFor="browser-code">Pairing code</label>
        <input id="browser-code" className="input" type="password" autoComplete="one-time-code"
          autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
          placeholder={phone ? 'Paste your code' : undefined}
          value={code} disabled={busy} aria-invalid={Boolean(error)}
          onChange={(event) => { setCode(event.target.value); setError(''); }} />
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="button primary" disabled={busy || !code.trim()}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        {phone && !installed && window.isSecureContext && (
          <details>
            <summary>Add to Home Screen</summary>
            <p>{/iPhone|iPod/.test(navigator.userAgent)
              ? 'In Safari, tap Share → Add to Home Screen.'
              : 'Open the browser menu and choose Install app or Add to Home screen.'} Open Avi from its icon and pair there.</p>
          </details>
        )}
      </form>
    </main>
  );
}

const status = document.createElement('div');
status.className = 'web-connection-status';
status.setAttribute('role', 'status');

function showStatus(state) {
  if (!state) {
    status.remove();
    return;
  }
  if (!status.isConnected) document.body.append(status);
  const message = state === 'slow' ? 'Connection is slow' : 'Connection lost. Reconnecting…';
  if (status.textContent !== message) status.textContent = message;
}

function disconnected(unconfirmed) {
  window.dispatchEvent(new Event('avi:disconnected'));
  const notice = document.getElementById('root');
  createRoot(notice).render(
    <main className="web-connection">
      <section role="status">
        {phone && <PhoneMark />}
        {unconfirmed ? (
          <>
            <h1>Revocation not confirmed</h1>
            <p>Use Revoke all browser access in Avi Desktop before restarting Avi.</p>
          </>
        ) : (
          <>
            <h1>Session ended</h1>
            <p>Generate a new pairing code in Avi Desktop.</p>
          </>
        )}
        <button className="button primary" type="button" onClick={() => location.reload()}>
          Pair again
        </button>
      </section>
    </main>,
  );
}

export async function connectBrowser() {
  applyTheme(readAppearance());
  const saved = readSession();
  let error = '';
  if (saved) {
    try {
      window.chatApp = await openDesktop(saved, disconnected, forgetSession, showStatus);
      return;
    } catch (failure) {
      error = failure.message;
    }
  }
  await new Promise((resolve) => {
    const root = createRoot(document.getElementById('root'));
    async function connect(credential) {
      window.chatApp = await openDesktop(credential, disconnected, forgetSession, showStatus);
      root.unmount();
      resolve();
    }
    root.render(<ConnectionForm connect={connect} initialError={error} />);
  });
}
