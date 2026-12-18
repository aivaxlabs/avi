const KNOWN_DIRECTIVES = new Set([
  'mention',
  'message-mention',
  'aside-toggle',
  'callout',
  'finding',
  'avi-chart',
  'avi-copy',
  'fileref',
  'avi-file-mention',
  'latex',
  'mermaid-diagram',
  'avi-diff',
  'avi-tabs',
]);

/**
 * Converts supported Avi markdown directives into plain Markdown while leaving
 * code spans, fenced code blocks, and unknown or malformed directives intact.
 */
export function directivesToMarkdown(text) {
  const source = String(text ?? '');
  if (!source || !source.includes(':')) return source;
  return convertBlocks(source);
}

export function extractMessageAsides(source, asides = new Map()) {
  const text = /::aside\b/i.test(source) ? convertBlocks(source, asides) : source;
  return { text, asides };
}

function splitLines(source) {
  const lines = [];
  let index = 0;
  while (index < source.length) {
    const lfIndex = source.indexOf('\n', index);
    if (lfIndex === -1) {
      lines.push({ text: source.slice(index), ending: '' });
      break;
    }
    const hasCr = lfIndex > index && source[lfIndex - 1] === '\r';
    const textEnd = hasCr ? lfIndex - 1 : lfIndex;
    lines.push({
      text: source.slice(index, textEnd),
      ending: hasCr ? '\r\n' : '\n',
    });
    index = lfIndex + 1;
  }
  return lines;
}

function matchCodeFenceOpen(line) {
  const match = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const [, marker, info] = match;
  if (marker[0] === '`' && info.includes('`')) return null;
  return { char: marker[0], length: marker.length };
}

function isCodeFenceClose(line, fence) {
  const match = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
}

function parseBracketLabel(source, startIndex) {
  if (source[startIndex] !== '[') return null;
  let pos = startIndex + 1;
  let depth = 1;
  let label = '';

  while (pos < source.length) {
    const ch = source[pos];
    if (ch === '\n' || ch === '\r') return null;
    if (ch === '\\' && pos + 1 < source.length) {
      const next = source[pos + 1];
      if (next === '\n' || next === '\r') return null;
      if (next === '\\' || next === '[' || next === ']') {
        label += next;
        pos += 2;
        continue;
      }
      label += ch + next;
      pos += 2;
      continue;
    }
    if (ch === '`') {
      const tickStart = pos;
      while (pos < source.length && source[pos] === '`') pos += 1;
      const tickLen = pos - tickStart;
      const closeIdx = findClosingBackticks(source, pos, tickLen, false);
      if (closeIdx !== -1) {
        label += source.slice(tickStart, closeIdx + tickLen);
        pos = closeIdx + tickLen;
        continue;
      }
      label += source.slice(tickStart, pos);
      continue;
    }
    if (ch === '[') {
      depth += 1;
      label += ch;
      pos += 1;
      continue;
    }
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { label, endIndex: pos + 1 };
      }
      label += ch;
      pos += 1;
      continue;
    }
    label += ch;
    pos += 1;
  }

  return null;
}

function findClosingBackticks(source, fromIndex, tickLen, stopAtNewline = true) {
  let pos = fromIndex;
  while (pos < source.length) {
    const ch = source[pos];
    if (stopAtNewline && (ch === '\n' || ch === '\r')) return -1;
    if (ch === '`') {
      const runStart = pos;
      while (pos < source.length && source[pos] === '`') pos += 1;
      if (pos - runStart === tickLen) return runStart;
      continue;
    }
    pos += 1;
  }
  return -1;
}

function parseAttributes(source, startIndex) {
  if (source[startIndex] !== '{') return null;
  const attributes = {};
  let pos = startIndex + 1;

  while (pos < source.length) {
    while (pos < source.length && /[\s]/.test(source[pos])) pos += 1;
    if (pos >= source.length) return null;
    if (source[pos] === '}') {
      return { attributes, endIndex: pos + 1 };
    }

    const ch = source[pos];
    if (ch === '#' || ch === '.') {
      pos += 1;
      const tokenStart = pos;
      while (pos < source.length && !/[\s}]/.test(source[pos])) pos += 1;
      const token = source.slice(tokenStart, pos);
      if (!token) return null;
      if (ch === '#') {
        attributes.id = token;
      } else {
        attributes.class = attributes.class ? `${attributes.class} ${token}` : token;
      }
      continue;
    }

    const nameMatch = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*/.exec(source.slice(pos));
    if (!nameMatch) return null;
    const key = nameMatch[0];
    pos += key.length;

    let lookahead = pos;
    while (lookahead < source.length && /[ \t]/.test(source[lookahead])) lookahead += 1;

    if (source[lookahead] === '=') {
      pos = lookahead + 1;
      while (pos < source.length && /[ \t]/.test(source[pos])) pos += 1;
      if (pos >= source.length) return null;

      const quote = source[pos];
      if (quote === '"' || quote === "'") {
        pos += 1;
        let value = '';
        let closed = false;
        while (pos < source.length) {
          const cur = source[pos];
          if (cur === '\\' && pos + 1 < source.length) {
            const next = source[pos + 1];
            if (next === quote || next === '\\') {
              value += next;
              pos += 2;
              continue;
            }
          }
          if (cur === quote) {
            closed = true;
            pos += 1;
            break;
          }
          value += cur;
          pos += 1;
        }
        if (!closed) return null;
        attributes[key] = value;
      } else {
        const valStart = pos;
        while (pos < source.length && !/[\s}]/.test(source[pos])) pos += 1;
        attributes[key] = source.slice(valStart, pos);
      }
    } else {
      attributes[key] = '';
    }
  }

  return null;
}

function parseDirectiveHeader(line, nameStart) {
  const nameMatch = /^[a-zA-Z][\w-]*/.exec(line.slice(nameStart));
  if (!nameMatch) return null;
  const name = nameMatch[0];
  let pos = nameStart + name.length;
  let label = '';
  let attributes = {};

  if (line[pos] === '[') {
    const parsedLabel = parseBracketLabel(line, pos);
    if (parsedLabel) {
      label = parsedLabel.label;
      pos = parsedLabel.endIndex;
    }
  }

  if (line[pos] === '{') {
    const parsedAttrs = parseAttributes(line, pos);
    if (parsedAttrs) {
      attributes = parsedAttrs.attributes;
      pos = parsedAttrs.endIndex;
    }
  }

  return { name, label, attributes, endIndex: pos };
}

function findContainerEnd(lines, startLineIndex, openerLen) {
  const stack = [{ len: openerLen }];
  let innerFence = null;

  for (let i = startLineIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].text;
    if (innerFence) {
      if (isCodeFenceClose(line, innerFence)) innerFence = null;
      continue;
    }
    const fenceOpen = matchCodeFenceOpen(line);
    if (fenceOpen) {
      innerFence = fenceOpen;
      continue;
    }

    const nestedOpen = /^[ ]{0,3}(:{3,})(?=[a-zA-Z])/.exec(line);
    if (nestedOpen) {
      const header = parseDirectiveHeader(line, nestedOpen[0].length);
      if (header) {
        const tail = line.slice(header.endIndex);
        if (/^[ \t]*$/.test(tail)) {
          stack.push({ len: nestedOpen[1].length });
          continue;
        }
      }
    }

    const closeMatch = /^[ ]{0,3}(:{2,})[ \t]*$/.exec(line);
    if (closeMatch) {
      const closeLen = closeMatch[1].length;
      while (stack.length > 1 && stack.at(-1).len < closeLen) {
        stack.pop();
      }
      if (stack.at(-1).len <= closeLen) {
        stack.pop();
        if (stack.length === 0) return i;
      }
    }
  }

  return -1;
}

function convertBlocks(source, asides = null) {
  const lines = splitLines(source);
  const output = [];
  let activeFence = null;

  for (let i = 0; i < lines.length; i += 1) {
    const lineObj = lines[i];
    const line = lineObj.text;

    if (activeFence) {
      output.push(line + lineObj.ending);
      if (isCodeFenceClose(line, activeFence)) activeFence = null;
      continue;
    }

    const fenceOpen = matchCodeFenceOpen(line);
    if (fenceOpen) {
      activeFence = fenceOpen;
      output.push(line + lineObj.ending);
      continue;
    }

    const containerMatch = /^[ ]{0,3}(:{3,}(?=[a-z])|::(?=aside\{))/i.exec(line);
    if (containerMatch) {
      const openerLen = containerMatch[1].length;
      const header = parseDirectiveHeader(line, containerMatch[0].length);
      if (header) {
        const tail = line.slice(header.endIndex);
        const sameLineClose = /^[ \t]*(:{3,})[ \t]*$/.exec(tail);
        if (!asides && sameLineClose && sameLineClose[1].length >= openerLen) {
          const replacement = directiveToMarkdown({
            type: 'containerDirective',
            name: header.name,
            label: header.label,
            attributes: header.attributes,
            body: '',
          });
          output.push((replacement ?? line) + lineObj.ending);
          continue;
        }
        if (/^[ \t]*$/.test(tail)) {
          const closeIdx = findContainerEnd(lines, i, openerLen);
          const id = header.name.toLowerCase() === 'aside' && header.attributes.id?.trim();
          if (asides && id && closeIdx === -1) break;
          if (closeIdx !== -1) {
            if (asides && !id) {
              for (; i <= closeIdx; i += 1) output.push(lines[i].text + lines[i].ending);
              i -= 1;
              continue;
            }
            const body = lines
              .slice(i + 1, closeIdx)
              .map((entry) => entry.text + entry.ending)
              .join('')
              .replace(/\r?\n$/, '');
            if (id) {
              if (asides) {
                if (!asides.has(id)) asides.set(id, body);
              } else {
                output.push(`# ${id}\n\n${convertBlocks(body)}${lines[closeIdx].ending}`);
              }
              i = closeIdx;
              continue;
            }
            const replacement = directiveToMarkdown({
              type: 'containerDirective',
              name: header.name,
              label: header.label,
              attributes: header.attributes,
              body,
            });
            if (replacement !== null) {
              output.push(replacement + lines[closeIdx].ending);
            } else {
              output.push(line + lineObj.ending);
              if (body) {
                const bodyEnding = lines[closeIdx - 1]?.ending ?? '';
                output.push(convertBlocks(body) + bodyEnding);
              }
              output.push(lines[closeIdx].text + lines[closeIdx].ending);
            }
            i = closeIdx;
            continue;
          }
        }
      }
    }

    if (asides) {
      output.push(replaceInlineDirectives(line, true) + lineObj.ending);
      continue;
    }

    const leafMatch = /^[ ]{0,3}::(?=[a-zA-Z])/.exec(line);
    if (leafMatch) {
      const header = parseDirectiveHeader(line, leafMatch[0].length);
      if (header && /^[ \t]*$/.test(line.slice(header.endIndex))) {
        const replacement = directiveToMarkdown({
          type: 'leafDirective',
          name: header.name,
          label: header.label,
          attributes: header.attributes,
          body: '',
        });
        output.push((replacement ?? line) + lineObj.ending);
        continue;
      }
    }

    output.push(replaceInlineDirectives(line) + lineObj.ending);
  }

  return output.join('');
}

function replaceInlineDirectives(line, normalizeToggles = false) {
  if (!line.includes(':') || (normalizeToggles && !/::aside-toggle\b/i.test(line))) return line;
  let result = '';
  let pos = 0;

  while (pos < line.length) {
    const ch = line[pos];
    if (ch === '\\' && pos + 1 < line.length) {
      result += line.slice(pos, pos + 2);
      pos += 2;
      continue;
    }
    if (ch === '`') {
      const tickStart = pos;
      while (pos < line.length && line[pos] === '`') pos += 1;
      const tickLen = pos - tickStart;
      const closeIdx = findClosingBackticks(line, pos, tickLen, true);
      if (closeIdx !== -1) {
        result += line.slice(tickStart, closeIdx + tickLen);
        pos = closeIdx + tickLen;
      } else {
        result += line.slice(tickStart, pos);
      }
      continue;
    }
    if (ch === ':') {
      const prev = pos > 0 ? line[pos - 1] : '';
      const next = pos + 1 < line.length ? line[pos + 1] : '';
      if (next === ':' && prev !== ':' && /^::aside-toggle\{/i.test(line.slice(pos))) {
        const toggle = parseDirectiveHeader(line, pos + 2);
        const id = toggle.attributes.id?.trim();
        if (id) {
          result += normalizeToggles ? line.slice(pos + 1, toggle.endIndex) : `*#${id}*`;
          pos = toggle.endIndex;
          continue;
        }
      }
      if (!normalizeToggles && prev !== ':' && prev !== '\\' && !/[a-zA-Z0-9_-]/.test(prev) && /[a-zA-Z]/.test(next)) {
        const header = parseDirectiveHeader(line, pos + 1);
        if (header && KNOWN_DIRECTIVES.has(header.name.toLowerCase())) {
          const replacement = directiveToMarkdown({
            type: 'textDirective',
            name: header.name,
            label: header.label,
            attributes: header.attributes,
            body: '',
          });
          if (replacement !== null) {
            result += replacement;
            pos = header.endIndex;
            continue;
          }
        }
      }
    }

    result += ch;
    pos += 1;
  }

  return result;
}

function extractFirstCodeBlockBody(body) {
  const lines = splitLines(body);
  let activeFence = null;
  let codeLines = [];

  for (const lineObj of lines) {
    const line = lineObj.text;
    if (activeFence) {
      if (isCodeFenceClose(line, activeFence)) {
        return codeLines.join('').replace(/\r?\n$/, '');
      }
      codeLines.push(line + lineObj.ending);
      continue;
    }
    const fenceOpen = matchCodeFenceOpen(line);
    if (fenceOpen) {
      activeFence = fenceOpen;
      codeLines = [];
    }
  }

  return null;
}

function parseChildTabs(body) {
  const lines = splitLines(body);
  const tabs = [];
  let activeFence = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].text;
    if (activeFence) {
      if (isCodeFenceClose(line, activeFence)) activeFence = null;
      continue;
    }
    const fenceOpen = matchCodeFenceOpen(line);
    if (fenceOpen) {
      activeFence = fenceOpen;
      continue;
    }

    const containerMatch = /^[ ]{0,3}(:{3,})(?=[a-zA-Z])/.exec(line);
    if (!containerMatch) continue;
    const openerLen = containerMatch[1].length;
    const header = parseDirectiveHeader(line, containerMatch[0].length);
    if (!header || header.name.toLowerCase() !== 'avi-tab') continue;

    const tail = line.slice(header.endIndex);
    const sameLineClose = /^[ \t]*(:{3,})[ \t]*$/.exec(tail);
    if (sameLineClose && sameLineClose[1].length >= openerLen) {
      tabs.push({ label: header.label, attributes: header.attributes, body: '' });
      continue;
    }
    if (!/^[ \t]*$/.test(tail)) continue;

    const closeIdx = findContainerEnd(lines, i, openerLen);
    if (closeIdx === -1) continue;
    const tabBody = lines
      .slice(i + 1, closeIdx)
      .map((entry) => entry.text + entry.ending)
      .join('')
      .replace(/\r?\n$/, '');
    tabs.push({ label: header.label, attributes: header.attributes, body: tabBody });
    i = closeIdx;
  }

  return tabs;
}

function directiveToMarkdown(node) {
  const name = node.name.toLowerCase();
  const attributes = node.attributes ?? {};
  const content = (node.label || node.body || '').trim();

  if (name === 'aside-toggle' && node.type !== 'containerDirective') {
    const id = attributes.id?.trim();
    return id ? `*#${id}*` : null;
  }
  if (name === 'mention') {
    const target = attributes['bot-id'] ?? attributes['thread-id'];
    return target ? `@${target}` : null;
  }
  if (name === 'message-mention') {
    const quote = boundedTitle(attributes.quote, 'Reply to previous message');
    return quote ? `> ${quote}` : null;
  }
  if (name === 'callout') {
    const title = boundedTitle(attributes.label ?? attributes.title ?? content, '');
    return title ? `> **${title}**` : null;
  }
  if (name === 'finding') {
    const title = boundedTitle(attributes.title ?? content, '');
    return /^P[0-3]$/i.test(attributes.level ?? '') && title
      ? `> **${attributes.level.toUpperCase()}: ${title}**`
      : null;
  }
  if (name === 'avi-chart') {
    let data;
    try {
      data = JSON.parse(attributes.data ?? attributes.source ?? '[]');
    } catch {
      return null;
    }
    if (!Array.isArray(data) || data.length === 0) return null;
    const title = boundedTitle(attributes.title ?? attributes.label, 'Chart');
    if (!title) return null;
    return `**${title}**\n\n${data.map((item) => `- ${item.label}: ${item.value}${item.max ? ` / ${item.max}` : ''}`).join('\n')}`;
  }
  if (name === 'avi-copy') {
    return (attributes.value ?? attributes.source ?? content) || null;
  }
  if (name === 'fileref' || name === 'avi-file-mention') {
    const path = attributes.path;
    return path ? `[${path}](file://${encodeURI(path)})` : null;
  }
  if (name === 'latex') {
    const value = attributes.value ?? attributes.source ?? content;
    return value ? (node.type === 'containerDirective' ? `$$\n${value}\n$$` : `$${value}$`) : null;
  }
  if (name === 'mermaid-diagram' || name === 'avi-diff') {
    const lang = name === 'avi-diff' ? 'diff' : 'mermaid';
    const body = extractFirstCodeBlockBody(node.body ?? '') ?? attributes.value ?? attributes.source ?? content;
    return body ? `\n\`\`\`${lang}\n${body}\n\`\`\`` : null;
  }
  if (name === 'avi-tabs') {
    if (node.type !== 'containerDirective') return null;
    const tabs = parseChildTabs(node.body ?? '');
    if (tabs.length === 0) return null;
    const rendered = [];
    for (let index = 0; index < tabs.length; index += 1) {
      const tab = tabs[index];
      const title = boundedTitle(tab.attributes.title ?? tab.attributes.label ?? tab.label, `Tab ${index + 1}`);
      if (!title) return null;
      const tabBody = directivesToMarkdown(tab.body).trim();
      rendered.push(`### ${title}\n\n${tabBody}`);
    }
    return rendered.join('\n\n');
  }
  return null;
}

function boundedTitle(value, fallback) {
  const title = String(value ?? '').trim() || fallback;
  return title.length <= 240 ? title : null;
}
