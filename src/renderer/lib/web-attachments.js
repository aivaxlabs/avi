import { fileToAttachment } from './files.js';

// Web replacements for the Electron-only attachment bridge (dialogs, host
// paths, shell.openPath, native clipboard, avi-attachment:// previews).
// Persisted messages arrive without path/dataUrl but with
// { conversationId, messageId, id }; their bytes are read back in chunks
// through the single authorized attachments:read channel and exposed to the
// existing <img>/<video>/<iframe> rendering as revoked Blob URLs.
const REMOTE_CHUNK_BYTES = 256 * 1024;
const PREVIEW_LIFETIME_MS = 60 * 60 * 1000;
const OPEN_URL_LIFETIME_MS = 10 * 60 * 1000;

export function installWebAttachments(api, invoke) {
  if (!api || typeof api !== 'object') {
    throw new TypeError('installWebAttachments requires an api object.');
  }
  if (typeof invoke !== 'function') {
    throw new TypeError('installWebAttachments requires an invoke function.');
  }

  const previewUrls = new Map();
  const remoteBlobs = new Map();

  function createToken() {
    return globalThis.crypto?.randomUUID?.()
      ?? `web-preview-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function createBlobUrl(blob) {
    if (typeof URL.createObjectURL !== 'function') {
      throw new Error('Blob URLs are not available in this client.');
    }
    return URL.createObjectURL(blob);
  }

  function revokeBlobUrl(url) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }

  function decodeBase64(value) {
    const compact = value.replace(/\s+/g, '');
    if (typeof globalThis.atob === 'function') {
      const binary = globalThis.atob(compact);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return bytes;
    }
    return new Uint8Array(Buffer.from(compact, 'base64'));
  }

  function blobFromInline(attachment) {
    if (typeof attachment.dataUrl === 'string') {
      const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(attachment.dataUrl);
      if (!match) throw new Error(`Invalid data URL for "${attachment.name ?? 'attachment'}".`);
      const mime = match[1] || attachment.mime || 'application/octet-stream';
      return new Blob(
        [match[2] ? decodeBase64(match[3]) : decodeURIComponent(match[3])],
        { type: mime },
      );
    }
    if (typeof attachment.base64 === 'string' && attachment.base64) {
      return new Blob(
        [decodeBase64(attachment.base64)],
        { type: attachment.mime || 'application/octet-stream' },
      );
    }
    if (typeof attachment.text === 'string') {
      return new Blob([attachment.text], { type: attachment.mime || 'text/plain' });
    }
    return null;
  }

  function isRemoteAttachment(attachment) {
    return typeof attachment?.messageId === 'string'
      && typeof attachment?.id === 'string';
  }

  function remoteCacheKey(attachment) {
    return `${attachment.conversationId ?? ''}:${attachment.messageId}:${attachment.id}`;
  }

  async function fetchRemoteBlob(attachment) {
    const parts = [];
    let mime = attachment.mime || 'application/octet-stream';
    let offset = 0;
    for (;;) {
      const chunk = await invoke('attachments:read', {
        ...(typeof attachment.conversationId === 'string'
          ? { conversationId: attachment.conversationId }
          : {}),
        messageId: attachment.messageId,
        attachmentId: attachment.id,
        offset,
        limit: REMOTE_CHUNK_BYTES,
      });
      if (!chunk || typeof chunk.data !== 'string') {
        throw new Error(`Invalid attachment chunk for "${attachment.name ?? attachment.id}".`);
      }
      mime = chunk.mime || mime;
      parts.push(decodeBase64(chunk.data));
      if (chunk.cursor == null || !chunk.hasMore) break;
      if (!Number.isSafeInteger(chunk.cursor) || chunk.cursor <= offset) {
        throw new Error(`Invalid attachment cursor for "${attachment.name ?? attachment.id}".`);
      }
      offset = chunk.cursor;
    }
    return new Blob(parts, { type: mime });
  }

  function cachedRemoteBlob(attachment, key) {
    let entry = remoteBlobs.get(key);
    if (!entry) {
      entry = { refs: 0, promise: fetchRemoteBlob(attachment) };
      entry.promise.catch(() => {
        if (remoteBlobs.get(key) === entry) remoteBlobs.delete(key);
      });
      remoteBlobs.set(key, entry);
    }
    return entry;
  }

  async function resolveAttachmentBlob(attachment) {
    if (!attachment || typeof attachment !== 'object') {
      throw new TypeError('An attachment object is required.');
    }
    const inline = blobFromInline(attachment);
    if (inline) return inline;
    if (isRemoteAttachment(attachment)) return fetchRemoteBlob(attachment);
    if (typeof attachment.path === 'string') {
      throw new Error('Host file paths are not available in the web client.');
    }
    throw new Error(`Attachment "${attachment.name ?? 'attachment'}" has no readable web content.`);
  }

  async function preview(attachment = {}) {
    if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment)) {
      throw new TypeError('An attachment object is required for preview.');
    }
    let blob = blobFromInline(attachment);
    let cacheKey = null;
    let cacheEntry = null;
    if (!blob) {
      if (!isRemoteAttachment(attachment)) {
        if (typeof attachment.path === 'string') {
          throw new Error('Host file paths are not available in the web client.');
        }
        throw new Error('A persisted message attachment is required for preview.');
      }
      cacheKey = remoteCacheKey(attachment);
      cacheEntry = cachedRemoteBlob(attachment, cacheKey);
      cacheEntry.refs += 1;
      try {
        blob = await cacheEntry.promise;
      } catch (error) {
        cacheEntry.refs -= 1;
        if (cacheEntry.refs <= 0 && remoteBlobs.get(cacheKey) === cacheEntry) {
          remoteBlobs.delete(cacheKey);
        }
        throw error;
      }
    }
    const token = createToken();
    const url = createBlobUrl(blob);
    previewUrls.set(token, { url, cacheKey, cacheEntry });
    return { token, url, expiresAt: Date.now() + PREVIEW_LIFETIME_MS };
  }

  function releasePreview(token) {
    const entry = previewUrls.get(token);
    if (!entry) return true;
    previewUrls.delete(token);
    revokeBlobUrl(entry.url);
    if (entry.cacheEntry) {
      entry.cacheEntry.refs -= 1;
      if (entry.cacheEntry.refs <= 0 && remoteBlobs.get(entry.cacheKey) === entry.cacheEntry) {
        remoteBlobs.delete(entry.cacheKey);
      }
    }
    return true;
  }

  function downloadBlob(blob, name) {
    if (typeof document === 'undefined') {
      throw new Error('Downloads are not available in this client.');
    }
    const url = createBlobUrl(blob);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name || 'download';
      anchor.click();
      anchor.remove?.();
    } finally {
      revokeBlobUrl(url);
    }
    return true;
  }

  async function writeBlobToClipboard(blob) {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.write
      || typeof globalThis.ClipboardItem !== 'function') {
      return false;
    }
    try {
      await navigator.clipboard.write([
        new globalThis.ClipboardItem({ [blob.type || 'application/octet-stream']: blob }),
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async function open(payload) {
    if (typeof payload === 'string') {
      if (payload.startsWith('data:') || payload.startsWith('blob:')) {
        const opener = globalThis.window?.open ?? globalThis.open;
        if (typeof opener !== 'function') throw new Error('Opening attachments is not available.');
        opener(payload, '_blank', 'noopener,noreferrer');
        return true;
      }
      throw new TypeError('Host file paths are not available in the web client.');
    }
    const blob = await resolveAttachmentBlob(payload);
    if (!/^(?:image\/(?:png|jpeg|webp|gif)|application\/pdf|(?:audio|video)\/[\w.+-]+)$/i.test(blob.type)) {
      return downloadBlob(blob, payload.name);
    }
    const url = createBlobUrl(blob);
    const opener = globalThis.window?.open ?? globalThis.open;
    const opened = typeof opener === 'function'
      ? opener(url, '_blank', 'noopener,noreferrer')
      : null;
    if (!opened) {
      downloadBlob(blob, payload.name);
      revokeBlobUrl(url);
      return true;
    }
    const revokeTimer = setTimeout(() => revokeBlobUrl(url), OPEN_URL_LIFETIME_MS);
    revokeTimer.unref?.();
    return true;
  }

  async function copyFile(attachment) {
    const blob = await resolveAttachmentBlob(attachment);
    if (await writeBlobToClipboard(blob)) return true;
    return downloadBlob(blob, attachment?.name);
  }

  async function imageAction(payload = {}) {
    const attachment = payload?.attachment ?? payload;
    switch (payload?.action) {
      case 'save-as': {
        const blob = await resolveAttachmentBlob(attachment);
        return downloadBlob(blob, payload.name || attachment?.name);
      }
      case 'copy-image': {
        const blob = await resolveAttachmentBlob(attachment);
        if (await writeBlobToClipboard(blob)) return true;
        return downloadBlob(blob, payload.name || attachment?.name);
      }
      case 'open':
        return open(attachment);
      case 'reveal':
      case 'copy-path':
        throw new TypeError('Host file paths are not available in the web client.');
      default:
        throw new TypeError(`Unsupported image action: ${payload?.action ?? ''}`);
    }
  }

  function pickFiles() {
    if (typeof document === 'undefined') {
      return Promise.reject(new Error('File picker is not available in this client.'));
    }
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.style.display = 'none';
      const cleanup = () => input.remove?.();
      input.addEventListener('change', () => {
        const files = Array.from(input.files ?? []);
        cleanup();
        resolve(files);
      }, { once: true });
      input.addEventListener('cancel', () => {
        cleanup();
        resolve([]);
      }, { once: true });
      document.body.appendChild(input);
      input.click();
    });
  }

  async function select() {
    const files = await pickFiles();
    return Promise.all(files.map((file) => fileToAttachment(file)));
  }

  function materializeVideo(attachment) {
    if (attachment?.kind !== 'video_url') {
      throw new Error('Only video attachments can be materialized.');
    }
    const { path: _path, temporary: _temporary, ...rest } = attachment;
    return rest;
  }

  api.files = {
    ...api.files,
    select,
    pathForFile: () => null,
    materializeVideo,
  };
  api.attachments = {
    ...api.attachments,
    preview,
    releasePreview,
    open,
    copyFile,
    imageAction,
  };
  return api;
}
