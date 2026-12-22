import { isInlineContext } from '../../shared/attachments.js';

export function rebaseInlineContext(items, previous, next, cursor) {
  if (previous === next || !items.some(isInlineContext)) return items;
  const delta = next.length - previous.length;
  return items.flatMap((item) => {
    if (!isInlineContext(item)) return [item];
    const start = item.inlineStart;
    const end = start + item.name.length;
    const shifted = start + delta;
    if (shifted >= cursor && next.startsWith(item.name, shifted)) {
      return [{ ...item, inlineStart: shifted }];
    }
    if (end <= cursor && next.startsWith(item.name, start)) return [item];
    return [];
  });
}

export function findComposerInvocation(text, cursorPosition, markers = []) {
  if (markers.some(({ inlineStart, name }) => (
    cursorPosition > inlineStart && cursorPosition <= inlineStart + name.length
  ))) return null;
  const match = text.slice(0, cursorPosition).match(/(?:^|\s)([/$@])([^\s]*)$/);
  if (!match) return null;
  return {
    prefix: match[1],
    query: match[2],
    start: cursorPosition - match[1].length - match[2].length,
  };
}
