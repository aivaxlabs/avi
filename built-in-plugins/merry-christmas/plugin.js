import { readFileSync } from 'node:fs';

const metadata = JSON.parse(readFileSync(new URL('./.avi-plugin.json', import.meta.url), 'utf8'));

// 2026-12-10: CSS is delivered as text, so the renderer cannot resolve plugin-relative URLs.
const css = readFileSync(new URL('./holiday.css', import.meta.url), 'utf8')
  .replace(/url\('(\.[/][a-z-]+\.svg)(#still)?'\)/g, (_, asset, still) => {
    const svg = readFileSync(new URL(asset, import.meta.url), 'utf8');
    // 2026-12-10: Motion preference is resolved by the host CSS, not the embedded image document.
    const artwork = still ? svg.replace(/<style>[\s\S]*?<\/style>/, '') : svg;
    return `url("data:image/svg+xml;base64,${Buffer.from(artwork).toString('base64')}")`;
  });

export default {
  ...metadata,
  apiVersion: 2,
  capabilities: [],
  contributions: {
    stylesheets: [{
      id: 'merry-christmas',
      css,
    }],
  },
};
