import { isPhoneDevice, preparePhone } from './phone/platform.js';

window.addEventListener('error', (event) => {
  window.chatApp?.diagnostics?.reportWindowError(event.error?.stack ?? event.error?.message ?? event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  window.chatApp?.diagnostics?.reportWindowRejection(event.reason?.stack ?? event.reason?.message ?? String(event.reason));
});

async function start() {
  if (!window.chatApp && location.pathname === '/desktop/') {
    if (isPhoneDevice(navigator)) preparePhone();
    const { connectBrowser } = await import('./WebConnection.jsx');
    await connectBrowser();
  }
  await import('./main.jsx');
}

start().catch((error) => {
  document.getElementById('root').textContent = 'Unable to start Avi. Reload this page to try again.';
  window.chatApp?.diagnostics?.reportWindowError(error);
});
