import React from 'react';
import { createRoot } from 'react-dom/client';
import { applyTheme, readAppearance } from './lib/apply-theme.js';
import App from './App.jsx';
import { KeyboardShortcuts } from './components/KeyboardShortcuts.jsx';
import QuickChatApp from './QuickChatApp.jsx';
import './styles.css';

applyTheme(readAppearance());

const WindowApp = !window.chatApp.isWeb && new URLSearchParams(window.location.search).get('window') === 'quick-chat'
  ? QuickChatApp
  : App;

document.documentElement.classList.toggle('quick-chat-window', WindowApp === QuickChatApp);

const root = createRoot(document.getElementById('root'), {
  onUncaughtError: (error, errorInfo) => {
    window.chatApp.diagnostics.reportReactFatal(
      `${error instanceof Error ? (error.stack || error.message) : String(error)}${errorInfo.componentStack ?? ''}`,
    );
  },
});
if (window.chatApp.isWeb) {
  window.addEventListener('avi:disconnected', () => root.unmount(), { once: true });
}
root.render(
  <React.StrictMode>
    <KeyboardShortcuts />
    <WindowApp />
  </React.StrictMode>,
);
