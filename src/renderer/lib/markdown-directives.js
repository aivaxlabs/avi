import { toString } from 'mdast-util-to-string';

const CHART_TYPES = new Set(['bar', 'line', 'pie', 'progress']);
const CALLOUT_KINDS = new Set(['info', 'success', 'warning', 'danger']);
const MAX_CHART_ITEMS = 24;
const MAX_TABS = 12;
const MAX_TABS_HEIGHT = 2000;
const MAX_TITLE_LENGTH = 240;
const MAX_SOURCE_LENGTH = 20_000;
const DIRECTIVE_TYPES = new Set(['textDirective', 'leafDirective', 'containerDirective']);

export function remarkAviDirectives() {
  const processor = this;
  const parse = processor.parser;

  processor.parser = (document, file) => {
    const lines = [];
    const containers = [];
    let fence = null;

    for (const line of String(document).split('\n')) {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length)) {
          fence = null;
        }
        lines.push(line);
        continue;
      }
      if (marker) {
        fence = marker;
        lines.push(line);
        continue;
      }

      const sameLine = /^(\s*)(:{3,})([a-z][\w-]*(?:\[[^\]\n]*\])?(?:\{[^}\n]*\})?)[ \t]*:{3,}\s*$/i.exec(line);
      const parts = sameLine
        ? [`${sameLine[1]}${sameLine[2]}${sameLine[3]}`, `${sameLine[1]}${sameLine[2]}`]
        : [line];

      for (const part of parts) {
        const index = lines.push(part) - 1;
        if (/^\s*:{3,}[a-z]/i.test(part)) {
          containers.push({ index, height: 0 });
        } else if (/^\s*:{3,}\s*$/.test(part) && containers.length > 0) {
          // LLMs often reuse `:::` for nested containers, which closes the parent early.
          // Fence lengths are rebuilt from the open/close order so each parent outgrows its children.
          const container = containers.pop();
          const height = container.height + 1;
          const colons = ':'.repeat(height + 2);
          lines[container.index] = lines[container.index].replace(/^(\s*):+/, `$1${colons}`);
          lines[index] = part.replace(/^(\s*):+/, `$1${colons}`);
          const parent = containers.at(-1);
          if (parent) parent.height = Math.max(parent.height, height);
        }
      }
    }

    file.value = lines.join('\n');
    return parse(file.value, file);
  };

  return (tree, file) => {
    const visit = (node) => {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        const replacement = transformDirective(child, file, processor);
        if (replacement !== child) return replacement;
        visit(child);
        return child;
      });
    };
    visit(tree);
  };
}

function transformDirective(node, file, processor) {
  if (node.type === 'inlineCode' && node.value.toLowerCase().startsWith(':fileref{')) {
    const parsed = processor.parse(node.value);
    const [paragraph] = parsed.children ?? [];
    const [directive] = paragraph?.children ?? [];
    if (
      parsed.children?.length === 1
      && paragraph.type === 'paragraph'
      && paragraph.children.length === 1
      && directive.type === 'textDirective'
      && directive.name.toLowerCase() === 'fileref'
    ) {
      return transformFileReference(directive) ?? node;
    }
  }

  const [onlyChild] = node.type === 'paragraph' ? node.children ?? [] : [];
  if (
    node.children?.length === 1
    && onlyChild?.type === 'textDirective'
    && !['fileref', 'mention', 'secret'].includes(onlyChild.name.toLowerCase())
  ) {
    return transformRichDirective(onlyChild, file) ?? node;
  }

  if (!DIRECTIVE_TYPES.has(node.type)) return node;
  if (node.type === 'containerDirective' && !sourceForNode(node, file).trimEnd().endsWith(':::')) {
    return { type: 'text', value: sourceForNode(node, file) };
  }

  if (node.name.toLowerCase() === 'aside-toggle' && node.type !== 'containerDirective') {
    const target = node.attributes?.id?.trim();
    if (target) return withElement(node, 'avi-aside-toggle', { target });
  }

  if (node.name.toLowerCase() === 'secret') {
    const value = node.attributes?.value ?? sourceForChildren(node, file);
    node.children = [];
    return withElement(node, 'avi-secret', { value, inline: node.type === 'textDirective' });
  }

  const transformed = node.name.toLowerCase() === 'fileref'
    ? transformFileReference(node)
    : node.name.toLowerCase() === 'mention' && node.type !== 'containerDirective'
      ? transformMention(node)
    : node.type === 'textDirective'
      ? (node.name.toLowerCase() === 'callout' ? transformHeader(node, 'callout', true) : null)
      : transformRichDirective(node, file);
  return transformed ?? { type: 'text', value: sourceForNode(node, file) };
}

function transformRichDirective(node, file) {
  const name = node.name.toLowerCase();
  if (name === 'avi-chart') {
    return node.type !== 'containerDirective' || node.children.length === 0
      ? transformChart(node)
      : null;
  }
  if (name === 'avi-copy') return transformCopy(node, file);
  if (name === 'callout') return transformHeader(node, 'callout');
  if (name === 'finding') return transformHeader(node, 'finding');
  if (name === 'latex') {
    const source = node.attributes?.value
      ?? node.attributes?.source
      ?? (node.type === 'containerDirective' ? sourceForChildren(node, file) : toString(node));
    return transformSource(node, source, 'avi-latex', {
      displayMode: node.type === 'containerDirective',
    });
  }
  if (name === 'avi-file-mention') return transformFileMention(node, file);
  if (name === 'message-mention' && node.type !== 'containerDirective') {
    node.children = [];
    return withElement(node, 'avi-message-mention', {
      quote: String(node.attributes?.quote ?? '').trim().slice(0, MAX_TITLE_LENGTH) || undefined,
    });
  }
  if (name === 'avi-tabs') return transformTabs(node);
  if (name === 'avi-tab') return node.data?.hName === 'avi-tab' ? node : null;
  if (name === 'avi-diff') {
    return transformCodeDirective(node, file, 'diff', 'avi-diff', {
      title: boundedTitle(node.attributes?.title ?? node.attributes?.label, 'Diff'),
    });
  }
  if (name === 'mermaid-diagram') {
    return transformCodeDirective(node, file, 'mermaid', 'avi-mermaid');
  }
  return null;
}

function transformFileReference(node) {
  const reference = parseFileReference(node.attributes);
  if (!reference) return null;
  return withElement(node, 'avi-fileref', {
    path: reference.path,
    lineFrom: reference.lineFrom ?? undefined,
    lineTo: reference.lineTo ?? undefined,
  });
}

function transformMention(node) {
  const kind = node.attributes?.['bot-id'] ? 'bot' : node.attributes?.['thread-id'] ? 'thread' : null;
  const target = String(node.attributes?.[`${kind}-id`] ?? '').trim();
  if (!kind || !target) return null;
  node.children = [];
  const mention = withElement(node, 'avi-mention', { kind, target });
  return node.type === 'leafDirective'
    ? { type: 'paragraph', children: [{ ...mention, type: 'textDirective' }] }
    : mention;
}

function transformChart(node) {
  const chartType = node.attributes?.type?.toLowerCase();
  const source = node.attributes?.data ?? node.attributes?.source;
  let data;
  try {
    data = JSON.parse(source);
  } catch {
    return null;
  }
  if (
    !CHART_TYPES.has(chartType)
    || !Array.isArray(data)
    || data.length === 0
    || data.length > MAX_CHART_ITEMS
    || data.some((item) => (
      !item
      || typeof item.label !== 'string'
      || !item.label.trim()
      || !Number.isFinite(item.value)
      || item.value < 0
      || (chartType === 'progress' && (!Number.isFinite(item.max) || item.max <= 0 || item.value > item.max))
    ))
  ) {
    return null;
  }

  const normalizedData = data.map((item) => ({
    label: item.label.trim(),
    value: item.value,
    ...(chartType === 'progress' ? { max: item.max } : {}),
  }));
  if (new Set(normalizedData.map((item) => item.label)).size !== normalizedData.length) return null;
  const title = boundedTitle(
    node.attributes?.title ?? node.attributes?.label,
    chartType === 'progress' ? 'Progress' : 'Chart',
  );
  if (!title) return null;
  return withElement(node, 'avi-chart', {
    chartType,
    title,
    chartData: JSON.stringify(normalizedData),
  });
}

function transformCopy(node, file) {
  const value = node.attributes?.value
    ?? node.attributes?.source
    ?? (node.type === 'containerDirective' ? sourceForChildren(node, file) : toString(node));
  const label = boundedTitle(node.attributes?.label ?? node.attributes?.title, 'Copyable text');
  if (!value?.trim() || value.length > MAX_SOURCE_LENGTH || !label) return null;
  return withElement(node, 'avi-copy', { label, value });
}

function transformHeader(node, type, inline = false) {
  const title = node.attributes?.label?.trim()
    || node.attributes?.title?.trim()
    || toString(node).trim();
  if (!title) return null;
  if (node.type === 'containerDirective') node.children = [];
  if (type === 'callout') {
    const kind = node.attributes?.kind?.toLowerCase() || 'info';
    return CALLOUT_KINDS.has(kind)
      ? withElement(node, 'avi-callout', { kind, title, inline: inline || undefined })
      : null;
  }
  const level = node.attributes?.level?.toUpperCase();
  return /^P[0-3]$/.test(level) ? withElement(node, 'avi-finding', { level, title }) : null;
}

function transformFileMention(node, file) {
  const reference = parseFileReference(node.attributes);
  const value = node.attributes?.value
    ?? node.attributes?.source
    ?? sourceForChildren(node, file);
  if (reference && !value?.trim()) {
    node.children = [];
    return { type: 'paragraph', children: [{ ...transformFileReference(node), type: 'textDirective' }] };
  }
  if (!reference || value.length > MAX_SOURCE_LENGTH) return null;
  const language = node.attributes?.language || /\.([\w]+)$/.exec(reference.path)?.[1] || 'text';
  return withElement(node, 'avi-file-mention', {
    path: reference.path,
    lineFrom: reference.lineFrom ?? undefined,
    lineTo: reference.lineTo ?? undefined,
    language: normalizeLanguage(language),
    value: value.trim(),
  });
}

function transformTabs(node) {
  if (node.type !== 'containerDirective') return null;
  const label = node.children.find((child) => child.data?.directiveLabel);
  const tabs = node.children.filter((child) => !child.data?.directiveLabel);
  const heightText = node.attributes?.height?.trim().replace(/px$/i, '') ?? '';
  const height = heightText ? Number(heightText) : null;
  if (
    tabs.length === 0
    || tabs.length > MAX_TABS
    || tabs.some((tab) => tab.type !== 'containerDirective' || tab.name.toLowerCase() !== 'avi-tab')
    || (heightText && (!/^\d+$/.test(heightText) || height < 1 || height > MAX_TABS_HEIGHT))
  ) {
    return null;
  }

  const titles = tabs.map((tab, index) => {
    const tabLabel = tab.children.find((child) => child.data?.directiveLabel);
    tab.children = tab.children.filter((child) => child !== tabLabel);
    return boundedTitle(
      tab.attributes?.title ?? tab.attributes?.label ?? (tabLabel ? toString(tabLabel) : ''),
      `Tab ${index + 1}`,
    );
  });
  const title = boundedTitle(
    node.attributes?.title ?? node.attributes?.label ?? (label ? toString(label) : ''),
    'Tabs',
  );
  if (!title || titles.includes(null)) return null;

  node.children = tabs;
  tabs.forEach((tab) => withElement(tab, 'avi-tab', {}));
  return withElement(node, 'avi-tabs', {
    title,
    titles: JSON.stringify(titles),
    height: height ?? undefined,
  });
}

function transformCodeDirective(node, file, language, hName, properties = {}) {
  const children = node.children ?? [];
  const [code] = children;
  const hasCodeChild = children.some((child) => child.type === 'code');
  if (
    Object.values(properties).some((value) => value === null)
    || (hasCodeChild && (
      children.length !== 1
      || code.lang?.toLowerCase() !== language
    ))
  ) {
    return null;
  }
  const source = node.attributes?.value
    ?? node.attributes?.source
    ?? (code?.type === 'code' ? code.value : sourceForChildren(node, file));
  return transformSource(node, source, hName, properties);
}

function transformSource(node, value, hName, properties = {}) {
  const source = value?.trim();
  if (!source || source.length > MAX_SOURCE_LENGTH) return null;
  return withElement(node, hName, { ...properties, source });
}

function boundedTitle(value, fallback) {
  const title = value?.trim() || fallback;
  return title.length <= MAX_TITLE_LENGTH ? title : null;
}

export function markdownFileReference(url) {
  if (!url || url.startsWith('//') || /^[?#]/.test(url)) return null;
  if (/^file:\/\//i.test(url)) return parseFileReference({ path: url });

  let path;
  try {
    path = decodeURIComponent(url.split(/[?#]/, 1)[0]).replaceAll('\\', '/');
  } catch {
    return null;
  }
  if (path.startsWith('//') || path.endsWith('/')) return null;
  if (!path.includes('/') && !/\.[^\s.]+$/.test(path)) return null;
  return parseFileReference({ path });
}

function parseFileReference(attributes = {}) {
  const path = attributes.path?.trim().replaceAll('\\', '/');
  if (!path || /[\u0000-\u001f]/.test(path)) return null;
  const hasSchemeOrDrive = /^[a-z][a-z\d+.-]*:/i.test(path);
  if (hasSchemeOrDrive && !/^(?:[a-z]:\/|file:\/\/)/i.test(path)) return null;

  const lineFromText = attributes['line-from'] ?? '';
  const lineToText = attributes['line-to'] ?? '';
  const lineFrom = /^\d+$/.test(lineFromText) && Number(lineFromText) > 0
    ? Number(lineFromText)
    : null;
  const lineTo = lineToText
    ? (/^\d+$/.test(lineToText) && Number(lineToText) > 0 ? Number(lineToText) : null)
    : lineFrom;
  if (
    (lineFromText && lineFrom === null)
    || (lineToText && (lineFrom === null || lineTo === null))
    || (lineFrom !== null && lineTo < lineFrom)
  ) {
    return null;
  }
  return { path, lineFrom, lineTo };
}

function normalizeLanguage(language) {
  const normalized = language.toLowerCase();
  return {
    cs: 'csharp',
    html: 'markup',
    js: 'javascript',
    md: 'markdown',
    ps1: 'powershell',
    sh: 'bash',
    ts: 'typescript',
    xml: 'markup',
  }[normalized] ?? normalized;
}

function withElement(node, hName, hProperties) {
  node.data = { ...node.data, hName, hProperties };
  return node;
}

function sourceForNode(node, file) {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  return Number.isInteger(start) && Number.isInteger(end)
    ? String(file.value).slice(start, end)
    : toString(node);
}

function sourceForChildren(node, file) {
  const start = node.children?.[0]?.position?.start?.offset;
  const end = node.children?.at(-1)?.position?.end?.offset;
  return Number.isInteger(start) && Number.isInteger(end)
    ? String(file.value).slice(start, end)
    : toString(node);
}
