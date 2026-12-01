import assert from 'node:assert/strict';
import Color from 'colorjs.io';

const primaries = {
  'absolute light': '#c96442',
  'absolute dark': '#e08a67',
  'axion light': '#0097b9',
  'axion dark': '#3adbff',
  'catppuccin light': '#8839ef',
  'catppuccin dark': '#cba6f7',
  'code light': '#0069cc',
  'code dark': '#3994bc',
  'darcula light': '#2470b3',
  'darcula dark': '#589df6',
  'github light': '#0969da',
  'github dark': '#2f81f7',
  'goblin light': '#0169cc',
  'goblin dark': '#0169cc',
  'monokai light': '#a6e22e',
  'monokai dark': '#a6e22e',
  'nord light': '#5e81ac',
  'nord dark': '#88c0d0',
  'solarized light': '#268bd2',
  'solarized dark': '#268bd2',
  'tokyo-night light': '#2959aa',
  'tokyo-night dark': '#7aa2f7',
  'pitch-black plugin': '#2de2b6',
};

const rows = Object.entries(primaries).map(([theme, primary]) => {
  const background = new Color(primary).to('oklch');
  background.l = Math.min(background.l, 0.53);
  const contrast = background.toGamut({ space: 'srgb' }).contrast('white', 'WCAG21');
  assert.ok(contrast >= 4.5, `${theme}: white bubble text needs at least 4.5:1 contrast`);
  return { theme, primary, contrast: Number(contrast.toFixed(2)) };
});

console.table(rows);
console.log(`White bubble text contrast passed for ${rows.length} theme colors.`);
