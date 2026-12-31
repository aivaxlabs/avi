import { commitModelOptions } from '../shared/model-reasoning.js';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Menu, PanelRightOpen, X } from 'lucide-react';
import { Sidebar } from './components/Sidebar.jsx';
import { PhoneHeader } from './phone/PhoneHeader.jsx';
import { ActivityBar } from './components/ActivityBar.jsx';
import { ActionPage } from './components/ActionPage.jsx';
import { isInlineContext } from '../shared/attachments.js';
import { MentionContext } from './components/Message.jsx';
import { ChatView } from './components/ChatView.jsx';
import { localPreferences } from './lib/local-preferences.js';
import { upsertMessage } from './lib/message-history.js';
import { SearchDialog } from './components/SearchDialog.jsx';
import { SettingsPage } from './components/SettingsPage.jsx';
import { WelcomeDialog } from './components/WelcomeDialog.jsx';
import { McpOverlay } from './components/McpOverlay.jsx';
import { OrchestrationPage } from './components/OrchestrationPage.jsx';
import { ScheduledJobsPage } from './components/ScheduledJobsPage.jsx';
import { SecretVaultPage } from './components/SecretVaultPage.jsx';
import { AuxiliaryPanel } from './components/AuxiliaryPanel.jsx';
import { BotSettingsDialog } from './components/BotSettingsDialog.jsx';
import { ImportBotDialog } from './components/ImportBotDialog.jsx';
import { buildBotImportMessage } from './lib/bot-import.js';
import { PanelResizer } from './components/PanelResizer.jsx';
import { QuickQuestionPopover } from './components/QuickQuestionPopover.jsx';
import {
  applyTheme,
  onSystemSchemeChange,
  readAppearance,
  resolvedScheme,
  saveAppearance,
} from './lib/apply-theme.js';
import { getTheme, setPluginThemes, themes } from './lib/themes.js';
import {
  deriveAuxiliaryThreadStatuses,
  deriveAuxiliaryThreadStatusList,
  subagentRoleLabel,
  updateAuxiliaryMessageStates,
} from './lib/auxiliary-thread-status.js';
import { botAvatarState } from './lib/blob-avatar.js';
import { chatErrorMessage, errorAlreadyInChat } from './lib/chat-error.js';
import { Overlay, Presence, usePresence } from './components/Overlay.jsx';

const api = window.chatApp;
const sidebarWidthStorageKey = 'aivax.layout.sidebar-width';
const auxiliaryPanelWidthStorageKey = 'aivax.layout.auxiliary-panel-width';
const welcomeCompletedStorageKey = 'aivax.welcome.completed';
const botChatViewStorageKey = 'aivax.bots.chat-view';
const savedSidebarWidth = Number(localPreferences.getItem(sidebarWidthStorageKey));
const savedAuxiliaryPanelWidth = Number(
  localPreferences.getItem(auxiliaryPanelWidthStorageKey),
);
localPreferences.removeItem('aivax.composer.work-mode');
localPreferences.removeItem('aivax.composer.ultra-mode');
const minimumAuxiliaryPanelWidth = 280;
const auxiliaryPanelCloseDuration = 350;
const minimumMainContentWidth = 320;
const narrowWindowWidth = 700;
const MESSAGE_PAGE_SIZE = 100;
const emptyList = Object.freeze([]);
const emptyObject = Object.freeze({});
const initialSidebarWidth = Number.isFinite(savedSidebarWidth) && savedSidebarWidth > 0
  ? Math.max(180, Math.min(420, savedSidebarWidth))
  : 222;
const initialAuxiliaryPanelWidthMax = Math.max(
  minimumAuxiliaryPanelWidth,
  window.innerWidth - initialSidebarWidth - minimumMainContentWidth,
);
const initialAuxiliaryPanelWidth = Number.isFinite(savedAuxiliaryPanelWidth)
  && savedAuxiliaryPanelWidth > 0
  ? Math.max(
      minimumAuxiliaryPanelWidth,
      Math.min(initialAuxiliaryPanelWidthMax, savedAuxiliaryPanelWidth),
    )
  : Math.max(
      minimumAuxiliaryPanelWidth,
      Math.min(
        initialAuxiliaryPanelWidthMax,
        Math.round((window.innerWidth - initialSidebarWidth) * 0.42),
      ),
    );

function useStableCallback(callback) {
  const callbackRef = useRef(callback);
  useLayoutEffect(() => {
    callbackRef.current = callback;
  });
  return useCallback((...args) => callbackRef.current(...args), []);
}

function useVisibleConversationRecord(conversationIds, record, fallbackValue) {
  const previousRef = useRef(emptyObject);
  const visibleRecord = useMemo(() => {
    const previous = previousRef.current;
    const next = Object.fromEntries(conversationIds.map((conversationId) => [
      conversationId,
      record[conversationId] ?? fallbackValue,
    ]));
    return Object.keys(previous).length === conversationIds.length
      && conversationIds.every((conversationId) => (
        previous[conversationId] === next[conversationId]
      ))
      ? previous
      : next;
  }, [conversationIds, fallbackValue, record]);
  useEffect(() => {
    previousRef.current = visibleRecord;
  }, [visibleRecord]);
  return visibleRecord;
}

function useVisibleConversationItems(conversationIds, items) {
  const previousRef = useRef(emptyList);
  const visibleItems = useMemo(() => {
    const conversationIdSet = new Set(conversationIds);
    const next = items.filter((item) => conversationIdSet.has(item.conversationId));
    return previousRef.current.length === next.length
      && previousRef.current.every((item, index) => item === next[index])
      ? previousRef.current
      : next;
  }, [conversationIds, items]);
  useEffect(() => {
    previousRef.current = visibleItems;
  }, [visibleItems]);
  return visibleItems;
}

function applyPendingOrder(messages, order) {
  const positions = new Map([
    ...(order?.steerMessageIds ?? []).map((messageId, index) => [messageId, index]),
    ...(order?.queuedMessageIds ?? []).map((messageId, index) => [messageId, index]),
  ]);
  return messages.map((message) => (
    positions.has(message.id)
      ? { ...message, queuePosition: positions.get(message.id) }
      : message
  ));
}

export default function App() {
  const [appState, setAppState] = useState(null);
  const [updateState, setUpdateState] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [messagesByConversation, setMessagesByConversation] = useState({});
  const [messagePagesByConversation, setMessagePagesByConversation] = useState({});
  const [auxiliaryMessageStates, setAuxiliaryMessageStates] = useState({});
  const [providers, setProviders] = useState([]);
  const [providerTypes, setProviderTypes] = useState([]);
  const [models, setModels] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [running, setRunning] = useState({});
  const [runStartedAt, setRunStartedAt] = useState({});
  const liveRunEventsRef = useRef({});

  function hydrateLiveRuns(snapshot) {
    setRunning(() => ({
      ...Object.fromEntries((snapshot.conversationIds ?? []).map((id) => [id, true])),
      ...Object.fromEntries(Object.entries(liveRunEventsRef.current).map(([id, event]) => [id, event.running])),
    }));
    setRunStartedAt(() => {
      const startedAt = { ...snapshot.runsStartedAt };
      for (const [id, event] of Object.entries(liveRunEventsRef.current)) {
        if (event.running && Number.isFinite(event.startedAt)) startedAt[id] = event.startedAt;
        else delete startedAt[id];
      }
      return startedAt;
    });
  }
  const [completedUnseen, setCompletedUnseen] = useState({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [visitedSettings, setVisitedSettings] = useState(false);
  const [visitedFolders, setVisitedFolders] = useState(false);
  useEffect(() => {
    if (settingsOpen) setVisitedSettings(true);
    if (foldersOpen) setVisitedFolders(true);
  }, [foldersOpen, settingsOpen]);
  const [orchestrationOpen, setOrchestrationOpen] = useState(false);
  const [scheduledJobsOpen, setScheduledJobsOpen] = useState(false);
  const [secretVaultOpen, setSecretVaultOpen] = useState(false);
  const secretVaultActive = secretVaultOpen && !settingsOpen && !foldersOpen;
  const scheduledJobsActive = scheduledJobsOpen && !settingsOpen && !foldersOpen;
  const fullPageActive = scheduledJobsActive || secretVaultActive;
  const [actionPages, setActionPages] = useState(emptyList);
  const [actionPageId, setActionPageId] = useState(null);
  const [visitedActionPageIds, setVisitedActionPageIds] = useState(emptyList);
  const [actionPageRefreshKeys, setActionPageRefreshKeys] = useState({});
  const activeActionPageId = settingsOpen || foldersOpen || !actionPages.some((page) => page.id === actionPageId)
    ? null
    : actionPageId;
  const [settingsContextFolder, setSettingsContextFolder] = useState(null);
  const [settingsInitialView, setSettingsInitialView] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [error, setError] = useState('');
  const [conversationErrors, setConversationErrors] = useState({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [auxiliaryExpanded, setAuxiliaryExpanded] = useState(false);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const narrowWindow = api.isPhone || windowWidth <= narrowWindowWidth;
  const [sidebarWidth, setSidebarWidth] = useState(initialSidebarWidth);
  const [auxiliaryPanelWidth, setAuxiliaryPanelWidth] = useState(
    initialAuxiliaryPanelWidth,
  );
  const [draftModel, setDraftModel] = useState('');
  const [draftProject, setDraftProject] = useState(null);
  const [sideChats, setSideChats] = useState([]);
  const [subagents, setSubagents] = useState([]);
  const [rubberDucks, setRubberDucks] = useState([]);
  const [bots, setBots] = useState([]);
  const [botDataByBot, setBotDataByBot] = useState({});
  const [botsLoading, setBotsLoading] = useState(true);
  const [botChatView, setBotChatView] = useState(() => (
    localPreferences.getItem(botChatViewStorageKey) === 'agentic' ? 'agentic' : 'focused'
  ));
  const [botSchedulerSnooze, setBotSchedulerSnooze] = useState({
    active: false,
    mode: null,
    until: null,
  });
  const [botSettingsTarget, setBotSettingsTarget] = useState(null);
  const [botImportOpen, setBotImportOpen] = useState(false);
  const [botQueueTabOpen, setBotQueueTabOpen] = useState(false);
  const [selectedBotLogId, setSelectedBotLogId] = useState('');
  const [tasksByConversation, setTasksByConversation] = useState({});
  const [providerPanels, setProviderPanels] = useState([]);
  const [openProviderPanelIds, setOpenProviderPanelIds] = useState([]);
  const [filesTabOpen, setFilesTabOpen] = useState(false);
  const [gitReviewTabOpen, setGitReviewTabOpen] = useState(false);
  const [subagentsTabOpen, setSubagentsTabOpen] = useState(false);
  const [messageAside, setMessageAside] = useState(null);
  const [tasksTabOpen, setTasksTabOpen] = useState(false);
  const [auxiliaryPanelVisible, setAuxiliaryPanelVisible] = useState(false);
  const [activeAuxiliaryTab, setActiveAuxiliaryTab] = useState(null);
  const [activeSubagentId, setActiveSubagentId] = useState(null);
  const [pendingComposerAttachment, setPendingComposerAttachment] = useState(null);
  const [pendingSideChatAttachment, setPendingSideChatAttachment] = useState(null);
  const [quickQuestion, setQuickQuestion] = useState(null);
  const [fileNavigation, setFileNavigation] = useState(null);
  const fileNavigationRequest = useRef(0);
  const [mcpState, setMcpState] = useState(null);
  const [mcpWaiting, setMcpWaiting] = useState({});
  const [capacityWaiting, setCapacityWaiting] = useState({});
  const [mcpAlert, setMcpAlert] = useState(null);
  const [mcpWorkspaceServers, setMcpWorkspaceServers] = useState(null);
  const [approvalRequests, setApprovalRequests] = useState([]);
  const [questionRequests, setQuestionRequests] = useState([]);
  const [semaphoreWaits, setSemaphoreWaits] = useState([]);
  const [semaphoreResolving, setSemaphoreResolving] = useState(false);
  const [goalPreparations, setGoalPreparations] = useState({});
  const [workMode, setWorkMode] = useState(null);
  const [ultraMode, setUltraMode] = useState(false);
  const messagePageLoadsRef = useRef(new Set());
  const auxiliaryConversationIdsRef = useRef(new Set());
  const inspectedConversationIdRef = useRef(null);
  const selectedConversationIdRef = useRef(null);
  // 2026-12-27: The first send replaces the keyed draft view before its bubble mounts.
  const pendingSendRef = useRef(null);
  const navigationToggleRef = useRef(null);

  useLayoutEffect(() => {
    inspectedConversationIdRef.current = settingsOpen || foldersOpen || orchestrationOpen || activeActionPageId || fullPageActive
      ? null
      : selectedId;
  }, [activeActionPageId, foldersOpen, orchestrationOpen, fullPageActive, selectedId, settingsOpen]);

  useEffect(() => {
    const refreshActionPages = () => api.actionPages.list()
      .then(setActionPages)
      .catch((nextError) => setError(nextError instanceof Error ? nextError.message : String(nextError)));
    const unsubscribe = api.actionPages.onEvent((event) => {
      if (event?.type === 'refresh') {
        setActionPageRefreshKeys((keys) => ({ ...keys, [event.pageId]: (keys[event.pageId] ?? 0) + 1 }));
      } else {
        void refreshActionPages();
      }
    });
    void refreshActionPages();
    return unsubscribe;
  }, []);
  selectedConversationIdRef.current = selectedId;

  const deleteMessageCache = useStableCallback((conversationIds) => {
    setMessagesByConversation((state) => {
      const next = { ...state };
      for (const conversationId of conversationIds) delete next[conversationId];
      return next;
    });
    setMessagePagesByConversation((state) => {
      const next = { ...state };
      for (const conversationId of conversationIds) delete next[conversationId];
      return next;
    });
  });
  const loadMessagePage = useStableCallback(async (conversationId, cursor = null) => {
    if (!conversationId || messagePageLoadsRef.current.has(conversationId)) return;
    messagePageLoadsRef.current.add(conversationId);
    setMessagePagesByConversation((state) => ({
      ...state,
      [conversationId]: {
        cursor: state[conversationId]?.cursor ?? null,
        hasMore: state[conversationId]?.hasMore ?? false,
        loaded: state[conversationId]?.loaded ?? false,
        loading: true,
      },
    }));
    setMessagesByConversation((state) => (
      Object.hasOwn(state, conversationId) ? state : { ...state, [conversationId]: [] }
    ));
    let retryWithoutCursor = false;
    try {
      const page = await api.conversations.messages({
        conversationId,
        limit: MESSAGE_PAGE_SIZE,
        cursor,
      });
      setMessagesByConversation((state) => ({
        ...state,
        [conversationId]: page.messages.reduce(
          (messages, message) => upsertMessage(messages, message),
          state[conversationId] ?? [],
        ),
      }));
      setMessagePagesByConversation((state) => ({
        ...state,
        [conversationId]: {
          cursor: page.cursor,
          hasMore: page.hasMore,
          loaded: true,
          loading: false,
        },
      }));
    } catch (nextError) {
      const message = nextError instanceof Error ? nextError.message : String(nextError);
      if (cursor && /cursor is no longer available/i.test(message)) {
        deleteMessageCache([conversationId]);
        retryWithoutCursor = true;
      } else {
        setMessagePagesByConversation((state) => ({
          ...state,
          [conversationId]: {
            ...state[conversationId],
            loading: false,
          },
        }));
        setError(message);
      }
    } finally {
      messagePageLoadsRef.current.delete(conversationId);
    }
    if (retryWithoutCursor) return loadMessagePage(conversationId);
  });
  const loadInitialMessagePage = useStableCallback((conversationId) => {
    const page = messagePagesByConversation[conversationId];
    if (
      !conversationId
      || page?.loaded
      || page?.loading
      || (!page && Object.hasOwn(messagesByConversation, conversationId))
    ) return;
    return loadMessagePage(conversationId);
  });
  const loadOlderMessagePage = useStableCallback((conversationId) => {
    const page = messagePagesByConversation[conversationId];
    if (!page?.hasMore || page.loading || !page.cursor) return;
    return loadMessagePage(conversationId, page.cursor);
  });

  const selectedBot = bots.find((bot) => bot.conversationId === selectedId) ?? null;
  const currentConversation = conversations.find((item) => item.id === selectedId)
    ?? selectedBot?.conversation
    ?? null;
  const currentMessages = messagesByConversation[selectedId] ?? emptyList;
  const currentProject = useMemo(() => (currentConversation
    ? {
        path: currentConversation.projectPath,
        name: currentConversation.projectName,
        displayPath: currentConversation.projectDisplayPath,
        gitBranch: currentConversation.gitBranch,
      }
    : draftProject ?? appState?.defaultProject ?? null), [
    appState?.defaultProject,
    currentConversation,
    draftProject,
  ]);
  const recentProjects = useMemo(() => {
    const paths = new Set();
    const projects = [];

    for (const conversation of conversations) {
      if (
        !conversation.projectPath
        || conversation.projectPath === appState?.defaultProject?.path
        || paths.has(conversation.projectPath)
      ) {
        continue;
      }
      paths.add(conversation.projectPath);
      projects.push({
        path: conversation.projectPath,
        name: conversation.projectName,
        displayPath: conversation.projectDisplayPath,
        gitBranch: conversation.gitBranch,
      });
      if (projects.length === 30) break;
    }

    return projects;
  }, [appState?.defaultProject?.path, conversations]);
  const currentModel = useMemo(() => {
    const configuredModelIds = new Set(models.map((model) => model.id));
    return [
      selectedBot?.model,
      draftModel,
      currentConversation?.model,
      appState?.lastModel,
      models[0]?.id,
    ].find((modelId) => modelId && configuredModelIds.has(modelId)) ?? '';
  }, [appState?.lastModel, currentConversation?.model, draftModel, models, selectedBot?.model]);
  const currentModelContextLimit = models
    .find((model) => model.id === currentModel)
    ?.context.input ?? null;
  const contextUsage = useMemo(() => ({
    tokens: currentConversation?.contextTokens ?? 0,
    limit: selectedBot?.contextSize > 0
      ? selectedBot.contextSize
      : currentModelContextLimit,
  }), [currentConversation?.contextTokens, currentModelContextLimit, selectedBot?.contextSize]);
  const visibleSubagents = useMemo(() => [
    ...subagents.filter((subagent) => subagent.parentConversationId === selectedId),
    ...rubberDucks,
  ], [rubberDucks, selectedId, subagents]);
  const auxiliaryConversationIds = useMemo(() => [
    ...sideChats.map((sideChat) => sideChat.id),
    ...visibleSubagents.map((subagent) => subagent.id),
  ], [sideChats, visibleSubagents]);
  useEffect(() => {
    auxiliaryConversationIdsRef.current = new Set(auxiliaryConversationIds);
  }, [auxiliaryConversationIds]);
  const auxiliaryMessagesByConversation = useVisibleConversationRecord(
    auxiliaryConversationIds,
    messagesByConversation,
    emptyList,
  );
  const auxiliaryRunning = useVisibleConversationRecord(
    auxiliaryConversationIds,
    running,
    false,
  );
  const auxiliaryQuestionRequests = useVisibleConversationItems(
    auxiliaryConversationIds,
    questionRequests,
  );
  const auxiliaryApprovalRequests = useVisibleConversationItems(
    auxiliaryConversationIds,
    approvalRequests,
  );
  const auxiliarySemaphoreWaits = useVisibleConversationItems(
    auxiliaryConversationIds,
    semaphoreWaits,
  );
  const previousAuxiliaryStatusesRef = useRef(emptyObject);
  const auxiliaryStatuses = useMemo(() => deriveAuxiliaryThreadStatuses(
    previousAuxiliaryStatusesRef.current,
    [...sideChats, ...visibleSubagents],
    auxiliaryRunning,
    auxiliarySemaphoreWaits,
    auxiliaryMessageStates,
  ), [
    auxiliaryMessageStates,
    auxiliaryRunning,
    auxiliarySemaphoreWaits,
    sideChats,
    visibleSubagents,
  ]);
  useEffect(() => {
    previousAuxiliaryStatusesRef.current = auxiliaryStatuses;
  }, [auxiliaryStatuses]);
  const subagentsWithStatus = useMemo(() => {
    const fusionParent = !currentConversation?.isBot && models.some((model) => (
      model.id === currentConversation?.model && model.routerMode === 'fusion'
    ));
    return visibleSubagents.map((subagent) => ({
      ...subagent,
      roleLabel: subagentRoleLabel(subagent, fusionParent),
      status: auxiliaryStatuses[subagent.id] ?? 'waiting',
    }));
  }, [auxiliaryStatuses, currentConversation?.isBot, currentConversation?.model, models, visibleSubagents]);
  const previousSubagentStatusListRef = useRef(emptyList);
  const subagentStatusList = useMemo(() => deriveAuxiliaryThreadStatusList(
    previousSubagentStatusListRef.current,
    visibleSubagents,
    auxiliaryStatuses,
  ), [auxiliaryStatuses, visibleSubagents]);
  useEffect(() => {
    previousSubagentStatusListRef.current = subagentStatusList;
  }, [subagentStatusList]);
  const openProviderPanels = useMemo(() => providerPanels.filter(
    (panel) => openProviderPanelIds.includes(panel.id),
  ), [openProviderPanelIds, providerPanels]);
  const [appearance, setAppearance] = useState(readAppearance);
  const [appearanceReady, setAppearanceReady] = useState(false);
  const [chatBackgroundUrl, setChatBackgroundUrl] = useState(null);

  useEffect(() => {
    applyTheme(appearance);
    if (appearanceReady) saveAppearance(appearance);
  }, [appearance, appearanceReady]);

  useEffect(() => {
    document.documentElement.dataset.transparencyMode = appState?.desktop?.sidebarTransparency
      && appState?.platform !== 'linux'
      && !narrowWindow
      ? 'transparent'
      : 'opaque';
  }, [appState?.desktop?.sidebarTransparency, appState?.platform, narrowWindow]);

  useEffect(() => {
    let active = true;
    if (!appearance.backgroundFile) {
      setChatBackgroundUrl(null);
      return undefined;
    }
    api.appearance.background(appearance.backgroundFile)
      .then((url) => {
        if (active) setChatBackgroundUrl(url);
      })
      .catch(() => {
        if (active) setChatBackgroundUrl(null);
      });
    return () => {
      active = false;
    };
  }, [appearance.backgroundFile]);

  useEffect(() => onSystemSchemeChange(() => {
    setAppearance((current) => (current.scheme === 'system' ? { ...current } : current));
  }), []);

  useEffect(() => {
    let active = true;
    let initialized = false;
    const loadDesktop = () => Promise.all([
      api.app.state(),
      api.conversations.list(),
      api.providers.list(),
      api.providers.types(),
      api.models.list(),
      api.models.favorites(),
      api.mcp.state(),
      api.chat.state(),
      api.plugins.restoreReload(),
    ])
      .then(async ([
        nextAppState,
        nextConversations,
        nextProviders,
        nextProviderTypes,
        nextModels,
        nextFavorites,
        nextMcpState,
        nextChatState,
        restoredReload,
      ]) => {
        if (!active) return;
        setPluginThemes(nextAppState.pluginCatalog?.themes);
        setAppearance(readAppearance());
        setAppearanceReady(true);
        setAppState(nextAppState);
        const startupErrors = [
          ...(nextAppState.defaultModelWarnings ?? []).map((warning) => warning.message),
          ...(nextAppState.pluginFailures ?? []).map((failure) => (
            `${failure.id || failure.fileName || 'Plugin'} failed to load: ${failure.error}`
          )),
        ];
        if (startupErrors.length) setError(startupErrors.join(' '));
        setConversations(nextConversations);
        setProviders(nextProviders);
        setProviderTypes(nextProviderTypes);
        setModels(nextModels);
        setFavorites(nextFavorites);
        setMcpState((current) => current ?? nextMcpState);
        hydrateLiveRuns(nextChatState);
        setApprovalRequests(nextChatState.approvals ?? []);
        setQuestionRequests(nextChatState.questions ?? []);
        setSemaphoreWaits(nextChatState.semaphoreWaits ?? []);
        setCapacityWaiting(Object.fromEntries(
          (nextChatState.capacityWaits ?? []).map((wait) => [wait.conversationId, wait.position]),
        ));
        if (initialized) {
          await loadMessagePage(selectedConversationIdRef.current);
          return;
        }
        initialized = true;
        if (restoredReload) {
          await Promise.all(restoredReload.conversationIds.map((id) => loadMessagePage(id)));
          if (!active) return;
          const completedReload = await api.plugins.completeReload();
          if (!active || !completedReload) return;
          hydrateLiveRuns(completedReload);
          setApprovalRequests(completedReload.approvals);
          setQuestionRequests(completedReload.questions);
          setSemaphoreWaits(completedReload.semaphoreWaits ?? restoredReload.semaphoreWaits ?? []);
          setCapacityWaiting(Object.fromEntries(
            (completedReload.capacityWaits ?? restoredReload.capacityWaits ?? [])
              .map((wait) => [wait.conversationId, wait.position]),
          ));
        }
        const authServers = nextMcpState.servers
          .filter((server) => server.status === 'auth-required');
        const failedServers = nextMcpState.servers
          .filter((server) => server.status === 'error');
        if (authServers.length > 0 || failedServers.length > 0) {
          setMcpAlert((current) => current ?? (
            authServers.length > 0
              ? {
                  type: 'auth-required',
                  server: authServers[0],
                  authQueue: authServers.slice(1),
                  pendingFailures: failedServers,
                }
              : { type: 'failure', servers: failedServers }
          ));
        }
        setDraftProject(nextAppState.defaultProject);
        setSettingsOpen(nextModels.length === 0);
        setWelcomeOpen(
          !api.isWeb && nextModels.length === 0 && !localPreferences.getItem(welcomeCompletedStorageKey),
        );

        if (nextConversations[0]) {
          const initialConversation = nextConversations[0];
          setDraftModel(initialConversation.model);
          if (selectedConversationIdRef.current === null) {
            selectedConversationIdRef.current = initialConversation.id;
            setSelectedId(initialConversation.id);
          }
          await loadInitialMessagePage(initialConversation.id);
          if (!active) return;
        }
        await api.goals.resume();
      })
      .catch((nextError) => {
        if (!active) return;
        setError(nextError instanceof Error ? nextError.message : String(nextError));
        setAppState((current) => current ?? {});
      });

    const reconnect = () => {
      liveRunEventsRef.current = {};
      void loadDesktop();
    };
    void loadDesktop();
    if (api.isWeb) window.addEventListener('avi:reconnected', reconnect);
    return () => {
      active = false;
      window.removeEventListener('avi:reconnected', reconnect);
    };
  }, []);

  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    const unsubscribe = api.app.onUpdate((state) => {
      receivedEvent = true;
      setUpdateState(state);
    });
    api.app.updateState()
      .then((state) => {
        if (active && !receivedEvent && state) setUpdateState(state);
      })
      .catch((snapshotError) => {
        if (active && !receivedEvent) {
          setUpdateState({
            status: 'error',
            error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError),
          });
        }
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const botsRefreshPromiseRef = useRef(null);
  const botsRefreshPendingRef = useRef(false);

  const refreshBots = useCallback(() => {
    if (botsRefreshPromiseRef.current) {
      botsRefreshPendingRef.current = true;
      return botsRefreshPromiseRef.current;
    }
    const run = (async () => {
      try {
        do {
          botsRefreshPendingRef.current = false;
          let state;
          try {
            state = await api.bots.list();
          } catch (nextError) {
            setError(nextError instanceof Error ? nextError.message : String(nextError));
            continue;
          }
          const nextBots = state.bots ?? [];
          const nextBotDataByBot = state.botDataByBot ?? {};
          setBots((current) => {
            const currentById = new Map(current.map((bot) => [bot.id, bot]));
            const shared = nextBots.map((bot) => {
              const previous = currentById.get(bot.id);
              return previous && JSON.stringify(previous) === JSON.stringify(bot) ? previous : bot;
            });
            return shared.length === current.length && shared.every((bot, index) => bot === current[index])
              ? current
              : shared;
          });
          setBotDataByBot((current) => {
            const shared = Object.fromEntries(Object.entries(nextBotDataByBot).map(([botId, data]) => [
              botId,
              current[botId] && JSON.stringify(current[botId]) === JSON.stringify(data) ? current[botId] : data,
            ]));
            const keys = Object.keys(shared);
            return keys.length === Object.keys(current).length && keys.every((botId) => shared[botId] === current[botId])
              ? current
              : shared;
          });
          setBotSchedulerSnooze(state.schedulerSnooze ?? {
            active: false,
            mode: null,
            until: null,
          });
        } while (botsRefreshPendingRef.current);
      } finally {
        botsRefreshPromiseRef.current = null;
        setBotsLoading(false);
      }
    })();
    botsRefreshPromiseRef.current = run;
    return run;
  }, []);

  useEffect(() => {
    void refreshBots();
    return api.onBotsEvent(() => {
      void refreshBots();
    });
  }, [refreshBots]);

  useEffect(() => {
    if (!selectedId || settingsOpen || foldersOpen || orchestrationOpen || activeActionPageId || fullPageActive) return;
    void api.sidebar.markSeen(selectedId).catch(() => {});
    setCompletedUnseen((state) => {
      if (!state[selectedId]) return state;
      const next = { ...state };
      delete next[selectedId];
      return next;
    });
  }, [activeActionPageId, foldersOpen, orchestrationOpen, fullPageActive, selectedId, settingsOpen]);


  useEffect(() => api.providers.onChanged(async () => {
    applyProviders(await api.providers.list());
  }), []);

  useEffect(() => api.sidebar.onSeen(({ conversationId }) => {
    setCompletedUnseen((state) => {
      if (!state[conversationId]) return state;
      const next = { ...state };
      delete next[conversationId];
      return next;
    });
    setConversations((state) => {
      const conversation = state.find((item) => item.id === conversationId);
      if (!conversation?.needsAttention) return state;
      return state.map((item) => (
        item.id === conversationId ? { ...item, needsAttention: false } : item
      ));
    });
  }), []);

  useEffect(() => api.app.onNavigate(async ({ view, conversationId, project, draftText }) => {
    setActionPageId(null);
    setScheduledJobsOpen(false);
    setSecretVaultOpen(false);
    setFoldersOpen(false);
    setOrchestrationOpen(false);
    setSearchOpen(false);
    setNavigationOpen(false);
    if (view === 'new-conversation') {
      if (draftText != null && project?.path) {
        const draft = await api.composerDraft.get(project.path).catch(() => null);
        await api.composerDraft.save({
          ...draft,
          projectPath: project.path,
          draftText: String(draftText),
        }).catch(() => {});
      }
      setSettingsContextFolder(null);
      setSettingsInitialView(null);
      setSettingsOpen(false);
      setDraftProject(project ?? appState?.defaultProject ?? null);
      selectedConversationIdRef.current = null;
      setSelectedId(null);
      return;
    }
    if (view === 'settings') {
      setSettingsContextFolder(null);
      setSettingsInitialView(null);
      setSettingsOpen(true);
      return;
    }
    if (view !== 'conversation' || !conversationId) return;
    const nextConversations = await api.conversations.list();
    const conversation = nextConversations.find((item) => item.id === conversationId);
    if (!conversation) return;
    void api.sidebar.markSeen(conversationId).catch(() => {});
    setConversations(nextConversations.map((item) => (
      item.id === conversationId ? { ...item, needsAttention: false } : item
    )));
    setCompletedUnseen((state) => {
      if (!state[conversationId]) return state;
      const next = { ...state };
      delete next[conversationId];
      return next;
    });
    setSettingsOpen(false);
    if (conversation.model) setDraftModel(conversation.model);
    inspectedConversationIdRef.current = conversationId;
    selectedConversationIdRef.current = conversationId;
    setSelectedId(conversationId);
    await loadInitialMessagePage(conversationId);
  }), []);

  useEffect(() => (
    api.onChatEvent((event) => {
      if (event.type === 'message') {
        if (!event.message?.id) return;
        setMessagesByConversation((state) => (
          Object.hasOwn(state, event.conversationId)
            ? {
                ...state,
                [event.conversationId]: upsertMessage(
                  state[event.conversationId],
                  event.message,
                ),
              }
            : state
        ));
        setAuxiliaryMessageStates((state) => updateAuxiliaryMessageStates(
          state,
          event.message,
          auxiliaryConversationIdsRef.current,
        ));
        if (
          ['assistant', 'user'].includes(event.message.role)
          && !['queued', 'steered'].includes(event.message.status)
        ) {
          const needsAttention = !event.message.stoppedByUser && (
            ['error', 'aborted'].includes(event.message.status)
            || event.message.status === 'streaming'
            || event.message.role === 'user'
          );
          setConversations((state) => {
            const conversation = state.find((item) => item.id === event.conversationId);
            if (!conversation || conversation.needsAttention === needsAttention) return state;
            return state.map((item) => (
              item.id === event.conversationId ? { ...item, needsAttention } : item
            ));
          });
        }
      } else if (event.type === 'block-state') {
        setConversations((state) => state.map((conversation) => (
          conversation.id === event.conversationId
            ? { ...conversation, workStatus: event.blocked ? 'blocked' : null }
            : conversation
        )));
      } else if (event.type === 'conversation') {
        if (event.conversation.isBot) {
          setBots((state) => state.map((bot) => (
            bot.conversationId === event.conversation.id
              ? { ...bot, conversation: event.conversation }
              : bot
          )));
        } else if (event.conversation.isSubagent) {
          if (event.conversation.parentConversationId === selectedConversationIdRef.current) {
            setSubagents((state) => upsertById(state, event.conversation));
          }
        } else if (event.conversation.isRubberDuck) {
          setRubberDucks((state) => (
            state.some((rubberDuck) => rubberDuck.id === event.conversation.id)
              ? upsertById(state, event.conversation)
              : state
          ));
        } else if (event.conversation.isQuickChat) {
          // The Quick chat window owns this temporary conversation.
        } else if (event.conversation.isSideChat) {
          setSideChats((state) => (
            state.some((sideChat) => sideChat.id === event.conversation.id)
              ? upsertById(state, event.conversation)
              : state
          ));
        } else {
          setConversations((state) => {
            const current = state.find((conversation) => conversation.id === event.conversation.id);
            if (
              current
              && Object.keys(current).length === Object.keys(event.conversation).length
              && Object.entries(current).every(([key, value]) => {
                const nextValue = event.conversation[key];
                return value === nextValue || (
                  Array.isArray(value)
                  && Array.isArray(nextValue)
                  && value.length === nextValue.length
                  && value.every((item, index) => item === nextValue[index])
                );
              })
            ) {
              return state;
            }
            return upsertById(state, event.conversation).sort(sortByUpdatedAt);
          });
        }
      } else if (event.type === 'subagent-created') {
        if (
          event.conversationId === selectedConversationIdRef.current
          && event.subagent.parentConversationId === selectedConversationIdRef.current
        ) {
          setSubagents((state) => upsertById(state, event.subagent));
          setSubagentsTabOpen(true);
        }
      } else if (event.type === 'rubber-duck-created') {
        if (event.rootConversationId === selectedConversationIdRef.current) {
          setRubberDucks((state) => upsertById(state, event.rubberDuck));
          setSubagentsTabOpen(true);
          setAuxiliaryPanelVisible(true);
        }
      } else if (event.type === 'tasks') {
        setTasksByConversation((state) => ({ ...state, [event.conversationId]: event.tasks }));
        if (event.conversationId === selectedConversationIdRef.current) {
          setTasksTabOpen(event.tasks.length > 0);
        }
      } else if (event.type === 'message-delete') {
        setMessagesByConversation((state) => (
          Object.hasOwn(state, event.conversationId)
            ? {
                ...state,
                [event.conversationId]: state[event.conversationId]
                  .filter((message) => message.id !== event.messageId),
              }
            : state
        ));
      } else if (event.type === 'queue-order') {
        setMessagesByConversation((state) => (
          Object.hasOwn(state, event.conversationId)
            ? {
                ...state,
                [event.conversationId]: applyPendingOrder(
                  state[event.conversationId],
                  event,
                ),
              }
            : state
        ));
      } else if (event.type === 'run-state') {
        liveRunEventsRef.current[event.conversationId] = {
          running: event.running,
          startedAt: event.startedAt,
        };
        setRunning((state) => (
          state[event.conversationId] === event.running
            ? state
            : { ...state, [event.conversationId]: event.running }
        ));
        setRunStartedAt((state) => {
          if (!event.running || !Number.isFinite(event.startedAt)) {
            if (!(event.conversationId in state)) return state;
            const next = { ...state };
            delete next[event.conversationId];
            return next;
          }
          return { ...state, [event.conversationId]: event.startedAt };
        });
        if (event.stoppedByUser) {
          setConversations((state) => {
            const conversation = state.find((item) => item.id === event.conversationId);
            if (!conversation?.needsAttention) return state;
            return state.map((item) => (
              item.id === event.conversationId ? { ...item, needsAttention: false } : item
            ));
          });
          setCompletedUnseen((state) => {
            if (!state[event.conversationId]) return state;
            const next = { ...state };
            delete next[event.conversationId];
            return next;
          });
        } else if (!event.running && !event.sleeping) {
          if (event.conversationId !== inspectedConversationIdRef.current) {
            setCompletedUnseen((state) => ({ ...state, [event.conversationId]: true }));
          } else {
            void api.sidebar.markSeen(event.conversationId).catch(() => {});
          }
        }
      } else if (event.type === 'semaphore-state') {
        setSemaphoreWaits(event.waits ?? []);
      } else if (event.type === 'capacity-waiting') {
        setCapacityWaiting((state) => {
          if (event.waiting) {
            return { ...state, [event.conversationId]: event.position };
          }
          const next = { ...state };
          delete next[event.conversationId];
          return next;
        });
      } else if (event.type === 'mcp-waiting') {
        setMcpWaiting((state) => {
          if (event.waiting) {
            return { ...state, [event.conversationId]: true };
          }
          const next = { ...state };
          delete next[event.conversationId];
          return next;
        });
      } else if (event.type === 'permission-request') {
        setApprovalRequests((state) => (
          state.some((request) => request.approvalId === event.approvalId)
            ? state
            : [...state, event]
        ));
      } else if (['permission-cancelled', 'permission-resolved'].includes(event.type)) {
        setApprovalRequests((state) => state.filter(
          (request) => request.approvalId !== event.approvalId,
        ));
      } else if (event.type === 'question-request') {
        setQuestionRequests((state) => (
          state.some((request) => request.questionId === event.questionId)
            ? state
            : [...state, event]
        ));
      } else if (event.type === 'question-cancelled') {
        setQuestionRequests((state) => state.filter(
          (request) => request.questionId !== event.questionId,
        ));
      } else if (event.type === 'error') {
        setConversationErrors((state) => ({
          ...state,
          [event.conversationId]: chatErrorMessage(event.message),
        }));
        if (event.conversationId !== selectedConversationIdRef.current) {
          setConversations((state) => state.map((conversation) => (
            conversation.id === event.conversationId
              ? { ...conversation, needsAttention: true }
              : conversation
          )));
        }
      }
    })
  ), []);

  const selectedApprovalRequests = useMemo(() => {
    const requests = approvalRequests.filter((request) => request.conversationId === selectedId);
    return requests.length > 0 ? requests : emptyList;
  }, [approvalRequests, selectedId]);
  const approvalPending = useMemo(() => Object.fromEntries(
    approvalRequests.map((request) => [request.conversationId, true]),
  ), [approvalRequests]);
  const inputPending = useMemo(() => Object.fromEntries(
    questionRequests.map((request) => [request.conversationId, true]),
  ), [questionRequests]);
  const currentConversationError = selectedId ? conversationErrors[selectedId] ?? '' : '';
  const visibleError = errorAlreadyInChat(error, currentMessages) ? '' : error;
  const visibleCurrentConversationError = (
    errorAlreadyInChat(currentConversationError, currentMessages) ? '' : currentConversationError
  );

  useEffect(() => (
    api.onMcpEvent((event) => {
      if (event.type === 'state') {
        setMcpState(event.state);
      } else if (event.type === 'auth-required') {
        setMcpAlert((current) => {
          if (current?.type === 'auth-required') {
            if (
              current.server.key === event.server.key
              || current.authQueue?.some((server) => server.key === event.server.key)
            ) {
              return current;
            }
            return {
              ...current,
              authQueue: [...(current.authQueue ?? []), event.server],
            };
          }
          return {
            type: 'auth-required',
            server: event.server,
            authQueue: [],
            pendingFailures: current?.type === 'failure' ? current.servers : [],
          };
        });
      } else if (event.type === 'server-failed') {
        setMcpAlert((current) => {
          const servers = [
            ...(current?.type === 'auth-required'
              ? current.pendingFailures ?? []
              : current?.servers ?? []),
            event.server,
          ].filter((server, index, items) => (
            items.findIndex((item) => item.key === server.key) === index
          ));
          if (current?.type === 'auth-required') {
            return { ...current, pendingFailures: servers };
          }
          return { type: 'failure', servers };
        });
      } else if (event.type === 'configuration-error') {
        setMcpAlert({ type: 'failure', message: event.message, servers: [] });
      } else if (event.type === 'auth-complete') {
        setMcpAlert((current) => (
          current?.server?.key === event.server.key
            ? advanceMcpAuthAlert(current)
            : current
        ));
      }
    })
  ), []);

  useEffect(() => {
    let active = true;
    api.providers.auxiliaryPanels({
      conversationId: selectedId,
    })
      .then((panels) => {
        if (!active) return;
        setProviderPanels(panels);
        setOpenProviderPanelIds((current) => current.filter(
          (panelId) => panels.some((panel) => panel.id === panelId),
        ));
      })
      .catch((nextError) => {
        if (active) setError(nextError instanceof Error ? nextError.message : String(nextError));
      });
    return () => {
      active = false;
    };
  }, [providers, selectedId]);

  useEffect(() => {
    let active = true;
    setAuxiliaryMessageStates({});
    setSideChats([]);
    setSubagents([]);
    setRubberDucks([]);
    setSubagentsTabOpen(false);
    setTasksTabOpen(false);
    setMessageAside(null);
    setActiveSubagentId(null);
    if (!selectedId) return undefined;

    Promise.all([
      api.sideChats.list(selectedId),
      api.subagents.list(selectedId),
      api.rubberDucks.list(selectedId),
      api.tasks.list(selectedId),
    ])
      .then(([nextSideChats, nextSubagents, nextRubberDucks, nextTasks]) => {
        if (!active) return;
        setSideChats(nextSideChats);
        setSubagents(nextSubagents);
        setRubberDucks(nextRubberDucks);
        setSubagentsTabOpen(nextSubagents.length > 0 || nextRubberDucks.length > 0);
        setTasksByConversation((state) => ({ ...state, [selectedId]: nextTasks }));
        setTasksTabOpen(nextTasks.length > 0);
        setActiveSubagentId((current) => (
          [...nextSubagents, ...nextRubberDucks].some((thread) => thread.id === current)
            ? current
            : null
        ));
      })
      .catch((nextError) => {
        if (active) {
          setError(nextError instanceof Error ? nextError.message : String(nextError));
        }
      });

    return () => {
      active = false;
    };
  }, [selectedId]);

  useEffect(() => {
    setActiveAuxiliaryTab((current) => {
      if (
        sideChats.some((sideChat) => sideChat.id === current)
        || (current === 'files' && filesTabOpen)
        || (current === 'git-review' && gitReviewTabOpen)
        || (current === 'subagents' && subagentsTabOpen)
        || (current === 'tasks' && tasksTabOpen)
        || (current === 'aside' && messageAside)
        || (current === 'bot-queue' && botQueueTabOpen)
        || openProviderPanels.some((panel) => panel.id === current)
      ) {
        return current;
      }
      return sideChats[0]?.id
        ?? (filesTabOpen ? 'files' : null)
        ?? (gitReviewTabOpen ? 'git-review' : null)
        ?? (tasksTabOpen ? 'tasks' : null)
        ?? (messageAside ? 'aside' : null)
        ?? (botQueueTabOpen ? 'bot-queue' : null)
        ?? (subagentsTabOpen ? 'subagents' : openProviderPanels[0]?.id ?? null);
    });
  }, [
    botQueueTabOpen,
    filesTabOpen,
    gitReviewTabOpen,
    messageAside,
    openProviderPanels,
    sideChats,
    subagentsTabOpen,
    tasksTabOpen,
  ]);

  useEffect(() => {
    if (sideChats.some((sideChat) => sideChat.id === activeAuxiliaryTab)) {
      void loadInitialMessagePage(activeAuxiliaryTab);
    }
  }, [activeAuxiliaryTab, loadInitialMessagePage, sideChats]);

  useEffect(() => {
    const syncWindowWidth = () => {
      setWindowWidth(window.innerWidth);
      if (!api.isPhone && window.innerWidth > narrowWindowWidth) setNavigationOpen(false);
    };
    syncWindowWidth();
    window.addEventListener('resize', syncWindowWidth);
    return () => window.removeEventListener('resize', syncWindowWidth);
  }, []);

  useEffect(() => {
    if (!navigationOpen) return undefined;
    const toggle = navigationToggleRef.current;
    if (!document.activeElement?.closest('.activity-bar, .home-sidebar, .navigation-toggle')) toggle?.focus();
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape' || document.querySelector(
        ':is([role="dialog"], [role="alertdialog"], .dropdown-menu, dialog[open]):not([data-closing], [data-closing] *)',
      )) return;
      setNavigationOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      window.removeEventListener('keydown', closeOnEscape, true);
      const focused = document.activeElement;
      if (!focused || focused === document.body || focused.closest('.activity-bar, .home-sidebar')) {
        toggle?.focus();
      }
    };
  }, [navigationOpen]);

  async function selectConversation(id) {
    setActionPageId(null);
    setScheduledJobsOpen(false);
    setSecretVaultOpen(false);
    setSettingsOpen(false);
    setFoldersOpen(false);
    setOrchestrationOpen(false);
    setNavigationOpen(false);
    const conversation = conversations.find((item) => item.id === id);
    if (conversation?.model) setDraftModel(conversation.model);
    inspectedConversationIdRef.current = id;
    void api.sidebar.markSeen(id).catch(() => {});
    setConversations((state) => state.map((item) => (
      item.id === id && item.needsAttention
        ? { ...item, needsAttention: false }
        : item
    )));
    setCompletedUnseen((state) => {
      if (!state[id]) return state;
      const next = { ...state };
      delete next[id];
      return next;
    });
    selectedConversationIdRef.current = id;
    setSelectedId(id);
    await loadInitialMessagePage(id);
  }

  async function createBot(preset = {}) {
    try {
      const botModels = models.filter((model) => model.routerMode !== 'fusion');
      const modelId = preset.modelId
        ?? (botModels.some((model) => model.id === currentModel) ? currentModel : botModels[0]?.id);
      if (!modelId) throw new Error('Configure at least one model before creating a bot.');
      const bot = await api.bots.create({ name: 'New bot', model: modelId, ...preset });
      await refreshBots();
      setOrchestrationOpen(false);
      selectConversation(bot.conversationId);
      setBotSettingsTarget(bot.id);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  const reorderBots = useCallback(async (botIds) => {
    try {
      await api.bots.reorder(botIds);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
    await refreshBots();
  }, [refreshBots]);

  async function deleteBot(botId) {
    const bot = bots.find((item) => item.id === botId);
    if (!bot) return;
    if (!window.confirm(`Delete bot "${bot.name}"? Its conversation and pending approvals are removed. Work files stay on disk.`)) return;
    try {
      await api.bots.delete(botId);
      if (botSettingsTarget === botId) setBotSettingsTarget(null);
      if (selectedConversationIdRef.current === bot.conversationId) {
        selectedConversationIdRef.current = null;
        setSelectedId(null);
      }
      await refreshBots();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  async function fullResetBot(botId) {
    const bot = bots.find((item) => item.id === botId);
    if (!bot) return;
    await api.bots.fullReset(botId);
    setConversations(await api.conversations.list());
    deleteMessageCache([bot.conversationId]);
    await refreshBots();
  }

  async function activateBot(botId) {
    try {
      await api.bots.activate(botId);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  async function snoozeBots(options) {
    try {
      setBotSchedulerSnooze(await api.bots.snooze(options));
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  async function snoozeBot(botId, options) {
    try {
      await api.bots.snoozeOne(botId, options);
      await refreshBots();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  function openBotQueueTab(botId = null) {
    if (botId) setSelectedBotLogId(botId);
    setBotQueueTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('bot-queue');
    setAuxiliaryPanelVisible(true);
  }

  function closeBotQueueTab() {
    setBotQueueTabOpen(false);
    setActiveAuxiliaryTab((current) => (current === 'bot-queue' ? null : current));
  }

  async function resolveFileReference(project, path) {
    if (!project?.path) return null;
    if (!/^(?:file:\/\/|[a-z]:[\\/]|[\\/])/i.test(path)) {
      return path.split(/[\\/]/).includes('..') ? null : path;
    }
    return api.files.relativePath({ folderPath: project.path, filePath: path }).catch(() => null);
  }

  async function openFileReference(reference) {
    const request = ++fileNavigationRequest.current;
    const relativePath = await resolveFileReference(currentProject, reference.path);
    if (request !== fileNavigationRequest.current || selectedConversationIdRef.current !== selectedId) return;
    if (
      !relativePath
      && !window.confirm(`"${reference.path}" is outside the current repository. Continue to open it?`)
    ) return;
    setFileNavigation({
      ...reference,
      path: relativePath ?? reference.path,
      allowExternalReference: !relativePath,
      id: crypto.randomUUID(),
    });
    setFilesTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('files');
    setAuxiliaryPanelVisible(true);
  }

  async function handleFileReferenceAction(action, reference, project = currentProject) {
    if (!project?.path) return;
    const relativePath = await resolveFileReference(project, reference.path);
    if (
      !relativePath
      && !window.confirm(`"${reference.path}" is outside the current repository. Continue?`)
    ) return;
    try {
      await api.files[action === 'reveal' ? 'reveal' : 'copyPath']({
        folderPath: project.path,
        filePath: relativePath ?? reference.path,
        allowExternalReference: !relativePath,
      });
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  async function sendMessage({
    messageId,
    text,
    attachments,
    steer = false,
    delayMinutes = null,
    reasoningEffort = null,
    conversationId = selectedId,
    model = currentModel,
    project = currentProject,
    changeDirectory = false,
    permissionMode = localPreferences.getItem('aivax.composer.permission-mode')
      || appState?.tuning?.defaultPermissionMode
      || 'approve_for_me',
    workMode: messageWorkMode = (
      workMode !== 'plan'
      && currentConversation?.goal
      && ['active', 'paused'].includes(currentConversation.goal.status)
        ? 'goal'
        : workMode
    ),
    ultraMode: messageUltraMode = ultraMode,
    throwOnSendError = false,
  }) {
    if (!attachments.some(isInlineContext)) text = text.trim();
    if (!text && attachments.length === 0) return;
    const command = attachments.length === 0 ? text.toLowerCase() : '';
    if (command === '/mcp' || command === '/reset-context') {
      try {
        setMcpWorkspaceServers(command === '/mcp'
          ? await api.mcp.workspace(project?.path)
          : await api.context.reset(project?.path));
      } catch (nextError) {
        setError(nextError instanceof Error ? nextError.message : String(nextError));
      }
      return;
    }
    if (!model) {
      setError('Configure at least one model before sending a message.');
      setSettingsOpen(true);
      return;
    }

    const targetConversation = [
      ...conversations,
      ...bots.map((bot) => bot.conversation).filter(Boolean),
      ...sideChats,
      ...subagents,
      ...rubberDucks,
    ].find((conversation) => conversation.id === conversationId);
    const activeBot = bots.find((bot) => bot.conversationId === conversationId) ?? null;
    if (activeBot) {
      model = activeBot.model;
      reasoningEffort = activeBot.reasoningEffort;
      permissionMode = activeBot.permissionMode;
      messageWorkMode = null;
      messageUltraMode = false;
    }
    const effectiveUltraMode = targetConversation?.isSubagent
      ? targetConversation.orchestrationMode === 'ultra'
      : !targetConversation?.isSideChat && !targetConversation?.isRubberDuck && messageUltraMode;
    const orchestrationMode = messageWorkMode === 'plan'
      ? 'plan' : effectiveUltraMode ? 'ultra' : null;
    if (
      targetConversation
      && !activeBot && !targetConversation.isSubagent && !targetConversation.isRubberDuck
      && targetConversation.orchestrationMode !== orchestrationMode
    ) {
      await api.conversations.update({ id: conversationId, orchestrationMode });
    }
    if (
      messageWorkMode === 'goal'
      && (!targetConversation?.goal || targetConversation.goal.status === 'discarded')
    ) {
      if (delayMinutes) {
        setError('Remove the delay or turn off Goal mode before starting a new goal.');
        return false;
      }
      return startGoal({
        conversationId,
        model,
        project,
        changeDirectory,
        specification: text,
        attachments,
        reasoningEffort,
        permissionMode,
        ultraMode: effectiveUltraMode,
      });
    }

    const selectedIdBeforeSend = selectedConversationIdRef.current;
    let result;
    try {
      result = await api.chat.send({
        conversationId,
        messageId,
        model,
        text,
        attachments,
        steer,
        delayMinutes,
        reasoningEffort,
        permissionMode,
        workMode: messageWorkMode,
        ultraMode: effectiveUltraMode,
        project,
        ...(changeDirectory && { changeDirectory }),
      });
    } catch (nextError) {
      if (throwOnSendError) throw nextError;
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return false;
    }
    // 2026-12-27: The send is already accepted. A failed composer save must not
    // retry the message or block selecting the conversation.
    try {
      await api.composerState.save({
        conversationId: result.conversation.id,
        permissionMode,
        model,
        reasoningEffort,
        workMode: messageWorkMode,
        ultraMode: effectiveUltraMode,
        draftText: '',
        attachments: [],
      });
    } catch (nextError) {
      setError(`Message sent, but the composer state could not be saved: ${nextError instanceof Error ? nextError.message : String(nextError)}`);
    }
    if (result.conversation.isBot) {
      void refreshBots();
    } else if (result.conversation.isSubagent) {
      setSubagents((state) => upsertById(state, result.conversation));
    } else if (result.conversation.isRubberDuck) {
      setRubberDucks((state) => upsertById(state, result.conversation));
    } else if (result.conversation.isSideChat) {
      setSideChats((state) => upsertById(state, result.conversation));
    } else {
      setConversations((state) => upsertById(state, result.conversation).sort(sortByUpdatedAt));
      if (selectedConversationIdRef.current === selectedIdBeforeSend) {
        selectedConversationIdRef.current = result.conversation.id;
        setSelectedId(result.conversation.id);
      }
    }
    setMessagesByConversation((state) => {
      let messages = state[result.conversation.id] ?? [];
      const knownIds = new Set(messages.map((message) => message.id));
      // Chat events reach the renderer before this reply, so a message already in state is newer than the returned copy.
      for (const message of [result.message, result.assistantMessage]) {
        if (message && !knownIds.has(message.id)) messages = upsertMessage(messages, message);
      }
      return {
        ...state,
        [result.conversation.id]: applyPendingOrder(messages, result),
      };
    });
    return result.conversation.id;
  }

  async function importBot(response) {
    const payload = buildBotImportMessage({
      response,
      models,
      conversations,
      defaultProject: appState?.defaultProject,
      lastModel: appState?.lastModel,
      permissionPreference: localPreferences.getItem('aivax.composer.permission-mode'),
      defaultPermissionMode: appState?.tuning?.defaultPermissionMode,
    });
    const startedConversationId = await sendMessage({ ...payload, throwOnSendError: true });
    if (!startedConversationId) throw new Error('Could not start the import chat. Check the error message and try again.');
    setDraftModel(payload.model);
    setWorkMode(null);
    setUltraMode(false);
    setNavigationOpen(false);
    // 2026-12-27: An immediate reply can finish before the new conversation enters
    // the message cache, and loadInitialMessagePage skips placeholders.
    await loadMessagePage(startedConversationId);
    return startedConversationId;
  }

  async function stopConversation(conversationId = selectedId) {
    if (conversationId) {
      await api.chat.stop(conversationId);
    }
  }

  async function retryAssistantMessage(
    messageId,
    {
      resumeFromFailure = false,
      model = currentModel,
      conversationId = selectedId,
    } = {},
  ) {
    if (!conversationId || !messageId || !model) return;
    let result;
    try {
      result = await api.chat.retry({
        conversationId,
        model,
        assistantMessageId: messageId,
        resumeFromFailure,
        permissionMode: localPreferences.getItem('aivax.composer.permission-mode')
          || appState?.tuning?.defaultPermissionMode
          || 'approve_for_me',
      });
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return;
    }
    if (!result?.conversation) return;
    if (result.conversation.isBot) {
      void refreshBots();
    } else if (result.conversation.isSubagent) {
      setSubagents((state) => upsertById(state, result.conversation));
    } else if (result.conversation.isRubberDuck) {
      setRubberDucks((state) => upsertById(state, result.conversation));
    } else if (result.conversation.isSideChat) {
      setSideChats((state) => upsertById(state, result.conversation));
    } else {
      setConversations((state) => upsertById(state, result.conversation).sort(sortByUpdatedAt));
    }
  }

  async function cancelQueuedMessage(messageId, conversationId = selectedId) {
    if (!conversationId || !messageId) return false;
    try {
      const result = await api.chat.cancelQueued({
        conversationId,
        messageId,
      });
      setMessagesByConversation((state) => ({
        ...state,
        [conversationId]: applyPendingOrder(
          (state[conversationId] ?? [])
            .filter((message) => !result?.cancelled || message.id !== messageId),
          result,
        ),
      }));
      if (!result?.cancelled) {
        setError('The queued message changed before it could be removed.');
      }
      return Boolean(result?.cancelled);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return false;
    }
  }

  async function resolveToolApproval(approvalRequest, decision) {
    try {
      const resolved = await api.chat.resolveApproval({
        approvalId: approvalRequest.approvalId,
        decision,
      });
      if (resolved) setApprovalRequests((state) => state.filter(
        (request) => request.approvalId !== approvalRequest.approvalId,
      ));
      return resolved;
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return false;
    }
  }

  async function changeWorkMode(nextWorkMode, conversationId = selectedId) {
    const normalizedWorkMode = ['plan', 'goal'].includes(nextWorkMode)
      ? nextWorkMode
      : null;
    const target = conversationId
      ? [...conversations, ...sideChats, ...subagents, ...rubberDucks]
        .find((conversation) => conversation.id === conversationId)
      : null;
    if (target?.isSubagent || target?.isRubberDuck) return false;
    const orchestrationMode = normalizedWorkMode === 'plan'
      ? 'plan'
      : target?.orchestrationMode === 'plan'
        ? null
        : undefined;
    if (target && !target.isSubagent && orchestrationMode !== undefined) {
      try {
        const updated = await api.conversations.update({
          id: conversationId,
          orchestrationMode,
        });
        if (updated.isSideChat) {
          setSideChats((state) => upsertById(state, updated));
        } else {
          setConversations((state) => upsertById(state, updated).sort(sortByUpdatedAt));
        }
      } catch (nextError) {
        setError(nextError instanceof Error ? nextError.message : String(nextError));
        return false;
      }
    }
    setWorkMode(normalizedWorkMode);
    if (normalizedWorkMode === 'plan') setUltraMode(false);
    return true;
  }

  async function changeUltraMode(enabled, conversationId = selectedId, nextWorkMode) {
    const nextUltraMode = Boolean(enabled);
    const target = conversationId
      ? [...conversations, ...sideChats, ...subagents, ...rubberDucks]
        .find((conversation) => conversation.id === conversationId)
      : null;
    if (target?.isSubagent || target?.isRubberDuck) return false;
    if (target) {
      try {
        const updated = await api.conversations.update({
          id: conversationId,
          orchestrationMode: nextUltraMode ? 'ultra' : null,
        });
        if (updated.isSideChat) {
          setSideChats((state) => upsertById(state, updated));
        } else {
          setConversations((state) => upsertById(state, updated).sort(sortByUpdatedAt));
        }
      } catch (nextError) {
        setError(nextError instanceof Error ? nextError.message : String(nextError));
        return false;
      }
    }
    if (nextWorkMode !== undefined) setWorkMode(nextWorkMode);
    else if (nextUltraMode) setWorkMode(null);
    setUltraMode(nextUltraMode);
    return true;
  }

  async function startGoal({
    conversationId = selectedId,
    model = currentModel,
    project = currentProject,
    changeDirectory = false,
    specification,
    attachments = [],
    reasoningEffort = null,
    permissionMode = 'approve_for_me',
    ultraMode: goalUltraMode = ultraMode,
  }) {
    if (!model) {
      setError('Configure at least one model before starting a Goal.');
      setSettingsOpen(true);
      return false;
    }
    try {
      const selectedIdBeforeStart = selectedConversationIdRef.current;
      await changeWorkMode(null, conversationId);
      const preparationKey = conversationId ?? 'draft';
      setGoalPreparations((state) => ({
        ...state,
        [preparationKey]: { conversationId, specification },
      }));
      const result = await api.goals.start({
        conversationId,
        model,
        project,
        ...(changeDirectory && { changeDirectory }),
        specification,
        attachments,
        reasoningEffort,
        permissionMode,
        ultraMode: goalUltraMode,
      });
      if (result.conversation.isSubagent) {
        setSubagents((state) => upsertById(state, result.conversation));
      } else if (result.conversation.isRubberDuck) {
        setRubberDucks((state) => upsertById(state, result.conversation));
      } else if (result.conversation.isSideChat) {
        setSideChats((state) => upsertById(state, result.conversation));
      } else {
        setConversations((state) => (
          upsertById(state, result.conversation).sort(sortByUpdatedAt)
        ));
        if (selectedConversationIdRef.current === selectedIdBeforeStart) {
          selectedConversationIdRef.current = result.conversation.id;
          setSelectedId(result.conversation.id);
        }
      }
      return true;
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return false;
    } finally {
      const preparationKey = conversationId ?? 'draft';
      setGoalPreparations((state) => {
        const next = { ...state };
        delete next[preparationKey];
        return next;
      });
    }
  }

  async function changeGoal(conversationId, action, specification = null) {
    if (!conversationId) return false;
    try {
      const result = await api.goals.change({
        conversationId,
        action,
        ...(action === 'budget' ? specification : specification === null ? {} : { specification }),
      });
      if (result.conversation.isSubagent) {
        setSubagents((state) => upsertById(state, result.conversation));
      } else if (result.conversation.isRubberDuck) {
        setRubberDucks((state) => upsertById(state, result.conversation));
      } else if (result.conversation.isSideChat) {
        setSideChats((state) => upsertById(state, result.conversation));
      } else {
        setConversations((state) => (
          upsertById(state, result.conversation).sort(sortByUpdatedAt)
        ));
      }
      return true;
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return false;
    }
  }

  async function resolveQuestionRequest(questionRequest, answers, cancelled) {
    try {
      const resolved = await api.chat.answerQuestion({
        questionId: questionRequest.questionId,
        cancelled,
        answers: cancelled ? [] : answers,
      });
      if (resolved) {
        setQuestionRequests((state) => state.filter(
          (request) => request.questionId !== questionRequest.questionId,
        ));
      }
      return resolved;
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return false;
    }
  }

  async function implementPlan({
    action = 'default',
    plan = '',
    conversationId = selectedId,
    model = currentModel,
    project = currentProject,
  } = {}) {
    const goalSpecification = 'Start implementation by establishing a well-defined Goal for this plan. Define the final objective, acceptance criteria, validation requirements, and execution rules before proceeding, then carry the work through to completion.';

    if (action === 'goal' || action === 'ultra-goal') {
      if (action === 'ultra-goal') {
        if (!await changeUltraMode(true, conversationId)) return false;
      } else if (!await changeWorkMode(null, conversationId)) {
        return false;
      }
      return startGoal({
        conversationId,
        model,
        project,
        specification: goalSpecification,
        ultraMode: action === 'ultra-goal',
      });
    }

    if (action === 'new-thread') {
      selectedConversationIdRef.current = null;
      setSelectedId(null);
      setDraftProject(project);
      setDraftModel(model);
      setWorkMode(null);
      setUltraMode(false);
      await sendMessage({
        text: `Implement the following plan in a new thread:\n\n${plan}`,
        attachments: [],
        conversationId: null,
        model,
        project,
        workMode: null,
        ultraMode: false,
      });
      return true;
    }

    const modeChanged = action === 'ultra'
      ? await changeUltraMode(true, conversationId)
      : await changeWorkMode(null, conversationId);
    if (!modeChanged) return false;
    await sendMessage({
      text: 'Implement this plan',
      attachments: [],
      conversationId,
      model,
      project,
      workMode: null,
      ultraMode: action === 'ultra',
    });
    return true;
  }

  async function forkConversation(id = selectedId, throughMessageId = null) {
    if (!id) return;
    const result = await api.conversations.fork({ conversationId: id, throughMessageId });
    if (!result) return;
    setNavigationOpen(false);
    setConversations((state) => upsertById(state, result.conversation).sort(sortByUpdatedAt));
    setDraftModel(result.conversation.model);
    selectedConversationIdRef.current = result.conversation.id;
    setSelectedId(result.conversation.id);
    await loadInitialMessagePage(result.conversation.id);
  }

  function agentModelOptions(attachments) {
    const generatesCommits = attachments?.some((item) => (
      item.markerType === 'workflow' && item.commandName === 'multi-commit'
    ));
    if (!generatesCommits) return { model: currentModel };
    return commitModelOptions(
      appState.defaultModels?.auxiliary,
      currentModel,
      models.find((item) => item.id === currentModel)?.reasoning,
    );
  }

  async function createSideChat(initialAttachment = null) {
    if (!selectedId) return;
    const attachment = initialAttachment?.kind ? initialAttachment : null;
    const result = await api.sideChats.create({ parentConversationId: selectedId });
    if (!result) return;
    setSideChats((state) => [...state, result.conversation]);
    setPendingSideChatAttachment(attachment
      ? { conversationId: result.conversation.id, attachment }
      : null);
    setAuxiliaryPanelVisible(true);
    setActiveAuxiliaryTab(result.conversation.id);
    await loadInitialMessagePage(result.conversation.id);
    if (initialAttachment?.initialPrompt) {
      await sendMessage({
        text: initialAttachment.initialPrompt,
        attachments: initialAttachment.attachments ?? [],
        conversationId: result.conversation.id,
        ...agentModelOptions(initialAttachment.attachments),
        project: currentProject,
        workMode: null,
        ultraMode: false,
      });
    }
  }

  async function closeSideChat(id) {
    const index = sideChats.findIndex((sideChat) => sideChat.id === id);
    if (index < 0 || !await api.sideChats.close(id)) return;
    const remaining = sideChats.filter((sideChat) => sideChat.id !== id);
    setSideChats(remaining);
    deleteMessageCache([id]);
    localPreferences.removeItem(`aivax.composer.side.${id}`);
    setRunning((state) => ({ ...state, [id]: false }));
    if (activeAuxiliaryTab === id) {
      const nextTab = remaining[Math.min(index, remaining.length - 1)]?.id
        ?? (filesTabOpen ? 'files' : null)
        ?? (gitReviewTabOpen ? 'git-review' : null)
        ?? (tasksTabOpen ? 'tasks' : null)
        ?? (messageAside ? 'aside' : null)
        ?? (botQueueTabOpen ? 'bot-queue' : null)
        ?? (subagentsTabOpen ? 'subagents' : openProviderPanels[0]?.id ?? null);
      setActiveAuxiliaryTab(nextTab);
    }
  }

  async function setConversationTags(conversationId, tags) {
    try {
      const conversation = await api.conversations.setTags(conversationId, tags);
      setConversations((state) => state.map((item) => (
        item.id === conversation.id ? conversation : item
      )));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  async function saveChatTags(tags) {
    try {
      const result = await api.tags.save(tags);
      setAppState((current) => (current ? { ...current, chatTags: result.tags } : current));
      setConversations(await api.conversations.list());
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      throw nextError;
    }
  }

  async function setFolderColor(path, color) {
    const folderColors = await api.folders.saveColor({ path, color });
    setAppState((current) => (current ? { ...current, folderColors } : current));
  }

  async function archiveConversation(idOrIds) {
    const ids = [idOrIds].flat();
    const next = await api.conversations.archive(idOrIds);
    setConversations(next);
    const selectedArchived = ids.includes(selectedId);
    const removedIds = [
      ...ids,
      ...(selectedArchived
        ? [...sideChats, ...subagents, ...rubberDucks].map((thread) => thread.id)
        : []),
    ];
    deleteMessageCache(removedIds);
    if (selectedArchived) {
      setSideChats([]);
      setSubagents([]);
      setRubberDucks([]);
      setActiveAuxiliaryTab(null);
      setActiveSubagentId(null);
      const fallback = next[0]?.id ?? null;
      if (next[0]?.model) setDraftModel(next[0].model);
      selectedConversationIdRef.current = fallback;
      setSelectedId(fallback);
      if (!fallback) setDraftProject(appState.defaultProject);
      await loadInitialMessagePage(fallback);
    }
  }

  async function chooseModel(modelId, conversationId = selectedId) {
    setDraftModel(modelId);
    if (!conversationId) {
      return;
    }
    const conversation = await api.conversations.update({ id: conversationId, model: modelId });
    if (conversation.isSubagent) {
      setSubagents((state) => upsertById(state, conversation));
    } else if (conversation.isRubberDuck) {
      setRubberDucks((state) => upsertById(state, conversation));
    } else if (conversation.isSideChat) {
      setSideChats((state) => upsertById(state, conversation));
    } else {
      setConversations((state) => upsertById(state, conversation).sort(sortByUpdatedAt));
    }
  }

  async function quickCompressConversation(conversationId = selectedId) {
    if (!conversationId || running[conversationId]) return;
    try {
      return await api.chat.compressQuick({ conversationId });
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return null;
    }
  }

  async function compressConversation(conversationId = selectedId, model = currentModel) {
    if (!conversationId || !model || running[conversationId]) return;
    try {
      const conversation = await api.chat.compress({ conversationId, model });
      if (!conversation) return;
      if (conversation.isSubagent) {
        setSubagents((state) => upsertById(state, conversation));
      } else if (conversation.isRubberDuck) {
        setRubberDucks((state) => upsertById(state, conversation));
      } else if (conversation.isSideChat) {
        setSideChats((state) => upsertById(state, conversation));
      } else {
        setConversations((state) => upsertById(state, conversation).sort(sortByUpdatedAt));
      }
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  }

  async function reorderQueuedMessages(
    conversationId,
    queueType,
    messageIds,
    steerMessageId = null,
    dispatchNext = false,
  ) {
    if (!conversationId) return false;
    try {
      const result = await api.chat.reorderQueued({
        conversationId,
        queueType,
        messageIds,
        steerMessageId,
        dispatchNext,
      });
      setMessagesByConversation((state) => ({
        ...state,
        [conversationId]: applyPendingOrder(
          (state[conversationId] ?? []).map((message) => (
            result?.reordered
              && result?.steered
              && message.id === steerMessageId
              && message.status === 'queued'
              ? { ...message, status: 'steered' }
              : message
          )),
          result,
        ),
      }));
      if (!result?.reordered) {
        setError('The queue changed before the action completed. Review its order and try again.');
      }
      return Boolean(result?.reordered);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return false;
    }
  }

  async function steerQueuedMessage(conversationId, messageId, messageIds) {
    return reorderQueuedMessages(conversationId, 'queue', messageIds, messageId);
  }

  async function toggleFavorite(modelId) {
    const next = await api.models.favorite({
      modelId,
      favorited: !favorites.includes(modelId),
    });
    setFavorites(next);
  }

  async function applyProviders(nextProviders) {
    setProviders(nextProviders);
    const [nextModels, defaultModelStatus] = await Promise.all([
      api.models.list(),
      api.defaultModels.status(),
    ]);
    setModels(nextModels);
    setAppState((current) => ({
      ...current,
      defaultModels: defaultModelStatus.settings,
      defaultModelWarnings: defaultModelStatus.warnings,
    }));
    setError(defaultModelStatus.warnings.map((warning) => warning.message).join(' '));
    return nextProviders;
  }

  const chatOnSend = useStableCallback(sendMessage);
  const chatOnReplaceUserMessage = useStableCallback(async (messageId, payload) => {
    if (!selectedId) return;
    const conversationId = selectedId;
    try {
      const result = await api.chat.replaceUserMessage({
        conversationId,
        messageId,
        model: payload.model,
        text: payload.text,
        attachments: payload.attachments,
        reasoningEffort: payload.reasoningEffort,
        permissionMode: payload.permissionMode,
        workMode: payload.workMode,
        ultraMode: payload.ultraMode,
      });
      setConversations((state) => (
        upsertById(state, result.conversation).sort(sortByUpdatedAt)
      ));
      if (selectedConversationIdRef.current === conversationId) {
        setDraftModel(result.conversation.model);
      }
      setMessagesByConversation((state) => ({
        ...state,
        [result.conversation.id]: upsertMessage(
          state[result.conversation.id] ?? [],
          result.message,
        ),
      }));
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      throw nextError;
    }
  });
  const chatOnReact = useStableCallback(async (payload) => {
    try {
      await api.chat.react(payload);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  });
  const chatOnImplementPlan = useStableCallback(implementPlan);
  const chatOnAnswerQuestion = useStableCallback(resolveQuestionRequest);
  const chatOnResolveApproval = useStableCallback(resolveToolApproval);
  const chatOnStop = useStableCallback(stopConversation);
  const chatOnQuickCompress = useStableCallback(quickCompressConversation);
  const chatOnCompress = useStableCallback(compressConversation);
  const chatOnRunSemaphoreNow = useStableCallback(async (conversationId = selectedId) => {
    if (!conversationId || semaphoreResolving) return;
    setSemaphoreResolving(true);
    try {
      await api.chat.runSemaphoreNow(conversationId);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setSemaphoreResolving(false);
    }
  });
  const chatOnCancelSemaphore = useStableCallback(async (conversationId = selectedId) => {
    if (!conversationId || semaphoreResolving) return;
    setSemaphoreResolving(true);
    try {
      await api.chat.cancelSemaphore(conversationId);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setSemaphoreResolving(false);
    }
  });
  const chatOnCreateSideChat = useStableCallback(createSideChat);
  const chatOnOpenTasks = useStableCallback(() => {
    setAuxiliaryPanelVisible(true);
    setTasksTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('tasks');
  });
  const chatOnOpenSubagents = useStableCallback(() => {
    setAuxiliaryPanelVisible(true);
    setSubagentsTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('subagents');
  });
  const chatOnFork = useStableCallback(forkConversation);
  const chatOnQuickQuestion = useStableCallback((request) => {
    if (!appState?.defaultModels?.quickChat?.modelId) {
      setError('Choose a Quick chat model in Settings before asking a Quick question.');
      return;
    }
    setQuickQuestion({ ...request, id: crypto.randomUUID() });
  });
  const chatOnRetry = useStableCallback(retryAssistantMessage);
  const chatOnResume = useStableCallback((messageId, model) => retryAssistantMessage(
    messageId,
    { resumeFromFailure: true, model },
  ));
  const chatOnCancelQueued = useStableCallback(cancelQueuedMessage);
  const chatOnReorderQueued = useStableCallback((queueType, messageIds, steerMessageId, dispatchNext) => (
    reorderQueuedMessages(
      selectedId,
      queueType,
      messageIds,
      steerMessageId,
      dispatchNext,
    )
  ));
  const chatOnSteerQueued = useStableCallback((messageId, messageIds) => (
    steerQueuedMessage(selectedId, messageId, messageIds)
  ));
  const chatOnSendContinuation = useStableCallback((text) => sendMessage({
    text,
    attachments: [],
  }));
  const chatOnUndoEdits = useStableCallback((text) => sendMessage({
    text,
    attachments: [],
    steer: false,
  }));
  const chatOnChooseModel = useStableCallback(chooseModel);
  const chatOnChooseProject = useStableCallback(async (project) => {
    const selectedProject = project ?? await api.projects.select({
      defaultPath: currentProject?.path ?? appState.defaultProject.path,
    });
    if (!currentConversation && selectedProject) setDraftProject(selectedProject);
    return selectedProject;
  });
  const chatOnUseHome = useStableCallback(() => {
    if (!currentConversation) setDraftProject(appState.defaultProject);
    return appState.defaultProject;
  });
  const chatOnToggleFavorite = useStableCallback(toggleFavorite);
  const chatOnWorkModeChange = useStableCallback(changeWorkMode);
  const chatOnUltraModeChange = useStableCallback(changeUltraMode);
  const chatOnGoalAction = useStableCallback((action, specification) => (
    changeGoal(selectedId, action, specification)
  ));
  const chatOnPendingAttachmentConsumed = useStableCallback(() => (
    setPendingComposerAttachment(null)
  ));
  const chatOnOpenFileReference = useStableCallback(openFileReference);
  const chatOnOpenThread = useStableCallback(selectConversation);
  const chatOnOpenAside = useStableCallback((aside) => {
    setMessageAside(aside);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('aside');
    setAuxiliaryPanelVisible(true);
  });
  const auxiliaryOnCloseAside = useStableCallback(() => setMessageAside(null));
  const mentionContext = useMemo(() => ({
    onOpenAside: chatOnOpenAside,
    bots,
    threads: [...conversations, ...sideChats, ...subagents, ...rubberDucks],
    onOpenThread: chatOnOpenThread,
  }), [bots, conversations, sideChats, subagents, rubberDucks, chatOnOpenThread, chatOnOpenAside]);
  const chatOnExpandPrompt = useStableCallback(async (payload) => {
    try {
      return await api.chat.expandPrompt(payload);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return null;
    }
  });
  const chatOnTranslatePrompt = useStableCallback(async (payload) => {
    try {
      return await api.chat.translatePrompt(payload);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      return null;
    }
  });
  const chatOnShowBotInPanel = useStableCallback(() => openBotQueueTab(selectedBot?.id));
  const chatOnFileReferenceAction = useStableCallback(handleFileReferenceAction);
  const sidebarSemaphoreWaiting = useMemo(() => Object.fromEntries(
    semaphoreWaits.map((wait) => [wait.conversationId, true]),
  ), [semaphoreWaits]);
  const activityCounts = useMemo(() => ({
    home: conversations.filter((conversation) => (
      approvalPending[conversation.id]
      || inputPending[conversation.id]
      || conversation.workStatus === 'blocked'
      || conversation.needsAttention
      || completedUnseen[conversation.id]
    )).length,
  }), [conversations, approvalPending, inputPending, completedUnseen]);
  const sidebarOnSetConversationTags = useStableCallback(setConversationTags);
  const sidebarOnSetFolderColor = useStableCallback(setFolderColor);
  const sidebarOnSaveChatTags = useStableCallback(saveChatTags);
  const sidebarOnQuickChat = useStableCallback((project) => api.quickChat.open(
    project?.path ? { projectPath: project.path } : {},
  ).catch((nextError) => {
    setError(nextError instanceof Error ? nextError.message : String(nextError));
  }));
  const sidebarOnNewChat = useStableCallback((preset = {}) => {
    setActionPageId(null);
    setScheduledJobsOpen(false);
    setSecretVaultOpen(false);
    setSettingsOpen(false);
    setFoldersOpen(false);
    setOrchestrationOpen(false);
    setNavigationOpen(false);
    selectedConversationIdRef.current = null;
    setSelectedId(null);
    setDraftProject(preset.project ?? currentProject ?? appState.defaultProject);
    setDraftModel(preset.modelId ?? currentModel ?? appState.lastModel ?? models[0]?.id ?? '');
    setWorkMode(null);
    setUltraMode(false);
  });
  const sidebarOnSelect = useStableCallback((id) => {
    setOrchestrationOpen(false);
    selectConversation(id);
  });
  const sidebarOnNewBot = useStableCallback(createBot);
  const sidebarOnImportBot = useStableCallback(() => setBotImportOpen(true));
  const sidebarOnBotSettings = useStableCallback(setBotSettingsTarget);
  const sidebarOnDeleteBot = useStableCallback(deleteBot);
  const sidebarOnActivateBot = useStableCallback(activateBot);
  const sidebarOnSnoozeBot = useStableCallback(snoozeBot);
  const sidebarOnSnoozeBots = useStableCallback(snoozeBots);
  const sidebarOnFork = useStableCallback(forkConversation);
  const sidebarOnArchive = useStableCallback(archiveConversation);
  const sidebarOnSearch = useStableCallback(() => setSearchOpen(true));
  const sidebarOnToggleCollapsed = useStableCallback(() => (
    narrowWindow
      ? setNavigationOpen((value) => !value)
      : setSidebarCollapsed((value) => !value)
  ));
  useEffect(() => {
    const onShortcut = ({ detail: id }) => {
      if (id === 'threads.search') setSearchOpen(true);
      if (id === 'sidebar.toggle') sidebarOnToggleCollapsed();
      if (id === 'panel.toggle') setAuxiliaryPanelVisible((value) => !value);
      if (id === 'thread.new' || id === 'thread.home') {
        setSettingsOpen(false);
        setSearchOpen(false);
        sidebarOnNewChat(id === 'thread.home' ? { project: appState.defaultProject } : {});
      }
    };
    const onError = ({ detail }) => setError(detail);
    const unsubscribe = api.shortcuts.onError(setError);
    window.addEventListener('avi:shortcut', onShortcut);
    window.addEventListener('avi:shortcut-error', onError);
    return () => {
      unsubscribe();
      window.removeEventListener('avi:shortcut', onShortcut);
      window.removeEventListener('avi:shortcut-error', onError);
    };
  }, [appState?.defaultProject, sidebarOnNewChat, sidebarOnToggleCollapsed]);
  const sidebarOnMove = useStableCallback((conversationId, projectPath) => (
    api.conversations.setProject({ conversationId, projectPath })
  ));
  const sidebarOnOpenProject = useStableCallback(async (project) => {
    try {
      await api.context.open(project.path);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  });
  const sidebarOnOpenTerminal = useStableCallback(async (project) => {
    try {
      await api.shell.openTerminal(project.path);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  });
  const sidebarOnCopyPath = useStableCallback(async (project) => {
    try {
      await navigator.clipboard.writeText(project.path);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  });
  const sidebarOnCopyThreadId = useStableCallback(async (id) => {
    try {
      await navigator.clipboard.writeText(id);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  });
  const sidebarOnSettings = useStableCallback((contextFolder = null, initialView = null) => {
    setSettingsContextFolder(contextFolder);
    setSettingsInitialView(initialView ?? (contextFolder ? 'context-folder' : null));
    setFoldersOpen(Boolean(contextFolder));
    setSettingsOpen(!contextFolder);
    setOrchestrationOpen(false);
    setActionPageId(null);
    setScheduledJobsOpen(false);
    setSecretVaultOpen(false);
    setNavigationOpen(false);
  });
  const onSelectActivity = useStableCallback(async (activity) => {
    if (settingsOpen || foldersOpen) {
      try {
        const nextConversations = await api.conversations.list();
        setConversations(nextConversations);
        if (selectedId && !nextConversations.some((conversation) => conversation.id === selectedId)) {
          selectedConversationIdRef.current = null;
          setSelectedId(null);
        }
      } catch (nextError) {
        setError(nextError instanceof Error ? nextError.message : String(nextError));
        return;
      }
    }
    const pageSelected = actionPages.some((page) => page.id === activity);
    if (pageSelected) {
      setVisitedActionPageIds((ids) => (ids.includes(activity) ? ids : [...ids, activity]));
    }
    setActionPageId(pageSelected ? activity : null);
    setSettingsOpen(activity === 'settings');
    setFoldersOpen(activity === 'folders');
    setOrchestrationOpen(activity === 'overview');
    setScheduledJobsOpen(activity === 'scheduled-jobs');
    setSecretVaultOpen(activity === 'secret-vault');
    setSearchOpen(false);
    setNavigationOpen(false);
  });
  const auxiliaryOnOpenBotQueueTab = useStableCallback(openBotQueueTab);
  const auxiliaryOnCloseBotQueueTab = useStableCallback(closeBotQueueTab);
  const auxiliaryOnSelectTab = useStableCallback(async (tabId) => {
    setActiveAuxiliaryTab(tabId);
    if (['tasks', 'bot-queue', 'subagents', 'files', 'git-review'].includes(tabId)) {
      setActiveSubagentId(null);
    } else if (!providerPanels.some((panel) => panel.id === tabId)) {
      await loadInitialMessagePage(tabId);
    }
  });
  const auxiliaryOnCloseSideChat = useStableCallback(closeSideChat);
  const auxiliaryOnCloseFilesTab = useStableCallback(() => {
    setFilesTabOpen(false);
    if (activeAuxiliaryTab === 'files') {
      setActiveAuxiliaryTab(
        sideChats[0]?.id
          ?? (botQueueTabOpen ? 'bot-queue' : null)
          ?? (subagentsTabOpen ? 'subagents' : openProviderPanels[0]?.id ?? null),
      );
    }
  });
  const auxiliaryOnCloseGitReviewTab = useStableCallback(() => {
    setGitReviewTabOpen(false);
    if (activeAuxiliaryTab === 'git-review') {
      setActiveAuxiliaryTab(
        sideChats[0]?.id
          ?? (filesTabOpen ? 'files' : null)
          ?? (tasksTabOpen ? 'tasks' : null)
          ?? (botQueueTabOpen ? 'bot-queue' : null)
          ?? (subagentsTabOpen ? 'subagents' : openProviderPanels[0]?.id ?? null),
      );
    }
  });
  const auxiliaryOnCloseTasksTab = useStableCallback(() => {
    setTasksTabOpen(false);
    setActiveAuxiliaryTab(null);
  });
  const auxiliaryOnCloseSubagentsTab = useStableCallback(() => {
    setActiveSubagentId(null);
    setSubagentsTabOpen(false);
    if (activeAuxiliaryTab === 'subagents') {
      setActiveAuxiliaryTab(
        sideChats[0]?.id
          ?? (filesTabOpen ? 'files' : null)
          ?? (gitReviewTabOpen ? 'git-review' : null)
          ?? openProviderPanels[0]?.id
          ?? null,
      );
    }
  });
  const auxiliaryOnOpenGitReviewTab = useStableCallback(() => {
    setGitReviewTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('git-review');
    setAuxiliaryPanelVisible(true);
  });
  const auxiliaryOnOpenFilesTab = useStableCallback(() => {
    setFilesTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('files');
  });
  const auxiliaryOnOpenTasksTab = useStableCallback(() => {
    setTasksTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('tasks');
  });
  const auxiliaryOnOpenSubagentsTab = useStableCallback(() => {
    setSubagentsTabOpen(true);
    setActiveSubagentId(null);
    setActiveAuxiliaryTab('subagents');
  });
  const auxiliaryOnOpenProviderPanel = useStableCallback((panelId) => {
    if (!providerPanels.some((panel) => panel.id === panelId)) return;
    setOpenProviderPanelIds((current) => (
      current.includes(panelId) ? current : [...current, panelId]
    ));
    setActiveAuxiliaryTab(panelId);
  });
  const auxiliaryOnCloseProviderPanel = useStableCallback((panelId) => {
    const index = openProviderPanelIds.indexOf(panelId);
    if (index < 0) return;
    const remaining = openProviderPanelIds.filter((id) => id !== panelId);
    setOpenProviderPanelIds(remaining);
    if (activeAuxiliaryTab === panelId) {
      setActiveAuxiliaryTab(
        remaining[Math.min(index, remaining.length - 1)]
          ?? (filesTabOpen ? 'files' : null)
          ?? (gitReviewTabOpen ? 'git-review' : null)
          ?? (subagentsTabOpen ? 'subagents' : sideChats[0]?.id ?? null),
      );
    }
  });
  const auxiliaryOnClosePanel = useStableCallback(() => setAuxiliaryPanelVisible(false));
  const auxiliaryOnToggleExpanded = useStableCallback(() => setAuxiliaryExpanded((value) => !value));
  const auxiliaryOnRunAgent = useStableCallback((payload) => sendMessage({
    ...payload,
    conversationId: selectedId,
    ...agentModelOptions(payload.attachments),
    project: currentProject,
    workMode: null,
    ultraMode: false,
  }));
  const auxiliaryOnPendingSideChatAttachmentConsumed = useStableCallback((attachmentId) => {
    setPendingSideChatAttachment((current) => (
      current?.attachment.id === attachmentId ? null : current
    ));
  });
  const auxiliaryOnFileNavigationConsumed = useStableCallback(() => setFileNavigation(null));
  const auxiliaryOnSelectSubagent = useStableCallback(async (id) => {
    setActiveSubagentId(id);
    await loadInitialMessagePage(id);
  });
  const auxiliaryOnSend = useStableCallback((thread, model, payload) => sendMessage({
    workMode: thread.orchestrationMode === 'plan'
      ? 'plan'
      : ['active', 'paused'].includes(thread.goal?.status) ? 'goal' : null,
    ultraMode: thread.orchestrationMode === 'ultra',
    ...payload,
    conversationId: thread.id,
    model,
    project: {
      path: thread.projectPath,
      name: thread.projectName,
      displayPath: thread.projectDisplayPath,
      gitBranch: thread.gitBranch,
    },
  }));
  const auxiliaryOnImplementPlan = useStableCallback((thread, model, options) => implementPlan({
    ...options,
    conversationId: thread.id,
    model,
    project: {
      path: thread.projectPath,
      name: thread.projectName,
      displayPath: thread.projectDisplayPath,
      gitBranch: thread.gitBranch,
    },
  }));
  const auxiliaryOnRetry = useStableCallback((conversationId, messageId, model) => (
    retryAssistantMessage(messageId, { conversationId, model })
  ));
  const auxiliaryOnResume = useStableCallback((conversationId, messageId, model) => (
    retryAssistantMessage(messageId, { conversationId, model, resumeFromFailure: true })
  ));
  const auxiliaryOnCancelQueued = useStableCallback((conversationId, messageId) => (
    cancelQueuedMessage(messageId, conversationId)
  ));
  const auxiliaryOnReorderQueued = useStableCallback(reorderQueuedMessages);
  const auxiliaryOnSteerQueued = useStableCallback(steerQueuedMessage);
  const auxiliaryOnGoalAction = useStableCallback((thread, action, specification) => (
    changeGoal(thread.id, action, specification)
  ));

  const [auxiliaryPanelRendered] = usePresence(
    auxiliaryPanelVisible,
    auxiliaryPanelCloseDuration,
  );
  const sidePanelRendered = !orchestrationOpen && Boolean(auxiliaryPanelRendered);
  const sidePanelVisible = !orchestrationOpen && auxiliaryPanelVisible;
  const auxiliaryExpansionActive = auxiliaryExpanded && !orchestrationOpen && Boolean(auxiliaryPanelRendered);
  if (!auxiliaryPanelRendered && auxiliaryExpanded) setAuxiliaryExpanded(false);
  const effectiveSidebarCollapsed = !narrowWindow && (sidebarCollapsed || auxiliaryExpansionActive);
  const sidebarWidthMax = narrowWindow ? 420 : Math.max(
    180,
    Math.min(
      420,
      windowWidth
        - 52
        - (sidePanelVisible ? auxiliaryPanelWidth : 0)
        - minimumMainContentWidth,
    ),
  );
  const effectiveSidebarWidth = Math.min(sidebarWidth, sidebarWidthMax);
  const auxiliaryPanelWidthMax = Math.max(
    minimumAuxiliaryPanelWidth,
    windowWidth
      - 52
      - (orchestrationOpen ? 0 : effectiveSidebarCollapsed ? 58 : effectiveSidebarWidth)
      - minimumMainContentWidth,
  );
  const effectiveAuxiliaryPanelWidth = Math.min(
    auxiliaryExpansionActive ? windowWidth * .8 : auxiliaryPanelWidth,
    auxiliaryPanelWidthMax,
  );
  const shellClassName = [
    'app-shell',
    appState?.platform && `platform-${appState.platform}`,
    effectiveSidebarCollapsed && 'sidebar-collapsed',
    narrowWindow && 'narrow-window',
    navigationOpen && 'navigation-open',
    (settingsOpen || foldersOpen) && 'settings-active',
    orchestrationOpen && 'overview-active',
    appState?.tuning?.chatReasoningTraces === 'hidden' && 'reasoning-traces-hidden',
  ]
    .filter(Boolean)
    .join(' ');
  const recentModelIds = useMemo(() => {
    const configuredModelIds = new Set(models.map((model) => model.id));
    const ids = [];
    for (const modelId of [currentModel, ...conversations.map((conversation) => conversation.model)]) {
      if (!modelId || ids.includes(modelId) || !configuredModelIds.has(modelId)) continue;
      ids.push(modelId);
      if (ids.length === 8) break;
    }
    return ids.join('\n');
  }, [conversations, currentModel, models]);
  const recentModels = useMemo(() => {
    const modelsById = new Map(models.map((model) => [model.id, model]));
    return recentModelIds ? recentModelIds.split('\n').map((modelId) => modelsById.get(modelId)) : emptyList;
  }, [models, recentModelIds]);
  const chatOnLoadOlderHistory = useStableCallback(() => loadOlderMessagePage(selectedId));
  const chatOnBotChatViewChange = useStableCallback((view) => {
    const next = view === 'agentic' ? 'agentic' : 'focused';
    setBotChatView(next);
    try {
      localPreferences.setItem(botChatViewStorageKey, next);
    } catch {}
  });
  const messagesLoaded = !selectedId || (
    messagePagesByConversation[selectedId]?.loaded
    ?? Object.hasOwn(messagesByConversation, selectedId)
  );
  const shell = useMemo(() => ({
    currentConversation,
    currentMessages,
    messagesLoaded,
    currentModel,
    contextUsage,
    isRunning: Boolean(selectedId && running[selectedId]),
    semaphoreWait: semaphoreWaits.find((wait) => wait.conversationId === selectedId) ?? null,
    recentProjects,
  }), [
    currentConversation,
    currentMessages,
    currentModel,
    contextUsage,
    messagesLoaded,
    recentProjects,
    running,
    selectedId,
    semaphoreWaits,
  ]);

  if (!appState) {
    return <div className="app-shell" />;
  }
  if (!appState.defaultProject) {
    return <div className="app-shell" role="alert">{error || 'Unable to load Avi. Reload to reconnect.'}</div>;
  }

  return (
    <MentionContext.Provider value={mentionContext}>
    {appState.pluginCatalog?.stylesheets?.map(({ id, css }) => (
      <style key={id} data-plugin-stylesheet={id}>{css}</style>
    ))}
    <div
      className={shellClassName}
      style={{
        '--sidebar-width': `${effectiveSidebarWidth}px`,
        '--auxiliary-panel-width': `${effectiveAuxiliaryPanelWidth}px`,
      }}
    >
      {narrowWindow && (navigationOpen || !sidePanelVisible || settingsOpen || foldersOpen || activeActionPageId || fullPageActive) && (
        <button
          ref={navigationToggleRef}
          className="auxiliary-panel-toggle navigation-toggle"
          type="button"
          aria-label={navigationOpen ? 'Close navigation' : 'Open navigation'}
          title={navigationOpen ? 'Close navigation' : 'Open navigation'}
          aria-expanded={navigationOpen}
          onClick={() => setNavigationOpen((value) => !value)}
        >
          {navigationOpen ? <X size={17} /> : <Menu size={17} />}
        </button>
      )}
      {api.isPhone && (
        <PhoneHeader
          title={settingsOpen ? 'Settings' : foldersOpen ? 'Folders' : orchestrationOpen ? 'Tasks overview'
            : scheduledJobsActive ? 'Scheduled jobs' : secretVaultActive ? 'Secret Vault'
              : actionPages.find((page) => page.id === activeActionPageId)?.title ?? currentConversation?.title ?? 'Avi'}
          page={Boolean(settingsOpen || foldersOpen || orchestrationOpen || activeActionPageId || fullPageActive)}
          panel={sidePanelVisible}
          navigation={navigationOpen}
          onNewChat={sidebarOnNewChat}
          onBack={(layer) => {
            if (layer === 'navigation') setNavigationOpen(false);
            else if (layer === 'panel') auxiliaryOnClosePanel();
            else void onSelectActivity('home');
          }}
        />
      )}
      <ActivityBar
        active={settingsOpen
          ? 'settings'
          : foldersOpen ? 'folders' : scheduledJobsActive ? 'scheduled-jobs' : secretVaultActive ? 'secret-vault'
            : activeActionPageId ?? (orchestrationOpen ? 'overview' : 'home')}
        onSelect={onSelectActivity}
        counts={activityCounts}
        actionPages={actionPages}
        updateAvailable={updateState?.available === true}
      />
      {narrowWindow && (
        <div
          className="navigation-scrim"
          aria-hidden="true"
          onClick={() => setNavigationOpen(false)}
        />
      )}
      <div className="app-composer">
      {[false, true].filter((folderMode) => folderMode
        ? foldersOpen || visitedFolders
        : settingsOpen || visitedSettings).map((folderMode) => (
        <div className="settings-composer" key={folderMode ? 'folders' : 'settings'}
          hidden={folderMode ? !foldersOpen : !settingsOpen} inert={navigationOpen}>
        <SettingsPage
          key={folderMode === Boolean(settingsContextFolder)
            ? `${settingsInitialView ?? ''}:${settingsContextFolder?.path ?? ''}`
            : 'default'}
          folderMode={folderMode}
          homeFolder={appState.defaultProject}
          conversations={conversations}
          onOpenThread={sidebarOnSelect}
          onStartThread={({ text, conversationId = null, project }) => sendMessage({
            text,
            attachments: [],
            conversationId,
            project,
            workMode: null,
            ultraMode: false,
          })}
          onThreadsChange={async () => setConversations(await api.conversations.list())}
          providers={providers}
          providerTypes={providerTypes}
          tuning={appState.tuning}
          models={models}
          defaultModels={appState.defaultModels}
          pluginCatalog={{
            themes,
            personalities: appState.pluginCatalog?.personalities ?? [],
          }}
          initialContextFolder={folderMode ? settingsContextFolder : null}
          initialView={folderMode === Boolean(settingsContextFolder) ? settingsInitialView : null}
          appearance={appearance}
          backgroundUrl={chatBackgroundUrl}
          desktop={appState.desktop}
          updateState={updateState}
          onAppearanceChange={setAppearance}
          onCreateTheme={async (draft) => {
            const { themeId, themes: pluginThemes } = await api.appearance.createTheme(draft);
            setPluginThemes(pluginThemes);
            setAppearance((current) => ({ ...current, themeId }));
          }}
          onBackgroundSelect={async () => {
            const backgroundFile = await api.appearance.selectBackground();
            if (!backgroundFile) return;
            const backgroundUrl = await api.appearance.background(backgroundFile);
            setChatBackgroundUrl(backgroundUrl);
            setAppearance((current) => ({ ...current, backgroundFile }));
          }}
          onBackgroundRemove={async () => {
            await api.appearance.removeBackground();
            setChatBackgroundUrl(null);
            setAppearance((current) => ({ ...current, backgroundFile: null }));
          }}
          onDesktopChange={async (desktop) => {
            const saved = await api.desktop.save(desktop);
            setAppState((current) => ({ ...current, desktop: saved }));
          }}
          onClose={async () => {
            const nextConversations = await api.conversations.list();
            setConversations(nextConversations);
            setSettingsContextFolder(null);
            setSettingsInitialView(null);
            setSettingsOpen(false);
            setFoldersOpen(false);
            if (selectedId && !nextConversations.some((conversation) => conversation.id === selectedId)) {
              const fallback = nextConversations[0]?.id ?? null;
              selectedConversationIdRef.current = fallback;
              setSelectedId(fallback);
            }
          }}
          onSave={async (provider) => applyProviders(await api.providers.save(provider))}
          onRemove={async (providerId) => applyProviders(await api.providers.remove(providerId))}
          onModelsChange={async () => setModels(await api.models.list())}
          onRoutersChange={async () => setModels(await api.models.list())}
          onSaveDefaultModels={async (settings) => {
            const result = await api.defaultModels.save(settings);
            setAppState((current) => ({
              ...current,
              defaultModels: result.settings,
              defaultModelWarnings: result.warnings,
            }));
            setError(result.warnings.map((warning) => warning.message).join(' '));
            return result;
          }}
          onSaveTuning={async (tuning) => {
            const savedTuning = await api.tuning.save(tuning);
            localPreferences.setItem(
              'aivax.composer.permission-mode',
              savedTuning.defaultPermissionMode,
            );
            setAppState((current) => ({ ...current, tuning: savedTuning }));
            return savedTuning;
          }}
        />
        </div>
      ))}
      {actionPages.filter((page) => visitedActionPageIds.includes(page.id)).map((page) => (
        <div
          className="action-page-composer"
          key={page.id}
          hidden={activeActionPageId !== page.id}
          inert={navigationOpen}
        >
          <ActionPage page={page} refreshKey={actionPageRefreshKeys[page.id] ?? 0} />
        </div>
      ))}
      {scheduledJobsActive && (
        <div className="settings-composer" inert={navigationOpen}>
          <ScheduledJobsPage
            models={models}
            defaultFolder={currentProject}
            defaultModel={currentModel}
            onOpenThread={sidebarOnSelect}
          />
        </div>
      )}
      {secretVaultActive && (
        <div className="settings-composer" inert={navigationOpen}>
          <SecretVaultPage />
        </div>
      )}
        <div className="home-composer" hidden={settingsOpen || foldersOpen || Boolean(activeActionPageId) || fullPageActive}>
          <div className="home-sidebar" hidden={orchestrationOpen}>
          <Sidebar
            conversations={conversations}
            bots={bots}
            botSchedulerSnooze={botSchedulerSnooze}
            models={models}
            selectedId={selectedId}
            running={running}
            runStartedAt={runStartedAt}
            completedUnseen={completedUnseen}
            approvalPending={approvalPending}
            inputPending={inputPending}
            semaphoreWaiting={sidebarSemaphoreWaiting}
            homePath={appState.defaultProject.path}
            recentProjects={recentProjects}
            onMove={sidebarOnMove}
            chatTags={appState.chatTags ?? emptyList}
            folderColors={appState.folderColors ?? emptyObject}
            onSetConversationTags={sidebarOnSetConversationTags}
            onSetFolderColor={sidebarOnSetFolderColor}
            onSaveChatTags={sidebarOnSaveChatTags}
            onQuickChat={sidebarOnQuickChat}
            onNewChat={sidebarOnNewChat}
            onSelect={sidebarOnSelect}
            onNewBot={sidebarOnNewBot}
            onImportBot={sidebarOnImportBot}
            onSelectBot={sidebarOnSelect}
            onBotSettings={sidebarOnBotSettings}
            onDeleteBot={sidebarOnDeleteBot}
            onReorderBots={reorderBots}
            onActivateBot={sidebarOnActivateBot}
            onSnoozeBot={sidebarOnSnoozeBot}
            onSnoozeBots={sidebarOnSnoozeBots}
            onSearch={sidebarOnSearch}
            onFork={sidebarOnFork}
            onArchive={sidebarOnArchive}
            onOpenProject={sidebarOnOpenProject}
            onOpenTerminal={sidebarOnOpenTerminal}
            onCopyPath={sidebarOnCopyPath}
            onCopyThreadId={sidebarOnCopyThreadId}
            onSettings={sidebarOnSettings}
            collapsed={effectiveSidebarCollapsed}
            onToggleCollapsed={sidebarOnToggleCollapsed}
          />
          </div>
          {!effectiveSidebarCollapsed && !orchestrationOpen && !narrowWindow && (
            <PanelResizer
              label="Resize sidebar"
              controls="main-sidebar"
              value={effectiveSidebarWidth}
              min={180}
              max={sidebarWidthMax}
              direction={1}
              cssVariable="--sidebar-width"
              onChange={setSidebarWidth}
              onCommit={(width) => localPreferences.setItem(
                sidebarWidthStorageKey,
                String(width),
              )}
            />
          )}
          {effectiveSidebarCollapsed && !orchestrationOpen && <div aria-hidden="true" />}
          <div
            className={[
              'chat-workspace',
              sidePanelRendered && 'with-auxiliary-panel',
              sidePanelRendered && !sidePanelVisible && 'auxiliary-closing',
            ].filter(Boolean).join(' ')}
            inert={navigationOpen}
          >
            {orchestrationOpen && (
              <div className="orchestration-container" inert={narrowWindow && sidePanelVisible}>
                <OrchestrationPage
                  models={models}
                  onOpenThread={(id) => {
                    setOrchestrationOpen(false);
                    selectConversation(id);
                  }}
                />
              </div>
            )}
            <div
              className="chat-view-slot"
              hidden={orchestrationOpen}
              inert={narrowWindow && sidePanelVisible}
            >
              <ChatView
              key={selectedId ?? 'draft'}
              {...shell}
              historyHasMore={messagePagesByConversation[selectedId]?.hasMore ?? false}
              historyLoading={messagePagesByConversation[selectedId]?.loading ?? false}
              onLoadOlderHistory={chatOnLoadOlderHistory}
              botMode={Boolean(selectedBot)}
              avatar={selectedBot ? {
                name: selectedBot.id,
                shape: selectedBot.avatarShape,
                color: selectedBot.avatarColor,
                state: running[selectedId] ? 'working' : botAvatarState(selectedBot),
              } : null}
              onShowBotInPanel={selectedBot ? chatOnShowBotInPanel : undefined}
              botChatView={selectedBot ? botChatView : null}
              hourCycle={appState.hourCycle}
              onBotChatViewChange={selectedBot ? chatOnBotChatViewChange : undefined}
              lastSeenAt={currentConversation?.lastSeenAt ?? null}
              emptyBackgroundEnabled={getTheme(appearance.themeId).emptyChatBackground !== false}
              emptyBackgroundThemeKey={`${appearance.themeId}:${resolvedScheme(appearance.scheme)}`}
              backgroundUrl={chatBackgroundUrl}
              backgroundFit={appearance.backgroundFit}
              backgroundPosition={appearance.backgroundPosition}
              backgroundBlendMode={appearance.backgroundBlendMode}
              backgroundOpacity={appearance.backgroundOpacity}
              currentProject={currentProject}
              models={models}
              favorites={favorites}
              intelligenceLevels={appState.defaultModels?.intelligence?.levels ?? emptyList}
              pendingSendRef={pendingSendRef}
              onSend={chatOnSend}
              onReplaceUserMessage={chatOnReplaceUserMessage}
              onExpandPrompt={chatOnExpandPrompt}
              onTranslatePrompt={chatOnTranslatePrompt}
              onImplementPlan={chatOnImplementPlan}
              questionRequest={questionRequests.find(
                (request) => request.conversationId === selectedId,
              ) ?? null}
              onAnswerQuestion={chatOnAnswerQuestion}
              approvalRequests={selectedApprovalRequests}
              onResolveApproval={chatOnResolveApproval}
              onRunSemaphoreNow={chatOnRunSemaphoreNow}
              onCancelSemaphore={chatOnCancelSemaphore}
              semaphoreResolving={semaphoreResolving}
              onStop={chatOnStop}
              onQuickCompress={chatOnQuickCompress}
              onCompress={chatOnCompress}
              onCreateSideChat={currentConversation ? chatOnCreateSideChat : undefined}
              onMentionSelection={setPendingComposerAttachment}
              onReact={selectedBot ? chatOnReact : undefined}
              onAskSelection={currentConversation ? chatOnCreateSideChat : undefined}
              onQuickQuestion={api.restrictedBrowser ? undefined : chatOnQuickQuestion}
              subagents={subagentStatusList}
              tasks={tasksByConversation[selectedId] ?? emptyList}
              onOpenTasks={chatOnOpenTasks}
              onOpenSubagents={chatOnOpenSubagents}
              onFork={chatOnFork}
              onRetry={chatOnRetry}
              onResume={chatOnResume}
              onCancelQueued={chatOnCancelQueued}
              onReorderQueued={chatOnReorderQueued}
              onSteerQueued={chatOnSteerQueued}
              onSendContinuation={chatOnSendContinuation}
              onUndoEdits={chatOnUndoEdits}
              onOpenFileEdit={chatOnOpenFileReference}
              onChooseModel={chatOnChooseModel}
              onChooseProject={chatOnChooseProject}
              allowProjectChange={currentConversation?.conversationType === 'thread' && !api.restrictedBrowser}
              onUseHome={chatOnUseHome}
              onToggleFavorite={chatOnToggleFavorite}
              workMode={selectedId
                ? currentConversation?.orchestrationMode === 'plan' ? 'plan' : null
                : workMode}
              onWorkModeChange={chatOnWorkModeChange}
              ultraMode={selectedId
                ? currentConversation?.orchestrationMode === 'ultra'
                : ultraMode}
              onUltraModeChange={chatOnUltraModeChange}
              goalPreparation={goalPreparations[selectedId ?? 'draft'] ?? null}
              onGoalAction={chatOnGoalAction}
              pendingAttachment={pendingComposerAttachment}
              onPendingAttachmentConsumed={chatOnPendingAttachmentConsumed}
              onOpenFileReference={chatOnOpenFileReference}
              onFileReferenceAction={chatOnFileReferenceAction}
              messageDeliveryMode={appState.tuning.messageDeliveryMode}
              defaultPermissionMode={appState.tuning.defaultPermissionMode}
              continuationRepliesEnabled={appState.tuning.continuationRepliesEnabled}
              />
            </div>
            {sidePanelVisible && !auxiliaryExpansionActive && !orchestrationOpen && !narrowWindow && (
              <PanelResizer
                label="Resize auxiliary panel"
                controls="auxiliary-panel"
                value={effectiveAuxiliaryPanelWidth}
                min={minimumAuxiliaryPanelWidth}
                max={auxiliaryPanelWidthMax}
                direction={-1}
                cssVariable="--auxiliary-panel-width"
                onChange={setAuxiliaryPanelWidth}
                onCommit={(width) => localPreferences.setItem(
                  auxiliaryPanelWidthStorageKey,
                  String(width),
                )}
              />
            )}
            {(auxiliaryExpansionActive || (sidePanelRendered && !sidePanelVisible)) && !narrowWindow && (
              <div aria-hidden="true" />
            )}
            {!orchestrationOpen && !auxiliaryPanelVisible && (
              <button
                className="auxiliary-panel-toggle"
                type="button"
                aria-label="Open auxiliary panel"
                title="Open auxiliary panel"
                onClick={() => {
                  setActiveSubagentId(null);
                  setActiveAuxiliaryTab((current) => (
                    sideChats.some((sideChat) => sideChat.id === current)
                    || (current === 'files' && filesTabOpen)
                    || (current === 'git-review' && gitReviewTabOpen)
                    || (current === 'subagents' && subagentsTabOpen)
                    || (current === 'tasks' && tasksTabOpen)
                    || (current === 'aside' && messageAside)
                    || (current === 'bot-queue' && botQueueTabOpen)
                    || openProviderPanels.some((panel) => panel.id === current)
                      ? current
                      : sideChats[0]?.id
                        ?? (filesTabOpen ? 'files' : null)
                        ?? (gitReviewTabOpen ? 'git-review' : null)
                        ?? (tasksTabOpen ? 'tasks' : null)
                        ?? (messageAside ? 'aside' : null)
                        ?? (botQueueTabOpen ? 'bot-queue' : null)
                        ?? (subagentsTabOpen
                          ? 'subagents'
                          : openProviderPanels[0]?.id ?? null)
                  ));
                  setAuxiliaryPanelVisible(true);
                }}
              >
                <PanelRightOpen size={17} />
              </button>
            )}
            {!orchestrationOpen && auxiliaryPanelRendered && (
              <AuxiliaryPanel
                closing={!auxiliaryPanelVisible}
                expanded={auxiliaryExpanded}
                onToggleExpanded={narrowWindow ? undefined : auxiliaryOnToggleExpanded}
                sideChats={sideChats}
                bots={bots}
                botDataByBot={botDataByBot}
                botsLoading={botsLoading}
                botQueueTabOpen={botQueueTabOpen}
                selectedBotId={selectedBotLogId}
                onSelectBot={setSelectedBotLogId}
                onOpenBotQueueTab={auxiliaryOnOpenBotQueueTab}
                onCloseBotQueueTab={auxiliaryOnCloseBotQueueTab}
                subagents={subagentsWithStatus}
                tasks={tasksByConversation[selectedId] ?? emptyList}
                activeTab={activeAuxiliaryTab}
                activeSubagentId={activeSubagentId}
                visibleMessagesByConversation={auxiliaryMessagesByConversation}
                historyPagesByConversation={messagePagesByConversation}
                onLoadOlderHistory={loadOlderMessagePage}
                visibleRunning={auxiliaryRunning}
                semaphoreWaits={auxiliarySemaphoreWaits}
                models={models}
                favorites={favorites}
                recentModels={recentModels}
                recentProjects={recentProjects}
                fallbackModel={currentModel}
                conversationId={selectedId}
                project={currentProject}
                providerPanels={providerPanels}
                openProviderPanels={openProviderPanels}
                filesTabOpen={filesTabOpen}
                gitReviewTabOpen={gitReviewTabOpen}
                subagentsTabOpen={subagentsTabOpen}
                messageAside={messageAside}
                onCloseAside={auxiliaryOnCloseAside}
                tasksTabOpen={tasksTabOpen}
                canCreateSideChat={Boolean(currentConversation)}
                onSelectTab={auxiliaryOnSelectTab}
                onCloseSideChat={auxiliaryOnCloseSideChat}
                onCloseFilesTab={auxiliaryOnCloseFilesTab}
                onCloseGitReviewTab={auxiliaryOnCloseGitReviewTab}
                onCloseTasksTab={auxiliaryOnCloseTasksTab}
                onCloseSubagentsTab={auxiliaryOnCloseSubagentsTab}
                onOpenGitReviewTab={auxiliaryOnOpenGitReviewTab}
                onOpenFilesTab={auxiliaryOnOpenFilesTab}
                onOpenTasksTab={auxiliaryOnOpenTasksTab}
                onOpenSubagentsTab={auxiliaryOnOpenSubagentsTab}
                onOpenProviderPanel={auxiliaryOnOpenProviderPanel}
                onCloseProviderPanel={auxiliaryOnCloseProviderPanel}
                onClosePanel={auxiliaryOnClosePanel}
                onCreateSideChat={chatOnCreateSideChat}
                onAddToChat={setPendingComposerAttachment}
                onAskInSideChat={chatOnCreateSideChat}
                onQuickQuestion={api.restrictedBrowser ? undefined : chatOnQuickQuestion}
                onRunAgent={auxiliaryOnRunAgent}
                pendingSideChatAttachment={pendingSideChatAttachment}
                onPendingSideChatAttachmentConsumed={auxiliaryOnPendingSideChatAttachmentConsumed}
                fileNavigation={fileNavigation}
                onFileNavigationConsumed={auxiliaryOnFileNavigationConsumed}
                onOpenFileReference={chatOnOpenFileReference}
                onFileReferenceAction={chatOnFileReferenceAction}
                onSelectSubagent={auxiliaryOnSelectSubagent}
                onSend={auxiliaryOnSend}
                onImplementPlan={auxiliaryOnImplementPlan}
                questionRequests={auxiliaryQuestionRequests}
                onAnswerQuestion={chatOnAnswerQuestion}
                approvalRequests={auxiliaryApprovalRequests}
                onResolveApproval={chatOnResolveApproval}
                onRunSemaphoreNow={chatOnRunSemaphoreNow}
                onCancelSemaphore={chatOnCancelSemaphore}
                semaphoreResolving={semaphoreResolving}
                onStop={chatOnStop}
                onCompress={chatOnCompress}
                onFork={chatOnFork}
                onRetry={auxiliaryOnRetry}
                onResume={auxiliaryOnResume}
                onCancelQueued={auxiliaryOnCancelQueued}
                onReorderQueued={auxiliaryOnReorderQueued}
                onSteerQueued={auxiliaryOnSteerQueued}
                onChooseModel={chatOnChooseModel}
                onToggleFavorite={chatOnToggleFavorite}
                workMode={null}
                onWorkModeChange={chatOnWorkModeChange}
                onUltraModeChange={chatOnUltraModeChange}
                onGoalAction={auxiliaryOnGoalAction}
                messageDeliveryMode={appState.tuning.messageDeliveryMode}
                defaultPermissionMode={appState.tuning.defaultPermissionMode}
                continuationRepliesEnabled={appState.tuning.continuationRepliesEnabled}
              />
            )}
          </div>
        </div>
      </div>
      <Presence when={!settingsOpen && searchOpen}>{() => (
        <SearchDialog
          conversations={conversations}
          folderColors={appState.folderColors ?? emptyObject}
          running={running}
          approvalPending={approvalPending}
          inputPending={inputPending}
          semaphoreWaiting={sidebarSemaphoreWaiting}
          completedUnseen={completedUnseen}
          onClose={() => setSearchOpen(false)}
          onSelect={async (id, { archived } = {}) => {
            if (archived) {
              await api.archive.restore(id);
              setConversations(await api.conversations.list());
            }
            await selectConversation(id);
          }}
        />
      )}</Presence>
      <Presence when={quickQuestion}>{(quickQuestion) => (
        <QuickQuestionPopover
          key={quickQuestion.id}
          request={quickQuestion}
          models={models}
          onClose={() => setQuickQuestion(null)}
          onForked={(conversation) => {
            setConversations((state) => upsertById(state, conversation).sort(sortByUpdatedAt));
            void selectConversation(conversation.id);
          }}
        />
      )}</Presence>
      <Presence when={welcomeOpen}>{() => (
        <WelcomeDialog
          onClose={() => {
            localPreferences.setItem(welcomeCompletedStorageKey, '1');
            setWelcomeOpen(false);
            sidebarOnSettings(null, 'list');
          }}
        />
      )}</Presence>
      <Presence when={botSettingsTarget}>{(botSettingsTarget) => (
        <BotSettingsDialog
          key={botSettingsTarget}
          bot={bots.find((bot) => bot.id === botSettingsTarget) ?? null}
          models={models}
          pluginPersonalities={appState.pluginCatalog?.personalities ?? []}
          onClose={() => setBotSettingsTarget(null)}
          onSave={async (changes) => {
            await api.bots.update({ id: botSettingsTarget, changes });
            await refreshBots();
          }}
          onSaveInstructions={async (botId, instructions, expectedInstructions) => {
            await api.bots.saveInstructions({ botId, instructions, expectedInstructions });
            await refreshBots();
          }}
          onSaveRoutines={async (botId, routines, expectedRoutines) => {
            await api.bots.saveRoutines({ botId, routines, expectedRoutines });
            await refreshBots();
          }}
          onOpenDirectory={(folderPath) => api.files.open({ folderPath, filePath: '.' })}
          onClearThread={async (botId) => {
            const bot = bots.find((item) => item.id === botId);
            await api.bots.clearThread(botId);
            if (bot) deleteMessageCache([bot.conversationId]);
            await refreshBots();
          }}
          onFullReset={fullResetBot}
          onDeleteBot={deleteBot}
        />
      )}</Presence>
      <Presence when={botImportOpen}>{() => (
        <ImportBotDialog
          onImport={importBot}
          onClose={() => setBotImportOpen(false)}
        />
      )}</Presence>
      <Presence when={visibleError || visibleCurrentConversationError} duration={350}>{(message) => (
        <Overlay
          as="button"
          className="toast"
          type="button"
          onClick={() => {
            if (visibleError) {
              setError('');
              return;
            }
            setConversationErrors((state) => {
              const next = { ...state };
              delete next[selectedId];
              return next;
            });
          }}
        >
          {message}
        </Overlay>
      )}</Presence>
      <McpOverlay
        state={mcpState}
        waitingCount={Object.values(mcpWaiting).filter(Boolean).length}
        capacityWaitingCount={Object.keys(capacityWaiting).length}
        alert={mcpAlert}
        workspaceServers={mcpWorkspaceServers}
        onCloseAlert={() => setMcpAlert(null)}
        onCloseWorkspace={() => setMcpWorkspaceServers(null)}
        onAuthenticate={async (serverKey) => {
          try {
            await api.mcp.authenticate(serverKey);
          } catch (nextError) {
            setError(nextError instanceof Error ? nextError.message : String(nextError));
          }
        }}
        onDisable={async (serverKey) => {
          try {
            await api.mcp.enabled({ serverKey, enabled: false });
            setMcpAlert(advanceMcpAuthAlert);
          } catch (nextError) {
            setError(nextError instanceof Error ? nextError.message : String(nextError));
          }
        }}
        onOpenSettings={() => {
          setMcpAlert(null);
          setMcpWorkspaceServers(null);
          setSettingsContextFolder(null);
          setSettingsInitialView('mcp');
          setSettingsOpen(true);
        }}
      />
    </div>
    </MentionContext.Provider>
  );
}

function upsertById(items, item) {
  const index = items.findIndex((current) => current.id === item.id);
  if (index === -1) return [item, ...items];
  return items.map((current) => (current.id === item.id ? item : current));
}

function sortByUpdatedAt(a, b) {
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
}

function advanceMcpAuthAlert(current) {
  const [server, ...authQueue] = current?.authQueue ?? [];
  if (server) {
    return {
      ...current,
      server,
      authQueue,
    };
  }
  return current?.pendingFailures?.length > 0
    ? { type: 'failure', servers: current.pendingFailures }
    : null;
}
