export const customThemeFonts = Object.freeze([
  { id: 'system', label: 'System', stack: '"Segoe UI", system-ui, sans-serif' },
  { id: 'humanist', label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  { id: 'serif', label: 'Georgia', stack: 'Georgia, "Times New Roman", serif' },
  { id: 'mono', label: 'Monospace', stack: '"Cascadia Code", Consolas, ui-monospace, monospace' },
]);

export const customThemeNameLimit = 60;
export const defaultCustomTheme = Object.freeze({ name: '', font: 'system', accent: '#007e9c', contrast: 50 });

export function validateCustomTheme(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some((key) => !Object.hasOwn(defaultCustomTheme, key))) {
    throw new Error('Invalid theme settings.');
  }
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > customThemeNameLimit || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new Error(`Enter a theme name of up to ${customThemeNameLimit} characters.`);
  }
  if (!customThemeFonts.some((font) => font.id === input.font)) throw new Error('Choose a supported font.');
  if (typeof input.accent !== 'string' || !/^#[\da-f]{6}$/i.test(input.accent)) {
    throw new Error('Choose a valid accent color.');
  }
  if (!Number.isInteger(input.contrast) || input.contrast < 0 || input.contrast > 100) {
    throw new Error('Choose a contrast from 0 to 100.');
  }
  return { name, font: input.font, accent: input.accent.toLowerCase(), contrast: input.contrast };
}

function rgb(hex) {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
}

function mix(color, target, amount) {
  const other = rgb(target);
  return `#${rgb(color).map((channel, index) => (
    Math.round(channel + (other[index] - channel) * amount).toString(16).padStart(2, '0')
  )).join('')}`;
}

function luminance(color) {
  const [red, green, blue] = rgb(color).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function contrastRatio(first, second) {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function customThemeTokens(draft, scheme) {
  const dark = scheme === 'dark';
  const strength = draft.contrast / 100;
  const surface = dark ? '#15171a' : '#fafafc';
  const ink = dark ? '#ffffff' : '#000000';
  const inverse = dark ? '#101114' : '#ffffff';
  const raised = mix(surface, ink, 0.018 + strength * 0.04);
  const control = mix(surface, ink, 0.045 + strength * 0.07);
  const border = mix(surface, ink, 0.09 + strength * 0.16);
  let accent = draft.accent;
  for (let step = 1; contrastRatio(accent, control) < 4.5; step += 1) {
    accent = mix(draft.accent, ink, step / 100);
  }
  const tokens = {
    '--font-ui': customThemeFonts.find((font) => font.id === draft.font).stack,
    '--primary-color': accent,
    '--primary-color-opaque': `${accent}22`,
    '--link-color': accent,
    '--text-1': mix(surface, ink, 0.87 + strength * 0.11),
    '--text-2': mix(surface, ink, (dark ? 0.63 : 0.68) + strength * 0.20),
    '--text-3': mix(surface, ink, (dark ? 0.52 : 0.62) + strength * 0.18),
    '--text-4': mix(surface, ink, (dark ? 0.43 : 0.54) + strength * 0.17),
    '--text-5': inverse,
    '--background-0': dark ? '#0f1012' : '#ffffff',
    '--background-1': surface,
    '--background-2': raised,
    '--background-3': control,
    '--background-4': border,
    '--background-5': mix(surface, ink, 0.87 + strength * 0.11),
    '--item-hover': control,
    '--item-active': border,
    '--border-color': border,
    '--highlight-color': mix(surface, accent, 0.25),
    '--success-color': dark ? '#72c59c' : '#18794e',
    '--warn-color': dark ? '#ecb963' : '#8a5800',
    '--danger-color': dark ? '#ff8585' : '#b42332',
    '--git-ignored-status-color': dark ? '#a4a9b3' : '#626975',
    '--diff-removed-bg': dark ? '#3d2429' : '#ffebe9',
    '--diff-added-bg': dark ? '#1c382f' : '#dafbe1',
    '--diff-relative-margin-bg': `${ink}12`,
    '--prism-comment': dark ? '#a8aeb8' : '#57606a',
    '--prism-punctuation': dark ? '#c9d1d9' : '#57606a',
    '--prism-property': dark ? '#ffa657' : '#953800',
    '--prism-selector': dark ? '#7ee787' : '#116329',
    '--prism-operator': dark ? '#ff7b72' : '#b42332',
    '--prism-keyword': dark ? '#ff7b72' : '#b42332',
    '--prism-function': dark ? '#d2a8ff' : '#6f42c1',
    '--prism-string': dark ? '#a5d6ff' : '#0a3069',
    '--prism-number': dark ? '#79c0ff' : '#0550ae',
    '--prism-class': dark ? '#ffa657' : '#953800',
    '--control-background': control,
    '--control-background-hover': border,
    '--control-accent': accent,
    '--control-focus-ring': accent,
    '--control-primary-background': accent,
    '--control-primary-text': inverse,
  };
  for (const [index, opacity] of [82, 77, 52, 42, 32, 12].entries()) {
    tokens[`--background-transparent-${index}`] = `color-mix(in srgb, ${tokens[`--background-${index}`]} ${opacity}%, transparent)`;
  }
  return tokens;
}

export function buildCustomThemeCss(themeId, draft) {
  if (typeof themeId !== 'string' || !/^custom-theme-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(themeId)) {
    throw new Error('Invalid custom theme identifier.');
  }
  const validated = validateCustomTheme(draft);
  return ['light', 'dark'].map((scheme) => {
    const declarations = Object.entries(customThemeTokens(validated, scheme))
      .map(([token, value]) => `  ${token}: ${value};`)
      .join('\n');
    return `[data-theme="${themeId}"][data-color-scheme="${scheme}"] {\n${declarations}\n}`;
  }).join('\n\n');
}
