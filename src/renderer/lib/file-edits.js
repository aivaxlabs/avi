import { createTwoFilesPatch, diffLines } from 'diff';

export function consolidateFileEdits(messages) {
  const editsByPath = new Map();
  for (const message of messages) {
    for (const edit of message.edits ?? []) {
      if (typeof edit?.filePath !== 'string' || typeof edit.after !== 'string') continue;
      if (edit.before !== null && typeof edit.before !== 'string') continue;
      const existing = editsByPath.get(edit.filePath);
      editsByPath.set(edit.filePath, existing
        ? { ...existing, after: edit.after }
        : { filePath: edit.filePath, before: edit.before, after: edit.after });
    }
  }
  return [...editsByPath.values()]
    .filter((edit) => edit.before !== edit.after)
    .map((edit) => ({ ...edit, ...changedLineRange(edit.before, edit.after) }));
}

export function createFileEditDiff({ filePath, before, after }) {
  const normalizedPath = filePath.replaceAll('\\', '/');
  return createTwoFilesPatch(
    before === null ? '/dev/null' : `a/${normalizedPath}`,
    `b/${normalizedPath}`,
    before ?? '',
    after,
    '',
    '',
    { context: 3, stripTrailingCr: true },
  );
}

export function changedLineRange(before, after) {
  // 2026-12-26: diffLines is superlinear on heavily rewritten files (a
  // 1,915-line rewrite took ~650ms), and thread remounts recompute the same
  // before/after pairs. Cache by exact contents with a small bound; review
  // the limit if edit summaries grow beyond a few dozen files per thread.
  const cacheKey = `${before?.length ?? 0}\0${after.length}\0${before ?? ''}\0${after}`;
  const cached = changedLineRangeCache.get(cacheKey);
  if (cached) return cached;

  const result = computeChangedLineRange(before, after);
  changedLineRangeCache.set(cacheKey, result);
  if (changedLineRangeCache.size > CHANGED_LINE_RANGE_CACHE_LIMIT) {
    changedLineRangeCache.delete(changedLineRangeCache.keys().next().value);
  }
  return result;
}

const CHANGED_LINE_RANGE_CACHE_LIMIT = 32;
const changedLineRangeCache = new Map();

function computeChangedLineRange(before, after) {
  const beforeLines = before === null || before === '' ? [] : before.split(/\r?\n/);
  const afterLines = after === '' ? [] : after.split(/\r?\n/);
  const changes = diffLines(before ?? '', after, { stripTrailingCr: true });
  let additions = 0;
  let deletions = 0;
  let unchanged = 0;
  let start = 0;
  for (const change of changes) {
    if (change.added) {
      additions += change.count;
    } else if (change.removed) {
      deletions += change.count;
    } else if (!additions && !deletions) {
      start = change.count;
    } else if (change !== changes.at(-1)) {
      unchanged += change.count;
    }
  }

  return {
    beforeLines,
    afterLines,
    beforeStartLine: start + 1,
    beforeEndLine: start + unchanged + deletions,
    afterStartLine: start + 1,
    afterEndLine: start + unchanged + additions,
    additions,
    deletions,
  };
}

export function createUndoPrompt(edits) {
  const files = edits.map((edit) => {
    const beforeRange = edit.before === null
      ? 'file did not exist before this iteration'
      : edit.beforeEndLine >= edit.beforeStartLine
        ? `original lines ${edit.beforeStartLine}-${edit.beforeEndLine}`
        : `original insertion point at line ${edit.beforeStartLine}`;
    const afterRange = edit.afterEndLine >= edit.afterStartLine
      ? `current lines ${edit.afterStartLine}-${edit.afterEndLine}`
      : `current insertion point at line ${edit.afterStartLine}`;
    return `- ${edit.filePath} (${beforeRange}; ${afterRange})`;
  });
  return `Undo the changes you made this last iteration in the following files and line numbers:\n${files.join('\n')}`;
}
