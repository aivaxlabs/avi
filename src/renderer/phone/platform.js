// 2026-12-26: A narrow desktop, touch laptop or tablet should retain the desktop shell. Orientation is not device identity.
export function isPhoneDevice({ userAgent, userAgentData }) {
  if (/iPad|Tablet|Electron\//i.test(userAgent)) return false;
  return userAgentData?.mobile === true || /iPhone|iPod|Android.*\bMobile\b/i.test(userAgent);
}

function syncViewport() {
  const viewport = window.visualViewport;
  if (viewport && viewport.scale !== 1) return;
  const root = document.documentElement;
  const height = viewport?.height ?? window.innerHeight;
  root.style.setProperty('--phone-height', `${height}px`);
  root.style.setProperty('--phone-top', `${viewport?.offsetTop ?? 0}px`);
  root.toggleAttribute('data-keyboard', window.innerHeight - height > 120);
}

function watchWorker(registration) {
  function check() {
    if (registration.waiting && registration.active) {
      document.documentElement.dataset.phoneUpdate = 'ready';
      window.dispatchEvent(new Event('avi:phone-update'));
    }
  }
  function watchInstall() {
    registration.installing?.addEventListener('statechange', check);
    check();
  }
  registration.addEventListener('updatefound', watchInstall);
  watchInstall();
}

export function preparePhone() {
  const root = document.documentElement;
  root.dataset.phone = '';
  document.querySelector('meta[name="viewport"]').content += ', viewport-fit=cover';
  document.head.append(
    Object.assign(document.createElement('link'), { rel: 'manifest', href: '/desktop/manifest.webmanifest' }),
    Object.assign(document.createElement('link'), { rel: 'apple-touch-icon', href: '/desktop/assets/avi-touch.png' }),
    Object.assign(document.createElement('meta'), { name: 'apple-mobile-web-app-title', content: 'Avi' }),
  );
  const theme = document.createElement('meta');
  theme.name = 'theme-color';
  const syncTheme = () => {
    theme.content = getComputedStyle(root).getPropertyValue('--background-1').trim() || '#fafafa';
  };
  document.head.append(theme);
  new MutationObserver(syncTheme).observe(root, { attributeFilter: ['data-color-scheme', 'data-theme'] });
  syncTheme();
  syncViewport();
  window.addEventListener('resize', syncViewport);
  window.visualViewport?.addEventListener('resize', syncViewport);
  window.visualViewport?.addEventListener('scroll', syncViewport);
  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/desktop/sw.js', { scope: '/desktop/', updateViaCache: 'none' })
      .then(watchWorker)
      .catch(() => console.warn('Offline launch is unavailable. Avi can still be used online.'));
  }
}
