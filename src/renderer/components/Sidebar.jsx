import {
  Archive,
  Bot,
  Check,
  ChevronRight,
  Clock,
  Coins,
  Copy,
  CopyPlus,
  Download,
  Filter,
  Folder,
  FolderCog,
  FolderInput,
  FolderOpen,
  Hash,
  LoaderCircle,
  MessageSquarePlus,
  Moon,
  MoreHorizontal,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Palette,
  Play,
  Plus,
  Search,
  Server,
  Settings,
  SquareTerminal,
  Tags,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import aviIconUrl from '../../../assets/icon/avi.png';
import { localPreferences } from '../lib/local-preferences.js';
import { botAvatarState } from '../lib/blob-avatar.js';
import { conversationStatus } from '../lib/conversation-status.js';
import { classNames, formatPrice } from '../lib/format.js';
import { presetColors } from '../lib/palette.js';
import { BlobAvatar } from './BlobAvatar.jsx';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { MoveChatDialog } from './MoveChatDialog.jsx';
import { TagsManagerDialog } from './TagsManagerDialog.jsx';
import { WorkspaceDialog } from './WorkspaceDialog.jsx';
import { Presence } from './Overlay.jsx';

const GROUP_LIMIT = 5;
const GROUP_PAGE_SIZE = 20;
const emptyList = Object.freeze([]);
const emptyObject = Object.freeze({});
const conversationGroupingKey = 'aivax.sidebar.conversation-grouping';
const menuItemSelector = '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)';
const compactTokenFormatter = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
});

function navigateMenu(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll(menuItemSelector)];
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next].focus();
}

export const Sidebar = memo(function Sidebar({
  conversations,
  bots = emptyList,
  botSchedulerSnooze = emptyObject,
  models = emptyList,
  selectedId,
  running,
  runStartedAt = emptyObject,
  completedUnseen,
  approvalPending = emptyObject,
  inputPending = emptyObject,
  semaphoreWaiting = emptyObject,
  onNewChat,
  onQuickChat,
  onSelect,
  onNewBot,
  onImportBot,
  onSelectBot,
  onBotSettings,
  onDeleteBot,
  onReorderBots,
  onActivateBot,
  onSnoozeBot,
  onSnoozeBots,
  onSearch,
  onMove,
  recentProjects = emptyList,
  onFork,
  onArchive,
  onOpenProject,
  onOpenTerminal,
  onCopyPath,
  onCopyThreadId,
  onSettings,
  chatTags = emptyList,
  folderColors = emptyObject,
  onSetConversationTags,
  onSetFolderColor,
  onSaveChatTags,
  collapsed,
  onToggleCollapsed,
  homePath,
}) {
  const [draggedBotId, setDraggedBotId] = useState(null);
  const [botDropIndex, setBotDropIndex] = useState(null);
  const [botOrderSaving, setBotOrderSaving] = useState(false);
  const canReorderBots = Boolean(onReorderBots) && bots.length > 1 && !botOrderSaving;

  const clearBotDrag = useCallback(() => {
    setDraggedBotId(null);
    setBotDropIndex(null);
  }, []);

  const moveBot = useCallback(async (sourceIndex, insertionIndex) => {
    if (!canReorderBots) return;
    const destinationIndex = insertionIndex > sourceIndex ? insertionIndex - 1 : insertionIndex;
    if (
      sourceIndex < 0
      || destinationIndex < 0
      || destinationIndex >= bots.length
      || destinationIndex === sourceIndex
    ) return;

    const botIds = bots.map((bot) => bot.id);
    const [movedId] = botIds.splice(sourceIndex, 1);
    botIds.splice(destinationIndex, 0, movedId);
    setBotOrderSaving(true);
    try {
      await onReorderBots(botIds);
    } finally {
      setBotOrderSaving(false);
    }
  }, [bots, canReorderBots, onReorderBots]);

  const draggedBotIndex = draggedBotId === null ? -1 : bots.findIndex((bot) => bot.id === draggedBotId);
  const previewBotDrop = useCallback((insertionIndex) => {
    const unchanged = insertionIndex === draggedBotIndex || insertionIndex === draggedBotIndex + 1;
    setBotDropIndex(unchanged ? null : insertionIndex);
  }, [draggedBotIndex]);
  const dropBot = useCallback((botId, insertionIndex) => {
    if (draggedBotIndex < 0 || botId !== draggedBotId) return;
    clearBotDrag();
    void moveBot(draggedBotIndex, insertionIndex);
  }, [clearBotDrag, draggedBotId, draggedBotIndex, moveBot]);

  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [filterMenuPosition, setFilterMenuPosition] = useState(null);
  const [botsMenuOpen, setBotsMenuOpen] = useState(false);
  const [botsMenuPosition, setBotsMenuPosition] = useState(null);
  const [botsSnoozeOpen, setBotsSnoozeOpen] = useState(false);
  const [showInactiveBots, setShowInactiveBots] = useState(false);
  const [conversationGrouping, setConversationGrouping] = useState(() => {
    const saved = localPreferences.getItem(conversationGroupingKey);
    return ['model', 'folder'].includes(saved) ? saved : 'chronological';
  });
  const [expandedGroups, setExpandedGroups] = useState({});
  const [showAgentCreatedThreads, setShowAgentCreatedThreads] = useState(false);
  const [activeTagIds, setActiveTagIds] = useState(() => new Set());
  const [folderMenu, setFolderMenu] = useState(null);
  const [editingWorkspace, setEditingWorkspace] = useState(null);
  const [movingId, setMovingId] = useState(null);
  const canMove = onMove && !window.chatApp.restrictedBrowser;
  const movingConversation = canMove && movingId && conversations.find((item) => item.id === movingId);
  const [tagsManagerOpen, setTagsManagerOpen] = useState(false);
  const [tagsSaving, setTagsSaving] = useState(false);
  const [stickyScrollActive, setStickyScrollActive] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const filterButtonRef = useRef(null);
  const botsMenuButtonRef = useRef(null);
  const botsMenuRef = useRef(null);
  const botsMenuFocusLastRef = useRef(false);
  const folderMenuButtonRef = useRef(null);
  const conversationListRef = useRef(null);
  const conversationLayoutRef = useRef(new Map());
  const chronologicalDayStart = conversationGrouping === 'chronological'
    ? new Date(now).setHours(0, 0, 0, 0)
    : null;
  const snoozeUntil = new Date(botSchedulerSnooze.until ?? '').getTime();
  const snoozeRemainingMinutes = Math.ceil((snoozeUntil - now) / 60_000);
  let snoozeRemaining = null;
  if (botSchedulerSnooze.mode === 'until-restart') {
    snoozeRemaining = 'until restart';
  } else if (Number.isFinite(snoozeUntil) && snoozeRemainingMinutes > 0) {
    snoozeRemaining = snoozeRemainingMinutes >= 1_440
      ? `${Math.floor(snoozeRemainingMinutes / 1_440)}d`
      : snoozeRemainingMinutes >= 60
        ? `${Math.floor(snoozeRemainingMinutes / 60)}h`
        : `${snoozeRemainingMinutes}m`;
  }
  // Inactive bots stay hidden until the user asks for them, matching the conversation list's default filtering.
  const visibleBotIndices = useMemo(() => bots.flatMap((bot, index) => (
    showInactiveBots || bot.enabled !== false ? [index] : []
  )), [bots, showInactiveBots]);
  // Keyboard reordering steps over visible rows, so hidden inactive bots never swallow the move.
  const moveBotByStep = useCallback((index, step) => {
    const neighbor = visibleBotIndices[visibleBotIndices.indexOf(index) + step];
    if (neighbor === undefined) return;
    void moveBot(index, step < 0 ? neighbor : neighbor + 1);
  }, [moveBot, visibleBotIndices]);

  const conversationGroups = useMemo(() => {
    const sortedConversations = [...conversations]
      .filter((conversation) => (
        (
          showAgentCreatedThreads
          || conversation.createdBy !== 'agent'
          || approvalPending[conversation.id]
          || inputPending[conversation.id]
          || conversation.workStatus === 'blocked'
          || (conversation.needsAttention && !running[conversation.id])
        )
        && (activeTagIds.size === 0
          || (conversation.tags ?? []).some((id) => activeTagIds.has(id)))
      ))
      .sort(
        (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );

    if (conversationGrouping === 'model' || conversationGrouping === 'folder') {
      const modelsById = new Map(models.map((model) => [model.id, model]));
      const groupsByValue = new Map();

      for (const conversation of sortedConversations) {
        const model = modelsById.get(conversation.model);
        const key = conversationGrouping === 'model'
          ? `model:${conversation.model || 'none'}`
          : `folder:${conversation.projectPath || 'home'}`;
        const label = conversationGrouping === 'model'
          ? model?.name || conversation.model || 'No model'
          : conversation.projectName || '~/';
        const current = groupsByValue.get(key) ?? {
          key,
          label,
          isHome: conversationGrouping === 'folder'
            && (!conversation.projectPath || conversation.projectPath === homePath),
          preset: conversationGrouping === 'model'
            ? { modelId: conversation.model }
            : {
              project: {
                path: conversation.projectPath,
                name: conversation.projectName,
                displayPath: conversation.projectDisplayPath,
                gitBranch: conversation.gitBranch,
                isWorkspace: conversation.isWorkspace,
              },
            },
          items: [],
          latestTime: 0,
        };
        const latestTime = new Date(
          conversationGrouping === 'folder' ? conversation.createdAt : conversation.updatedAt,
        ).getTime();
        current.items.push(conversation);
        current.latestTime = Math.max(
          current.latestTime,
          Number.isFinite(latestTime) ? latestTime : 0,
        );
        groupsByValue.set(key, current);
      }

      const groupedConversations = [...groupsByValue.values()]
        .sort((a, b) => (
          Number(a.isHome) - Number(b.isHome)
          || b.latestTime - a.latestTime
          || a.label.localeCompare(b.label)
        ));

      if (conversationGrouping === 'folder') {
        const workingTasks = sortedConversations.filter((conversation) => (
          running[conversation.id]
          || approvalPending[conversation.id]
          || inputPending[conversation.id]
          || semaphoreWaiting[conversation.id]
          || conversation.workStatus === 'blocked'
          || conversation.needsAttention
        ));
        const workingTaskIds = new Set(workingTasks.map((conversation) => conversation.id));
        const reviewTasks = sortedConversations.filter((conversation) => (
          completedUnseen[conversation.id]
          && !workingTaskIds.has(conversation.id)
        ));
        const taskGroups = [
          { key: 'tasks:working', label: 'Working tasks', items: workingTasks, isTaskGroup: true },
          { key: 'tasks:review', label: 'Review', items: reviewTasks, isTaskGroup: true },
        ].filter((group) => group.items.length > 0);
        const firstFolderIndex = groupedConversations.findIndex((group) => !group.isHome);

        return [
          ...taskGroups,
          ...groupedConversations.map((group, index) => ({
            ...group,
            showFoldersLabel: index === firstFolderIndex,
          })),
        ];
      }

      return groupedConversations;
    }

    const todayStart = chronologicalDayStart;
    const day = 24 * 60 * 60 * 1000;
    const groups = [
      { key: 'time:today', label: 'Today', items: [] },
      { key: 'time:yesterday', label: 'Yesterday', items: [] },
      { key: 'time:past-week', label: 'Past week', items: [] },
      { key: 'time:past-month', label: 'Past month', items: [] },
      { key: 'time:very-old', label: 'Very old', items: [] },
    ];

    for (const conversation of sortedConversations) {
      const updatedTime = new Date(conversation.updatedAt).getTime();
      const groupIndex = updatedTime >= todayStart
        ? 0
        : updatedTime >= todayStart - day
          ? 1
          : updatedTime >= todayStart - day * 7
            ? 2
            : updatedTime >= todayStart - day * 30
              ? 3
              : 4;
      groups[groupIndex].items.push(conversation);
    }

    return groups.filter((group) => group.items.length > 0);
  }, [
    activeTagIds,
    approvalPending,
    chronologicalDayStart,
    completedUnseen,
    conversationGrouping,
    conversations,
    homePath,
    inputPending,
    models,
    running,
    semaphoreWaiting,
    showAgentCreatedThreads,
  ]);

  useEffect(() => {
    const currentTime = Date.now();
    const nextBoundary = conversations.reduce((earliest, conversation) => {
      const updatedTime = new Date(conversation.updatedAt).getTime();
      if (!Number.isFinite(updatedTime)) return earliest;
      const elapsedHours = Math.max(0, Math.floor((currentTime - updatedTime) / 3_600_000));
      return Math.min(earliest, updatedTime + ((elapsedHours + 1) * 3_600_000));
    }, conversationGrouping === 'chronological'
      ? new Date(currentTime).setHours(24, 0, 0, 0)
      : Number.POSITIVE_INFINITY);
    if (!Number.isFinite(nextBoundary)) return undefined;
    const timeout = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(1_000, nextBoundary - currentTime),
    );
    return () => window.clearTimeout(timeout);
  }, [conversationGrouping, conversations, now]);

  useEffect(() => {
    setActiveTagIds((current) => {
      const valid = chatTags.filter((tag) => current.has(tag.id));
      return valid.length === current.size ? current : new Set(valid.map((tag) => tag.id));
    });
  }, [chatTags]);

  useEffect(() => {
    if (!filterMenuOpen) return undefined;
    const close = (event) => {
      if (filterButtonRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.dropdown-menu')) return;
      setFilterMenuOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('resize', () => setFilterMenuOpen(false), { once: true });
    return () => window.removeEventListener('pointerdown', close);
  }, [filterMenuOpen]);

  useEffect(() => {
    if (!botsMenuOpen) return undefined;
    const close = (event) => {
      if (botsMenuButtonRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.bots-menu')) return;
      setBotsSnoozeOpen(false);
      setBotsMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      if (botsSnoozeOpen) {
        setBotsSnoozeOpen(false);
        botsMenuRef.current?.querySelector('.bot-submenu-trigger')?.focus();
        return;
      }
      setBotsSnoozeOpen(false);
      setBotsMenuOpen(false);
      botsMenuButtonRef.current?.focus();
    };
    const countdownTimer = botSchedulerSnooze.mode === 'until'
      ? window.setInterval(() => setNow(Date.now()), 30_000)
      : null;
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('resize', close, { once: true });
    return () => {
      if (countdownTimer !== null) window.clearInterval(countdownTimer);
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('resize', close);
    };
  }, [botSchedulerSnooze.mode, botsMenuOpen, botsSnoozeOpen]);

  useEffect(() => {
    if (!botsMenuOpen || !botsMenuPosition) return undefined;
    queueMicrotask(() => {
      const items = [...(botsMenuRef.current?.querySelectorAll(menuItemSelector) ?? [])];
      (botsMenuFocusLastRef.current ? items[items.length - 1] : items[0])?.focus();
    });
    return undefined;
  }, [botsMenuOpen, botsMenuPosition]);

  useEffect(() => {
    if (!botsMenuOpen || !botsSnoozeOpen) return undefined;
    queueMicrotask(() => {
      botsMenuRef.current?.querySelector('.bot-submenu [role="menuitem"]:not(:disabled)')?.focus();
    });
    return undefined;
  }, [botsMenuOpen, botsSnoozeOpen]);

  useEffect(() => {
    if (!folderMenu) return undefined;
    const close = (event) => {
      if (folderMenuButtonRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.conversation-folder-menu')) return;
      setFolderMenu(null);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      setFolderMenu(null);
      folderMenuButtonRef.current?.focus();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('resize', close, { once: true });
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('resize', close);
    };
  }, [folderMenu]);

  useLayoutEffect(() => {
    const list = conversationListRef.current;
    const previous = conversationLayoutRef.current;
    const next = new Map();
    conversationLayoutRef.current = next;
    if (!list.offsetParent) return;

    const listStyle = getComputedStyle(list);
    const easing = listStyle.getPropertyValue('--ease-smooth-out').trim();
    const blur = listStyle.getPropertyValue('--blur-small').trim();
    const moveDuration = parseFloat(listStyle.getPropertyValue('--duration-fast'));
    const exitDuration = parseFloat(listStyle.getPropertyValue('--duration-quick'));
    const animate = previous.size > 0
      && moveDuration > 0
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const listTop = list.getBoundingClientRect().top;

    for (const element of list.querySelectorAll('[data-flip-id]')) {
      const layout = {
        element,
        top: element.offsetTop,
        left: element.offsetLeft,
        width: element.offsetWidth,
      };
      const before = previous.get(element.dataset.flipId);
      next.set(element.dataset.flipId, layout);
      if (!animate) continue;

      if (!before) {
        element.animate(
          [{ opacity: 0, filter: `blur(${blur})` }, {}],
          { duration: moveDuration, easing },
        );
      } else if (before.top !== layout.top) {
        const offset = before.top - layout.top + element.getBoundingClientRect().top - listTop - layout.top;
        for (const running of element.getAnimations()) running.cancel();
        if (Math.abs(offset) < 1) continue;
        element.animate(
          [{ transform: `translateY(${offset}px)` }, { transform: 'none' }],
          { duration: moveDuration, easing },
        );
      }
    }

    if (!animate) return;
    for (const [id, layout] of previous) {
      if (next.has(id)) continue;
      const ghost = layout.element.cloneNode(true);
      ghost.removeAttribute('data-flip-id');
      ghost.classList.add('sidebar-flip-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      Object.assign(ghost.style, {
        top: `${layout.top}px`,
        left: `${layout.left}px`,
        width: `${layout.width}px`,
      });
      list.append(ghost);
      ghost.animate([{}, { opacity: 0 }], { duration: exitDuration, easing })
        .finished.finally(() => ghost.remove());
    }
  });

  function toggleFilterMenu() {
    const rect = filterButtonRef.current.getBoundingClientRect();
    setFilterMenuPosition({
      top: rect.bottom + 4,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 236)),
    });
    setFilterMenuOpen((value) => !value);
  }

  function openBotsMenu(trigger, { alignRight = false, focusLast = false } = {}) {
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = 190;
    const left = alignRight
      ? Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
      : Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    botsMenuFocusLastRef.current = focusLast;
    setNow(Date.now());
    setBotsMenuPosition({ top: rect.bottom + 4, left });
    setBotsSnoozeOpen(false);
    setBotsMenuOpen(true);
  }

  function toggleBotsMenu(trigger, options = {}) {
    if (botsMenuOpen) {
      setBotsSnoozeOpen(false);
      setBotsMenuOpen(false);
      return;
    }
    openBotsMenu(trigger, options);
  }

  function handleBotsMenuTriggerKeyDown(event, options = {}) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (botsMenuOpen) {
      botsMenuRef.current?.querySelector(menuItemSelector)?.focus();
      return;
    }
    openBotsMenu(event.currentTarget, { ...options, focusLast: event.key === 'ArrowUp' });
  }

  function handleBotsMenuKeyDown(event) {
    if (event.key === 'ArrowRight') {
      if (event.target.closest?.('.bot-submenu-trigger') && !botsSnoozeOpen) {
        event.preventDefault();
        setBotsSnoozeOpen(true);
      }
      return;
    }
    if (event.key === 'ArrowLeft') {
      if (event.target.closest?.('.bot-submenu')) {
        event.preventDefault();
        setBotsSnoozeOpen(false);
        botsMenuRef.current?.querySelector('.bot-submenu-trigger')?.focus();
      }
      return;
    }
    navigateMenu(event);
  }

  function runBotMenuAction(callback) {
    setBotsSnoozeOpen(false);
    setBotsMenuOpen(false);
    botsMenuButtonRef.current?.focus();
    callback?.();
  }

  function chooseBotSnooze(options) {
    runBotMenuAction(() => onSnoozeBots(options));
  }

  function chooseConversationGrouping(grouping) {
    setConversationGrouping(grouping);
    localPreferences.setItem(conversationGroupingKey, grouping);
    setExpandedGroups({});
    setFilterMenuOpen(false);
    setFolderMenu(null);
  }

  function toggleTagFilter(tagId) {
    setActiveTagIds((current) => {
      const next = new Set(current);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
  }

  function clearTagFilter() {
    setActiveTagIds(new Set());
  }

  async function saveChatTags(tags) {
    setTagsSaving(true);
    try {
      await onSaveChatTags(tags);
      setTagsManagerOpen(false);
    } catch {
      // App.jsx surfaces the failure; keep the dialog open so the user can retry.
    } finally {
      setTagsSaving(false);
    }
  }

  return (
    <aside className="sidebar" id="main-sidebar">
      <div className={classNames('sidebar-sticky-top', stickyScrollActive && 'scrolled')}>
        <div className="sidebar-titlebar">
          <div className="app-name">
            <img src={aviIconUrl} alt="" />
            <span>Avi</span>
          </div>
          <button
            className="sidebar-toggle"
            type="button"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={onToggleCollapsed}
          >
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <div className="nav-actions">
          <button type="button" aria-label="New chat" title="New chat" onClick={() => onNewChat()}>
            <MessageSquarePlus size={17} />
            <span>New chat</span>
          </button>
          {!window.chatApp.restrictedBrowser && !window.chatApp.headless && (
            <button type="button" aria-label="Quick chat" title="Quick chat" onClick={onQuickChat}>
              <Zap size={17} />
              <span>Quick chat</span>
            </button>
          )}
        </div>
      </div>
      <div
        className="sidebar-sticky-scroll"
        onScroll={(event) => setStickyScrollActive(event.currentTarget.scrollTop > 0)}
      >
        <div className="nav-actions">
          <button type="button" aria-label="Search chats" title="Search chats" onClick={onSearch}>
            <Search size={17} />
            <span>Search chats</span>
          </button>
          {bots.length === 0 && (onNewBot || onImportBot) && (
            <button
              ref={botsMenuButtonRef}
              type="button"
              aria-label="New bot"
              title="New bot"
              aria-haspopup="menu"
              aria-expanded={botsMenuOpen}
              onClick={(event) => toggleBotsMenu(event.currentTarget, { alignRight: false })}
              onKeyDown={(event) => handleBotsMenuTriggerKeyDown(event, { alignRight: false })}
            >
              <Bot size={17} />
              <span>New bot</span>
            </button>
          )}
        </div>
        {bots.length > 0 && (
        <div className="recent-label bots-label">
        <span className="recent-title">
          <Bot size={13} aria-hidden="true" />
          <span>Bots</span>
        </span>
        <span className="bots-label-actions">
          <button
            ref={botsMenuButtonRef}
            className={classNames(
              'recent-filter-button',
              (botsMenuOpen || botSchedulerSnooze.active) && 'active',
            )}
            type="button"
            aria-label={botSchedulerSnooze.active ? 'Bot actions — Snooze active' : 'Bot actions'}
            aria-haspopup="menu"
            aria-expanded={botsMenuOpen}
            title={botSchedulerSnooze.active
              ? botSchedulerSnooze.mode === 'until-restart'
                ? 'Bots snoozed until restart'
                : `Bots snoozed until ${new Date(botSchedulerSnooze.until).toLocaleString()}`
              : 'Bot actions'}
            onClick={(event) => toggleBotsMenu(event.currentTarget, { alignRight: true })}
            onKeyDown={(event) => handleBotsMenuTriggerKeyDown(event, { alignRight: true })}
          >
            <MoreHorizontal size={13} />
          </button>
        </span>
        </div>
        )}
      <Presence when={botsMenuOpen && botsMenuPosition}>{(botsMenuPosition) => createPortal(
        <DropdownMenu
          ref={botsMenuRef}
          className="bots-menu"
          fixed
          role="menu"
          aria-label="Bot actions"
          style={{ top: botsMenuPosition.top, left: botsMenuPosition.left }}
          onKeyDown={handleBotsMenuKeyDown}
        >
          {onNewBot && (
            <DropdownMenuItem icon={<Plus size={14} />} role="menuitem" onClick={() => runBotMenuAction(onNewBot)}>
              {bots.length ? 'New bot' : 'From scratch'}
            </DropdownMenuItem>
          )}
          {onImportBot && (
            <DropdownMenuItem icon={<Download size={14} />} role="menuitem" onClick={() => runBotMenuAction(onImportBot)}>
              Import bot
            </DropdownMenuItem>
          )}
          {bots.length > 0 && onSnoozeBots && (
            <div className="bot-submenu-holder">
              <DropdownMenuItem
                className="bot-submenu-trigger"
                icon={<Moon size={14} />}
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={botsSnoozeOpen}
                onClick={() => setBotsSnoozeOpen((open) => !open)}
              >
                <>
                  <span>Snooze</span>
                  <ChevronRight size={13} />
                </>
              </DropdownMenuItem>
              <Presence when={botsSnoozeOpen}>{() => (
                <DropdownMenu className="bot-submenu" submenu role="menu" aria-label="Snooze bot activations">
                  <DropdownMenuItem icon={<Clock size={14} />} role="menuitem" onClick={() => chooseBotSnooze({ durationMinutes: 60 })}>
                    Snooze for 1h
                  </DropdownMenuItem>
                  <DropdownMenuItem icon={<Clock size={14} />} role="menuitem" onClick={() => chooseBotSnooze({ durationMinutes: 360 })}>
                    Snooze for 6h
                  </DropdownMenuItem>
                  <DropdownMenuItem icon={<Clock size={14} />} role="menuitem" onClick={() => chooseBotSnooze({ durationMinutes: 1_440 })}>
                    Snooze for 24h
                  </DropdownMenuItem>
                  <DropdownMenuItem icon={<Moon size={14} />} role="menuitem" onClick={() => chooseBotSnooze({ untilRestart: true })}>
                    Snooze until restart
                  </DropdownMenuItem>
                  {botSchedulerSnooze.active && snoozeRemaining && (
                    <>
                      <hr className="dropdown-menu-divider" />
                      <DropdownMenuItem icon={<X size={14} />} role="menuitem" onClick={() => chooseBotSnooze({ reset: true })}>
                        Reset ({snoozeRemaining})
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenu>
              )}</Presence>
            </div>
          )}
          {bots.length > 0 && (
            <DropdownMenuItem
              active={showInactiveBots}
              icon={showInactiveBots ? <Check size={14} /> : <Bot size={14} />}
              role="menuitemcheckbox"
              aria-checked={showInactiveBots}
              onClick={() => setShowInactiveBots((value) => !value)}
            >
              Show inactive bots
            </DropdownMenuItem>
          )}
        </DropdownMenu>,
        document.body,
      )}</Presence>
      {bots.length > 0 && (
      <div className="sidebar-bots" aria-busy={botOrderSaving || undefined}>
        {visibleBotIndices.length === 0 && (
          <p className="sidebar-bots-empty">All bots are inactive. Show them from the bots menu.</p>
        )}
        {visibleBotIndices.map((index) => {
          const bot = bots[index];
          return (
            <BotItem
              key={bot.id}
              bot={bot}
              active={bot.conversationId === selectedId}
              onSelect={onSelectBot}
              onSettings={onBotSettings}
              onActivate={onActivateBot}
              onSnooze={onSnoozeBot}
              onDelete={onDeleteBot}
              index={index}
              canReorder={canReorderBots}
              dragActive={draggedBotIndex >= 0}
              dragging={index === draggedBotIndex}
              dropBefore={botDropIndex === index}
              dropAfter={botDropIndex === index + 1}
              onDragBot={setDraggedBotId}
              onDragEnd={clearBotDrag}
              onPreviewDrop={previewBotDrop}
              onDropBot={dropBot}
              onMove={moveBotByStep}
            />
          );
        })}
      </div>
      )}
      <div className="recent-label">
        <span className="recent-title">
          <Clock size={13} />
          Conversations
        </span>
        <button
          ref={filterButtonRef}
          className={classNames(
            'recent-filter-button',
            (filterMenuOpen || showAgentCreatedThreads || activeTagIds.size > 0) && 'active',
          )}
          type="button"
          aria-label="Filter conversations"
          title="Filter conversations"
          onClick={toggleFilterMenu}
        >
          <Filter size={13} />
        </button>
      </div>
      <Presence when={filterMenuOpen && filterMenuPosition}>{(filterMenuPosition) => createPortal(
        <DropdownMenu
          className="conversation-filter-menu"
          fixed
          style={{ top: filterMenuPosition.top, left: filterMenuPosition.left }}
        >
          <DropdownMenuItem
            active={conversationGrouping === 'chronological'}
            icon={conversationGrouping === 'chronological' ? <Check size={14} /> : <Clock size={14} />}
            onClick={() => chooseConversationGrouping('chronological')}
          >
            Chronological
          </DropdownMenuItem>
          <DropdownMenuItem
            active={conversationGrouping === 'model'}
            icon={conversationGrouping === 'model' ? <Check size={14} /> : <Filter size={14} />}
            onClick={() => chooseConversationGrouping('model')}
          >
            By model
          </DropdownMenuItem>
          <DropdownMenuItem
            active={conversationGrouping === 'folder'}
            icon={conversationGrouping === 'folder' ? <Check size={14} /> : <Folder size={14} />}
            onClick={() => chooseConversationGrouping('folder')}
          >
            By folder
          </DropdownMenuItem>
          <div className="dropdown-menu-divider" role="separator" />
          <DropdownMenuItem
            active={showAgentCreatedThreads}
            icon={showAgentCreatedThreads ? <Check size={14} /> : <Bot size={14} />}
            role="menuitemcheckbox"
            aria-checked={showAgentCreatedThreads}
            onClick={() => setShowAgentCreatedThreads((value) => !value)}
          >
            Show agent-created threads
          </DropdownMenuItem>
          {chatTags.length > 0 && (
            <>
              <div className="dropdown-menu-label">Filter by tags</div>
              {chatTags.map((tag) => {
                const checked = activeTagIds.has(tag.id);
                return (
                  <DropdownMenuItem
                    key={tag.id}
                    active={checked}
                    icon={<span className="tag-dot" style={{ backgroundColor: tag.color }} aria-hidden="true" />}
                    role="menuitemcheckbox"
                    aria-checked={checked}
                    onClick={() => toggleTagFilter(tag.id)}
                  >
                    {tag.name}
                  </DropdownMenuItem>
                );
              })}
              {activeTagIds.size > 0 && (
                <DropdownMenuItem icon={<X size={14} />} onClick={clearTagFilter}>
                  Clear filter
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenu>,
        document.body,
      )}</Presence>
      <div ref={conversationListRef} className="conversation-list">
        {activeTagIds.size > 0 && conversationGroups.length === 0 && (
          <div className="conversation-filter-empty">
            <span>No chats with the selected tags.</span>
            <button className="button" type="button" onClick={clearTagFilter}>Clear filter</button>
          </div>
        )}
        {conversationGroups.map((group) => {
          const visibleLimit = expandedGroups[group.key] || GROUP_LIMIT;
          const visibleItems = group.items.slice(0, visibleLimit);
          const groupLabel = conversationGrouping === 'folder' && group.isHome
            ? 'Chats'
            : group.label;
          const folderColor = conversationGrouping === 'folder' && !group.isHome && !group.isTaskGroup
            ? folderColors[group.preset.project.path]
            : undefined;
          return (
            <section key={group.key} className="conversation-group">
              {group.showFoldersLabel && (
                <div className="conversation-group-header" data-flip-id="folders-label">Folders</div>
              )}
              <div
                className="conversation-group-header"
                data-flip-id={`group:${group.key}`}
                onContextMenu={!group.isTaskGroup
                  ? (event) => {
                    event.preventDefault();
                    folderMenuButtonRef.current = event.currentTarget;
                    setFolderMenu({
                      key: group.key,
                      top: Math.max(8, Math.min(event.clientY, window.innerHeight - 330)),
                      left: Math.max(8, Math.min(event.clientX, window.innerWidth - 192)),
                    });
                  }
                  : undefined}
              >
                <span className="conversation-group-title" title={groupLabel}>
                  {conversationGrouping === 'folder' && !group.isHome && !group.isTaskGroup && (
                    group.preset.project?.isWorkspace
                      ? <Network size={13} aria-hidden="true" style={folderColor ? { color: folderColor } : undefined} />
                      : <Folder size={13} aria-hidden="true" style={folderColor ? { color: folderColor } : undefined} />
                  )}
                  <span>{groupLabel}</span>
                </span>
                {!group.isTaskGroup && (
                  <div className="conversation-group-actions">
                    {conversationGrouping !== 'chronological' && (
                      <button
                        type="button"
                        aria-label={`New chat with ${groupLabel}`}
                        title={`New chat with ${groupLabel}`}
                        onClick={() => onNewChat(group.preset)}
                      >
                        <Plus size={13} />
                      </button>
                    )}
                    <button
                      className={folderMenu?.key === group.key ? 'active' : undefined}
                      type="button"
                      aria-label={`Actions for ${group.label}`}
                      aria-haspopup="menu"
                      aria-expanded={folderMenu?.key === group.key}
                      title={`Actions for ${group.label}`}
                      onClick={(event) => {
                        if (folderMenu?.key === group.key) {
                          setFolderMenu(null);
                          return;
                        }
                        const rect = event.currentTarget.getBoundingClientRect();
                        folderMenuButtonRef.current = event.currentTarget;
                        setFolderMenu({
                          key: group.key,
                          top: rect.bottom + 4,
                          left: Math.max(8, Math.min(rect.right - 184, window.innerWidth - 192)),
                        });
                      }}
                    >
                      <MoreHorizontal size={13} />
                    </button>
                  </div>
                )}
              </div>
              <Presence when={folderMenu?.key === group.key && folderMenu}>{(folderMenu) => createPortal(
                <DropdownMenu
                  className="conversation-folder-menu"
                  fixed
                  role="menu"
                  style={{ top: folderMenu.top, left: folderMenu.left }}
                >
                  {conversationGrouping === 'folder' && !group.isHome && (
                    <>
                      <DropdownMenuItem
                        icon={<FolderOpen size={14} />}
                        disabled={window.chatApp.restrictedBrowser}
                        role="menuitem"
                        onClick={() => {
                          setFolderMenu(null);
                          onOpenProject(group.preset.project);
                        }}
                      >
                        Open in explorer
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon={<SquareTerminal size={14} />}
                        disabled={window.chatApp.restrictedBrowser}
                        role="menuitem"
                        onClick={() => {
                          setFolderMenu(null);
                          onOpenTerminal(group.preset.project);
                        }}
                      >
                        Open in terminal
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon={<Copy size={14} />}
                        role="menuitem"
                        onClick={() => {
                          setFolderMenu(null);
                          onCopyPath(group.preset.project);
                        }}
                      >
                        Copy path
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon={<Zap size={14} />}
                        disabled={window.chatApp.restrictedBrowser || window.chatApp.headless}
                        role="menuitem"
                        onClick={() => {
                          setFolderMenu(null);
                          onQuickChat(group.preset.project);
                        }}
                      >
                        Quick chat
                      </DropdownMenuItem>
                      <div className="dropdown-menu-divider" role="separator" />
                      <DropdownMenuItem
                        icon={<FolderCog size={14} />}
                        role="menuitem"
                        onClick={() => {
                          setFolderMenu(null);
                          onSettings(group.preset.project);
                        }}
                      >
                        Manage Context
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon={<Server size={14} />}
                        role="menuitem"
                        onClick={() => {
                          setFolderMenu(null);
                          onSettings(group.preset.project, 'mcp');
                        }}
                      >
                        Manage MCP Servers
                      </DropdownMenuItem>
                      {group.preset.project?.isWorkspace && (
                        <DropdownMenuItem icon={<Network size={14} />} role="menuitem" onClick={() => {
                          setFolderMenu(null);
                          setEditingWorkspace(group.preset.project);
                        }}>Edit workspace</DropdownMenuItem>
                      )}
                      <div className="dropdown-menu-divider" role="separator" />
                      <DropdownMenuItem
                        icon={folderColor
                          ? <span className="tag-dot" style={{ backgroundColor: folderColor }} aria-hidden="true" />
                          : <Palette size={14} />}
                        role="menuitem"
                        aria-haspopup="menu"
                        aria-expanded={Boolean(folderMenu.colorMenu)}
                        onClick={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect();
                          const width = 232;
                          const fitsRight = rect.right + 8 + width <= window.innerWidth;
                          setFolderMenu((menu) => (menu ? {
                            ...menu,
                            colorMenu: menu.colorMenu
                              ? null
                              : {
                                top: Math.max(8, Math.min(rect.top - 6, window.innerHeight - 120)),
                                left: Math.max(
                                  8,
                                  fitsRight
                                    ? rect.right + 8
                                    : Math.min(rect.left - 8 - width, window.innerWidth - width - 8),
                                ),
                              },
                          } : menu));
                        }}
                      >
                        Color
                      </DropdownMenuItem>
                      <div className="dropdown-menu-divider" role="separator" />
                    </>
                  )}
                  <DropdownMenuItem
                    icon={<Archive size={14} />}
                    role="menuitem"
                    onClick={() => {
                      setFolderMenu(null);
                      const count = group.items.length;
                      if (!window.confirm(`Archive ${count} ${count === 1 ? 'chat' : 'chats'} in "${groupLabel}"? Running chats are stopped. You can restore them from the Archive.`)) return;
                      onArchive(group.items.map((conversation) => conversation.id));
                    }}
                  >
                    Archive all
                  </DropdownMenuItem>
                </DropdownMenu>,
                document.body,
              )}</Presence>
              <Presence when={folderMenu?.key === group.key && folderMenu.colorMenu && folderMenu}>{(folderMenu) => createPortal(
                <DropdownMenu
                  className="conversation-folder-menu folder-color-menu"
                  fixed
                  role="menu"
                  style={{ top: folderMenu.colorMenu.top, left: folderMenu.colorMenu.left }}
                >
                  <div className="folder-color-picker" role="group" aria-label="Folder color">
                    <span className="folder-color-picker-label">Color</span>
                    <div className="folder-color-swatches">
                      <button
                        className={classNames('color-swatch', 'none', !folderColor && 'active')}
                        type="button"
                        role="menuitemradio"
                        aria-label="No color"
                        aria-checked={!folderColor}
                        title="No color"
                        onClick={() => onSetFolderColor(group.preset.project.path, null)}
                      >
                        <X size={10} aria-hidden="true" />
                      </button>
                      {presetColors.map((color) => (
                        <button
                          key={color.value}
                          className={classNames('color-swatch', folderColor === color.value && 'active')}
                          type="button"
                          role="menuitemradio"
                          style={{ backgroundColor: color.value }}
                          aria-label={color.name}
                          aria-checked={folderColor === color.value}
                          title={color.name}
                          onClick={() => onSetFolderColor(group.preset.project.path, color.value)}
                        />
                      ))}
                    </div>
                  </div>
                </DropdownMenu>,
                document.body,
              )}</Presence>
              {visibleItems.map((conversation) => {
                const updatedTime = new Date(conversation.updatedAt).getTime();
                const ageHours = Number.isFinite(updatedTime)
                  ? Math.floor((now - updatedTime) / 3_600_000)
                  : null;
                return (
                  <ConversationItem
                    key={conversation.id}
                    flipId={`${group.key}:${conversation.id}`}
                    conversation={conversation}
                    active={conversation.id === selectedId}
                    running={Boolean(running[conversation.id])}
                    runStartedAt={runStartedAt[conversation.id] ?? null}
                    completedUnseen={Boolean(completedUnseen[conversation.id])}
                    approvalPending={Boolean(approvalPending[conversation.id])}
                    inputPending={Boolean(inputPending[conversation.id])}
                    semaphoreWaiting={Boolean(semaphoreWaiting[conversation.id])}
                    needsAttention={Boolean(conversation.needsAttention)}
                    ageHours={ageHours}
                    chatTags={chatTags}
                    onSelect={onSelect}
                    onRequestMove={canMove ? setMovingId : undefined}
                    onFork={onFork}
                    onArchive={onArchive}
                    onCopyId={onCopyThreadId}
                    onSetTags={onSetConversationTags}
                    onManageTags={setTagsManagerOpen}
                  />
                );
              })}
              {group.items.length > GROUP_LIMIT && (
                <div className="conversation-show-toggles" data-flip-id={`toggle:${group.key}`}>
                  {group.items.length > visibleLimit && (
                    <button
                      className="conversation-show-toggle"
                      type="button"
                      onClick={() => setExpandedGroups((state) => ({
                        ...state,
                        [group.key]: visibleLimit + GROUP_PAGE_SIZE,
                      }))}
                    >
                      Show more
                    </button>
                  )}
                  {visibleLimit > GROUP_LIMIT && (
                    <button
                      className="conversation-show-toggle"
                      type="button"
                      onClick={() => setExpandedGroups(({ [group.key]: _, ...state }) => state)}
                    >
                      Show less
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
      </div>
      <Presence when={editingWorkspace}>{(editingWorkspace) => <WorkspaceDialog project={editingWorkspace} onClose={() => setEditingWorkspace(null)} />}</Presence>
      <Presence when={movingConversation}>{(conversation) => (
        <MoveChatDialog
          conversation={conversation}
          homePath={homePath}
          recentProjects={recentProjects}
          running={Boolean(running[conversation.id])}
          onMove={onMove}
          onClose={() => setMovingId(null)}
        />
      )}</Presence>
      <Presence when={tagsManagerOpen}>{() => createPortal(
        <TagsManagerDialog
          tags={chatTags}
          busy={tagsSaving}
          onSave={saveChatTags}
          onClose={() => setTagsManagerOpen(false)}
        />,
        document.body,
      )}</Presence>
    </aside>
  );
});

const botDragType = 'application/x-avi-bot';

function botInsertionIndex(event, index) {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY < top + height / 2 ? index : index + 1;
}

const BotItem = memo(function BotItem({
  bot,
  active,
  onSelect,
  onSettings,
  onActivate,
  onSnooze,
  onDelete,
  index,
  canReorder,
  dragActive,
  dragging,
  dropBefore,
  dropAfter,
  onDragBot,
  onDragEnd,
  onPreviewDrop,
  onDropBot,
  onMove,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState(null);
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const itemRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (event) => {
      if (itemRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.dropdown-menu')) return;
      setMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      if (snoozeMenuOpen) {
        setSnoozeMenuOpen(false);
      } else {
        setMenuOpen(false);
      }
    };
    const countdownTimer = snoozeMenuOpen && bot.snooze?.mode === 'until'
      ? window.setInterval(() => setNow(Date.now()), 30_000)
      : null;
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      if (countdownTimer !== null) window.clearInterval(countdownTimer);
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [bot.snooze?.mode, menuOpen, snoozeMenuOpen]);

  function toggleMenu(sourceEvent) {
    const rect = sourceEvent?.currentTarget?.getBoundingClientRect?.();
    setMenuPosition(rect ? {
      top: Math.min(rect.bottom + 4, window.innerHeight - 150),
      left: Math.min(rect.right - 150, window.innerWidth - 160),
    } : { top: 100, left: 100 });
    setSnoozeMenuOpen(false);
    setMenuOpen((value) => !value);
  }

  const snoozeUntil = new Date(bot.snooze?.until ?? '').getTime();
  const snoozeRemainingMinutes = Math.ceil((snoozeUntil - now) / 60_000);
  const snoozeRemaining = bot.snooze?.mode === 'until-restart'
    ? 'until restart'
    : Number.isFinite(snoozeUntil) && snoozeRemainingMinutes > 0
      ? snoozeRemainingMinutes >= 1_440
        ? `${Math.floor(snoozeRemainingMinutes / 1_440)}d`
        : snoozeRemainingMinutes >= 60
          ? `${Math.floor(snoozeRemainingMinutes / 60)}h`
          : `${snoozeRemainingMinutes}m`
      : null;

  const statusLabel = bot.running || bot.scheduleState === 'working'
    ? 'Working'
    : bot.scheduleState === 'disabled'
      ? 'Disabled'
      : bot.scheduleState === 'sleep'
        ? 'Sleep'
        : 'Active';

  return (
    <div
      ref={itemRef}
      className={classNames(
        'conversation-item',
        'bot-item',
        dragging && 'bot-dragging',
        dropBefore && 'bot-drop-before',
        dropAfter && 'bot-drop-after',
        bot.enabled === false && 'disabled',
        active && 'active',
        menuOpen && 'menu-open',
      )}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuPosition({
          top: Math.max(8, Math.min(event.clientY, window.innerHeight - 150)),
          left: Math.max(8, Math.min(event.clientX, window.innerWidth - 160)),
        });
        setSnoozeMenuOpen(false);
        setMenuOpen(true);
      }}
      onDragOver={(event) => {
        if (!dragActive || !event.dataTransfer.types.includes(botDragType)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        onPreviewDrop(botInsertionIndex(event, index));
      }}
      onDragLeave={(event) => {
        if (dragActive && !event.currentTarget.contains(event.relatedTarget)) onPreviewDrop(null);
      }}
      onDrop={(event) => {
        const botId = event.dataTransfer.getData(botDragType);
        if (!dragActive || !botId) return;
        event.preventDefault();
        onDropBot(botId, botInsertionIndex(event, index));
      }}
    >
      <button
        className="conversation-main"
        type="button"
        draggable={canReorder}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData(botDragType, bot.id);
          onDragBot(bot.id);
        }}
        onDragEnd={onDragEnd}
        onClick={() => onSelect(bot.conversationId)}
        onKeyDown={(event) => {
          if (!canReorder || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          void onMove(index, event.key === 'ArrowUp' ? -1 : 1);
        }}
        aria-keyshortcuts={canReorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
        title={canReorder ? `${bot.name} — Drag to reorder (Alt+Up/Down)` : bot.name}
      >
        <span className="bot-avatar" aria-hidden="true">
          <BlobAvatar name={bot.id} shape={bot.avatarShape} color={bot.avatarColor} state={botAvatarState(bot)} size={22} fps={6} />
        </span>
        <span className="conversation-title">{bot.name}</span>
      </button>
      <span className="bot-item-indicator">
        {bot.importantUnreadCount > 0 ? (
          <span
            className="bot-queue-badge"
            title="Important unread messages"
            aria-label={`${bot.importantUnreadCount} important unread message${bot.importantUnreadCount === 1 ? '' : 's'}`}
          >
            {bot.importantUnreadCount}
          </span>
        ) : bot.running || bot.scheduleState === 'working' ? (
          <LoaderCircle className="run-spinner" size={13} aria-label="Working" />
        ) : bot.scheduleState === 'queued' ? (
          <span title="Activation queued — waiting for a bot slot"><Clock size={13} aria-label="Activation queued" /></span>
        ) : bot.scheduleState === 'outside-window' ? (
          <span title="Outside activation hours — existing work can continue"><Moon size={13} aria-label="Outside activation hours" /></span>
        ) : bot.scheduleState === 'disabled' ? (
          <span className="bot-status-dot disabled" aria-label={statusLabel} />
        ) : bot.scheduleState === 'sleep' ? (
          <Moon className="bot-status-sleep" size={13} aria-label="Sleep" />
        ) : (
          <span className="bot-status-dot active" aria-label={statusLabel} />
        )}
      </span>
      <button
        className="icon-button tiny"
        type="button"
        aria-label={`Actions for ${bot.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => toggleMenu(event)}
      >
        <MoreHorizontal size={15} />
      </button>
      <Presence when={menuOpen && menuPosition}>{(menuPosition) => createPortal(
        <DropdownMenu fixed style={{ top: menuPosition.top, left: menuPosition.left }}>
          <DropdownMenuItem icon={<Settings size={14} />} onClick={() => {
            setMenuOpen(false);
            onSettings(bot.id);
          }}>
            Bot settings
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<Play size={14} />}
            onClick={() => {
              setMenuOpen(false);
              onActivate(bot.id);
            }}
          >
            Activate now
          </DropdownMenuItem>
          <div className="bot-submenu-holder">
            <DropdownMenuItem
              className="bot-submenu-trigger"
              icon={<Moon size={14} />}
              aria-haspopup="menu"
              aria-expanded={snoozeMenuOpen}
              onClick={() => {
                setSnoozeMenuOpen((open) => !open);
              }}
            >
              <>
                <span>Snooze</span>
                <ChevronRight size={13} />
              </>
            </DropdownMenuItem>
            <Presence when={snoozeMenuOpen}>{() => (
              <DropdownMenu className="bot-submenu" submenu role="menu" aria-label={`Snooze ${bot.name}`}>
                <DropdownMenuItem icon={<Clock size={14} />} role="menuitem" onClick={() => {
                  setMenuOpen(false);
                  onSnooze(bot.id, { durationMinutes: 60 });
                }}>
                  Snooze for 1h
                </DropdownMenuItem>
                <DropdownMenuItem icon={<Clock size={14} />} role="menuitem" onClick={() => {
                  setMenuOpen(false);
                  onSnooze(bot.id, { durationMinutes: 360 });
                }}>
                  Snooze for 6h
                </DropdownMenuItem>
                <DropdownMenuItem icon={<Clock size={14} />} role="menuitem" onClick={() => {
                  setMenuOpen(false);
                  onSnooze(bot.id, { durationMinutes: 1_440 });
                }}>
                  Snooze for 24h
                </DropdownMenuItem>
                <DropdownMenuItem icon={<Moon size={14} />} role="menuitem" onClick={() => {
                  setMenuOpen(false);
                  onSnooze(bot.id, { untilRestart: true });
                }}>
                  Snooze until restart
                </DropdownMenuItem>
                {bot.snooze?.active && snoozeRemaining && (
                  <>
                    <hr className="dropdown-menu-divider" />
                    <DropdownMenuItem icon={<X size={14} />} role="menuitem" onClick={() => {
                      setMenuOpen(false);
                      onSnooze(bot.id, { reset: true });
                    }}>
                      Reset ({snoozeRemaining})
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenu>
            )}</Presence>
          </div>
          <DropdownMenuItem icon={<Trash2 size={14} />} onClick={() => {
            setMenuOpen(false);
            onDelete(bot.id);
          }}>
            Delete bot...
          </DropdownMenuItem>
        </DropdownMenu>,
        document.body,
      )}</Presence>
    </div>
  );
});

function ConversationCostRow({ conversationId }) {
  const [cost, setCost] = useState(undefined);

  useEffect(() => {
    let active = true;
    window.chatApp.chat.statistics({ conversationId, costOnly: true })
      .then((stats) => {
        if (active) setCost(stats.cost ?? null);
      })
      .catch(() => {
        if (active) setCost(null);
      });
    return () => { active = false; };
  }, [conversationId]);

  return (
    <div className="conversation-tooltip-row">
      <Coins size={13} aria-hidden="true" />
      <span className="conversation-tooltip-label">Est. total cost</span>
      <span className="conversation-tooltip-value">
        {cost === undefined ? '…' : formatPrice(cost?.total)}
        {cost?.pricedResponses > 0 && cost.pricedResponses < cost.responses && ' (partial)'}
      </span>
    </div>
  );
}

const ConversationItem = memo(function ConversationItem({
  flipId,
  conversation,
  active,
  running,
  runStartedAt,
  completedUnseen,
  approvalPending,
  inputPending,
  semaphoreWaiting,
  needsAttention,
  ageHours,
  chatTags = emptyList,
  onSelect,
  onRequestMove,
  onFork,
  onArchive,
  onCopyId,
  onSetTags,
  onManageTags,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState(null);
  const [tagsMenuOpen, setTagsMenuOpen] = useState(false);
  const [tagsMenuPosition, setTagsMenuPosition] = useState(null);
  const [optimisticTags, setOptimisticTags] = useState(null);
  const optimisticTagsRef = useRef(null);
  const [tooltipPosition, setTooltipPosition] = useState(null);
  const [tooltipNow, setTooltipNow] = useState(() => Date.now());
  const menuButtonRef = useRef(null);
  const menuRef = useRef(null);
  const itemRef = useRef(null);
  const tooltipTimerRef = useRef(null);
  const title = conversation.title || conversation.firstPrompt || 'New chat';
  const [titleSwap, setTitleSwap] = useState({ shown: title, phase: null });
  if (title !== titleSwap.shown && titleSwap.phase !== 'exit') {
    setTitleSwap(window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? { shown: title, phase: null }
      : { shown: titleSwap.shown, phase: 'exit' });
  }
  const titleRef = useRef(null);
  const advanceTitleSwap = () => setTitleSwap((swap) => (
    swap.phase === 'exit' ? { shown: title, phase: 'enter' } : { shown: swap.shown, phase: null }
  ));

  useLayoutEffect(() => {
    if (titleSwap.phase && !titleRef.current.getAnimations().length) advanceTitleSwap();
  });
  const status = conversationStatus({
    approvalPending,
    inputPending,
    semaphoreWaiting,
    running,
    blocked: conversation.workStatus === 'blocked',
    needsAttention,
    completedUnseen,
  });
  const StatusIcon = status?.icon ?? Clock;
  const statusLabel = status?.label ?? 'Idle';
  const folderLabel = conversation.projectName || '~/';
  const tagIds = new Set(optimisticTags ?? conversation.tags ?? []);
  const tagChips = chatTags.filter((tag) => tagIds.has(tag.id));

  // The prop catching up with a pending edit means the round-trip finished.
  useEffect(() => {
    optimisticTagsRef.current = null;
    setOptimisticTags(null);
  }, [conversation.tags]);
  const elapsedLabel = (() => {
    if (!tooltipPosition || !Number.isFinite(runStartedAt)) return '';
    const totalSeconds = Math.max(0, Math.floor((tooltipNow - runStartedAt) / 1000));
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60) % 60;
    const hours = Math.floor(totalSeconds / 3600) % 24;
    const days = Math.floor(totalSeconds / 86400);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
    if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    return `${totalSeconds}s`;
  })();
  const tokensLabel = `~${compactTokenFormatter.format(conversation.contextTokens ?? 0)} input tokens`;
  const ageLabel = (() => {
    if (!Number.isFinite(ageHours) || ageHours < 1) return '';
    if (ageHours < 24) return `${ageHours}h`;
    const days = Math.floor(ageHours / 24);
    if (days < 7) return `${days}d`;
    const weeks = Math.floor(days / 7);
    if (days < 30) return `${weeks}w`;
    const months = Math.floor(days / 30);
    if (days < 365) return `${months}mo`;
    return `${Math.floor(days / 365)}y`;
  })();

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const menu = menuRef.current;
    menu.style.top = `${Math.max(8, Math.min(menuPosition.top, window.innerHeight - menu.offsetHeight - 8))}px`;
    menu.style.left = `${Math.max(8, Math.min(menuPosition.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.querySelector('[role="menuitem"]')?.focus();
  }, [menuOpen, menuPosition]);

  useEffect(() => {
    if (!menuOpen && !tagsMenuOpen) return undefined;

    const close = (event) => {
      if (menuButtonRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.dropdown-menu')) return;
      setMenuOpen(false);
      setTagsMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      setTagsMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    const closeOnResize = () => {
      setMenuOpen(false);
      setTagsMenuOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('resize', closeOnResize, { once: true });
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('resize', closeOnResize);
    };
  }, [menuOpen, tagsMenuOpen]);

  useEffect(() => () => window.clearTimeout(tooltipTimerRef.current), []);

  // Menus and the tags dialog take over the interaction; the tooltip must go.
  useEffect(() => {
    if (menuOpen || tagsMenuOpen) closeTooltip();
  }, [menuOpen, tagsMenuOpen]);

  useEffect(() => {
    if (!tooltipPosition) return undefined;
    setTooltipNow(Date.now());
    const interval = window.setInterval(() => setTooltipNow(Date.now()), 1000);
    const close = () => setTooltipPosition(null);
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setTooltipPosition(null);
    };
    const closeOnOutsidePointer = (event) => {
      if (!itemRef.current?.contains(event.target)) close();
    };
    window.addEventListener('resize', close);
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('pointerdown', closeOnOutsidePointer, { capture: true });
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('pointerdown', closeOnOutsidePointer, { capture: true });
    };
  }, [tooltipPosition]);

  function openTooltip() {
    if (menuOpen || tagsMenuOpen) return;
    const rect = itemRef.current.getBoundingClientRect();
    setTooltipPosition({
      top: Math.max(8, Math.min(rect.top - 6, window.innerHeight - 180)),
      left: Math.min(rect.right + 8, window.innerWidth - 292),
    });
  }

  function scheduleTooltip() {
    window.clearTimeout(tooltipTimerRef.current);
    tooltipTimerRef.current = window.setTimeout(openTooltip, 350);
  }

  function closeTooltip() {
    window.clearTimeout(tooltipTimerRef.current);
    tooltipTimerRef.current = null;
    setTooltipPosition(null);
  }

  function toggleMenu() {
    const rect = menuButtonRef.current.getBoundingClientRect();
    setMenuPosition({
      top: rect.bottom + 4,
      left: Math.min(rect.right - 150, window.innerWidth - 160),
    });
    setMenuOpen((value) => !value);
  }

  function openTagsMenu() {
    const rect = itemRef.current.getBoundingClientRect();
    setMenuOpen(false);
    setTagsMenuPosition({
      top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 240)),
      left: Math.max(8, Math.min(rect.right - 170, window.innerWidth - 200)),
    });
    setTagsMenuOpen(true);
  }

  function toggleTag(tagId) {
    // Optimistic local state: rapid clicks race the IPC round-trip, so the
    // next list must build on pending edits, not on the stale prop. The ref
    // survives same-tick clicks that share the same render closure.
    const base = optimisticTagsRef.current ?? conversation.tags ?? [];
    const next = base.includes(tagId)
      ? base.filter((id) => id !== tagId)
      : [...base, tagId];
    optimisticTagsRef.current = next;
    setOptimisticTags(next);
    onSetTags(conversation.id, next).catch(() => {
      optimisticTagsRef.current = null;
      setOptimisticTags(null);
    });
  }

  function runMenuAction(action) {
    setMenuOpen(false);
    action();
  }

  return (
    <div
      ref={itemRef}
      className={classNames('conversation-item', active && 'active', menuOpen && 'menu-open')}
      data-flip-id={flipId}
      data-conversation-id={conversation.id}
      onMouseEnter={scheduleTooltip}
      onMouseLeave={closeTooltip}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuPosition({ top: event.clientY, left: event.clientX });
        setMenuOpen(true);
      }}
    >
      <button
        className="conversation-main"
        type="button"
        onClick={() => onSelect(conversation.id)}
        onFocus={openTooltip}
        onBlur={closeTooltip}
      >
        <span
          ref={titleRef}
          className={classNames('conversation-title', titleSwap.phase && `title-${titleSwap.phase}`)}
          onAnimationEnd={advanceTitleSwap}
        >
          {titleSwap.shown}
        </span>
        {conversation.createdBy === 'agent' && (
          <Bot
            className="agent-thread-icon"
            size={12}
            aria-label="Created by an agent"
          />
        )}
        {tagChips.length > 0 && (
          <span className="conversation-tag-dots">
            {tagChips.map((tag) => (
              <span
                key={tag.id}
                className="tag-dot"
                style={{ backgroundColor: tag.color }}
                title={tag.name}
              />
            ))}
          </span>
        )}
        {status && (
          <StatusIcon className={status.className} size={status.size} aria-label={status.label} />
        )}
      </button>
      {ageLabel && <span className="conversation-age">{ageLabel}</span>}
      <button
        ref={menuButtonRef}
        className="icon-button tiny"
        type="button"
        aria-label={`Chat actions for ${title}`}
        title="Chat actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={toggleMenu}
      >
        <MoreHorizontal size={15} />
      </button>
      <Presence when={menuOpen && menuPosition}>{(menuPosition) => createPortal(
        <DropdownMenu
          fixed
          ref={menuRef}
          role="menu"
          aria-label="Chat actions"
          style={{ top: menuPosition.top, left: menuPosition.left }}
          onKeyDown={navigateMenu}
        >
          <DropdownMenuItem
            role="menuitem"
            icon={<CopyPlus size={14} />}
            onClick={() => runMenuAction(() => onFork(conversation.id))}
          >
            Fork chat
          </DropdownMenuItem>
          <DropdownMenuItem
            role="menuitem"
            icon={<Hash size={14} />}
            onClick={() => runMenuAction(() => onCopyId(conversation.id))}
          >
            Copy thread ID
          </DropdownMenuItem>
          <div className="dropdown-menu-divider" role="separator" />
          <DropdownMenuItem role="menuitem" icon={<Tags size={14} />} onClick={openTagsMenu}>
            Tags
          </DropdownMenuItem>
          {onRequestMove && (
            <DropdownMenuItem
              role="menuitem"
              icon={<FolderInput size={14} />}
              aria-haspopup="dialog"
              onClick={() => runMenuAction(() => {
                menuButtonRef.current?.focus();
                onRequestMove(conversation.id);
              })}
            >
              Move
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            role="menuitem"
            icon={<Archive size={14} />}
            onClick={() => runMenuAction(() => onArchive(conversation.id))}
          >
            Archive chat
          </DropdownMenuItem>
        </DropdownMenu>,
        document.body,
      )}</Presence>
      <Presence when={tagsMenuOpen && tagsMenuPosition}>{(tagsMenuPosition) => createPortal(
        <DropdownMenu
          className="conversation-tags-menu"
          fixed
          role="menu"
          style={{ top: tagsMenuPosition.top, left: tagsMenuPosition.left }}
        >
          {chatTags.length === 0 && <div className="dropdown-menu-empty">No tags yet</div>}
          {chatTags.map((tag) => {
            const checked = tagIds.has(tag.id);
            return (
              <DropdownMenuItem
                key={tag.id}
                active={checked}
                icon={<span className="tag-dot" style={{ backgroundColor: tag.color }} aria-hidden="true" />}
                role="menuitemcheckbox"
                aria-checked={checked}
                onClick={() => toggleTag(tag.id)}
              >
                {tag.name}
              </DropdownMenuItem>
            );
          })}
          <div className="dropdown-menu-divider" role="separator" />
          <DropdownMenuItem
            icon={<Settings size={14} />}
            onClick={() => {
              setTagsMenuOpen(false);
              onManageTags(true);
            }}
          >
            Manage tags...
          </DropdownMenuItem>
        </DropdownMenu>,
        document.body,
      )}</Presence>
      {tooltipPosition && createPortal(
        <div className="conversation-tooltip" style={tooltipPosition} role="tooltip">
          <div className="conversation-tooltip-title">
            {conversation.title || conversation.firstPrompt || 'New chat'}
          </div>
          <div className="conversation-tooltip-row">
            <Folder size={13} aria-hidden="true" />
            <span className="conversation-tooltip-label">Folder</span>
            <span className="conversation-tooltip-value" title={folderLabel}>{folderLabel}</span>
          </div>
          <div className="conversation-tooltip-row">
            <StatusIcon
              className={status?.className ?? 'sleep-indicator'}
              size={13}
              aria-hidden="true"
            />
            <span className="conversation-tooltip-label">Status</span>
            <span className="conversation-tooltip-value">{statusLabel}</span>
          </div>
          {elapsedLabel && (
            <div className="conversation-tooltip-row">
              <Clock size={13} aria-hidden="true" />
              <span className="conversation-tooltip-label">Running for</span>
              <span className="conversation-tooltip-value">{elapsedLabel}</span>
            </div>
          )}
          <div className="conversation-tooltip-row">
            <Hash size={13} aria-hidden="true" />
            <span className="conversation-tooltip-label">Input tokens</span>
            <span className="conversation-tooltip-value">{tokensLabel}</span>
          </div>
          <ConversationCostRow key={`${conversation.id}:${running}`} conversationId={conversation.id} />
        </div>,
        document.body,
      )}
    </div>
  );
});
