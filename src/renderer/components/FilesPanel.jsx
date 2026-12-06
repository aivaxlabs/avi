import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileDiff,
  FolderSearch,
  FolderSymlink,
  GitBranch,
  LoaderCircle,
  MessageCircleQuestionMark,
  MessageSquarePlus,
  MessagesSquare,
  PencilLine,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import Prism from 'prismjs';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-diff';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-markup';
import 'prismjs/components/prism-powershell';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-yaml';
import 'prismjs/plugins/diff-highlight/prism-diff-highlight';
import 'prismjs/plugins/diff-highlight/prism-diff-highlight.css';
import iconTheme from '../../../assets/fileicons/studio-icons.json';
import { createFileEditDiff } from '../lib/file-edits.js';
import { formatBytes } from '../lib/files.js';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { FileListResizer } from './FileListResizer.jsx';
import { Overlay, Presence } from './Overlay.jsx';
import { SelectionAnnotation } from './SelectionAnnotation.jsx';

const iconAssets = import.meta.glob('../../../assets/fileicons/images/*.svg', {
  eager: true,
  import: 'default',
  query: '?url',
});
const iconUrls = Object.fromEntries(Object.entries(iconAssets).map(([path, url]) => (
  [path.split('/').at(-1), url]
)));
const statusLabels = {
  conflict: { badge: 'C', label: 'Merge conflict' },
  ignored: { badge: 'I', label: 'Ignored' },
  modified: { badge: 'M', label: 'Modified' },
  untracked: { badge: 'U', label: 'Untracked' },
};
const gitVisibleStatuses = new Set(['conflict', 'modified', 'untracked']);
const diffVisibleStatuses = new Set(['conflict', 'modified']);
const previewLanguages = {
  '.bashrc': 'bash',
  '.env': 'bash',
  '.gitignore': 'text',
  css: 'css',
  cs: 'csharp',
  html: 'markup',
  js: 'javascript',
  json: 'json',
  jsx: 'jsx',
  md: 'markdown',
  mjs: 'javascript',
  ps1: 'powershell',
  sh: 'bash',
  sql: 'sql',
  ts: 'typescript',
  tsx: 'tsx',
  xml: 'markup',
  yaml: 'yaml',
  yml: 'yaml',
};

function absoluteWorkspacePath(folderPath, targetPath) {
  if (/^(?:file:\/\/|[a-z]:[\\/]|[\\/])/i.test(targetPath)) return targetPath;
  const separator = folderPath.includes('\\') ? '\\' : '/';
  return `${folderPath.replace(/[\\/]+$/, '')}${
    targetPath ? `${separator}${targetPath.replace(/[\\/]/g, separator)}` : ''
  }`;
}

function escapeXmlAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function selectionOffset(code, container, offset) {
  const range = document.createRange();
  range.selectNodeContents(code);
  range.setEnd(container, offset);
  return range.toString().length;
}

function FileIcon({
  dark,
  expanded,
  node,
  root = false,
}) {
  const theme = dark ? iconTheme : iconTheme.light;
  const lowerName = node.name.toLowerCase();
  const extension = lowerName.includes('.') ? lowerName.split('.').at(-1) : '';
  const iconName = node.type === 'directory'
    ? root
      ? expanded
        ? theme.rootFolderExpanded
        : theme.rootFolder
      : expanded
        ? theme.folderNamesExpanded?.[lowerName] ?? theme.folderExpanded
        : theme.folderNames?.[lowerName] ?? theme.folder
    : theme.fileNames?.[node.name]
      ?? theme.fileNames?.[lowerName]
      ?? theme.fileExtensions?.[extension]
      ?? theme.file;
  const source = iconUrls[iconName] ?? iconUrls[theme.file];

  return source
    ? <img className="files-node-icon" src={source} alt="" aria-hidden="true" />
    : <span className="files-node-icon" aria-hidden="true" />;
}

export function FilesPanel({
  project,
  onAddToChat,
  onAskInSideChat,
  onQuickQuestion,
  navigation,
  onNavigationConsumed,
}) {
  const [workspace, setWorkspace] = useState(null);
  const [directories, setDirectories] = useState({});
  const [expanded, setExpanded] = useState(new Set(['']));
  const [selectedPath, setSelectedPath] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewLine, setPreviewLine] = useState(null);
  const [previewLineTo, setPreviewLineTo] = useState(null);
  const [loadingPath, setLoadingPath] = useState('');
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [selectionAction, setSelectionAction] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [gitOnly, setGitOnly] = useState(false);
  const [contextMenu, setContextMenu] = useState(null);
  const [dark, setDark] = useState(
    () => document.documentElement.getAttribute('data-color-scheme') === 'dark',
  );
  const explorerId = useId();
  const contextTargetRef = useRef(null);
  const panelRef = useRef(null);
  const revealedDiff = useRef(null);
  const codeSelection = useRef(null);
  const previewRequest = useRef(0);
  const gitFilterRequest = useRef(0);
  const windowsPaths = /^(?:[a-z]:[/\\]|[/\\]{2})/i.test(project?.path ?? '');
  const pathKey = useCallback((path) => {
    const normalized = path.replaceAll('\\', '/');
    return windowsPaths ? normalized.toLowerCase() : normalized;
  }, [windowsPaths]);
  const revealFile = useCallback(async (path, isCurrent) => {
    const parts = path.split(/[\\/]/);
    const opened = {};
    let children = workspace.children;
    let parentPath = '';

    for (const part of parts.slice(0, -1)) {
      const targetPath = pathKey(parentPath ? `${parentPath}/${part}` : part);
      const directory = children.find((entry) => entry.type === 'directory' && pathKey(entry.path) === targetPath);
      if (!directory) break;
      try {
        children = await window.chatApp.files.directory({ folderPath: project.path, directoryPath: directory.path });
      } catch {
        break;
      }
      if (!isCurrent()) return;
      parentPath = directory.path;
      opened[parentPath] = children;
    }

    if (!isCurrent() || !Object.keys(opened).length) return;
    setDirectories((current) => ({ ...current, ...opened }));
    setExpanded((current) => new Set([...current, ...Object.keys(opened)]));
  }, [pathKey, project?.path, workspace]);
  // The dangerouslySetInnerHTML wrapper objects must stay referentially stable:
  // inline literals make React rewrite every line's innerHTML on unrelated
  // re-renders (e.g. the selection toolbar), which destroys the DOM selection.
  const { highlightedLines, highlightedDiff, previewLanguage } = useMemo(() => {
    if (!['diff', 'text'].includes(preview?.kind)) {
      return { highlightedLines: [], highlightedDiff: null, previewLanguage: 'text' };
    }
    const lowerName = preview.name.toLowerCase();
    const extension = lowerName.includes('.') ? lowerName.split('.').at(-1) : lowerName;
    const language = previewLanguages[lowerName] ?? previewLanguages[extension] ?? 'text';
    if (preview.kind === 'diff') {
      const diffLanguage = language === 'text' ? 'diff' : `diff-${language}`;
      return {
        highlightedLines: [],
        highlightedDiff: {
          __html: Prism.highlight(preview.content, Prism.languages.diff, diffLanguage),
        },
        previewLanguage: diffLanguage,
      };
    }
    const grammar = Prism.languages[language];
    return {
      highlightedLines: preview.content.split('\n').map((line) => (
        grammar && line ? { __html: Prism.highlight(line, grammar, language) } : null
      )),
      highlightedDiff: null,
      previewLanguage: language,
    };
  }, [preview]);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setDark(document.documentElement.getAttribute('data-color-scheme') === 'dark');
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-scheme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    previewRequest.current += 1;
    gitFilterRequest.current += 1;
    setWorkspace(null);
    setDirectories({});
    setExpanded(new Set(['']));
    setSelectedPath('');
    setPreview(null);
    setPreviewLine(null);
    setPreviewLineTo(null);
    setError('');
    setSearchQuery('');
    setSearchResults(null);
    setSearchError('');
    setSelectionAction(null);
    setGitOnly(false);
    if (!project?.path) return undefined;

    window.chatApp.files.workspace(project.path)
      .then((result) => {
        if (!active) return;
        setWorkspace(result);
        setDirectories({ '': result.children });
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      });
    return () => {
      active = false;
    };
  }, [project?.path, refreshKey]);

  useEffect(() => {
    let active = true;
    const query = searchQuery.trim();
    if (!query || !project?.path) {
      setSearchResults(null);
      setSearchError('');
      setSearching(false);
      return undefined;
    }

    setSearching(true);
    setSearchError('');
    setSearchResults(null);
    const timeout = setTimeout(() => {
      window.chatApp.files.search({
        folderPath: project.path,
        query,
      })
        .then((results) => {
          if (active) setSearchResults(results);
        })
        .catch((nextError) => {
          if (active) {
            setSearchResults(null);
            setSearchError(nextError instanceof Error ? nextError.message : String(nextError));
          }
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 120);

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [project?.path, searchQuery]);

  useEffect(() => {
    if (!workspace || !navigation?.path || !project?.path) return undefined;
    const edit = navigation.kind === 'edit' ? navigation.edit : null;
    let active = true;
    const normalizedRoot = project.path.replaceAll('\\', '/').replace(/\/+$/, '');
    const normalizedTarget = navigation.path.replaceAll('\\', '/');
    const targetInsideRoot = pathKey(normalizedTarget).startsWith(`${pathKey(normalizedRoot)}/`);
    const unresolvedPath = targetInsideRoot
      ? normalizedTarget.slice(normalizedRoot.length + 1)
      : normalizedTarget.replace(/^\.\//, '');
    const fileUrl = /^file:\/\//i.test(navigation.path);
    const outsideWorkspace = fileUrl || unresolvedPath.startsWith('/')
      || /^[a-z]:\//i.test(unresolvedPath)
      || unresolvedPath === '..'
      || unresolvedPath.startsWith('../');
    if (outsideWorkspace && !edit && !navigation.allowExternalReference) {
      setError(`"${navigation.path}" is outside the current directory.`);
      onNavigationConsumed?.(navigation.id);
      return undefined;
    }

    const separator = project.path.includes('\\') ? '\\' : '/';
    const relativePath = fileUrl ? navigation.path
      : (outsideWorkspace ? navigation.path : unresolvedPath).replaceAll('/', separator);
    const request = ++previewRequest.current;
    const editPreview = edit ? {
      kind: 'diff',
      name: navigation.path.split(/[\\/]/).at(-1),
      content: createFileEditDiff(edit),
      allowExternalReference: outsideWorkspace,
    } : null;
    setSelectedPath(relativePath);
    setPreview(editPreview);
    setPreviewLine(edit ? null : navigation.lineFrom);
    setPreviewLineTo(edit ? null : navigation.lineTo);
    setSelectionAction(null);
    setSearchQuery('');
    setSearchResults(null);
    setError('');
    setLoadingPath(edit ? '' : relativePath);

    const isCurrent = () => active && request === previewRequest.current;
    const reveal = outsideWorkspace ? null : revealFile(relativePath, isCurrent);
    const read = edit ? null : window.chatApp.files.read({
      folderPath: project.path,
      filePath: relativePath,
      allowExternalReference: outsideWorkspace,
    })
      .then((nextPreview) => {
        if (isCurrent()) setPreview({ ...nextPreview, allowExternalReference: outsideWorkspace });
      })
      .catch((nextError) => {
        if (isCurrent()) setError(nextError instanceof Error ? nextError.message : String(nextError));
      })
      .finally(() => {
        if (isCurrent()) setLoadingPath('');
      });
    void Promise.all([reveal, read]).then(() => {
      if (active) onNavigationConsumed?.(navigation.id);
    });

    return () => {
      active = false;
    };
  }, [navigation?.id, project?.path, workspace, pathKey, revealFile]);

  useEffect(() => {
    const row = preview?.kind === 'diff'
      ? panelRef.current?.querySelector('.files-tree [aria-selected="true"], .files-tree [aria-current="true"]') : null;
    if (row && row !== revealedDiff.current) row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    revealedDiff.current = row;
  }, [preview, selectedPath, directories, expanded, gitOnly, searchQuery]);

  useEffect(() => {
    if (!previewLine || preview?.kind !== 'text') return;
    const frame = requestAnimationFrame(() => {
      panelRef.current
        ?.querySelector(`[data-files-line="${previewLine}"]`)
        ?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [preview, previewLine]);

  useEffect(() => {
    if (!contextMenu) return undefined;
    const controller = new AbortController();
    window.addEventListener('pointerdown', (event) => {
      if (event.target.closest?.('.files-context-menu')) return;
      setContextMenu(null);
    }, {
      once: true,
      signal: controller.signal,
    });
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      setContextMenu(null);
      contextTargetRef.current?.focus();
    }, { signal: controller.signal });
    window.addEventListener('resize', () => setContextMenu(null), {
      once: true,
      signal: controller.signal,
    });
    queueMicrotask(() => document.querySelector('.files-context-menu [role="menuitem"]')?.focus());
    return () => controller.abort();
  }, [contextMenu]);

  useEffect(() => {
    if (!selectionAction) return undefined;
    const controller = new AbortController();
    if (globalThis.CSS?.highlights && globalThis.Highlight && codeSelection.current) {
      CSS.highlights.set('files-code-selection', new Highlight(codeSelection.current));
    }
    window.addEventListener('pointerdown', (event) => {
      if (event.target.closest?.('.selection-action-group, .git-review-annotation')) return;
      setSelectionAction(null);
    }, { signal: controller.signal });
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (selectionAction.annotating) panelRef.current?.querySelector('.files-code')?.focus({ preventScroll: true });
      setSelectionAction(null);
      window.getSelection()?.removeAllRanges();
    }, { signal: controller.signal });
    if (!selectionAction.annotating) {
      window.addEventListener('resize', () => setSelectionAction(null), {
        once: true,
        signal: controller.signal,
      });
    }
    return () => {
      CSS.highlights?.delete('files-code-selection');
      controller.abort();
    };
  }, [selectionAction]);

  const toggleDirectory = async (path) => {
    if (expanded.has(path)) {
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(path);
        return next;
      });
      return;
    }
    setExpanded((current) => new Set([...current, path]));
    if (directories[path]) return;

    setLoadingPath(path);
    try {
      const children = await window.chatApp.files.directory({
        folderPath: project.path,
        directoryPath: path,
      });
      setDirectories((current) => ({ ...current, [path]: children }));
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setLoadingPath('');
    }
  };

  const selectFile = async (node, line = null, lineTo = line) => {
    if (node.type === 'directory') {
      await toggleDirectory(node.path);
      return;
    }
    if (node.type !== 'file') return;

    const request = ++previewRequest.current;
    setSelectedPath(node.path);
    setPreview(null);
    setPreviewLine(line);
    setPreviewLineTo(lineTo);
    setSelectionAction(null);
    setError('');
    setLoadingPath(node.path);
    try {
      const result = await window.chatApp.files.read({ folderPath: project.path, filePath: node.path });
      if (request === previewRequest.current) setPreview(result);
    } catch (nextError) {
      if (request === previewRequest.current) setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      if (request === previewRequest.current) setLoadingPath('');
    }
  };

  const showContextMenu = (event, node) => {
    event.preventDefault();
    contextTargetRef.current = event.currentTarget;
    const width = 190;
    const height = (node.type === 'file'
      ? diffVisibleStatuses.has(node.status) ? 178 : 144
      : 110) + (onQuickQuestion ? 34 : 0);
    const rect = event.currentTarget.getBoundingClientRect();
    const clientX = event.clientX || rect.left + 8;
    const clientY = event.clientY || rect.bottom;
    setContextMenu({
      node,
      left: Math.max(8, Math.min(clientX, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(clientY, window.innerHeight - height - 8)),
    });
  };

  const viewDiff = async (node) => {
    const request = ++previewRequest.current;
    setContextMenu(null);
    setSearchQuery('');
    setSearchResults(null);
    setSelectedPath(node.path);
    setPreview(null);
    setPreviewLine(null);
    setPreviewLineTo(null);
    setSelectionAction(null);
    setError('');
    setLoadingPath(node.path);
    if (searchQuery.trim() && workspace) {
      void revealFile(node.path, () => request === previewRequest.current);
    }
    try {
      const result = await window.chatApp.files.diff({ folderPath: project.path, filePath: node.path });
      if (request === previewRequest.current) setPreview(result);
    } catch (nextError) {
      if (request === previewRequest.current) setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      if (request === previewRequest.current) setLoadingPath('');
    }
  };

  const updateSelectionAction = () => {
    const selection = window.getSelection();
    if (
      (!onAddToChat && !onAskInSideChat && !onQuickQuestion)
      || !preview?.content
      || !selection
      || selection.rangeCount === 0
      || selection.isCollapsed
    ) {
      setSelectionAction(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const startElement = range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement
      : range.startContainer;
    const endElement = range.endContainer.nodeType === Node.TEXT_NODE
      ? range.endContainer.parentElement
      : range.endContainer;
    const startCode = startElement?.closest?.('code');
    const endCode = endElement?.closest?.('code');
    const startLineElement = startCode?.closest('.files-code-line');
    const endLineElement = endCode?.closest('.files-code-line');
    const diffCode = preview.kind === 'diff'
      && startCode === endCode
      && startCode?.closest('.files-diff');
    let content;
    let lineFrom;
    let lineTo;
    let charFrom;
    let charTo;
    if (diffCode && panelRef.current?.contains(diffCode)) {
      const startOffset = selectionOffset(startCode, range.startContainer, range.startOffset);
      const endOffset = selectionOffset(endCode, range.endContainer, range.endOffset);
      const beforeSelection = preview.content.slice(0, startOffset);
      const throughSelection = preview.content.slice(0, endOffset);
      content = preview.content.slice(startOffset, endOffset);
      lineFrom = beforeSelection.split('\n').length;
      lineTo = throughSelection.split('\n').length;
      charFrom = startOffset - beforeSelection.lastIndexOf('\n');
      charTo = endOffset - throughSelection.lastIndexOf('\n') - 1;
    } else if (
      startLineElement
      && endLineElement
      && panelRef.current?.contains(startLineElement)
      && panelRef.current?.contains(endLineElement)
    ) {
      const lines = preview.content.split('\n');
      lineFrom = Number(startLineElement.dataset.filesLine);
      lineTo = Number(endLineElement.dataset.filesLine);
      const startOffset = Math.min(
        selectionOffset(startCode, range.startContainer, range.startOffset),
        lines[lineFrom - 1].length,
      );
      const endOffset = Math.min(
        selectionOffset(endCode, range.endContainer, range.endOffset),
        lines[lineTo - 1].length,
      );
      content = lineFrom === lineTo
        ? lines[lineFrom - 1].slice(startOffset, endOffset)
        : [
            lines[lineFrom - 1].slice(startOffset),
            ...lines.slice(lineFrom, lineTo - 1),
            lines[lineTo - 1].slice(0, endOffset),
          ].join('\n');
      charFrom = startOffset + 1;
      charTo = endOffset;
    }
    if (!content) {
      setSelectionAction(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    const width = (onAddToChat ? 210 : 0) + (onAskInSideChat ? 132 : 0) + (onQuickQuestion ? 130 : 0);
    codeSelection.current = range.cloneRange();
    const height = 34;
    const above = rect.top - height - 8;
    setSelectionAction({
      content,
      lineFrom,
      lineTo,
      charFrom,
      charTo,
      left: Math.max(8, Math.min(
        rect.left + rect.width / 2 - width / 2,
        window.innerWidth - width - 8,
      )),
      top: above >= 8 ? above : Math.min(window.innerHeight - height - 8, rect.bottom + 8),
    });
  };

  const selectedKey = pathKey(selectedPath);
  const isVisibleNode = (node) => !gitOnly || gitVisibleStatuses.has(node.status)
    || (preview?.kind === 'diff' && (pathKey(node.path) === selectedKey || selectedKey.startsWith(`${pathKey(node.path)}/`)));
  const diffInTree = preview?.kind === 'diff' && selectedPath.split(/[\\/]/).reduce((children, _, index, parts) => {
    const path = pathKey(parts.slice(0, index + 1).join('/'));
    const entry = children?.find((node) => pathKey(node.path) === path && isVisibleNode(node));
    if (index === parts.length - 1) return entry?.type === 'file';
    return entry && expanded.has(entry.path) ? directories[entry.path] : null;
  }, directories['']);
  const selectionAttachment = (selection, comment = '') => {
    const { content, lineFrom, lineTo, charFrom, charTo } = selection;
    const lineRange = lineFrom === lineTo ? `L${lineFrom}` : `L${lineFrom}-${lineTo}`;
    const citationPath = `${selectedPath.replaceAll('\\', '/')}:${lineRange}`;
    return {
      id: crypto.randomUUID(),
      kind: 'context_marker',
      markerType: 'file_citation',
      name: `${preview.name}:${lineRange}${comment ? ' · annotation' : ''}`,
      size: 0,
      filepath: absoluteWorkspacePath(project.path, selectedPath),
      lineFrom,
      lineTo,
      charFrom,
      charTo,
      text: `<file-citation path="${escapeXmlAttribute(citationPath)}"${preview.kind === 'diff' ? ' source="diff"' : ''}>${escapeXmlAttribute(content)}${
        comment ? `\n<comment>${escapeXmlAttribute(comment)}</comment>` : ''
      }</file-citation>`,
    };
  };

  const closeSelection = () => {
    setSelectionAction(null);
    window.getSelection()?.removeAllRanges();
  };

  const renderNodes = (nodes, depth = 0) => nodes
    .filter(isVisibleNode)
    .map((node) => {
    const isExpanded = node.type === 'directory' && expanded.has(node.path);
    const status = statusLabels[node.status];
    return (
      <div className="files-tree-entry" key={node.path}>
        <button
          className={`files-tree-node file-browser-row${selectedKey === pathKey(node.path) ? ' selected' : ''}${
            node.status ? ` status-${node.status}` : ''
          }`}
          type="button"
          role="treeitem"
          aria-level={depth + 1}
          aria-selected={selectedKey === pathKey(node.path)}
          style={{ '--file-tree-depth': depth }}
          title={node.path}
          aria-expanded={node.type === 'directory' ? isExpanded : undefined}
          onClick={() => selectFile(node)}
          onContextMenu={(event) => showContextMenu(event, node)}
          onKeyDown={(event) => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              showContextMenu(event, node);
            } else if (node.type === 'directory' && event.key === 'ArrowRight' && !isExpanded) {
              event.preventDefault();
              toggleDirectory(node.path);
            } else if (node.type === 'directory' && event.key === 'ArrowLeft' && isExpanded) {
              event.preventDefault();
              toggleDirectory(node.path);
            }
          }}
        >
          <span className="file-browser-chevron" aria-hidden="true">
            {node.type === 'directory'
              ? loadingPath === node.path
                ? <LoaderCircle className="spin" size={13} />
                : isExpanded
                  ? <ChevronDown size={13} />
                  : <ChevronRight size={13} />
              : null}
          </span>
          <FileIcon dark={dark} expanded={isExpanded} node={node} />
          <span className="files-node-name">{node.name}</span>
          {node.symbolicLink && (
            <FolderSymlink size={12} aria-label="Symbolic link" />
          )}
          {node.repository && (
            <GitBranch className="files-repository-mark" size={12} aria-label="Git repository" />
          )}
          {status && (
            <span className="files-status" title={status.label} aria-label={status.label}>
              {status.badge}
            </span>
          )}
        </button>
        {isExpanded && (
          <div role="group">
            {directories[node.path]
              ? renderNodes(directories[node.path], depth + 1)
              : loadingPath !== node.path && (
                <span className="files-tree-message" style={{ '--file-tree-depth': depth + 1 }}>
                  Could not load directory
                </span>
              )}
          </div>
        )}
      </div>
    );
  });

  if (!project?.path) {
    return (
      <div className="files-panel-state">
        <FolderSearch size={20} aria-hidden="true" />
        <strong>No directory selected</strong>
        <span>Choose a project directory to browse its files.</span>
      </div>
    );
  }

  const selectedDirectory = /[\\/]/.test(selectedPath)
    ? selectedPath.replace(/[\\/][^\\/]+$/, '')
    : '';
  const hasSearch = Boolean(searchQuery.trim());
  const visibleSearchFiles = searchResults?.files.filter((result) => (
    !gitOnly || gitVisibleStatuses.has(result.status)
  )) ?? [];
  const visibleSearchContent = searchResults?.content.filter((result) => (
    !gitOnly || gitVisibleStatuses.has(result.status)
  )) ?? [];

  return (
    <section
      ref={panelRef}
      className={`files-panel file-browser-split${selectedPath ? ' has-preview' : ''}`}
      aria-label="Files"
    >
      <div className="files-explorer file-browser-navigation" id={explorerId}>
        <header className="files-explorer-header file-browser-header">
          <span>
            <strong>{workspace?.name ?? project.name}</strong>
            <small>{project.displayPath ?? project.path}</small>
          </span>
          <button
            className={gitOnly ? 'active' : undefined}
            type="button"
            aria-label="Show only Git changes"
            aria-pressed={gitOnly}
            title="Show only Git changes"
            disabled={!workspace}
            onClick={async () => {
              const request = ++gitFilterRequest.current;
              if (gitOnly) {
                setGitOnly(false);
                return;
              }

              setGitOnly(true);
              const loadedDirectories = {};
              const expandedDirectories = new Set();
              let changedDirectories = (directories[''] ?? workspace.children)
                .filter((node) => (
                  node.type === 'directory' && gitVisibleStatuses.has(node.status)
                ));

              try {
                while (changedDirectories.length > 0) {
                  changedDirectories.forEach((node) => expandedDirectories.add(node.path));
                  const unloadedDirectories = changedDirectories.filter((node) => !directories[node.path]);
                  const loadedChildren = await Promise.all(unloadedDirectories.map((node) => (
                    window.chatApp.files.directory({
                      folderPath: project.path,
                      directoryPath: node.path,
                    })
                  )));
                  if (request !== gitFilterRequest.current) return;
                  unloadedDirectories.forEach((node, index) => {
                    loadedDirectories[node.path] = loadedChildren[index];
                  });
                  changedDirectories = changedDirectories.flatMap((node) => (
                    (loadedDirectories[node.path] ?? directories[node.path])?.filter((child) => (
                      child.type === 'directory' && gitVisibleStatuses.has(child.status)
                    )) ?? []
                  ));
                }
                setDirectories((current) => ({ ...loadedDirectories, ...current }));
                setExpanded((current) => new Set([...current, ...expandedDirectories]));
              } catch (nextError) {
                if (request === gitFilterRequest.current) {
                  setError(nextError instanceof Error ? nextError.message : String(nextError));
                }
              }
            }}
          >
            <GitBranch size={14} />
          </button>
          <button
            type="button"
            aria-label="Refresh files and Git status"
            title="Refresh files and Git status"
            disabled={!workspace}
            onClick={() => setRefreshKey((current) => current + 1)}
          >
            <RefreshCw size={14} />
          </button>
        </header>
        <label className="files-search">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search files and content"
            placeholder="Search files and content"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearchQuery('');
            }}
          />
          {searching ? (
            <LoaderCircle className="spin" size={13} aria-label="Searching" />
          ) : hasSearch ? (
            <button
              className="files-search-clear"
              type="button"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => setSearchQuery('')}
            >
              <X size={12} />
            </button>
          ) : null}
        </label>
        <div
          className="files-tree file-browser-tree"
          role={hasSearch ? 'region' : 'tree'}
          aria-label={hasSearch ? 'File search results' : `Files in ${project.path}`}
        >
          {!hasSearch && !workspace && !error && (
            <div className="files-loading">
              <LoaderCircle className="spin" size={16} aria-hidden="true" />
              <span>Scanning files and Git repositories...</span>
            </div>
          )}
          {preview?.kind === 'diff' && (hasSearch || !diffInTree) && (
            <div className="files-current-diff">
              <div className="files-root-label">Current diff</div>
              <div
                className="files-tree-node file-browser-row selected"
                role={hasSearch ? undefined : 'treeitem'}
                aria-current={hasSearch ? 'true' : undefined}
                aria-selected={hasSearch ? undefined : true}
                aria-level={hasSearch ? undefined : 1}
                title={selectedPath}
              >
                <span className="file-browser-chevron" aria-hidden="true" />
                <FileIcon dark={dark} node={{ name: preview.name, type: 'file' }} />
                <span className="files-node-name">{preview.name}</span>
              </div>
            </div>
          )}
          {!hasSearch && workspace && (
            <div className="files-root">
              <div className="files-root-label">
                <FileIcon
                  dark={dark}
                  expanded
                  node={{ name: workspace.name, type: 'directory' }}
                  root
                />
                <span>{workspace.name}</span>
              </div>
              {renderNodes(directories[''] ?? [])}
              {gitOnly && !(directories[''] ?? []).some(isVisibleNode) && (
                <span className="files-tree-message">No Git changes</span>
              )}
            </div>
          )}
          {hasSearch && (
            <div className="files-search-results">
              {searching && !searchResults && (
                <div className="files-loading">
                  <LoaderCircle className="spin" size={16} aria-hidden="true" />
                  <span>Searching files and content...</span>
                </div>
              )}
              {searchError && (
                <div className="files-panel-error" role="alert">{searchError}</div>
              )}
              {visibleSearchFiles.length > 0 && (
                <section aria-labelledby="files-search-filenames">
                  <h3 id="files-search-filenames">Files</h3>
                  {visibleSearchFiles.map((result) => {
                    const status = statusLabels[result.status];
                    return (
                      <button
                        className={`files-search-result${
                          result.status ? ` status-${result.status}` : ''
                        }`}
                        type="button"
                        key={`file-${result.path}`}
                        title={result.path}
                        onClick={() => selectFile(result)}
                        onContextMenu={(event) => showContextMenu(event, result)}
                      >
                        <FileIcon dark={dark} node={result} />
                        <span>
                          <strong>{result.name}</strong>
                          <small>{result.path}</small>
                        </span>
                        {status && (
                          <span className="files-status" title={status.label}>
                            {status.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </section>
              )}
              {visibleSearchContent.length > 0 && (
                <section aria-labelledby="files-search-content">
                  <h3 id="files-search-content">Content</h3>
                  {visibleSearchContent.map((result) => {
                    const status = statusLabels[result.status];
                    return (
                      <button
                        className={`files-search-result files-search-content-result${
                          result.status ? ` status-${result.status}` : ''
                        }`}
                        type="button"
                        key={`content-${result.path}-${result.line}`}
                        title={`${result.path}:${result.line}`}
                        onClick={() => selectFile({ ...result, type: 'file' }, result.line)}
                        onContextMenu={(event) => showContextMenu(event, {
                          ...result,
                          type: 'file',
                        })}
                      >
                        <FileIcon dark={dark} node={{ ...result, type: 'file' }} />
                        <span>
                          <strong>{result.path}:{result.line}</strong>
                          <small>{result.preview}</small>
                        </span>
                        {status && (
                          <span className="files-status" title={status.label}>
                            {status.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </section>
              )}
              {searchResults
                && visibleSearchFiles.length === 0
                && visibleSearchContent.length === 0
                && !searching
                && (
                  <div className="files-panel-state">
                    <Search size={19} aria-hidden="true" />
                    <strong>No results</strong>
                    <span>Try another file name or text fragment.</span>
                  </div>
                )}
              {searchResults?.truncated && (
                <div className="files-search-limit">
                  More matches exist. Refine your search to narrow the results.
                </div>
              )}
            </div>
          )}
          {!hasSearch && error && <div className="files-panel-error" role="alert">{error}</div>}
        </div>
      </div>

      <FileListResizer controls={explorerId} />
      <div className="files-preview file-browser-detail">
        {selectedPath ? (
          <>
            <header className="files-preview-header file-browser-header">
              <button
                className="files-preview-back"
                type="button"
                aria-label="Back to files"
                title="Back to files"
                onClick={() => {
                  previewRequest.current += 1;
                  setSelectedPath('');
                  setPreview(null);
                  setLoadingPath('');
                  setSelectionAction(null);
                  setPreviewLine(null);
                  setPreviewLineTo(null);
                }}
              >
                <ArrowLeft size={14} />
              </button>
              <span className="files-preview-title" title={selectedPath}>
                <strong>{preview?.name ?? selectedPath.split(/[\\/]/).at(-1)}</strong>
                <small
                  className="files-preview-breadcrumb"
                  role="button"
                  tabIndex={0}
                  aria-label={`Directory options for ${selectedDirectory || workspace?.name}`}
                  title="Right-click for directory options"
                  onContextMenu={(event) => showContextMenu(event, {
                    name: selectedDirectory.split(/[\\/]/).at(-1) || workspace?.name,
                    path: selectedDirectory,
                    type: 'directory',
                  })}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'ContextMenu'
                      || (event.shiftKey && event.key === 'F10')
                      || event.key === 'Enter'
                      || event.key === ' '
                    ) {
                      showContextMenu(event, {
                        name: selectedDirectory.split(/[\\/]/).at(-1) || workspace?.name,
                        path: selectedDirectory,
                        type: 'directory',
                      });
                    }
                  }}
                >
                  {selectedDirectory || workspace?.name}
                </small>
              </span>
            </header>
            <div className="files-preview-content">
              {loadingPath === selectedPath ? (
                <div className="files-panel-state">
                  <LoaderCircle className="spin" size={18} aria-hidden="true" />
                  <span>Opening preview...</span>
                </div>
              ) : preview?.kind === 'text' ? (
                <pre
                  className="files-code file-browser-code"
                  tabIndex={0}
                  aria-label={`Read-only preview of ${preview.name}`}
                  onMouseUp={updateSelectionAction}
                  onKeyUp={updateSelectionAction}
                  onScroll={() => setSelectionAction((current) => current?.annotating ? current : null)}
                >
                  {preview.content.split('\n').map((line, index) => (
                    <span
                      className={`files-code-line${
                        previewLine !== null
                        && index + 1 >= previewLine
                        && index + 1 <= (previewLineTo ?? previewLine)
                          ? ' target-line'
                          : ''
                      }`}
                      data-files-line={index + 1}
                      key={`${index}-${line.slice(0, 12)}`}
                    >
                      <span aria-hidden="true">{index + 1}</span>
                      {highlightedLines[index] ? (
                        <code dangerouslySetInnerHTML={highlightedLines[index]} />
                      ) : (
                        <code>{line || ' '}</code>
                      )}
                    </span>
                  ))}
                </pre>
              ) : preview?.kind === 'diff' ? (
                <pre
                  className={`files-code file-browser-code files-diff diff-highlight language-${previewLanguage}`}
                  tabIndex={0}
                  aria-label={`Diff for ${preview.name}`}
                  onMouseUp={updateSelectionAction}
                  onKeyUp={updateSelectionAction}
                  onScroll={() => setSelectionAction((current) => current?.annotating ? current : null)}
                >
                  {preview.content ? (
                    <code
                      className={`diff-highlight language-${previewLanguage}`}
                      dangerouslySetInnerHTML={highlightedDiff}
                    />
                  ) : <span className="files-edit-empty">No diff available</span>}
                </pre>
              ) : preview?.kind === 'image' ? (
                <div className="files-image-preview">
                  <img src={preview.dataUrl} alt={preview.name} />
                  <span>{formatBytes(preview.size)}</span>
                </div>
              ) : preview ? (
                <div className="files-panel-state">
                  <FolderSymlink size={20} aria-hidden="true" />
                  <strong>
                    {preview.kind === 'large' ? 'File is too large to preview' : 'Preview unavailable'}
                  </strong>
                  <span>
                    {preview.reason === 'lines'
                      ? `Previews are limited to ${preview.lineLimit.toLocaleString()} lines.`
                      : `${formatBytes(preview.size)} · Open it with the default application.`}
                  </span>
                  <button
                    className="button"
                    type="button"
                    onClick={async () => {
                      await window.chatApp.files.open({
                        folderPath: project.path,
                        filePath: selectedPath,
                        allowExternalReference: preview.allowExternalReference === true,
                      }).catch((nextError) => (
                        setError(nextError instanceof Error ? nextError.message : String(nextError))
                      ));
                    }}
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    Open externally
                  </button>
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <div className="files-panel-state">
            <FolderSearch size={20} aria-hidden="true" />
            <strong>Select a file</strong>
            <span>Its read-only preview will open here.</span>
          </div>
        )}
      </div>

      <Presence when={selectionAction}>{(selectionAction) => createPortal(
        selectionAction.annotating ? (
          <SelectionAnnotation
            selection={selectionAction}
            placeholder="Add a comment..."
            onClose={() => {
              panelRef.current?.querySelector('.files-code')?.focus({ preventScroll: true });
              closeSelection();
            }}
            onSubmit={(comment) => {
              onAddToChat?.(selectionAttachment(selectionAction, comment));
              closeSelection();
            }}
          />
        ) : <Overlay
          className="selection-action-group"
          role="toolbar"
          aria-label="Selected code actions"
          style={{ left: selectionAction.left, top: selectionAction.top }}
          onPointerDown={(event) => event.preventDefault()}
        >
          {onAddToChat && (
            <button type="button" onClick={() => setSelectionAction((current) => current && { ...current, annotating: true })}>
              <PencilLine size={13} aria-hidden="true" />
              <span>Annotate</span>
            </button>
          )}
          {[
            [onAddToChat, MessageSquarePlus, 'Mention on Chat'],
            [onAskInSideChat, MessagesSquare, 'Ask in Side Chat'],
            [onQuickQuestion && ((attachment) => onQuickQuestion({
              label: `${attachment.name}: ${selectionAction.content}`,
              left: selectionAction.left,
              top: selectionAction.top,
              context: { source: 'files', workspacePath: project.path, attachments: [attachment] },
            })), MessageCircleQuestionMark, 'Quick question'],
          ].filter(([callback]) => callback).map(([callback, Icon, label]) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                callback(selectionAttachment(selectionAction));
                closeSelection();
              }}
            >
              <Icon size={13} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </Overlay>,
        document.body,
      )}</Presence>

      <Presence when={contextMenu}>{(contextMenu) => createPortal(
        <DropdownMenu
          className="files-context-menu"
          fixed
          role="menu"
          aria-label={`Actions for ${contextMenu.node.name}`}
          style={{ left: contextMenu.left, top: contextMenu.top }}
        >
          {[
            [onAddToChat, <MessageSquarePlus size={14} />, 'Add to chat'],
            [onQuickQuestion && ((attachment) => onQuickQuestion({
              label: contextMenu.node.path || contextMenu.node.name,
              left: contextMenu.left,
              top: contextMenu.top,
              context: { source: 'files', workspacePath: project.path, attachments: [attachment] },
            })), <MessageCircleQuestionMark size={14} />, 'Quick question'],
          ].filter(([callback, , label]) => callback || label === 'Add to chat').map(([callback, icon, label]) => (
            <DropdownMenuItem
              key={label}
              icon={icon}
              role="menuitem"
              disabled={!callback}
              onClick={() => {
                const absolutePath = absoluteWorkspacePath(
                  project.path,
                  contextMenu.node.path,
                );
                const referenceType = contextMenu.node.type === 'directory'
                  ? 'directory'
                  : 'file';
                callback?.({
                  id: crypto.randomUUID(),
                  kind: 'context_marker',
                  markerType: `${referenceType}_reference`,
                  name: contextMenu.node.name,
                  size: 0,
                  filepath: absolutePath,
                  text: `<${referenceType}-reference filepath="${
                    escapeXmlAttribute(absolutePath)
                  }"></${referenceType}-reference>`,
                });
                setContextMenu(null);
              }}
            >
              {label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem
            icon={<Copy size={14} />}
            role="menuitem"
            onClick={async () => {
              setContextMenu(null);
              await window.chatApp.files.copyPath({
                folderPath: project.path,
                filePath: contextMenu.node.path,
              }).catch((nextError) => (
                setError(nextError instanceof Error ? nextError.message : String(nextError))
              ));
            }}
          >
            Copy path
          </DropdownMenuItem>
          <div className="dropdown-menu-divider" role="separator" />
          {contextMenu.node.type === 'file' && diffVisibleStatuses.has(contextMenu.node.status) && (
            <DropdownMenuItem
              icon={<FileDiff size={14} />}
              role="menuitem"
              onClick={() => viewDiff(contextMenu.node)}
            >
              View diff
            </DropdownMenuItem>
          )}
          {contextMenu.node.type === 'file' && (
            <DropdownMenuItem
              icon={<ExternalLink size={14} />}
              role="menuitem"
              onClick={async () => {
                setContextMenu(null);
                await window.chatApp.files.open({
                  folderPath: project.path,
                  filePath: contextMenu.node.path,
                }).catch((nextError) => (
                  setError(nextError instanceof Error ? nextError.message : String(nextError))
                ));
              }}
            >
              Open
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            icon={<FolderSearch size={14} />}
            role="menuitem"
            onClick={async () => {
              setContextMenu(null);
              const method = contextMenu.node.type === 'directory' ? 'open' : 'reveal';
              await window.chatApp.files[method]({
                folderPath: project.path,
                filePath: contextMenu.node.path,
              }).catch((nextError) => (
                setError(nextError instanceof Error ? nextError.message : String(nextError))
              ));
            }}
          >
            Open in Explorer
          </DropdownMenuItem>
        </DropdownMenu>,
        document.body,
      )}</Presence>
    </section>
  );
}
