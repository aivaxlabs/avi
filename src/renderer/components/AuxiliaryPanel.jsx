import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Bot,
  Check,
  ChevronRight,
  Files,
  Gauge,
  GitPullRequest,
  ListChecks,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Moon,
  Network,
  Plus,
  X,
} from 'lucide-react';
import { BlobAvatar } from './BlobAvatar.jsx';
import { ChatView } from './ChatView.jsx';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';
import { FilesPanel } from './FilesPanel.jsx';
import { GitReviewPanel } from './GitReviewPanel.jsx';
import { MarkdownFolder, MarkdownSegment } from './Message.jsx';
import { Presence } from './Overlay.jsx';
import { ProviderPanel } from './ProviderPanel.jsx';

const emptyList = Object.freeze([]);
const emptyObject = Object.freeze({});
const subagentsTabId = 'subagents';
const filesTabId = 'files';
const gitReviewTabId = 'git-review';
const tasksTabId = 'tasks';
const botQueueTabId = 'bot-queue';
const tabCloseDuration = 150;
const subagentAvatarStates = { working: 'working', sleeping: 'sleeping', waiting: 'waiting' };

function AuxiliaryAddMenu({ panels }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const controller = new AbortController();
    window.addEventListener('pointerdown', (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    }, { signal: controller.signal });
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      rootRef.current?.querySelector('.auxiliary-add-button')?.focus();
    }, { signal: controller.signal });
    queueMicrotask(() => rootRef.current?.querySelector('[role="menuitem"]:enabled')?.focus());
    return () => controller.abort();
  }, [open]);

  return (
    <div className="auxiliary-add" ref={rootRef}>
      <button
        className="auxiliary-add-button"
        type="button"
        aria-label="Open another auxiliary tab"
        title="Open another auxiliary tab"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="auxiliary-add-menu"
        onClick={() => setOpen((current) => !current)}
      >
        <Plus size={15} />
      </button>
      <Presence when={open}>{() => (
        <DropdownMenu
          id="auxiliary-add-menu"
          className="auxiliary-add-menu"
          role="menu"
          aria-label="Auxiliary panel options"
        >
          {panels.map((panel) => {
            const Icon = panel.icon;
            return (
              <DropdownMenuItem
                icon={<Icon size={14} />}
                key={panel.id}
                role="menuitem"
                disabled={panel.disabled}
                title={panel.title}
                onClick={() => {
                  setOpen(false);
                  panel.onOpen();
                }}
              >
                {panel.label}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenu>
      )}</Presence>
    </div>
  );
}

export const AuxiliaryPanel = memo(function AuxiliaryPanel({
  sideChats,
  subagents,
  bots = emptyList,
  botDataByBot = emptyObject,
  botsLoading = false,
  botQueueTabOpen = false,
  selectedBotId,
  onSelectBot,
  onOpenBotQueueTab,
  onCloseBotQueueTab,
  tasks = emptyList,
  activeTab,
  activeSubagentId,
  visibleMessagesByConversation,
  historyPagesByConversation,
  onLoadOlderHistory,
  visibleRunning,
  semaphoreWaits = emptyList,
  models,
  favorites,
  recentModels,
  recentProjects,
  fallbackModel,
  conversationId,
  project,
  providerPanels = emptyList,
  openProviderPanels = emptyList,
  filesTabOpen,
  gitReviewTabOpen,
  subagentsTabOpen,
  messageAside,
  onCloseAside,
  tasksTabOpen,
  canCreateSideChat,
  onSelectTab,
  onCloseSideChat,
  onCloseFilesTab,
  onCloseGitReviewTab,
  onCloseSubagentsTab,
  onCloseTasksTab,
  onOpenFilesTab,
  onOpenGitReviewTab,
  onOpenTasksTab,
  onOpenSubagentsTab,
  onOpenProviderPanel,
  onCloseProviderPanel,
  onClosePanel,
  closing = false,
  expanded = false,
  onToggleExpanded,
  onCreateSideChat,
  onAddToChat,
  onAskInSideChat,
  onQuickQuestion,
  onRunAgent,
  pendingSideChatAttachment,
  onPendingSideChatAttachmentConsumed,
  fileNavigation,
  onFileNavigationConsumed,
  onOpenFileReference,
  onFileReferenceAction,
  onSelectSubagent,
  onSend,
  onImplementPlan,
  questionRequests = emptyList,
  onAnswerQuestion,
  approvalRequests = emptyList,
  onResolveApproval,
  onRunSemaphoreNow,
  onCancelSemaphore,
  semaphoreResolving = false,
  onStop,
  onCompress,
  onFork,
  onRetry,
  onResume,
  onCancelQueued,
  onReorderQueued,
  onSteerQueued,
  onChooseModel,
  onToggleFavorite,
  workMode,
  onWorkModeChange,
  onUltraModeChange,
  onGoalAction,
  messageDeliveryMode = 'queue',
  defaultPermissionMode = 'approve_for_me',
  continuationRepliesEnabled = true,
}) {
  const [activityFilter, setActivityFilter] = useState('all');
  const [botQuery, setBotQuery] = useState('');
  const [closingTabIds, setClosingTabIds] = useState(emptyList);
  const [lockedTabWidths, setLockedTabWidths] = useState(null);
  const selectedBot = bots.find((bot) => bot.id === selectedBotId) ?? bots[0] ?? null;
  const selectedBotState = botDataByBot[selectedBot?.id] ?? { activity: emptyList, error: null };
  const selectedBotError = selectedBotState.errors ? selectedBotState.errors.activity : selectedBotState.error;
  const query = botQuery.trim().toLowerCase();
  const recentBotActivity = (selectedBotState.activity ?? emptyList).filter((entry) => (
    (activityFilter === 'all' || entry.category === activityFilter)
    && (!query || `${entry.title} ${entry.description}`.toLowerCase().includes(query))
  )).toSorted((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
  const availablePanels = [
    {
      id: 'side-chat',
      label: 'Side chat',
      description: 'Fork this conversation',
      icon: MessageSquarePlus,
      disabled: !canCreateSideChat,
      title: canCreateSideChat
        ? 'Create a side chat'
        : 'Start a conversation before creating a side chat',
      onOpen: onCreateSideChat,
    },
    {
      id: filesTabId,
      label: 'Files',
      description: 'Browse the current directory',
      icon: Files,
      disabled: false,
      title: 'Browse the current directory',
      onOpen: onOpenFilesTab,
    },
    {
      id: gitReviewTabId,
      label: 'Git Review',
      description: 'Review changes and create commits',
      icon: GitPullRequest,
      disabled: false,
      title: 'Review Git changes',
      onOpen: onOpenGitReviewTab,
    },
    {
      id: tasksTabId,
      label: 'Tasks',
      description: "View this conversation's task list",
      icon: ListChecks,
      disabled: !canCreateSideChat,
      title: canCreateSideChat
        ? 'View tasks for this conversation'
        : 'Start a conversation before opening tasks',
      onOpen: onOpenTasksTab,
    },
    {
      id: subagentsTabId,
      label: 'Sub-agents',
      description: 'View orchestrated tasks',
      icon: Network,
      disabled: false,
      title: 'View orchestrated tasks',
      onOpen: onOpenSubagentsTab,
    },
    {
      id: botQueueTabId,
      label: 'Bots',
      description: 'View bot activity',
      icon: Bot,
      disabled: false,
      title: 'View bot activity',
      onOpen: onOpenBotQueueTab,
    },
    ...providerPanels.map((panel) => ({
      id: panel.id,
      label: panel.title,
      description: `Provided by ${panel.providerName}`,
      icon: Gauge,
      disabled: false,
      title: `${panel.title} - ${panel.providerName}`,
      onOpen: () => onOpenProviderPanel(panel.id),
    })),
  ];
  const tabs = [
    ...sideChats.map((sideChat) => ({
      id: sideChat.id,
      label: sideChat.title,
      running: Boolean(visibleRunning[sideChat.id]),
      sleeping: semaphoreWaits.some((wait) => wait.conversationId === sideChat.id),
      type: 'side-chat',
    })),
    ...(filesTabOpen
      ? [{
        id: filesTabId,
        label: 'Files',
        running: false,
        type: 'files',
      }]
      : []),
    ...(gitReviewTabOpen
      ? [{ id: gitReviewTabId, label: 'Git Review', running: false, type: 'git-review' }]
      : []),
    ...(messageAside
      ? [{ id: 'aside', label: `#${messageAside.id}`, running: false, type: 'aside' }]
      : []),
    ...(tasksTabOpen
      ? [{ id: tasksTabId, label: 'Tasks', running: false, type: 'tasks' }]
      : []),
    ...(subagentsTabOpen
      ? [{
        id: subagentsTabId,
        label: 'Sub-agents',
        running: subagents.some((subagent) => subagent.status === 'working'),
        type: 'subagents',
      }]
      : []),
    ...(botQueueTabOpen
      ? [{
        id: botQueueTabId,
        label: 'Bots',
        running: false,
        type: 'bot-queue',
      }]
      : []),
    ...openProviderPanels.map((panel) => ({
      ...panel,
      label: panel.title,
      type: 'provider',
    })),
  ];
  const activeSideChat = sideChats.find((sideChat) => sideChat.id === activeTab) ?? null;
  const showingFiles = activeTab === filesTabId;
  const showingGitReview = activeTab === gitReviewTabId;
  const showingSubagents = activeTab === subagentsTabId;
  const showingTasks = activeTab === tasksTabId;
  const showingBotQueue = activeTab === botQueueTabId;
  const activeProviderPanel = openProviderPanels.find((panel) => panel.id === activeTab) ?? null;
  const activeSubagent = showingSubagents
    ? subagents.find((subagent) => subagent.id === activeSubagentId) ?? null
    : null;
  const activeThread = activeSubagent ?? activeSideChat;
  const currentModel = activeThread
    ? models.some((model) => model.id === activeThread.model)
      ? activeThread.model
      : fallbackModel
    : fallbackModel;
  const currentProject = activeThread
    ? {
      path: activeThread.projectPath,
      name: activeThread.projectName,
      displayPath: activeThread.projectDisplayPath,
      gitBranch: activeThread.gitBranch,
    }
    : null;
  const contextLimit = models.find((model) => model.id === currentModel)?.context.input ?? null;
  const activeThreadApprovalRequests = useMemo(() => (
    approvalRequests.filter((request) => request.conversationId === activeThread?.id)
  ), [activeThread?.id, approvalRequests]);

  const hasActiveTab = tabs.some((tab) => tab.id === activeTab);
  const tabIds = new Set(tabs.map((tab) => tab.id));
  const [settledTabIds, setSettledTabIds] = useState(tabIds);
  if (!settledTabIds.isSubsetOf(tabIds)) {
    setSettledTabIds(settledTabIds.intersection(tabIds));
  }
  const closingTabIdSet = new Set(closingTabIds);

  return (
    <>
      <aside
        className={`auxiliary-panel${closing ? ' closing' : ''}`}
        id="auxiliary-panel"
        aria-label="Auxiliary panel"
        inert={closing}
      >
        <header className="auxiliary-panel-header" onPointerLeave={() => setLockedTabWidths(null)}>
          {tabs.length > 0 ? (
            <div className="auxiliary-tabs-row">
              <div
                className={`auxiliary-tabs${lockedTabWidths ? ' widths-locked' : ''}`}
                role="tablist"
                aria-label="Auxiliary panel tabs"
              >
                {tabs.map((tab, index) => {
                  const tabClosing = closingTabIdSet.has(tab.id);
                  const lockedWidth = lockedTabWidths?.[tab.id];
                  const tabClassName = [
                    'auxiliary-tab',
                    tab.id === activeTab && 'active',
                    !settledTabIds.has(tab.id) && 'entering',
                    tabClosing && 'closing',
                  ].filter(Boolean).join(' ');

                  return (
                  <div
                    key={tab.id}
                    data-tab-id={tab.id}
                    className={tabClassName}
                    style={lockedWidth ? { flex: `0 0 ${lockedWidth}px` } : undefined}
                    inert={tabClosing}
                  >
                    <button
                      id={`auxiliary-tab-${tab.id}`}
                      type="button"
                      role="tab"
                      aria-selected={tab.id === activeTab}
                      aria-controls={`auxiliary-content-${tab.id}`}
                      tabIndex={tab.id === activeTab ? 0 : -1}
                      title={tab.label}
                      onClick={() => onSelectTab(tab.id)}
                      onKeyDown={(event) => {
                        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                        event.preventDefault();
                        const offset = event.key === 'ArrowRight' ? 1 : -1;
                        const next = tabs[(index + offset + tabs.length) % tabs.length];
                        onSelectTab(next.id);
                        queueMicrotask(() => (
                          document.getElementById(`auxiliary-tab-${next.id}`)?.focus()
                        ));
                      }}
                    >
                      {tab.type === 'aside' ? (
                        <BookOpen size={14} aria-hidden="true" />
                      ) : tab.type === 'tasks' ? (
                        <ListChecks size={14} aria-hidden="true" />
                      ) : tab.type === 'subagents' ? (
                        <Network size={14} aria-hidden="true" />
                      ) : tab.type === 'bot-queue' ? (
                        <Bot size={14} aria-hidden="true" />
                      ) : tab.type === 'files' ? (
                        <Files size={14} aria-hidden="true" />
                      ) : tab.type === 'git-review' ? (
                        <GitPullRequest size={14} aria-hidden="true" />
                      ) : tab.type === 'provider' ? (
                        <Gauge size={14} aria-hidden="true" />
                      ) : tab.sleeping ? (
                        <Moon size={14} aria-label="Waiting for semaphore" />
                      ) : (
                        <span className={`run-dot ${tab.running ? 'live' : ''}`} />
                      )}
                      <span>{tab.label}</span>
                      {tab.type === 'subagents' && tab.running && (
                        <span className="run-dot live" aria-label="Sub-agents working" />
                      )}
                    </button>
                    <button
                      className="auxiliary-tab-close"
                      type="button"
                      aria-label={tab.type === 'subagents'
                        ? 'Close Sub-agents tab'
                        : `Close ${tab.label}`}
                      title={tab.type === 'subagents'
                        ? 'Close Sub-agents tab'
                        : `Close ${tab.label}`}
                      onClick={(event) => {
                        if (event.detail > 0) {
                          const tabElements = event.currentTarget.closest('[role="tablist"]').children;
                          setLockedTabWidths(Object.fromEntries([...tabElements].map((element) => [
                            element.dataset.tabId,
                            parseFloat(getComputedStyle(element).width),
                          ])));
                        }

                        setClosingTabIds((ids) => [...ids, tab.id]);
                        window.setTimeout(() => {
                          Promise.resolve().then(() => (
                            tab.type === 'aside' ? onCloseAside()
                              : tab.type === 'tasks' ? onCloseTasksTab()
                              : tab.type === 'subagents'
                                ? onCloseSubagentsTab()
                                : tab.type === 'bot-queue'
                                  ? onCloseBotQueueTab()
                                  : tab.type === 'files'
                                    ? onCloseFilesTab()
                                    : tab.type === 'git-review'
                                      ? onCloseGitReviewTab()
                                      : tab.type === 'provider'
                                        ? onCloseProviderPanel(tab.id)
                                        : onCloseSideChat(tab.id)
                          )).finally(() => setClosingTabIds((ids) => ids.filter((id) => id !== tab.id)));
                        }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : tabCloseDuration);
                      }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  );
                })}
              </div>
              <AuxiliaryAddMenu panels={availablePanels} />
              {onToggleExpanded && <button className="auxiliary-tab-close" type="button" aria-label={expanded ? 'Restore panel width' : 'Expand auxiliary panel'} title={expanded ? 'Restore panel width' : 'Expand auxiliary panel'} aria-pressed={expanded} onClick={onToggleExpanded}>
                {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>}
              <button
                className="auxiliary-tab-close"
                type="button"
                aria-label="Close auxiliary panel"
                title="Close auxiliary panel"
                onClick={onClosePanel}
              >
                <X size={13} />
              </button>
            </div>
          ) : (
            <div className="auxiliary-empty-header">
              <span>Auxiliary panel</span>
              <div className="auxiliary-empty-actions">
                <AuxiliaryAddMenu panels={availablePanels} />
                {onToggleExpanded && <button className="auxiliary-tab-close" type="button" aria-label={expanded ? 'Restore panel width' : 'Expand auxiliary panel'} title={expanded ? 'Restore panel width' : 'Expand auxiliary panel'} aria-pressed={expanded} onClick={onToggleExpanded}>
                  {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>}
                <button
                  className="auxiliary-tab-close"
                  type="button"
                  aria-label="Close auxiliary panel"
                  title="Close auxiliary panel"
                  onClick={onClosePanel}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}
        </header>
        <div
          id={hasActiveTab ? `auxiliary-content-${activeTab}` : undefined}
          className={`auxiliary-content${activeSubagent ? ' with-toolbar' : ''}${hasActiveTab ? '' : ' is-empty'
            }`}
          role={hasActiveTab ? 'tabpanel' : undefined}
          aria-labelledby={hasActiveTab ? `auxiliary-tab-${activeTab}` : undefined}
        >
          {activeSubagent && (
            <div className="subagent-chat-toolbar">
              <button type="button" onClick={() => onSelectSubagent(null)}>
                <ArrowLeft size={15} />
                <span>{activeSubagent.title}</span>
              </button>
            </div>
          )}
          {activeTab === 'aside' && messageAside ? (
            <div className="message-aside" key={messageAside.text}>
              <MarkdownFolder path={currentProject?.path}>
                <MarkdownSegment
                  text={messageAside.text}
                  finalized
                  onOpenFileReference={onOpenFileReference}
                  onFileReferenceAction={onFileReferenceAction}
                />
              </MarkdownFolder>
            </div>
          ) : showingBotQueue ? (
            <div className="bot-queue">
              {botsLoading ? <p role="status">Loading bots...</p> : bots.length === 0 ? (
                <div className="bot-queue-empty">
                  <Bot size={20} aria-hidden="true" />
                  <strong>No bots</strong>
                  <span>Create a bot to follow its activity.</span>
                </div>
              ) : (
                <>
                  <label className="bot-work-selector">
                    <Bot size={18} aria-hidden="true" />
                    <span>Bot</span>
                    <select className="select" value={selectedBot?.id ?? ''} onChange={(event) => onSelectBot(event.target.value)}>
                      {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
                    </select>
                  </label>
                  <div id="bot-work-view" className="bot-work-view" aria-label="Bot activity">
                    {selectedBotError && (
                      <div className="bot-work-warning" role="alert"><AlertTriangle size={17} aria-hidden="true" /><div><strong>Unable to load Activity</strong><p>The file could not be read. Your data has not been changed.</p><details><summary>Technical details</summary><p>{selectedBotError}</p></details></div></div>
                    )}
                    {!selectedBotError && (
                      <div className="bot-activity-filters">
                        <label><span>Search Activity</span><input className="input" type="search" placeholder="Search" value={botQuery} onChange={(event) => setBotQuery(event.target.value)} /></label>
                        <label><span>Category</span><select className="select" value={activityFilter} onChange={(event) => setActivityFilter(event.target.value)}><option value="all">All categories</option>{['progress', 'discovery', 'decision', 'completed', 'failure'].map((category) => <option key={category} value={category}>{category[0].toUpperCase() + category.slice(1)}</option>)}</select></label>
                      </div>
                    )}
                    {!selectedBotError && (recentBotActivity.length === 0 ? (
                      <div className="bot-queue-empty"><BookOpen size={28} strokeWidth={1.4} aria-hidden="true" /><strong>{(selectedBotState.activity ?? emptyList).length ? 'No matching activity' : 'No activity yet'}</strong><span>Important results will appear here.</span></div>
                    ) : (
                      <ol className="bot-diary-list">{recentBotActivity.map((entry) => (
                        <li key={entry.id}><h3>{entry.title}</h3><MarkdownSegment text={entry.description} finalized /><small>{entry.category} · <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></small></li>
                      ))}</ol>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : showingTasks ? (
            <div className="task-list">
              <header><strong>{tasks.filter((task) => task.done).length}/{tasks.length} completed</strong><span>Defined and updated by the agent</span></header>
              {tasks.map((task, index) => {
                const inconclusive = task.status === 'inconclusive';
                return (
                  <article className={`task-list-item${task.done ? ' done' : ''}${inconclusive ? ' blocked' : ''}`} key={`${index}-${task.title}`}>
                    <span className="task-check" aria-label={task.done ? 'Completed' : inconclusive ? 'Inconclusive' : 'Pending'}>
                      {task.done ? <Check size={13} aria-hidden="true" /> : inconclusive ? <AlertTriangle size={13} aria-hidden="true" /> : index + 1}
                    </span>
                    <span><strong>{task.title}</strong>{task.description && <p>{task.description}</p>}{task.result && <small>{task.result}</small>}</span>
                  </article>
                );
              })}
            </div>
          ) : showingFiles ? (
            <FilesPanel
              project={project}
              onAddToChat={onAddToChat}
              onAskInSideChat={onAskInSideChat}
              onQuickQuestion={onQuickQuestion}
              navigation={fileNavigation}
              onNavigationConsumed={onFileNavigationConsumed}
            />
          ) : showingGitReview ? (
            <GitReviewPanel
              conversationId={conversationId}
              model={fallbackModel}
              project={project}
              onAddToChat={onAddToChat}
              onAskInSideChat={canCreateSideChat ? onAskInSideChat : undefined}
              onQuickQuestion={onQuickQuestion}
              onRunAgent={onRunAgent}
            />
          ) : activeProviderPanel ? (
            <ProviderPanel
              panel={activeProviderPanel}
              conversationId={conversationId}
            />
          ) : !hasActiveTab ? (
            <div className="auxiliary-empty">
              <p>Open in this panel</p>
              {availablePanels.map((panel) => {
                const Icon = panel.icon;
                return (
                  <button
                    key={panel.id}
                    type="button"
                    disabled={panel.disabled}
                    title={panel.title}
                    onClick={panel.onOpen}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span>
                      <strong>{panel.label}</strong>
                      <small>{panel.description}</small>
                    </span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          ) : showingSubagents && !activeSubagent && subagents.length === 0 ? (
            <div className="subagent-empty">
              <Network size={20} aria-hidden="true" />
              <strong>No sub-agents yet</strong>
              <span>Sub-agents appear here when the orchestrator starts them.</span>
            </div>
          ) : showingSubagents && !activeSubagent ? (
            <div className="subagent-list">
              {subagents.map((subagent) => {
                const assignment = (visibleMessagesByConversation[subagent.id] ?? emptyList)
                  .findLast((message) => message.role === 'user')
                  ?.content;
                return (
                  <button
                    key={subagent.id}
                    className="subagent-list-item"
                    type="button"
                    onClick={() => onSelectSubagent(subagent.id)}
                  >
                    <span className="subagent-avatar" aria-hidden="true">
                      <BlobAvatar
                        name={subagent.title}
                        state={subagentAvatarStates[subagent.status] ?? 'idle'}
                        size={32}
                        fps={8}
                      />
                      {subagent.status === 'sleeping' ? (
                        <Moon
                          className="subagent-sleep-indicator"
                          size={12}
                          aria-label="Waiting for semaphore"
                        />
                      ) : (
                        <span className={`subagent-status-dot ${subagent.status}`} />
                      )}
                    </span>
                    <span className="subagent-list-copy">
                      <span className="subagent-list-heading">
                        <strong title={subagent.title}>{subagent.title}</strong>
                        <span className="subagent-role">{subagent.roleLabel}</span>
                      </span>
                      <span>{subagent.isRubberDuck
                        ? subagent.firstPrompt || 'General execution review'
                        : assignment || subagent.firstPrompt || 'Waiting for an assignment'}</span>
                    </span>
                    <span className={`subagent-status ${subagent.status}`}>
                      {subagent.status}
                    </span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          ) : activeThread ? (
            <ChatView
              key={activeThread.id}
              compact
              avatar={activeSubagent ? {
                name: activeSubagent.title,
                state: subagentAvatarStates[activeSubagent.status] ?? 'idle',
              } : null}
              currentConversation={activeThread}
              currentMessages={visibleMessagesByConversation[activeThread.id] ?? emptyList}
              messagesLoaded={historyPagesByConversation[activeThread.id]?.loaded ?? false}
              historyHasMore={historyPagesByConversation[activeThread.id]?.hasMore ?? false}
              historyLoading={historyPagesByConversation[activeThread.id]?.loading ?? false}
              onLoadOlderHistory={() => onLoadOlderHistory(activeThread.id)}
              currentModel={currentModel}
              currentProject={currentProject}
              contextUsage={{
                tokens: activeThread.contextTokens ?? 0,
                limit: contextLimit,
              }}
              recentModels={recentModels}
              recentProjects={recentProjects}
              models={models}
              favorites={favorites}
              isRunning={Boolean(visibleRunning[activeThread.id])}
              semaphoreWait={semaphoreWaits.find(
                (wait) => wait.conversationId === activeThread.id,
              ) ?? null}
              onRunSemaphoreNow={() => onRunSemaphoreNow(activeThread.id)}
              onCancelSemaphore={() => onCancelSemaphore(activeThread.id)}
              semaphoreResolving={semaphoreResolving}
              onSend={(payload) => onSend(activeThread, currentModel, payload)}
              onImplementPlan={(options) => onImplementPlan(activeThread, currentModel, options)}
              questionRequest={questionRequests.find(
                (request) => request.conversationId === activeThread.id,
              ) ?? null}
              onAnswerQuestion={onAnswerQuestion}
              approvalRequests={activeThreadApprovalRequests}
              onResolveApproval={onResolveApproval}
              onStop={() => onStop(activeThread.id)}
              onCompress={() => onCompress(activeThread.id, currentModel)}
              onMentionSelection={onAddToChat}
              onAskSelection={activeThread.isSubagent || activeThread.isRubberDuck ? undefined : onAskInSideChat}
              onQuickQuestion={onQuickQuestion}
              onFork={(conversationId, throughMessageId) => onFork(
                conversationId,
                throughMessageId,
              )}
              onRetry={(messageId) => onRetry(activeThread.id, messageId, currentModel)}
              onResume={(messageId, model) => onResume(activeThread.id, messageId, model)}
              onCancelQueued={(messageId) => onCancelQueued(activeThread.id, messageId)}
              onReorderQueued={(queueType, messageIds, steerMessageId, dispatchNext) => (
                onReorderQueued(
                  activeThread.id,
                  queueType,
                  messageIds,
                  steerMessageId,
                  dispatchNext,
                )
              )}
              onSteerQueued={(messageId, messageIds) => onSteerQueued(
                activeThread.id,
                messageId,
                messageIds,
              )}
              onSendContinuation={(text) => onSend(
                activeThread,
                currentModel,
                { text, attachments: [] },
              )}
              onChooseModel={(modelId) => onChooseModel(modelId, activeThread.id)}
              onChooseProject={() => { }}
              onUseHome={() => { }}
              onToggleFavorite={onToggleFavorite}
              workMode={activeThread.orchestrationMode === 'plan' ? 'plan' : workMode}
              onWorkModeChange={onWorkModeChange}
              ultraMode={activeThread.orchestrationMode === 'ultra'}
              onUltraModeChange={onUltraModeChange}
              onGoalAction={(action, specification) => (
                onGoalAction(activeThread, action, specification)
              )}
              pendingAttachment={pendingSideChatAttachment?.conversationId === activeThread.id
                ? pendingSideChatAttachment.attachment
                : null}
              onPendingAttachmentConsumed={onPendingSideChatAttachmentConsumed}
              onOpenFileReference={onOpenFileReference}
              onFileReferenceAction={(action, reference) => onFileReferenceAction(
                action,
                reference,
                currentProject,
              )}
              messageDeliveryMode={messageDeliveryMode}
              defaultPermissionMode={defaultPermissionMode}
              continuationRepliesEnabled={continuationRepliesEnabled}
            />
          ) : null}
        </div>
      </aside>
    </>
  );
});
