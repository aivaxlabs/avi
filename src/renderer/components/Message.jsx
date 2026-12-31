import { isInlineContext } from '../../shared/attachments.js';
import { DISPLAY_META_PARAMETERS } from '../../shared/invocation-meta.js';
import {
  ArrowRightLeft,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CircleStop,
  Copy,
  ExternalLink,
  FileDiff,
  FilePenLine,
  FileText,
  FolderDown,
  FolderTree,
  GitFork,
  Globe,
  BotMessageSquare,
  Info,
  KeyRound,
  ListChecks,
  LoaderCircle,
  MessageSquarePlus,
  MessagesSquare,
  Moon,
  PanelRightOpen,
  Reply,
  RotateCcw,
  ScanSearch,
  Send,
  Sparkles,
  SquareFunction,
  Target,
  TerminalSquare,
  Wrench,
  Workflow,
  X,
  AtSign,
} from 'lucide-react';
import Prism from 'prismjs';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-markup';
import 'prismjs/components/prism-powershell';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-typescript';
import {
  createContext,
  isValidElement,
  memo,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import { useFileReferenceMenu } from './FileReferenceMenu.jsx';
import { useImageContextMenu } from './ImageContextMenu.jsx';
import remarkDirective from 'remark-directive';
import remarkGfm from 'remark-gfm';
import { formatBytes } from '../lib/files.js';
import { consolidateFileEdits, createUndoPrompt } from '../lib/file-edits.js';
import { isHumanUserMessage, parseStructuredUserMessage } from '../lib/message-groups.js';
import { timelineMarkers } from '../lib/chat-error.js';
import { ChatErrorAlert } from './ChatErrorAlert.jsx';
import { quoteMatches } from '../../shared/bot-chat.js';
import { markdownFileReference, remarkAviDirectives } from '../lib/markdown-directives.js';
import { directivesToMarkdown, extractMessageAsides } from '../../shared/directive-markdown.js';
import { ChatSecret, SecretMessageScope } from './ChatSecret.jsx';
import { ScrollFollow } from '../lib/scroll-follow.js';
import { classNames, formatMetricDuration } from '../lib/format.js';
import { AttachmentImage, AttachmentVideo, useAttachmentPreview } from './AttachmentVideo.jsx';
import { BlobAvatar } from './BlobAvatar.jsx';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { CopyablePanel, RichContent } from './RichContent.jsx';
import {
  answerTextFromTextualBlocks,
  executionPlansFromTextualBlocks,
} from '../../shared/textual-blocks.js';
import { Overlay, Presence } from './Overlay.jsx';

const compactTokenFormatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const STANDARD_MARKDOWN_PLUGINS = Object.freeze([remarkGfm]);
const TOOL_LABEL_INTERVAL_MS = 3_000;
const toolCallDetailsCache = new Map();
const MARKDOWN_PLUGINS = Object.freeze([
  remarkDirective,
  remarkAviDirectives,
  ...STANDARD_MARKDOWN_PLUGINS,
]);
const MemoizedMarkdown = memo(ReactMarkdown);
export const MentionContext = createContext({ bots: [], threads: [], onOpenThread: null });
export const MessageMentionContext = createContext({ messages: [], onSelect: null });
export const MessageAnchorContext = createContext(null);
const MarkdownFolderContext = createContext(null);

export function MarkdownFolder({ path, children }) {
  return <MarkdownFolderContext value={path}>{children}</MarkdownFolderContext>;
}

const fileReferenceUrlTransform = (url) => /^(?:file:\/\/|[a-z]:(?:\/|%5C))/i.test(url) ? url : defaultUrlTransform(url);
const TOOL_ICONS = Object.freeze({
  ask_question: CircleHelp,
  send_user_prompt: CircleHelp,
  chat_create_thread: MessageSquarePlus,
  chat_export_thread: FolderDown,
  chat_inspect_thread: ScanSearch,
  chat_interrupt_thread: CircleStop,
  chat_list_folders: FolderTree,
  chat_list_threads: MessagesSquare,
  chat_send_prompt: Send,
  chat_spawn_subagent: Bot,
  dispatch_sidekick: Bot,
  invoke_specialized_agent: BotMessageSquare,
  read_file: FileText,
  read_terminal_output: TerminalSquare,
  read_url: Globe,
  release_semaphore: Moon,
  run_in_terminal: TerminalSquare,
  sleep: Moon,
  sleep_semaphore: Moon,
  send_to_terminal: TerminalSquare,
  start_goal: Target,
  update_goal_status: Target,
  update_tasks: ListChecks,
  write_file: FilePenLine,
});
function formatToolLabel(name) {
  const identifier = String(name || 'tool').trim();
  if (identifier === 'invoke_specialized_agent') return 'Specialized Agent';

  const readableName = identifier
    .replace(/[_:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return readableName
    ? readableName[0].toUpperCase() + readableName.slice(1)
    : 'Tool';
}

export function Message({
  message,
  modelName,
  workedMessages,
  trailingMessages,
  workedStartedAt,
  onFork,
  onRetry,
  onResume,
  runActive,
  questionPending,
  onSendContinuation,
  onUndoEdits,
  onOpenFileEdit,
  onImplementPlan,
  onOpenFileReference,
  onFileReferenceAction,
  showContinuations,
  canRetry,
  canResume,
  editing = false,
  onEdit,
  editor = null,
  reaction = null,
}) {
  if (message.role === 'user') {
    return (
      <UserMessage
        message={message}
        editing={editing}
        onEdit={onEdit}
        editor={editor}
        reaction={reaction}
      />
    );
  }
  const compression = message.role === 'system'
    ? message.segments.find((segment) => segment.type === 'context-compression')
    : null;
  if (compression) {
    return (
      <article
        className="message-row context-compression-row"
        data-message-id={message.id}
        aria-live="polite"
      >
        <ContextCompressionIndicator compression={compression} status={message.status} />
      </article>
    );
  }
  return (
    <MessageAnchorContext value={message.id}>
      <SecretMessageScope key={message.id}>
        <AssistantMessage
          message={message}
          modelName={modelName}
          workedMessages={workedMessages}
          trailingMessages={trailingMessages}
          workedStartedAt={workedStartedAt}
          onFork={onFork}
          onRetry={onRetry}
          onResume={onResume}
          runActive={runActive}
          questionPending={questionPending}
          onSendContinuation={onSendContinuation}
          onUndoEdits={onUndoEdits}
          onOpenFileEdit={onOpenFileEdit}
          onImplementPlan={onImplementPlan}
          onOpenFileReference={onOpenFileReference}
          onFileReferenceAction={onFileReferenceAction}
          showContinuations={showContinuations}
          canRetry={canRetry}
          canResume={canResume}
        />
      </SecretMessageScope>
    </MessageAnchorContext>
  );
}

export function parseSubagentReport(message) {
  const structured = parseStructuredUserMessage(message);
  return structured?.type === 'subagent-report' ? structured : null;
}

function SubagentReportCard({ report }) {
  return (
    <section className="subagent-report-card" aria-label={`Report from ${report.title}`}>
      <header className="subagent-report-header">
        <span className="subagent-report-icon" aria-hidden="true">
          {report.specializedAgent ? <BotMessageSquare size={15} /> : <Bot size={15} />}
        </span>
        <span className="subagent-report-heading">
          <small>{report.specializedAgent ? 'Specialized Agent report' : 'Sub-agent report'}</small>
          <strong>{report.title}</strong>
        </span>
        <code title={report.threadId}>{report.threadId.slice(0, 8)}</code>
        <button
          type="button"
          aria-label={`Copy report from ${report.title}`}
          title="Copy report"
          onClick={() => copyText(report.body)}
        >
          <Copy size={14} />
        </button>
      </header>
      <div className="subagent-report-body">
        <SecretMessageScope><MarkdownSegment text={report.body} finalized /></SecretMessageScope>
      </div>
    </section>
  );
}

const MessageAsides = createContext(null);

function AsideToggle({ target }) {
  const { onOpenAside } = useContext(MentionContext);
  const asides = useContext(MessageAsides);
  const text = asides?.get(target);
  if (!text || !onOpenAside) return <em>#{target}</em>;
  return (
    <button
      type="button"
      className="file-reference-link"
      title={`Open #${target} in auxiliary panel`}
      onClick={() => onOpenAside({ id: target, text })}
    >
      <PanelRightOpen size={13} aria-hidden="true" />
      <span>#{target}</span>
    </button>
  );
}

function MentionLink({ kind, target }) {
  const { bots, threads, onOpenThread } = useContext(MentionContext);
  const bot = bots.find((item) => (kind === 'bot' ? item.id : item.conversationId) === target);
  const threadId = kind === 'bot' ? bot?.conversationId : target;
  const label = bot?.name
    ?? threads.find((thread) => thread.id === threadId)?.title
    ?? `${kind === 'bot' ? 'Bot' : 'Thread'} ${target.slice(0, 8)}`;
  const Icon = bot ? Bot : MessagesSquare;
  if (!onOpenThread || !threadId) {
    return <span className="file-reference-link mention-link" title={target}><Icon size={13} aria-hidden="true" /><span>{label}</span></span>;
  }
  return (
    <a
      className="file-reference-link mention-link"
      href={`#thread=${encodeURIComponent(threadId)}`}
      title={`Open ${bot ? 'bot' : 'thread'} ${label}`}
      onClick={(event) => {
        event.preventDefault();
        onOpenThread(threadId);
      }}
    >
      <Icon size={13} aria-hidden="true" />
      <span>{label}</span>
    </a>
  );
}

function MessageMentionLink({ quote }) {
  const { messages, onSelect } = useContext(MessageMentionContext);
  const anchor = useContext(MessageAnchorContext);
  const anchorIndex = messages.findIndex((message) => message.id === anchor?.split(':')[0]);
  const target = messages.slice(0, Math.max(anchorIndex, 0)).findLast((message) => (
    !message.hidden && isHumanUserMessage(message) && (!quote || quoteMatches(message.content, quote))
  ));
  return (
    <ReplyQuote text={quote || target?.content || 'Message'} onSelect={target && onSelect ? () => onSelect(target.id) : null} />
  );
}

function ReplyQuote({ text, onSelect }) {
  const content = (
    <>
      <Reply size={13} aria-hidden="true" />
      <span>{text}</span>
    </>
  );
  return onSelect ? (
    <button type="button" className="message-mention" title="Show message" onClick={onSelect}>{content}</button>
  ) : (
    <span className="message-mention">{content}</span>
  );
}

function CrossMessageSender({ bot, fromBot, source, mention }) {
  if (fromBot) {
    return (
      <>
        {bot ? (
          <BlobAvatar name={bot.id} shape={bot.avatarShape} color={bot.avatarColor} size={28} fps={0} />
        ) : (
          <span className="subagent-report-icon" aria-hidden="true"><Bot size={15} /></span>
        )}
        <span className="subagent-report-heading">
          <strong title={source}>{source}</strong>
          <small>{mention ? 'Mentioned you' : 'Bot message'}</small>
        </span>
      </>
    );
  }

  return (
    <>
      <span className="subagent-report-icon" aria-hidden="true">
        {mention ? <AtSign size={15} /> : <ArrowRightLeft size={15} />}
      </span>
      <span className="subagent-report-heading">
        <small>{mention ? 'Mentioned you' : 'Cross-thread message'}</small>
        <strong>{mention ? source : 'From thread'}</strong>
      </span>
    </>
  );
}

function CrossThreadMessageCard({ message }) {
  const { bots, onOpenThread } = useContext(MentionContext);
  const bot = bots.find((item) => item.conversationId === message.sourceThreadId);
  const fromBot = Boolean(bot) || message.sourceRole === 'bot';
  const source = bot?.name ?? message.sourceName ?? message.sourceThreadId.slice(0, 8);
  const sender = `${fromBot ? 'bot' : 'thread'} ${source}`;
  const label = message.mention ? `The ${sender} mentioned this thread` : `Message from ${sender}`;

  return (
    <section
      className={classNames('subagent-report-card cross-thread-message-card', message.mention && 'mention')}
      aria-label={label}
    >
      <header className="subagent-report-header">
        <CrossMessageSender bot={bot} fromBot={fromBot} source={source} mention={message.mention} />
        {onOpenThread ? (
          <button
            type="button"
            className="cross-thread-source"
            title={`Open thread ${message.sourceThreadId}`}
            onClick={() => onOpenThread(message.sourceThreadId)}
          >
            <code>{message.sourceThreadId.slice(0, 8)}</code>
          </button>
        ) : (
          <code title={message.sourceThreadId}>{message.sourceThreadId.slice(0, 8)}</code>
        )}
        <button
          type="button"
          aria-label={`Copy message from ${sender}`}
          title="Copy message"
          onClick={() => copyText(message.body)}
        >
          <Copy size={14} />
        </button>
      </header>
      <div className="subagent-report-body">
        <SecretMessageScope><MarkdownSegment text={message.body} finalized /></SecretMessageScope>
      </div>
    </section>
  );
}

export function attachmentOpenProps(attachment, onPreview) {
  const previewable = ['image_url', 'video_url'].includes(attachment.kind)
    ? Boolean(attachment.dataUrl || attachment.messageId)
    : attachment.kind === 'input_audio'
      ? Boolean(attachment.base64 || attachment.messageId)
      : typeof attachment.text === 'string';
  if (attachment.kind === 'context_marker' || !(attachment.path || previewable)) return {};

  const open = () => {
    const preview = () => previewable && onPreview(attachment);
    if (attachment.path) window.chatApp.attachments.open(attachment.path).catch(preview);
    else preview();
  };

  return {
    role: 'button',
    tabIndex: 0,
    'aria-label': `Open ${attachment.name}`,
    onClick: (event) => {
      if (!event.target.closest('button, video')) open();
    },
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      open();
    },
  };
}

export function AttachmentLightbox({ attachment, onClose, onImageContextMenu }) {
  const previewUrl = useAttachmentPreview(attachment);
  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  return createPortal(
    <Overlay
      className="attachment-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview: ${attachment.name}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {attachment.kind === 'video_url' ? (
        <AttachmentVideo attachment={attachment} controls autoPlay />
      ) : attachment.kind === 'image_url' ? (
        <AttachmentImage
          attachment={attachment}
          alt={attachment.name}
          onContextMenu={onImageContextMenu && ((event) => onImageContextMenu(event, attachment))}
        />
      ) : attachment.kind === 'input_audio' ? (
        <audio controls autoPlay src={attachment.base64 ? `data:${attachment.mime};base64,${attachment.base64}` : previewUrl} />
      ) : (
        <pre>{attachment.text}</pre>
      )}
      <button
        type="button"
        aria-label="Close preview"
        title="Close"
        autoFocus
        onClick={onClose}
      >
        <X size={18} />
      </button>
    </Overlay>,
    document.body,
  );
}

function UserMessage({ message, editing, onEdit, editor, reaction = null }) {
  const [lightboxAttachment, setLightboxAttachment] = useState(null);
  const [openImageContextMenu, imageContextMenu] = useImageContextMenu();
  const { onSelect: onSelectMessage } = useContext(MessageMentionContext);
  const replies = message.attachments.filter((attachment) => attachment.markerType === 'reply');
  const visibleAttachments = message.attachments.filter((attachment) => (
    attachment.markerType !== 'reply' && !isInlineContext(attachment)
  ));
  const content = (message.content ?? '').trim();
  const report = parseSubagentReport(message);

  if (report) {
    return (
      <article className="message-row subagent-report-row" data-message-id={message.id}>
        <SubagentReportCard report={report} />
      </article>
    );
  }

  const crossMessageEnvelope = /^<cross-message\b([^>]*)>\s*([\s\S]*?)\s*<\/cross-message>$/
    .exec(content);
  const sourceThreadId = crossMessageEnvelope
    ? /\bfrom_thread_id="([^"]+)"/.exec(crossMessageEnvelope[1])?.[1]
    : null;

  if (crossMessageEnvelope && sourceThreadId) {
    return (
      <article className="message-row subagent-report-row" data-message-id={message.id}>
        <CrossThreadMessageCard message={parseStructuredUserMessage(message)} />
      </article>
    );
  }

  const hasBubble = Boolean(message.content) || message.status === 'waiting_mcp';

  if (editing) {
    return (
      <article className="message-row user-row editing" data-message-id={message.id}>
        {editor}
      </article>
    );
  }

  return (
    <article className="message-row user-row" data-message-id={message.id}>
      <div className="user-message-content">
        {message.fromAgent && (
          <small className="agent-message-marker">Sent from another agent</small>
        )}
        {replies.map((attachment) => (
          <ReplyQuote
            key={attachment.id}
            text={attachment.name}
            onSelect={onSelectMessage && attachment.markerKey ? () => onSelectMessage(attachment.markerKey) : null}
          />
        ))}
        {hasBubble && (
          <div className="user-bubble">
            {message.content && <div className="plain-text">{message.content}</div>}
            {/* {message.status === 'waiting_mcp' && (
              <span className="user-message-status" role="status">
                Waiting for MCP servers...
              </span>
            )} */}
          </div>
        )}
        {visibleAttachments.length > 0 && (
          <div className="attachment-list user-attachment-list" aria-label="Message attachments">
            {visibleAttachments.map((attachment) => (
              attachment.kind === 'image_url' && (attachment.dataUrl || attachment.path || attachment.messageId)
                ? (
                    <button
                      key={attachment.id}
                      className="user-attachment-image"
                      type="button"
                      aria-label={`Open ${attachment.name}`}
                      title={attachment.name}
                      onClick={() => setLightboxAttachment(attachment)}
                      onContextMenu={(event) => openImageContextMenu(event, attachment)}
                    >
                      <AttachmentImage attachment={attachment} alt={attachment.name} />
                    </button>
                  )
                : attachment.kind === 'video_url' && (attachment.path || attachment.dataUrl || attachment.messageId)
                  ? (
                      <div key={attachment.id} className="user-attachment-video" title={attachment.name}>
                        <AttachmentVideo attachment={attachment} controls preload="metadata" />
                      </div>
                    )
                  : (
                    <span
                      key={attachment.id}
                      className={`attachment-pill${attachment.kind === 'context_marker' ? ' context-marker' : ''}`}
                      {...attachmentOpenProps(attachment, setLightboxAttachment)}
                    >
                      {attachment.kind === 'secret' && <KeyRound size={13} />}
                      {attachment.kind === 'context_marker' && (
                        attachment.markerType === 'workflow'
                          ? <Workflow size={13} />
                          : attachment.markerType === 'agent'
                            ? <BotMessageSquare size={13} />
                          : attachment.markerType === 'work_item'
                            ? <ListChecks size={13} />
                            : attachment.markerType === 'directory_reference'
                              ? <FolderTree size={13} />
                              : attachment.markerType?.startsWith('file_')
                                ? <FileText size={13} />
                                : <Sparkles size={13} />
                      )}
                      <span className="attachment-name" title={attachment.name}>{attachment.name}</span>
                      {!['context_marker', 'secret'].includes(attachment.kind) && <small>{formatBytes(attachment.size)}</small>}
                    </span>
                  )
            ))}
          </div>
        )}
        {reaction && <span className="message-reaction" role="img" aria-label={`Bot reacted ${reaction}`}>{reaction}</span>}
        <div className="user-message-actions">
          {!message.fromAgent && onEdit && (
            <button
              className="user-message-action"
              type="button"
              aria-label="Edit message"
              title="Edit"
              onClick={onEdit}
            >
              <FilePenLine size={14} />
            </button>
          )}
          <button
            className="user-message-action"
            type="button"
            aria-label="Copy message"
            title="Copy"
            onClick={() => copyText(message.content)}
          >
            <Copy size={14} />
          </button>
        </div>
      </div>
      <Presence when={lightboxAttachment}>{(lightboxAttachment) => (
        <AttachmentLightbox
          attachment={lightboxAttachment}
          onClose={() => setLightboxAttachment(null)}
          onImageContextMenu={openImageContextMenu}
        />
      )}</Presence>
      {imageContextMenu}
    </article>
  );
}

function AssistantMessage({
  message,
  modelName,
  workedMessages = [],
  trailingMessages = [],
  workedStartedAt,
  onFork,
  onRetry,
  onResume,
  runActive,
  questionPending,
  onSendContinuation,
  onUndoEdits,
  onOpenFileEdit,
  onImplementPlan,
  onOpenFileReference,
  onFileReferenceAction,
  showContinuations,
  canRetry,
  canResume,
}) {
  const [usageOpen, setUsageOpen] = useState(false);
  const [showAllEdits, setShowAllEdits] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [responseCopied, setResponseCopied] = useState(false);
  const [lightboxAttachment, setLightboxAttachment] = useState(null);
  const [openImageContextMenu, imageContextMenu] = useImageContextMenu();
  const usageRef = useRef(null);
  const copyResetTimerRef = useRef(null);
  const content = message.content || '';
  const activelyStreaming = message.status === 'streaming' && runActive;
  const timeline = useMemo(() => buildMessageTimeline(message), [content, message.segments]);
  const timelinePartition = useMemo(
    () => partitionTimeline(timeline, activelyStreaming),
    [activelyStreaming, timeline],
  );
  const thinking = useMemo(() => {
    let status = 'Thinking';
    let tools = [];

    for (const segment of message.segments ?? []) {
      if (segment.type === 'tool-call' && segment.invocationGoal) {
        tools.push(segment.invocationGoal);
        continue;
      }

      const statusLabel = segment.type === 'reasoning' ? parseReasoningStatus(segment.text) : null;
      if (statusLabel === null) continue;

      status = statusLabel;
      tools = [];
    }

    return { status, tools };
  }, [message.segments]);
  const toolCount = thinking.tools.length;
  const [labelState, setLabelState] = useState(() => ({
    count: toolCount,
    next: toolCount,
    index: toolCount - 1,
    label: thinking.tools.at(-1) ?? thinking.status,
    previous: null,
  }));
  let labelWalk = labelState;

  if (labelState.count !== toolCount) {
    const pending = labelState.next >= labelState.count - 1 ? labelState.count : labelState.next;

    labelWalk = {
      count: toolCount,
      next: pending >= toolCount - 1 ? toolCount : pending,
      index: toolCount - 1,
    };
  }

  const thinkingLabel = thinking.tools[labelWalk.index] ?? thinking.status;

  if (labelWalk !== labelState || labelState.label !== thinkingLabel) {
    setLabelState({
      ...labelWalk,
      label: thinkingLabel,
      previous: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? null
        : labelState.label === thinkingLabel ? labelState.previous : labelState.label,
    });
  }

  const durationLabel = formatWorkedDuration(
    workedStartedAt ?? message.createdAt,
    activelyStreaming ? null : message.updatedAt,
  );
  const answerText = useMemo(() => answerTextFromTextualBlocks(content), [content]);
  const registeredTime = new Date(message.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const hasUsageDetails = [
    message.usage?.inputTokens,
    message.usage?.outputTokens,
    message.usage?.cachedInputTokens,
    message.usage?.tokensPerSecond,
    message.usage?.latencyMs,
    message.usage?.durationMs,
  ].some((value) => Number.isFinite(value));
  const cachedInputPercentage = Number.isFinite(message.usage?.inputTokens)
    && Number.isFinite(message.usage?.cachedInputTokens)
    && message.usage.inputTokens > 0
    ? message.usage.cachedInputTokens / message.usage.inputTokens
    : null;
  const canResumeFromFailure = canResume && !activelyStreaming;
  // 2026-12-26: consolidateFileEdits runs a full line diff per file, so only
  // compute it when the edit summary will actually render. Review when the
  // summary gains other consumers.
  const showEditSummary = !activelyStreaming && message.status === 'completed';
  const edits = useMemo(
    () => (showEditSummary ? consolidateFileEdits([...workedMessages, message]) : []),
    [message, showEditSummary, workedMessages],
  );

  useEffect(() => () => clearTimeout(copyResetTimerRef.current), []);

  useEffect(() => {
    if (!activelyStreaming || labelWalk.next >= toolCount) return undefined;

    const timer = setTimeout(() => setLabelState((current) => ({
      ...current,
      index: current.next,
      next: current.next + 1,
    })), TOOL_LABEL_INTERVAL_MS);

    return () => clearTimeout(timer);
  }, [activelyStreaming, labelWalk.next, toolCount]);

  useEffect(() => {
    if (!usageOpen) return undefined;

    const closeUsage = (event) => {
      if (!usageRef.current?.contains(event.target)) {
        setUsageOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeUsage);
    return () => document.removeEventListener('pointerdown', closeUsage);
  }, [usageOpen]);

  return (
    <article className="message-row assistant-row" data-message-id={message.id}>
      <div className="assistant-message">
        {timeline.length > 0 || workedMessages.length > 0 ? (
          <div className="assistant-timeline">
            {activelyStreaming && workedMessages.map((workedMessage) => (
              <WorkedMessage
                key={workedMessage.id}
                message={workedMessage}
                onOpenFileReference={onOpenFileReference}
                onFileReferenceAction={onFileReferenceAction}
              />
            ))}
            {!activelyStreaming && (
              timelinePartition.workedItems.length > 0 || workedMessages.length > 0
            ) && (
              <WorkedBlock
                key={workedBlockKey(timelinePartition, workedMessages)}
                items={timelinePartition.workedItems}
                messages={workedMessages}
                label={durationLabel}
                onOpenFileReference={onOpenFileReference}
                onFileReferenceAction={onFileReferenceAction}
              />
            )}
            {timelinePartition.finalItems.map((item, index) => (
              <TimelineItem
                key={item.id}
                item={item}
                streaming={activelyStreaming}
                trailing={index === timelinePartition.finalItems.length - 1}
                onImplementPlan={
                  message.workMode === 'plan' && message.status === 'completed'
                    ? onImplementPlan
                    : null
                }
                onOpenFileReference={onOpenFileReference}
                onFileReferenceAction={onFileReferenceAction}
              />
            ))}
          </div>
        ) : null}
        {message.attachments.some((attachment) => (
          attachment.kind === 'image_url' && (attachment.dataUrl || attachment.path || attachment.messageId)
        )) && (
          <div className="attachment-list user-attachment-list" aria-label="Generated images">
            {message.attachments.filter((attachment) => (
              attachment.kind === 'image_url' && (attachment.dataUrl || attachment.path || attachment.messageId)
            )).map((attachment) => (
              <button
                key={attachment.id}
                className="user-attachment-image"
                type="button"
                aria-label={`Open ${attachment.name}`}
                title={attachment.name}
                onClick={() => setLightboxAttachment(attachment)}
                onContextMenu={(event) => openImageContextMenu(event, attachment)}
              >
                <AttachmentImage attachment={attachment} alt={attachment.name} />
              </button>
            ))}
          </div>
        )}
        <Presence when={lightboxAttachment}>{(lightboxAttachment) => (
          <AttachmentLightbox
            attachment={lightboxAttachment}
            onClose={() => setLightboxAttachment(null)}
            onImageContextMenu={openImageContextMenu}
          />
        )}</Presence>
        {imageContextMenu}
        {activelyStreaming && !questionPending && (
          <div className="assistant-placeholder" aria-live="polite">
            {labelState.previous !== null && (
              <span
                key={`leaving:${labelState.previous}`}
                className="assistant-placeholder-label is-leaving"
                aria-hidden="true"
                onAnimationEnd={() => setLabelState((current) => ({ ...current, previous: null }))}
              >
                {labelState.previous}
              </span>
            )}
            <span key={thinkingLabel} className="assistant-placeholder-label">
              {thinkingLabel}
            </span>
            <span className="assistant-placeholder-time" aria-hidden="true">·</span>
            <ThinkingElapsed startedAt={workedStartedAt ?? message.createdAt} />
          </div>
        )}
        {showEditSummary && edits.length > 0 && (
          <EditSummary
            edits={edits}
            expanded={showAllEdits}
            onToggleExpanded={() => setShowAllEdits((expanded) => !expanded)}
            onOpen={(edit) => onOpenFileEdit({
              kind: 'edit',
              path: edit.filePath,
              edit,
            })}
            onFileReferenceAction={onFileReferenceAction}
            onUndo={() => onUndoEdits(createUndoPrompt(edits))}
          />
        )}
        {!activelyStreaming && (
          <div className="message-footer">
            <div className={classNames(
              'message-actions assistant-actions',
              canResumeFromFailure && 'has-try-again',
            )}
            >
              <button
                className={classNames('message-action-icon', responseCopied && 'copied')}
                type="button"
                aria-label={responseCopied ? 'Response copied' : 'Copy response'}
                title={responseCopied ? 'Copied' : 'Copy'}
                onClick={async () => {
                  await copyText(copyTextWithTrailingMessages(answerText, trailingMessages));
                  clearTimeout(copyResetTimerRef.current);
                  setResponseCopied(true);
                  copyResetTimerRef.current = setTimeout(() => setResponseCopied(false), 1800);
                }}
              >
                {responseCopied ? <Check size={15} /> : <Copy size={15} />}
              </button>
              {canRetry && (
                <button
                  className="message-action-icon"
                  type="button"
                  aria-label="Retry response"
                  title="Retry"
                  onClick={onRetry}
                >
                  <RotateCcw size={15} />
                </button>
              )}
              <button
                className="message-action-icon"
                type="button"
                aria-label="Fork chat from this response"
                title="Fork"
                onClick={onFork}
              >
                <GitFork size={15} />
              </button>
              {hasUsageDetails && (
                <div
                  className="message-info"
                  ref={usageRef}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setUsageOpen(false);
                      event.currentTarget.querySelector('button')?.focus();
                    }
                  }}
                >
                  <button
                    className="message-action-icon"
                    type="button"
                    aria-label="Response usage details"
                    aria-expanded={usageOpen}
                    title="Response information"
                    onClick={() => setUsageOpen((open) => !open)}
                  >
                    <Info size={15} />
                  </button>
                  <Presence when={usageOpen}>{() => (
                    <Overlay className="message-usage-popover" role="dialog" aria-label="Response usage details">
                      <dl>
                        <div>
                          <dt>Input</dt>
                          <dd>{message.usage?.inputTokens?.toLocaleString() ?? '—'}</dd>
                        </div>
                        <div>
                          <dt>Output</dt>
                          <dd>{message.usage?.outputTokens?.toLocaleString() ?? '—'}</dd>
                        </div>
                        <div>
                          <dt>
                            Cached
                            {cachedInputPercentage !== null && (
                              <span className="cached-input-percentage">
                                {cachedInputPercentage.toLocaleString(undefined, {
                                  style: 'percent',
                                  maximumFractionDigits: 1,
                                })}
                              </span>
                            )}
                          </dt>
                          <dd>{message.usage?.cachedInputTokens?.toLocaleString() ?? '—'}</dd>
                        </div>
                        <div>
                          <dt>Tokens / second</dt>
                          <dd>
                            {Number.isFinite(message.usage?.tokensPerSecond)
                              ? message.usage.tokensPerSecond.toFixed(1)
                              : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt>Latency</dt>
                          <dd>{formatMetricDuration(message.usage?.latencyMs)}</dd>
                        </div>
                        <div>
                          <dt>Response time</dt>
                          <dd>{formatMetricDuration(message.usage?.durationMs)}</dd>
                        </div>
                      </dl>
                    </Overlay>
                  )}</Presence>
                </div>
              )}
              {canResumeFromFailure && (
                <button
                  className="try-again-action"
                  type="button"
                  disabled={resuming}
                  title="Continue from the last confirmed step"
                  onClick={async () => {
                    setResuming(true);
                    try {
                      await onResume();
                    } finally {
                      setResuming(false);
                    }
                  }}
                >
                  <RotateCcw size={14} />
                  <span>{resuming ? 'Trying...' : 'Try again'}</span>
                </button>
              )}
            </div>
            <div className="message-meta">
              <span>{registeredTime}</span>
              <span aria-hidden="true">·</span>
              <span className="message-meta-model" title={message.model ?? modelName}>
                {modelName}
              </span>
            </div>
          </div>
        )}
        {!activelyStreaming && trailingMessages.length > 0 && (
          <TrailingMessages
            messages={trailingMessages}
            onOpenFileReference={onOpenFileReference}
            onFileReferenceAction={onFileReferenceAction}
          />
        )}
        {showContinuations && message.continuations.length > 0 && (
          <div className="continuations">
            {message.continuations.slice(0, 4).map((topic) => (
              <button key={topic} type="button" onClick={() => onSendContinuation(topic)}>
                {topic}
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}


function EditSummary({ edits, expanded, onToggleExpanded, onOpen, onUndo, onFileReferenceAction }) {
  const [openMenu, menu] = useFileReferenceMenu((reference) => onOpen(reference.edit), onFileReferenceAction);
  const visibleEdits = expanded ? edits : edits.slice(0, 3);
  return (
    <section className="edit-summary" aria-label="Edit summary">
      {menu}
      <header className="edit-summary-header">
        <span className="edit-summary-icon" aria-hidden="true"><FileDiff size={17} /></span>
        <strong>Edited {edits.length} {edits.length === 1 ? 'file' : 'files'}</strong>
        <button className="edit-summary-undo" type="button" onClick={onUndo}>
          Undo <RotateCcw size={14} />
        </button>
      </header>
      <div className="edit-summary-files">
        {visibleEdits.map((edit) => (
          <button key={edit.filePath} type="button" onClick={() => onOpen(edit)}
            aria-haspopup="menu"
            onContextMenu={(event) => openMenu(event, { path: edit.filePath, edit })}>
            <span title={edit.filePath}>{edit.filePath}</span>
            <span className="edit-summary-stats">
              <ins>+{edit.additions}</ins> <del>-{edit.deletions}</del>
            </span>
          </button>
        ))}
      </div>
      {edits.length > 3 && (
        <button className="edit-summary-more" type="button" onClick={onToggleExpanded}>
          {expanded ? 'Show fewer files' : `Show ${edits.length - 3} more files`}
          <ChevronDown size={14} className={expanded ? 'is-open' : ''} />
        </button>
      )}
    </section>
  );
}

function TimelineItem({
  item,
  streaming,
  trailing,
  onImplementPlan,
  onOpenFileReference,
  onFileReferenceAction,
}) {
  if (item.type === 'error' || item.type === 'retry') {
    return <ChatErrorAlert segment={item} />;
  }
  if (item.type === 'context-compression') {
    return <ContextCompressionIndicator compression={item} status={item.status} />;
  }

  if (item.type === 'content') {
    return (
      <MarkdownSegment
        text={item.text}
        messageAsides={item.asides}
        finalized={!streaming}
        onImplementPlan={onImplementPlan}
        onOpenFileReference={onOpenFileReference}
        onFileReferenceAction={onFileReferenceAction}
      />
    );
  }

  return (
    <ThinkingGroup
      items={item.items}
      streaming={streaming}
      trailing={trailing}
    />
  );
}

function ContextCompressionIndicator({ compression, status }) {
  const label = status === 'streaming'
    ? 'Compressing context'
    : status === 'completed'
      ? `Context compressed from ${compactTokenFormatter.format(compression.inputTokens)
      } tokens to ${compactTokenFormatter.format(compression.outputTokens)
      } tokens`
      : compression.error ?? 'Context compression stopped.';
  return (
    <div className="context-compression-indicator" aria-live="polite">
      <span className={status === 'streaming' ? 'assistant-placeholder' : ''}>{label}</span>
    </div>
  );
}

export const MarkdownSegment = memo(function MarkdownSegment({
  text,
  messageAsides,
  finalized,
  onImplementPlan,
  onOpenFileReference,
  onFileReferenceAction,
}) {
  const [implementing, setImplementing] = useState(false);
  const [planMenuOpen, setPlanMenuOpen] = useState(false);
  const [openFileReferenceContextMenu, fileReferenceMenu] = useFileReferenceMenu(onOpenFileReference, onFileReferenceAction);
  const planActionsRef = useRef(null);
  const deferredText = useDeferredValue(text);
  const source = finalized ? text : deferredText;
  const { text: renderedText, asides } = useMemo(() => (
    messageAsides ? { text: source, asides: messageAsides } : extractMessageAsides(source)
  ), [source, messageAsides]);
  useEffect(() => {
    if (!planMenuOpen) return undefined;
    const controller = new AbortController();
    window.addEventListener('pointerdown', (event) => {
      if (planActionsRef.current?.contains(event.target)) return;
      setPlanMenuOpen(false);
    }, { signal: controller.signal });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setPlanMenuOpen(false);
    }, { signal: controller.signal });
    return () => controller.abort();
  }, [planMenuOpen]);
  const components = useMemo(
    () => ({
      ...createMarkdownComponents(
        finalized,
        onOpenFileReference,
        openFileReferenceContextMenu,
      ),
      'avi-aside-toggle': AsideToggle,
      'avi-mention': MentionLink,
      'avi-message-mention': MessageMentionLink,
    }),
    [finalized, onOpenFileReference, openFileReferenceContextMenu],
  );
  const parts = useMemo(() => {
    const parsed = [];
    const plans = executionPlansFromTextualBlocks(renderedText);
    const pattern = /<execution-plan>\s*[\s\S]*?\S\s*<\/execution-plan>/gi;
    let cursor = 0;
    let planIndex = 0;
    let match;
    while ((match = pattern.exec(renderedText)) !== null) {
      if (match.index > cursor) {
        parsed.push({ type: 'markdown', text: renderedText.slice(cursor, match.index) });
      }
      parsed.push({ type: 'execution-plan', text: plans[planIndex] });
      planIndex += 1;
      cursor = match.index + match[0].length;
    }
    if (cursor < renderedText.length) {
      parsed.push({ type: 'markdown', text: renderedText.slice(cursor) });
    }
    return parsed;
  }, [renderedText]);
  const planCount = parts.filter((part) => part.type === 'execution-plan').length;
  const startPlanAction = async (action, plan) => {
    setPlanMenuOpen(false);
    setImplementing(true);
    try {
      await onImplementPlan({ action, plan });
    } finally {
      setImplementing(false);
    }
  };

  if (!renderedText.trim()) return null;
  return (
    <MessageAsides value={asides}>
      {parts.map((part, index) => (
        part.type === 'execution-plan' ? (
          <CopyablePanel
            key={`execution-plan:${index}`}
            className="execution-plan"
            label="Execution plan"
            value={part.text}
          >
            <div className="markdown-body execution-plan-content">
              <MemoizedMarkdown remarkPlugins={MARKDOWN_PLUGINS} components={components}
                urlTransform={fileReferenceUrlTransform}>
                {part.text}
              </MemoizedMarkdown>
            </div>
            {finalized && planCount === 1 && onImplementPlan && (
              <div className="implement-plan-actions" ref={planActionsRef}>
                <button
                  className="implement-plan-button"
                  type="button"
                  disabled={implementing}
                  onClick={() => startPlanAction('default', part.text)}
                >
                  {implementing ? 'Starting...' : 'Start implementation'}
                </button>
                <button
                  className="implement-plan-menu-button"
                  type="button"
                  aria-label="More implementation options"
                  aria-haspopup="menu"
                  aria-expanded={planMenuOpen}
                  disabled={implementing}
                  onClick={() => setPlanMenuOpen((open) => !open)}
                >
                  <ChevronDown size={14} />
                </button>
                <Presence when={planMenuOpen}>{() => (
                  <DropdownMenu className="implement-plan-menu" role="menu">
                    <DropdownMenuItem
                      role="menuitem"
                      onClick={() => startPlanAction('goal', part.text)}
                    >
                      Start on goal mode
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      role="menuitem"
                      onClick={() => startPlanAction('ultra', part.text)}
                    >
                      Start on ultra mode
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      role="menuitem"
                      onClick={() => {
                        setPlanMenuOpen(false);
                        if (!window.confirm('Start this plan in Pursuit mode? This mode may use significantly more time and resources.')) return;
                        startPlanAction('ultra-goal', part.text);
                      }}
                    >
                      Start in Pursuit mode
                    </DropdownMenuItem>
                    <div className="dropdown-menu-divider" role="separator" />
                    <DropdownMenuItem
                      role="menuitem"
                      onClick={() => startPlanAction('new-thread', part.text)}
                    >
                      Start on a new thread
                    </DropdownMenuItem>
                    <div className="dropdown-menu-divider" role="separator" />
                    <DropdownMenuItem
                      role="menuitem"
                      onClick={() => {
                        setPlanMenuOpen(false);
                        copyText(part.text);
                      }}
                    >
                      Copy plan
                    </DropdownMenuItem>
                  </DropdownMenu>
                )}</Presence>
              </div>
            )}
          </CopyablePanel>
        ) : part.text.trim() ? (
          <div key={`markdown:${index}`} className="markdown-body">
            <MemoizedMarkdown remarkPlugins={MARKDOWN_PLUGINS} components={components}
              urlTransform={fileReferenceUrlTransform}>
              {part.text}
            </MemoizedMarkdown>
          </div>
        ) : null
      ))}
      {fileReferenceMenu}
    </MessageAsides>
  );
});

function WorkspaceImage({ workspacePath, path, alt, title, fallback }) {
  const name = alt || path.split('/').at(-1);
  const source = useAttachmentPreview({ kind: 'image_url', workspacePath, path, name });
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef(null);
  if (!source || failed) return fallback;

  return (
    <span className="markdown-file-image">
      <button
        ref={trigger}
        type="button"
        title={title}
        aria-label={`Preview: ${name}`}
        aria-haspopup="dialog"
        onClick={() => setExpanded(true)}
      >
        <img src={source} alt={alt} loading="lazy" onError={() => setFailed(true)} />
      </button>
      {alt && <span>{alt}</span>}
      <Presence when={expanded}>{() => (
        <AttachmentLightbox
          attachment={{ kind: 'image_url', name, dataUrl: source }}
          onClose={() => {
            setExpanded(false);
            trigger.current?.focus();
          }}
        />
      )}</Presence>
    </span>
  );
}

function createMarkdownComponents(finalized, onOpenFileReference, onFileReferenceContextMenu) {
  function FileReferenceDirective({ path, lineFrom, lineTo, href, children }) {
    const reference = {
      path,
      lineFrom: lineFrom ? Number(lineFrom) : null,
      lineTo: lineTo ? Number(lineTo) : null,
    };
    const fileName = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
    const displayLabel = reference.lineFrom === null
      ? fileName
      : reference.lineFrom === reference.lineTo
        ? `${fileName}, line ${reference.lineFrom}`
        : `${fileName}, lines ${reference.lineFrom}-${reference.lineTo}`;
    const lineLabel = reference.lineFrom === null
      ? ''
      : reference.lineFrom === reference.lineTo
        ? ` at line ${reference.lineFrom}`
        : ` at lines ${reference.lineFrom} to ${reference.lineTo}`;
    if (!onOpenFileReference) return <code>{children || displayLabel}</code>;
    return (
      <a
        className="file-reference-link"
        aria-haspopup="menu"
        href={href ?? `#file-reference=${encodeURIComponent(JSON.stringify(reference))}`}
        title={`Open ${path}${lineLabel}`}
        onClick={(event) => {
          event.preventDefault();
          onOpenFileReference(reference);
        }}
        onContextMenu={(event) => onFileReferenceContextMenu(event, reference)}
      >
        <FileText size={13} aria-hidden="true" />
        <span>{children || displayLabel}</span>
      </a>
    );
  }

  return {
    img: function MarkdownImage({ src, alt = '', title }) {
      const workspacePath = useContext(MarkdownFolderContext);
      const reference = markdownFileReference(src);
      if (!reference) return src ? <img src={src} alt={alt} title={title} /> : alt;
      const fallback = <FileReferenceDirective {...reference}>{alt}</FileReferenceDirective>;
      if (!workspacePath) return fallback;
      return (
        <WorkspaceImage
          key={`${workspacePath}:${reference.path}`}
          workspacePath={workspacePath}
          path={reference.path}
          alt={alt}
          title={title}
          fallback={fallback}
        />
      );
    },
    a: function MarkdownLink({
      children,
      href,
      node: _node,
      className,
      ...props
    }) {
      const external = Boolean(href && /^https?:\/\//i.test(href));
      const [favicon, setFavicon] = useState(null);
      useEffect(() => {
        if (!external) return undefined;
        let active = true;
        void window.chatApp.app.favicon(href).then((dataUrl) => {
          if (active) setFavicon(dataUrl);
        }).catch(() => {});
        return () => {
          active = false;
        };
      }, [external, href]);

      const local = markdownFileReference(href);
      if (local) {
        const fileUrl = /^file:\/\//i.test(href) ? href : undefined;
        return <FileReferenceDirective {...local} href={fileUrl}>{children}</FileReferenceDirective>;
      }
      if (!href?.startsWith('#file-reference=')) {
        return (
          <a
            className={classNames(
              className,
              external && 'file-reference-link external-markdown-link',
            )}
            href={href}
            {...props}
            onClick={external ? (event) => {
              event.preventDefault();
              window.chatApp.app.openExternal(href);
            } : undefined}
          >
            {external && favicon && (
              <img className="external-markdown-link-favicon" src={favicon} alt="" />
            )}
            {external ? <span>{children}</span> : children}
            {external && (
              <ExternalLink className="external-markdown-link-icon" size={12} aria-hidden="true" />
            )}
          </a>
        );
      }

      let reference;
      try {
        reference = JSON.parse(decodeURIComponent(href.slice('#file-reference='.length)));
      } catch {
        return <code>{children}</code>;
      }
      if (typeof reference?.path !== 'string') return <code>{children}</code>;
      const { path, lineFrom, lineTo } = reference;
      return <FileReferenceDirective path={path} lineFrom={lineFrom} lineTo={lineTo} href={href} />;
    },
    'avi-fileref': FileReferenceDirective,
    'avi-chart': function ChartDirective({ chartType, title, chartData }) {
      return <RichContent part={{ type: 'chart', chartType, title, data: JSON.parse(chartData) }} />;
    },
    'avi-secret': ChatSecret,
    'avi-copy': function CopyDirective({ label, value }) {
      return <RichContent part={{ type: 'copy', label, value }} />;
    },
    'avi-callout': function CalloutDirective({ children, kind, title, inline }) {
      return <RichContent part={{ type: 'callout', kind, title, inline: Boolean(inline) }}>{children}</RichContent>;
    },
    'avi-finding': function FindingDirective({ children, level, title }) {
      return <RichContent part={{ type: 'finding', level, title }}>{children}</RichContent>;
    },
    'avi-diff': function DiffDirective({ source, title }) {
      return <RichContent part={{ type: 'diff', title, value: source }} />;
    },
    'avi-mermaid': function MermaidDirective({ source }) {
      return <RichContent part={{ type: 'mermaid', source }} />;
    },
    'avi-latex': function LatexDirective({ source, displayMode }) {
      return <RichContent part={{ type: 'latex', source, displayMode: Boolean(displayMode) }} />;
    },
    'avi-tabs': function TabsDirective({ children, title, titles, height }) {
      return (
        <RichContent part={{ type: 'tabs', title, titles: JSON.parse(titles), height: height ? Number(height) : null }}>
          {children}
        </RichContent>
      );
    },
    'avi-tab': function TabDirective({ children }) {
      return <>{children}</>;
    },
    'avi-file-mention': function FileMentionDirective({
      children,
      path,
      lineFrom,
      lineTo,
      language,
      value,
    }) {
      return (
        <RichContent
          part={{
            type: 'file-mention',
            path,
            lineFrom: lineFrom ? Number(lineFrom) : null,
            lineTo: lineTo ? Number(lineTo) : null,
            language,
            value,
          }}
          onOpenFileReference={onOpenFileReference}
          onFileReferenceContextMenu={onFileReferenceContextMenu}
        >
          {children}
        </RichContent>
      );
    },
    pre({ children, ...props }) {
      const codeElement = codeElementFromChildren(children);
      if (!codeElement) {
        return <pre {...props}>{children}</pre>;
      }

      if (!finalized) {
        return null;
      }

      const className = codeElement.props.className ?? '';
      const language = normalizeLanguage(className);
      const code = String(codeElement.props.children ?? '').replace(/\n$/, '');
      return <CodeBlock code={code} language={language} />;
    },
  };
}

function CodeBlock({ code, language }) {
  const [copied, setCopied] = useState(false);
  const highlighted = useMemo(() => {
    const grammar = Prism.languages[language];
    return grammar ? Prism.highlight(code, grammar, language) : '';
  }, [code, language]);
  const label = language === 'text' ? 'Code' : language;

  function handleCopy() {
    copyText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span>{label}</span>
        <button type="button" onClick={handleCopy} aria-label="Copy code">
          <Copy size={13} />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className={`language-${language}`}>
        {highlighted ? (
          <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: highlighted }} />
        ) : (
          <code className={`language-${language}`}>{code}</code>
        )}
      </pre>
    </div>
  );
}

function codeElementFromChildren(children) {
  const childList = Array.isArray(children) ? children : [children];
  return childList.find((child) => isValidElement(child) && child.type === 'code') ?? null;
}

function normalizeLanguage(className) {
  const language = /language-([\w-]+)/.exec(className)?.[1]?.toLowerCase() ?? 'text';
  return {
    csharp: 'csharp',
    cs: 'csharp',
    html: 'markup',
    js: 'javascript',
    jsx: 'jsx',
    json: 'json',
    md: 'markdown',
    powershell: 'powershell',
    ps1: 'powershell',
    sh: 'bash',
    ts: 'typescript',
    tsx: 'tsx',
    xml: 'markup',
  }[language] ?? language;
}

function WorkedMessage({ message, onOpenFileReference, onFileReferenceAction }) {
  if (message.fromAgent) return <UserMessage message={message} />;
  const structured = parseStructuredUserMessage(message);
  if (structured?.type === 'subagent-report') return <SubagentReportCard report={structured} />;
  if (structured?.type === 'cross-thread-message') return <CrossThreadMessageCard message={structured} />;
  return (
    <SecretMessageScope key={message.id}>
      {buildMessageTimeline(message).map((item, index, timeline) => (
        <TimelineItem key={item.id} item={item} streaming={false}
          trailing={index === timeline.length - 1} onOpenFileReference={onOpenFileReference}
          onFileReferenceAction={onFileReferenceAction} />
      ))}
    </SecretMessageScope>
  );
}

function buildMessageTimeline(message) {
  const parsedTimeline = [];
  let contentOffset = 0;
  for (const marker of timelineMarkers(message)) {
    parsedTimeline.push(...buildTimelineFromContent(
      (message.content || '').slice(contentOffset, marker.contentOffset),
    ));
    parsedTimeline.push({ ...marker });
    contentOffset = marker.contentOffset + (marker.contentLength ?? 0);
  }
  parsedTimeline.push(...buildTimelineFromContent((message.content || '').slice(contentOffset)));
  const asides = new Map();
  parsedTimeline.forEach((item, index) => {
    if (item.type === 'content') {
      item.text = extractMessageAsides(item.text, asides).text;
      item.asides = asides;
    }
    item.id = `timeline-${index}-${item.id}`;
  });
  const toolSegments = (message.segments ?? []).filter((segment) => segment.type === 'tool-call');
  for (const timelineItem of parsedTimeline) {
    if (timelineItem.type !== 'thinking') continue;
    for (const item of timelineItem.items) {
      if (!['tool', 'tool-call', 'server-tool'].includes(item.type)) continue;
      const matchingIndex = toolSegments.findIndex((segment) => segment.name === item.name);
      if (matchingIndex >= 0) Object.assign(item, toolSegments.splice(matchingIndex, 1)[0]);
    }
  }
  return parsedTimeline.map((item) => item.type === 'thinking' ? {
    ...item,
    items: item.items.filter((segment) => !['ask_question', 'send_user_prompt'].includes(segment.name)),
  } : item).filter((item) => item.type !== 'thinking' || item.items.length > 0);
}

function trailingMessageBody(message) {
  const structured = parseStructuredUserMessage(message);
  if (structured) return structured.body.trim();
  return (message.role === 'assistant'
    ? answerTextFromTextualBlocks(message.content ?? '')
    : message.content ?? '').trim();
}

function copyTextWithTrailingMessages(answerText, trailingMessages) {
  return [answerText, ...trailingMessages.map(trailingMessageBody)]
    .filter(Boolean)
    .join('\n\n---\n\n');
}

function TrailingMessages({ messages, onOpenFileReference, onFileReferenceAction }) {
  return (
    <div className="trailing-messages">
      <hr className="trailing-messages-separator" />
      {messages.map((message) => (
        <TrailingMessage
          key={message.id}
          message={message}
          onOpenFileReference={onOpenFileReference}
          onFileReferenceAction={onFileReferenceAction}
        />
      ))}
    </div>
  );
}

function TrailingMessage({ message, onOpenFileReference, onFileReferenceAction }) {
  const [open, setOpen] = useState(false);
  const structured = parseStructuredUserMessage(message);

  // Only envelopes from other threads are collapsed; the assistant's own replies stay visible.
  if (!structured) {
    return (
      <WorkedMessage
        message={message}
        onOpenFileReference={onOpenFileReference}
        onFileReferenceAction={onFileReferenceAction}
      />
    );
  }

  const label = structured.type === 'subagent-report'
    ? `Sub-agent report · ${structured.title}`
    : `Cross-thread message · ${structured.sourceName ?? structured.sourceThreadId.slice(0, 8)}`;

  return (
    <div className={classNames('worked-block trailing-message', open && 'open')}>
      <button type="button" className="worked-summary" onClick={() => setOpen(!open)}>
        <span>{label}</span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      <div className="worked-details" aria-hidden={!open}>
        {open && (
          <div className="worked-details-inner">
            <WorkedMessage
              message={message}
              onOpenFileReference={onOpenFileReference}
              onFileReferenceAction={onFileReferenceAction}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function WorkedBlock({ items, messages, label, onOpenFileReference, onFileReferenceAction }) {
  const [open, setOpen] = useState(false);

  return (
    <div className={classNames('worked-block', open && 'open')}>
      <button type="button" className="worked-summary" onClick={() => setOpen(!open)}>
        <span>{label}</span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      <div className="worked-details" aria-hidden={!open}>
        {open && (
          <div className="worked-details-inner">
            {messages.map((message) => (
              <WorkedMessage
                key={message.id}
                message={message}
                onOpenFileReference={onOpenFileReference}
                onFileReferenceAction={onFileReferenceAction}
              />
            ))}
            {items.map((item, index) => (
              <TimelineItem
                key={item.id}
                item={item}
                streaming={false}
                trailing={index === items.length - 1}
                onOpenFileReference={onOpenFileReference}
                onFileReferenceAction={onFileReferenceAction}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ThinkingElapsed({ startedAt }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000) || 0);
  const label = [
    seconds >= 3_600 ? `${Math.floor(seconds / 3_600)}h` : null,
    seconds >= 60 ? `${Math.floor((seconds % 3_600) / 60)}m` : null,
    `${seconds % 60}s`,
  ].filter(Boolean).join(' ');

  return <span className="assistant-placeholder-time">{label}</span>;
}

function ThinkingGroup({ items, streaming, trailing }) {
  const [manualOpen, setManualOpen] = useState(null);
  const detailsRef = useRef(null);
  const followRef = useRef(null);
  const open = manualOpen ?? (streaming && trailing);
  const following = open && streaming && trailing;
  const tools = items.filter((item) => ['tool', 'tool-call', 'server-tool'].includes(item.type));
  const label = groupLabel(items);
  const toolsLabel = groupLabel(tools);

  useEffect(() => {
    if (!following) return undefined;

    const follow = new ScrollFollow(detailsRef.current);
    followRef.current = follow;
    follow.jumpToBottom();

    return () => {
      followRef.current = null;
      follow.destroy();
    };
  }, [following]);

  useEffect(() => {
    followRef.current?.chase();
  }, [items]);

  return (
    <div className={classNames('thinking-group', tools.length > 0 && 'has-tools', open && 'open')}>
      <button type="button" className="thinking-summary" onClick={() => setManualOpen(!open)}>
        <span className="thinking-label"><span className="thinking-swap" key={label}>{label}</span></span>
        <span className="tools-label"><span className="thinking-swap" key={toolsLabel}>{toolsLabel}</span></span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      <div className="thinking-details" aria-hidden={!open}>
        {open && (
          <div ref={detailsRef} className="thinking-details-inner">
            {items.map((item) => (
              <MutedSegment key={item.id} segment={item} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function MutedSegment({ segment }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsMounted, setDetailsMounted] = useState(false);
  const [loadedDetails, setLoadedDetails] = useState(null);
  const [detailsError, setDetailsError] = useState('');
  const isTool = ['tool', 'server-tool', 'tool-call'].includes(segment.type);

  useEffect(() => {
    if (!detailsOpen || !segment.detailsAvailable) return undefined;
    const cacheKey = [
      segment.conversationId,
      segment.messageId,
      segment.id,
      segment.hasResult ? 'completed' : 'pending',
    ].join(':');
    let request = toolCallDetailsCache.get(cacheKey);
    if (!request) {
      request = window.chatApp.conversations.toolCallDetails({
        conversationId: segment.conversationId,
        messageId: segment.messageId,
        segmentId: segment.id,
      });
      toolCallDetailsCache.set(cacheKey, request);
    }
    let active = true;
    setLoadedDetails(null);
    setDetailsError('');
    request.then((details) => {
      if (active) setLoadedDetails(details);
    }).catch((error) => {
      toolCallDetailsCache.delete(cacheKey);
      if (active) setDetailsError(error instanceof Error ? error.message : String(error));
    });
    return () => {
      active = false;
    };
  }, [detailsOpen, segment.conversationId, segment.detailsAvailable, segment.hasResult, segment.id, segment.messageId]);

  const formattedDetails = useMemo(() => {
    if (!detailsMounted || !isTool) return null;
    if (detailsError) return { error: detailsError };
    if (segment.detailsAvailable && !loadedDetails) return { loading: true };

    const hasResult = loadedDetails?.hasResult
      ?? segment.hasResult
      ?? Object.hasOwn(segment, 'resultText');

    return {
      input: formatToolPayload(
        String(loadedDetails?.argumentsText ?? segment.argumentsText ?? ''),
        { omitMetaParameters: true },
      ),
      output: hasResult
        ? formatToolPayload(String(loadedDetails?.resultText ?? segment.resultText ?? ''))
        : null,
      hasResult,
    };
  }, [detailsError, detailsMounted, isTool, loadedDetails, segment]);

  function toggleDetails() {
    setDetailsMounted(true);
    setDetailsOpen(!detailsOpen);
  }

  if (segment.type === 'reasoning') {
    return (
      <div>
        <div className="reasoning-line">
          <Brain size={13} aria-hidden="true" />
        </div>
        <div className="reasoning-text">
          <MemoizedMarkdown remarkPlugins={STANDARD_MARKDOWN_PLUGINS}>
            {segment.text}
          </MemoizedMarkdown>
        </div>
      </div>
    );
  }

  if (isTool) {
    const name = segment.name || segment.toolType || 'tool';
    const ToolIcon = segment.isMcp || name.startsWith('mcp_')
      ? SquareFunction
      : TOOL_ICONS[name] ?? Wrench;
    const reason = toolReason(segment);
    const hasResult = segment.hasResult ?? Object.hasOwn(segment, 'resultText');

    return (
      <div className={classNames('tool-entry', detailsOpen && 'open')}>
        <button
          type="button"
          className="tool-line"
          aria-expanded={detailsOpen}
          onClick={toggleDetails}
        >
          <span className="tool-status-slot" data-pending={!hasResult || undefined}>
            <LoaderCircle
              className="tool-line-spinner"
              size={12}
              aria-label={hasResult ? undefined : 'Waiting for tool output'}
              aria-hidden={hasResult || undefined}
            />
          </span>
          <ToolIcon size={13} aria-hidden="true" />
          <span>
            <strong>{formatToolLabel(name)}</strong>
            {reason && (
              <span className={!hasResult ? 'tool-line-pending-text' : undefined}>
                {' '}{reason}
              </span>
            )}
          </span>
          <ChevronRight className="tool-line-chevron" size={13} aria-hidden="true" />
        </button>
        <div className="tool-details" inert={!detailsOpen || undefined}>
          <div className="tool-details-inner">
            {detailsMounted && segment.workspacePath && (
              <section>
                <span>Thread folder at invocation</span>
                <pre dir="auto">{segment.workspacePath}</pre>
              </section>
            )}
            {formattedDetails?.loading ? (
              <span className="tool-details-pending" role="status">
                <LoaderCircle className="tool-line-spinner" size={13} aria-hidden="true" />
                Loading tool details...
              </span>
            ) : formattedDetails?.error ? (
              <span role="alert">Could not load tool details: {formattedDetails.error}</span>
            ) : formattedDetails && (
              <>
                <section>
                  <span>Input</span>
                  <ToolPayload payload={formattedDetails.input} emptyLabel="(empty input)" />
                </section>
                <section>
                  <span>Output</span>
                  {formattedDetails.hasResult ? (
                    <ToolPayload payload={formattedDetails.output} emptyLabel="(empty output)" />
                  ) : (
                    <pre className="tool-details-pending" role="status">
                      <LoaderCircle className="tool-line-spinner" size={13} aria-hidden="true" />
                      Waiting for output...
                    </pre>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }


  return null;
}

function partitionTimeline(timeline, streaming) {
  if (streaming) {
    return {
      workedItems: [],
      finalItems: timeline,
    };
  }

  const lastThinkingIndex = timeline.findLastIndex((item) => item.type === 'thinking');
  if (lastThinkingIndex < 0) {
    return {
      workedItems: [],
      finalItems: timeline,
    };
  }

  const finalItems = timeline.slice(lastThinkingIndex + 1);
  if (!finalItems.some((item) => item.type === 'content' && item.text.trim())) {
    return {
      workedItems: [],
      finalItems: timeline,
    };
  }

  return {
    workedItems: timeline.slice(0, lastThinkingIndex + 1),
    finalItems,
  };
}

function workedBlockKey({ workedItems, finalItems }, messages) {
  return [
    messages.map((message) => message.id).join(','),
    workedItems.at(-1)?.id ?? 'none',
    finalItems[0]?.id ?? 'none',
  ].join(':');
}

const AVI_META_PARAMETERS = new Set(DISPLAY_META_PARAMETERS);

function formatToolPayload(text, { omitMetaParameters = false } = {}) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { text, html: '' };
  }

  if (omitMetaParameters && value && typeof value === 'object' && !Array.isArray(value)) {
    value = Object.fromEntries(
      Object.entries(value).filter(([key]) => !AVI_META_PARAMETERS.has(key)),
    );
  }

  const formatted = JSON.stringify(value, null, 2);
  return {
    text: formatted,
    html: Prism.highlight(formatted, Prism.languages.json, 'json'),
  };
}

function ToolPayload({ payload, emptyLabel }) {
  if (payload.html) {
    return (
      <pre className="language-json">
        <code className="language-json" dangerouslySetInnerHTML={{ __html: payload.html }} />
      </pre>
    );
  }

  return <pre><code>{payload.text || emptyLabel}</code></pre>;
}

function toolReason(segment) {
  if (segment.reason) return segment.reason;
  return '';
}

function buildTimelineFromContent(content) {
  if (!content.trim()) return [];

  const timeline = [];
  let cursor = 0;
  let markerSequence = 0;

  while (cursor < content.length) {
    const marker = findNextThinkingMarker(content, cursor);
    if (!marker) {
      pushContent(timeline, content.slice(cursor));
      break;
    }

    pushContent(timeline, content.slice(cursor, marker.start));

    if (marker.type === 'answer') {
      const valueStart = marker.start + marker.openTag.length;
      const valueEnd = findTag(content, marker.closeTag, valueStart);
      pushContent(timeline, valueEnd >= 0 ? content.slice(valueStart, valueEnd) : content.slice(valueStart));
      cursor = valueEnd >= 0 ? valueEnd + marker.closeTag.length : content.length;
      continue;
    }

    const parsed = parseThinkingMarker(content, marker, markerSequence);
    markerSequence += 1;

    if (parsed.items.length > 0) {
      const previous = timeline.at(-1);
      if (previous?.type === 'thinking') {
        previous.items.push(...parsed.items);
      } else {
        timeline.push({
          id: `thinking-${markerSequence}`,
          type: 'thinking',
          items: parsed.items,
        });
      }
    }

    cursor = parsed.nextCursor;
  }

  return timeline;
}

function parseThinkingMarker(content, marker, timelineIndex) {
  if (marker.type === 'think') {
    const valueStart = marker.start + '<think>'.length;
    const valueEnd = findTag(content, '</think>', valueStart);
    const text = valueEnd >= 0 ? content.slice(valueStart, valueEnd) : content.slice(valueStart);
    const items = [];
    pushReasoning(items, text, timelineIndex);
    return {
      items,
      nextCursor: valueEnd >= 0 ? valueEnd + '</think>'.length : content.length,
    };
  }

  if (marker.type === 'tool') {
    const valueStart = marker.start + '<tool>'.length;
    const valueEnd = findTag(content, '</tool>', valueStart);
    const body = valueEnd >= 0 ? content.slice(valueStart, valueEnd) : content.slice(valueStart);
    const tool = parseTool(body, 0, timelineIndex);
    return {
      items: tool ? [tool] : [],
      nextCursor: valueEnd >= 0 ? valueEnd + '</tool>'.length : content.length,
    };
  }

  const groupBodyStart = marker.start + marker.openTag.length;
  const groupEnd = findTag(content, marker.closeTag, groupBodyStart);
  const groupBody = groupEnd >= 0 ? content.slice(groupBodyStart, groupEnd) : content.slice(groupBodyStart);
  return {
    items: parseThinkingGroup(groupBody, timelineIndex),
    nextCursor: groupEnd >= 0 ? groupEnd + marker.closeTag.length : content.length,
  };
}

function parseThinkingGroup(body, timelineIndex) {
  const items = [];
  let cursor = 0;

  while (cursor < body.length) {
    const thinkStart = findTag(body, '<think>', cursor);
    const toolStart = findTag(body, '<tool>', cursor);
    const toolResultStart = findTag(body, '<div class="tool-result', cursor);
    const nextStart = nearestPositive(thinkStart, nearestPositive(toolStart, toolResultStart));

    if (nextStart < 0) {
      pushReasoning(items, body.slice(cursor), timelineIndex);
      break;
    }

    pushReasoning(items, body.slice(cursor, nextStart), timelineIndex);

    if (nextStart === thinkStart) {
      const valueStart = thinkStart + '<think>'.length;
      const valueEnd = findTag(body, '</think>', valueStart);
      const text = valueEnd >= 0 ? body.slice(valueStart, valueEnd) : body.slice(valueStart);
      pushReasoning(items, text, timelineIndex);
      cursor = valueEnd >= 0 ? valueEnd + '</think>'.length : body.length;
      continue;
    }

    if (nextStart === toolStart) {
      const valueStart = toolStart + '<tool>'.length;
      const valueEnd = findTag(body, '</tool>', valueStart);
      const toolBody = valueEnd >= 0 ? body.slice(valueStart, valueEnd) : body.slice(valueStart);
      const tool = parseTool(toolBody, items.length, timelineIndex);
      if (tool) items.push(tool);
      cursor = valueEnd >= 0 ? valueEnd + '</tool>'.length : body.length;
      continue;
    }

    const valueEnd = findTag(body, '</div>', toolResultStart);
    const toolBody = valueEnd >= 0 ? body.slice(toolResultStart, valueEnd + '</div>'.length) : body.slice(toolResultStart);
    const tool = parseToolResult(toolBody, items.length, timelineIndex);
    if (tool) items.push(tool);
    cursor = valueEnd >= 0 ? valueEnd + '</div>'.length : body.length;
  }

  return items;
}

function parseTool(body, index, timelineIndex) {
  const name = tagValue(body, 'toolname') || 'tool';
  const reason = tagValue(body, 'toolreason') || stripTags(body).trim();
  return {
    id: `tool-${timelineIndex}-${index}`,
    type: 'tool',
    name,
    reason,
  };
}

function parseToolResult(body, index, timelineIndex) {
  const name = attributeValue(body, 'data-tool-name') || tagValue(body, 'b') || 'tool';
  const reason = tagValue(body, 'span') || stripTags(body).replace(name, '').trim();
  return {
    id: `tool-${timelineIndex}-${index}`,
    type: 'tool',
    name,
    reason,
  };
}

function pushContent(timeline, text) {
  if (!text.trim()) return;
  timeline.push({
    id: `content-${timeline.length}`,
    type: 'content',
    text,
  });
}

function pushReasoning(items, text, timelineIndex) {
  if (parseReasoningStatus(text) !== null) return;
  const normalized = stripTags(text).trim();
  if (!normalized) return;
  items.push({
    id: `reasoning-${timelineIndex}-${items.length}`,
    type: 'reasoning',
    text: normalized,
  });
}

function skipThinkingMarker(content, marker) {
  if (marker.type === 'think') {
    const valueEnd = findTag(content, '</think>', marker.start + '<think>'.length);
    return valueEnd >= 0 ? valueEnd + '</think>'.length : content.length;
  }

  if (marker.type === 'tool') {
    const valueEnd = findTag(content, '</tool>', marker.start + '<tool>'.length);
    return valueEnd >= 0 ? valueEnd + '</tool>'.length : content.length;
  }

  if (marker.type === 'answer') {
    const valueEnd = findTag(content, marker.closeTag, marker.start + marker.openTag.length);
    return valueEnd >= 0 ? valueEnd + marker.closeTag.length : content.length;
  }

  const valueEnd = findTag(content, marker.closeTag, marker.start + marker.openTag.length);
  return valueEnd >= 0 ? valueEnd + marker.closeTag.length : content.length;
}

function findNextThinkingMarker(text, start) {
  const candidates = [
    { type: 'group', openTag: '<thinking-group>', closeTag: '</thinking-group>' },
    { type: 'group', openTag: '<thinking-blocks>', closeTag: '</thinking-blocks>' },
    { type: 'group', openTag: '<thinking-block>', closeTag: '</thinking-block>' },
    { type: 'think', openTag: '<think>', closeTag: '</think>' },
    { type: 'tool', openTag: '<tool>', closeTag: '</tool>' },
    { type: 'answer', openTag: '<assistant-answer>', closeTag: '</assistant-answer>' },
  ];

  // `</think>` and `</tool>` lookbehinds keep messages persisted before
  // reasoning was serialized on its own line rendering as thinking blocks.
  const thinkPattern = /(?<=^[ \t]*|<\/think>|<\/tool>)<think>/gm;
  thinkPattern.lastIndex = start;
  const thinkStart = thinkPattern.exec(text)?.index ?? -1;

  return candidates
    .map((candidate) => ({
      ...candidate,
      start: candidate.type === 'think' ? thinkStart : findTag(text, candidate.openTag, start),
    }))
    .filter((candidate) => candidate.start >= 0)
    .sort((a, b) => a.start - b.start)[0] ?? null;
}

function tagValue(text, tagName) {
  const startTag = `<${tagName}>`;
  const endTag = `</${tagName}>`;
  const start = findTag(text, startTag, 0);
  if (start < 0) return '';
  const valueStart = start + startTag.length;
  const end = findTag(text, endTag, valueStart);
  return stripTags(end >= 0 ? text.slice(valueStart, end) : text.slice(valueStart)).trim();
}

function attributeValue(text, name) {
  const match = new RegExp(`${name}=["']([^"']*)["']`, 'i').exec(text);
  return match ? decodeXmlEntities(match[1]).trim() : '';
}

function stripTags(text) {
  return decodeXmlEntities(String(text ?? '').replace(/<\/?[^>]+>/g, ''));
}

function parseReasoningStatus(text) {
  const source = String(text ?? '');
  const statuses = [...source.matchAll(/\*\*((?:(?!\*\*)[^\r\n])+)\*\*/g)];
  if (
    statuses.length === 0
    || statuses.map((status) => status[0]).join('') !== source
    || statuses.some((status) => !status[1] || status[1].trim() !== status[1])
  ) {
    return null;
  }
  return statuses.at(-1)[1];
}

function decodeXmlEntities(text) {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
}

function findTag(text, tag, start) {
  return text.indexOf(tag, start);
}

function nearestPositive(a, b) {
  if (a < 0) return b;
  if (b < 0) return a;
  return Math.min(a, b);
}

function groupLabel(items) {
  const hasReasoning = items.some((item) => item.type === 'reasoning');
  const tools = items.filter((item) => ['tool', 'tool-call', 'server-tool'].includes(item.type));
  const toolCounts = new Map();

  for (const [index, tool] of tools.entries()) {
    const name = tool.mcpServerName
      ? `${tool.mcpServerName.replace(/\s+MCP$/i, '')} MCP`
      : formatToolLabel(tool.name || tool.toolType);
    const key = tool.mcpServerName ? `mcp:${tool.mcpServerName}` : `tool:${name}`;
    const existing = toolCounts.get(key);
    if (existing) existing.count += 1;
    else toolCounts.set(key, { name, count: 1, index });
  }

  const calledTools = [...toolCounts.values()];
  const shownTools = calledTools.length > 3
    ? calledTools
      .toSorted((left, right) => right.count - left.count || left.index - right.index)
      .slice(0, 2)
      .map((tool) => tool.name)
    : calledTools.map((tool) => tool.name);
  const remainingTools = calledTools.length - shownTools.length;
  const toolLabel = [
    ...shownTools,
    remainingTools > 0
      ? `${remainingTools} other ${remainingTools === 1 ? 'tool' : 'tools'}`
      : null,
  ].filter(Boolean).join(', ');

  if (hasReasoning && tools.length > 0) return `Thinked, called ${toolLabel}`;
  if (hasReasoning) return 'Thinked';
  if (tools.length > 0) return `Called ${toolLabel}`;
  return 'Details';
}

function formatWorkedDuration(startValue, endValue) {
  const start = Date.parse(startValue);
  const end = Date.parse(endValue) || Date.now();
  const seconds = Math.max(1, Math.round((end - start) / 1000));

  if (!Number.isFinite(seconds) || seconds < 60) {
    const safeSeconds = Number.isFinite(seconds) ? seconds : 1;
    return `Worked for ${safeSeconds} ${safeSeconds === 1 ? 'second' : 'seconds'}`;
  }

  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = seconds % 60;
  const durationParts = [
    days > 0 ? `${days}d` : null,
    days > 0 || hours > 0 ? `${hours}h` : null,
    `${minutes}m`,
    `${remainingSeconds}s`,
  ].filter(Boolean);

  return `Worked for ${durationParts.join(' ')}`;
}

function copyText(text) {
  return navigator.clipboard.writeText(directivesToMarkdown(text));
}
