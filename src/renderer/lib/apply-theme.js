import { localPreferences } from './local-preferences.js';
import { THEMES_STORAGE_KEY, getTheme } from './themes.js';

const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function readStoredAppearance() {
  try {
    const raw = localPreferences.getItem(THEMES_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function readAppearance() {
  const stored = readStoredAppearance();
  const themeId = getTheme(stored.themeId).id;
  const scheme = ['light', 'dark', 'system'].includes(stored.scheme) ? stored.scheme : 'system';
  const backgroundFile = /^chat-background\.(gif|jpe?g|png|webp)$/.test(stored.backgroundFile)
    ? stored.backgroundFile
    : null;
  const backgroundFit = ['cover', 'fit', 'none'].includes(stored.backgroundFit)
    ? stored.backgroundFit
    : 'cover';
  const backgroundPosition = ['centered', 'right', 'left'].includes(stored.backgroundPosition)
    ? stored.backgroundPosition
    : 'centered';
  const backgroundBlendMode = [
    'normal',
    'multiply',
    'screen',
    'overlay',
    'darken',
    'lighten',
    'color-dodge',
    'color-burn',
    'hard-light',
    'soft-light',
    'difference',
    'exclusion',
    'hue',
    'saturation',
    'color',
    'luminosity',
  ].includes(stored.backgroundBlendMode)
    ? stored.backgroundBlendMode
    : 'screen';
  const storedOpacity = Number(stored.backgroundOpacity);
  const backgroundOpacity = Number.isFinite(storedOpacity)
    ? Math.max(0.05, Math.min(0.8, storedOpacity))
    : 0.2;
  return {
    themeId,
    scheme,
    backgroundFile,
    backgroundFit,
    backgroundPosition,
    backgroundBlendMode,
    backgroundOpacity,
  };
}

export function saveAppearance(appearance) {
  localPreferences.setItem(THEMES_STORAGE_KEY, JSON.stringify(appearance));
}

export function resolvedScheme(scheme) {
  return scheme === 'system' ? (systemDarkQuery.matches ? 'dark' : 'light') : scheme;
}

export function applyTheme({ themeId, scheme }) {
  const root = document.documentElement;
  const theme = getTheme(themeId);
  root.setAttribute('data-theme', theme.id);
  root.setAttribute('data-color-scheme', resolvedScheme(scheme));

  let style = document.getElementById('avi-plugin-theme');
  if (!style && theme.css) {
    style = document.createElement('style');
    style.id = 'avi-plugin-theme';
    document.head.append(style);
  }
  if (style) style.textContent = theme.css ?? '';
}

// Chromium can skip the media query change event while the window is hidden or in the
// background, so focus and visibility changes also recheck the current system scheme.
export function onSystemSchemeChange(listener) {
  let dark = systemDarkQuery.matches;
  const handler = () => {
    if (systemDarkQuery.matches === dark) return;
    dark = systemDarkQuery.matches;
    listener(dark);
  };

  systemDarkQuery.addEventListener('change', handler);
  window.addEventListener('focus', handler);
  document.addEventListener('visibilitychange', handler);

  return () => {
    systemDarkQuery.removeEventListener('change', handler);
    window.removeEventListener('focus', handler);
    document.removeEventListener('visibilitychange', handler);
  };
}
