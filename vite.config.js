import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import packageMetadata from './package.json' with { type: 'json' };

// 2026-12-26: The sandboxed preload cannot require local modules. Export only
// its pure factory to the browser, never the Electron imports or IPC adapter.
const chatAppContract = {
  name: 'avi-chat-app-contract',
  enforce: 'pre',
  transform(source, id) {
    if (!id.endsWith('/preload/preload.cjs?contract')) return;
    const declaration = this.parse(source).body.find((node) => (
      node.type === 'VariableDeclaration' && node.declarations[0].id.name === 'createChatApp'
    ));
    if (!declaration) this.error('Missing createChatApp in the Avi preload.');
    return `export ${source.slice(declaration.start, declaration.end)}`;
  },
};

const phoneWorker = {
  name: 'avi-phone-worker',
  apply: 'build',
  enforce: 'post',
  generateBundle(_, bundle) {
    const styles = Object.keys(bundle).find((file) => /^assets\/styles-[\w-]+\.css$/.test(file));
    if (!styles) this.error('Missing shared renderer styles for offline mode.');
    const offline = readFileSync('src/renderer/phone/offline.html', 'utf8').replace('__STYLES__', styles);
    const worker = readFileSync('src/renderer/phone/service-worker.js', 'utf8');
    const integrity = (bytes) => `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
    const assets = JSON.stringify({
      'offline.html': integrity(offline),
      'assets/avi-192.png': integrity(readFileSync('public/assets/avi-192.png')),
      [styles]: integrity(bundle[styles].source),
    });
    const version = createHash('sha256').update(worker).update(assets).update(Object.keys(bundle).sort().join('\n')).digest('hex');
    this.emitFile({ type: 'asset', fileName: 'offline.html', source: offline });
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: worker.replace('__BUILD_ID__', JSON.stringify(version)).replace('__PUBLIC_FILES__', assets),
    });
  },
};

export default defineConfig({
  plugins: [chatAppContract, react(), phoneWorker],
  define: {
    __APP_VERSION__: JSON.stringify(packageMetadata.version),
  },
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
