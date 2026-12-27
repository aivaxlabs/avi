import assert from 'node:assert/strict';
import { installWebAttachments } from '../src/renderer/lib/web-attachments.js';

// Blob URLs in Node/Bun are opaque; wrap them to capture the blob and revocations.
const createdUrls = [];
const revokedUrls = [];
const originalCreateObjectURL = URL.createObjectURL.bind(URL);
const originalRevokeObjectURL = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = (blob) => {
  const url = originalCreateObjectURL(blob);
  createdUrls.push({ url, blob });
  return url;
};
URL.revokeObjectURL = (url) => {
  revokedUrls.push(url);
  originalRevokeObjectURL(url);
};

const remoteBytes = Buffer.from('remote-image-bytes-across-chunks');
const pngDataUrl = `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`;
const invokeCalls = [];
async function invoke(method, payload) {
  invokeCalls.push({ method, payload });
  assert.equal(method, 'attachments:read');
  assert.equal(payload.conversationId, 'conv-1');
  assert.equal(payload.messageId, 'msg-1');
  assert.equal(payload.attachmentId, 'att-1');
  assert.equal(Object.hasOwn(payload, 'path'), false);
  const slice = remoteBytes.subarray(payload.offset, payload.offset + 8);
  const cursor = payload.offset + slice.length;
  return {
    messageId: payload.messageId,
    attachmentId: payload.attachmentId,
    name: 'remote.png',
    mime: 'image/png',
    size: remoteBytes.length,
    offset: payload.offset,
    data: slice.toString('base64'),
    cursor: cursor < remoteBytes.length ? cursor : null,
    hasMore: cursor < remoteBytes.length,
  };
}

const api = {
  chat: { send: () => 'sentinel' },
  files: { read: () => 'kept-read' },
  attachments: { unrelated: () => 'kept' },
};
installWebAttachments(api, invoke);
globalThis.window = {
  ...globalThis.window,
  chatApp: api,
  opened: [],
  open(url, target, features) {
    window.opened.push({ url, target, features });
    return { url };
  },
};

assert.equal(api.chat.send(), 'sentinel', 'unrelated api leaves are preserved');
assert.equal(api.files.read(), 'kept-read');
assert.equal(api.attachments.unrelated(), 'kept');
assert.equal(api.files.pathForFile({ name: 'x.png' }), null);

// materializeVideo stays inline (no host path) and strips any stray path.
const video = api.files.materializeVideo({
  id: 'vid-1',
  kind: 'video_url',
  name: 'clip.mp4',
  path: 'C:\\host\\clip.mp4',
  temporary: true,
  dataUrl: 'data:video/mp4;base64,AA==',
});
assert.equal(video.path, undefined);
assert.equal(video.temporary, undefined);
assert.match(video.dataUrl, /^data:video\/mp4;base64,/);
assert.throws(() => api.files.materializeVideo({ kind: 'image_url' }), /Only video/);

// Preview of a persisted remote attachment: chunked reads -> one Blob URL.
const remoteAttachment = {
  id: 'att-1',
  conversationId: 'conv-1',
  messageId: 'msg-1',
  kind: 'image_url',
  name: 'remote.png',
  mime: 'image/png',
  size: remoteBytes.length,
};
const firstPreview = await api.attachments.preview(remoteAttachment);
assert.ok(firstPreview.token);
assert.ok(firstPreview.url.startsWith('blob:'));
assert.ok(firstPreview.expiresAt > Date.now());
const firstEntry = createdUrls.find((entry) => entry.url === firstPreview.url);
assert.equal(firstEntry.blob.type, 'image/png');
assert.equal(Buffer.from(await firstEntry.blob.arrayBuffer()).toString(), remoteBytes.toString());
assert.ok(invokeCalls.length > 1, 'preview paginates attachments:read');
assert.deepEqual(
  invokeCalls.map((call) => call.payload.offset),
  [0, 8, 16, 24],
);

// Renewal gets a fresh URL from the cached blob; releasing revokes only that URL.
const callsBeforeRenewal = invokeCalls.length;
const renewedPreview = await api.attachments.preview(remoteAttachment);
assert.notEqual(renewedPreview.url, firstPreview.url);
assert.equal(invokeCalls.length, callsBeforeRenewal, 'renewal reuses cached blob');
api.attachments.releasePreview(firstPreview.token);
assert.ok(revokedUrls.includes(firstPreview.url));
assert.equal(api.attachments.releasePreview(renewedPreview.token), true);
assert.ok(revokedUrls.includes(renewedPreview.url));

// Inline dataUrl preview never touches the RPC channel.
const callsBeforeInline = invokeCalls.length;
const inlinePreview = await api.attachments.preview({
  id: 'inline-1',
  kind: 'video_url',
  name: 'local.mp4',
  mime: 'video/mp4',
  dataUrl: `data:video/mp4;base64,${Buffer.from('inline-cl').toString('base64')}`,
});
assert.equal(invokeCalls.length, callsBeforeInline);
const inlineEntry = createdUrls.find((entry) => entry.url === inlinePreview.url);
assert.equal(Buffer.from(await inlineEntry.blob.arrayBuffer()).toString(), 'inline-cl');
api.attachments.releasePreview(inlinePreview.token);

// Host paths are refused everywhere; nothing is sent to the server.
await assert.rejects(
  api.attachments.preview({ id: 'p', kind: 'image_url', path: 'C:\\host\\secret.png' }),
  /Host file paths are not available/,
);
await assert.rejects(api.attachments.open('C:\\host\\secret.png'), /Host file paths are not available/);
await assert.rejects(
  api.attachments.imageAction({ action: 'reveal', path: 'C:\\host\\secret.png' }),
  /Host file paths are not available/,
);
await assert.rejects(
  api.attachments.imageAction({ action: 'bogus', dataUrl: 'data:image/png;base64,AA==' }),
  /Unsupported image action/,
);
assert.equal(invokeCalls.length, callsBeforeInline, 'path payloads never reach invoke');

// open() on an object attachment opens its Blob URL in a new tab.
await api.attachments.open({
  id: 'inline-2',
  kind: 'image_url',
  name: 'pic.png',
  dataUrl: pngDataUrl,
});
assert.equal(window.opened.length, 1);
assert.ok(window.opened[0].url.startsWith('blob:'));

// imageAction save-as downloads via a temporary anchor.
const anchors = [];
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'a');
    const anchor = {
      href: '',
      download: '',
      clicked: false,
      removed: false,
      click() { this.clicked = true; },
      remove() { this.removed = true; },
    };
    anchors.push(anchor);
    return anchor;
  },
  body: { appendChild() {} },
};
const saved = await api.attachments.imageAction({
  action: 'save-as',
  name: 'pic.png',
  dataUrl: pngDataUrl,
});
assert.equal(saved, true);
assert.equal(anchors.length, 1);
assert.equal(anchors[0].download, 'pic.png');
assert.equal(anchors[0].clicked, true);
assert.equal(anchors[0].removed, true);
assert.ok(revokedUrls.includes(anchors[0].href), 'download URL revoked after click');

// copyFile prefers the async clipboard when available.
const clipboardWrites = [];
globalThis.ClipboardItem = class ClipboardItem {
  constructor(items) { this.items = items; }
};
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    clipboard: {
      write: async (items) => { clipboardWrites.push(items); },
    },
  },
});
assert.equal(await api.attachments.copyFile({
  id: 'inline-3',
  kind: 'image_url',
  name: 'pic.png',
  dataUrl: pngDataUrl,
}), true);
assert.equal(clipboardWrites.length, 1);

// files.select picks through a hidden input and converts with fileToAttachment.
const fakeTextFile = {
  name: 'note.txt',
  type: 'text/plain',
  size: 5,
  text: async () => 'hello',
};
let createdInput = null;
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'input');
    const listeners = {};
    createdInput = {
      type: '',
      multiple: false,
      style: {},
      files: [fakeTextFile],
      removed: false,
      addEventListener(event, handler) { listeners[event] = handler; },
      click() { listeners.change(); },
      remove() { this.removed = true; },
    };
    return createdInput;
  },
  body: {
    appendChild(child) { assert.equal(child, createdInput); },
  },
};
const selected = await api.files.select();
assert.equal(selected.length, 1);
assert.equal(selected[0].kind, 'text_inline');
assert.equal(selected[0].text, 'hello');
assert.equal(selected[0].path, undefined);
assert.equal(createdInput.removed, true);

console.log('test-web-attachments: ok');
