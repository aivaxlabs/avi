import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, watch } from 'node:fs';
import { basename, dirname } from 'node:path';

const DEFAULT_DEBOUNCE_MS = 100;

// 2026-12-11: Recheck file identity after opening so an atomic editor save or symlink swap
// between lstat and open cannot silently change which file is read.
export function readWatchedFile(filePath, { maxBytes = 16 * 1024 * 1024 } = {}) {
  const stats = lstatSync(filePath);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > maxBytes) {
    throw new Error(`${basename(filePath)} must be a regular file no larger than ${maxBytes / 1024 / 1024} MiB.`);
  }
  const descriptor = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || opened.size > maxBytes || opened.dev !== stats.dev || opened.ino !== stats.ino) {
      throw new Error(`${basename(filePath)} changed while it was being read. Save it again.`);
    }
    return readFileSync(descriptor, 'utf8');
  } finally {
    closeSync(descriptor);
  }
}

// Watches one file through its parent directory, because fs.watch on a file is dropped by the
// editors that save through rename. The callback runs debounced and only for that file.
export function watchFile(filePath, onChange, { debounceMs = DEFAULT_DEBOUNCE_MS } = {}) {
  const filename = basename(filePath);
  let timer = null;
  let disposed = false;
  const schedule = () => {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, debounceMs);
    timer.unref?.();
  };
  const watcher = watch(dirname(filePath), (_event, changed) => {
    if (!changed || changed.toString() === filename) schedule();
  });
  watcher.on('error', () => schedule());
  return () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    watcher.close();
  };
}
