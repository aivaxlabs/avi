import { streamErrorText } from '../../shared/stream-error.js';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function describeChatError(segment) {
  const raw = text(segment.message);
  let payload = null;
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      payload = JSON.parse(raw);
    } catch {
      // 2026-12-20: A provider can return truncated JSON. Keep the original text available in details.
      payload = null;
    }
  }

  const error = payload?.error;
  const type = text(error?.type) || text(error?.code) || text(payload?.type)
    || text(payload?.code) || text(segment.code) || 'Error';
  const message = text(error?.message) || text(error) || text(payload?.message) || text(payload?.detail)
    || (!payload && raw) || 'The request failed.';
  return { type, message, details: payload ?? segment };
}

export function chatErrorMessage(message) {
  return describeChatError({ message }).message;
}

export function timelineMarkers({ segments = [], content = '' }) {
  const markers = [];
  let end = content.length;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.type === 'context-compression') {
      markers.push(segment);
      continue;
    }
    if (segment.type !== 'error' && segment.type !== 'retry') continue;

    // 2026-12-20: Match from the end so a quoted error in earlier assistant text stays intact.
    const markdown = streamErrorText(segment).trimStart();
    const offset = content.lastIndexOf(markdown, end - markdown.length);
    const contentOffset = offset < 0 ? end : offset;
    markers.push({ ...segment, contentOffset, contentLength: offset < 0 ? 0 : markdown.length });
    end = contentOffset;
  }
  return markers.reverse().sort((left, right) => left.contentOffset - right.contentOffset);
}
