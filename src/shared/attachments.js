export function isInlineContext(item) {
  return item.kind === 'context_marker' && Number.isSafeInteger(item.inlineStart) && item.inlineStart >= 0;
}

export function withInlineContext(content, attachments) {
  const lines = attachments
    .filter(isInlineContext)
    .filter((item) => content.startsWith(item.name, item.inlineStart))
    .sort((left, right) => left.inlineStart - right.inlineStart)
    .map((item) => `- ${item.text}`);
  return lines.length ? `${content}\n\nAttached context:\n${[...new Set(lines)].join('\n')}` : content;
}

export const attachmentContentSizeLimit = 20 * 1024 * 1024;

export const defaultMediaSizeLimit = 20 * 1024 * 1024;

export const mediaSizeLimitOptions = Object.freeze([
  { value: 5 * 1024 * 1024, label: '5 MB' },
  { value: 10 * 1024 * 1024, label: '10 MB' },
  { value: 20 * 1024 * 1024, label: '20 MB' },
  { value: 100 * 1024 * 1024, label: '100 MB' },
  { value: null, label: 'No limit' },
]);

export function effectiveMediaSizeLimit(model, tuning) {
  if (model?.mediaSizeLimit !== undefined) return model.mediaSizeLimit;
  return tuning?.mediaSizeLimit !== undefined ? tuning.mediaSizeLimit : defaultMediaSizeLimit;
}
