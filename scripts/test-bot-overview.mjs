import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({ appType: 'custom', server: { middlewareMode: true } });
try {
  const { AuxiliaryPanel } = await vite.ssrLoadModule('/src/renderer/components/AuxiliaryPanel.jsx');
  const { OrchestrationPage } = await vite.ssrLoadModule('/src/renderer/components/OrchestrationPage.jsx');
  const { ChatView } = await vite.ssrLoadModule('/src/renderer/components/ChatView.jsx');
  const { MarkdownSegment } = await vite.ssrLoadModule('/src/renderer/components/Message.jsx');

  const activity = [
    {
      id: 'act-1',
      title: 'Audited payment webhook',
      description: [
        '::finding[Payment status]{level="P1"}',
        '',
        '::callout[Review required]{kind="warning"}',
        '',
        '::avi-chart{type="bar" title="Requests" data=\'[{"label":"GET","value":12}]\'}',
        '',
        '::finding[Unsupported]{level="P9"}',
        '',
        '<script>alert(1)</script>',
        '',
        '[Documentation](https://example.com)',
      ].join('\n'),
      category: 'discovery',
      createdAt: '2026-09-04T14:00:00Z',
    },
    {
      id: 'act-2',
      title: 'Finished weekly cleanup',
      description: 'Removed stale temporary artifacts.',
      category: 'completed',
      createdAt: '2026-09-04T16:00:00Z',
    },
  ];
  const props = {
    sideChats: [],
    subagents: [],
    bots: [{ id: 'bot-1', name: 'Acme bot' }],
    botDataByBot: { 'bot-1': { activity, errors: { activity: null }, error: null } },
    botQueueTabOpen: true,
    selectedBotId: 'bot-1',
    activeTab: 'bot-queue',
    visibleMessagesByConversation: {},
    historyPagesByConversation: {},
    visibleRunning: {},
    models: [],
    favorites: [],
    recentModels: [],
    recentProjects: [],
  };
  const render = (overrides = {}) => renderToStaticMarkup(React.createElement(AuxiliaryPanel, { ...props, ...overrides }));

  const markup = render();
  assert.match(markup, /aria-label="Bot activity"/);
  assert.match(markup, /Search Activity/);
  assert.match(markup, /Audited payment webhook/);
  assert.match(markup, /Finished weekly cleanup/);
  assert.ok(markup.indexOf('Finished weekly cleanup') < markup.indexOf('Audited payment webhook'));
  assert.doesNotMatch(markup, /bot-work-tabs|bot-inbox-list|Your Inbox is empty/);
  assert.match(markup, /finding-heading finding-p1/);
  assert.match(markup, /callout-heading callout-warning/);
  assert.match(markup, /rich-chart-bar/);
  assert.match(markup, /::finding\[Unsupported\]/);
  assert.doesNotMatch(markup, /<script>/);
  assert.match(markup, /href="https:\/\/example.com"/);

  assert.match(render({ botsLoading: true }), /Loading bots/);
  assert.doesNotMatch(render({ botsLoading: true, bots: [] }), /No bots/);
  assert.match(render({ bots: [] }), /No bots/);
  assert.match(render({ botDataByBot: { 'bot-1': { activity: [], errors: { activity: null }, error: null } } }), /No activity yet/);
  const failed = render({ botDataByBot: { 'bot-1': { activity: [], errors: { activity: 'Invalid diary.json' }, error: 'Invalid diary.json' } } });
  assert.doesNotMatch(failed, /No activity yet/);
  assert.match(failed, /role="alert"[\s\S]*<details[\s\S]*Invalid diary\.json/);

  const activityContent = renderToStaticMarkup(React.createElement(MarkdownSegment, { text: activity[0].description, finalized: true }));
  assert.match(activityContent, /finding-heading finding-p1/);
  assert.match(activityContent, /rich-chart-bar/);
  const panelSource = readFileSync(new URL('../src/renderer/components/AuxiliaryPanel.jsx', import.meta.url), 'utf8');
  assert.match(panelSource, /<MarkdownSegment text=\{entry\.description\} finalized \/>/);
  assert.doesNotMatch(panelSource, /ReactMarkdown|botWorkMarkdownComponents/);

  const dashboard = renderToStaticMarkup(React.createElement(OrchestrationPage, { models: [], onOpenThread: () => {} }));
  assert.match(dashboard, /<h1>Tasks overview<\/h1>/);
  assert.match(dashboard, /role="tab" aria-selected="true">Tasks overview<\/button>/);
  assert.match(dashboard, /role="tab" aria-selected="false">Models summary<\/button>/);
  assert.doesNotMatch(dashboard, /orchestration-inbox|Inbox/);

  // Bot chat Focused / Agentic TabStrip rendering below bot avatar
  const botChatProps = {
    botMode: true,
    avatar: { name: 'bot-1', state: 'idle' },
    botChatView: 'focused',
    onBotChatViewChange: () => {},
    currentConversation: { id: 'conv-bot-1', isBot: true, title: 'Acme bot' },
    currentMessages: [],
    messagesLoaded: true,
    currentModel: 'openai:gpt-5',
    currentProject: null,
    models: [{ id: 'openai:gpt-5', label: 'GPT-5', reasoning: [], capabilities: {}, context: { input: 128000 } }],
    favorites: [],
    recentModels: [],
    recentProjects: [],
    isRunning: false,
    onSend: () => {},
  };
  const focusedChatMarkup = renderToStaticMarkup(React.createElement(ChatView, botChatProps));
  assert.match(focusedChatMarkup, /class="chat-area[^"]*has-bot-view-tabs[^"]*"/);
  assert.match(focusedChatMarkup, /class="chat-area[^"]*focused-chat[^"]*"/);
  assert.match(focusedChatMarkup, /class="bot-view-tabs" role="tablist" aria-label="Bot chat view"/);
  assert.match(focusedChatMarkup, /id="bot-view-tab-focused"[^>]*role="tab"[^>]*aria-selected="true"[^>]*>Focused<\/button>/);
  assert.match(focusedChatMarkup, /id="bot-view-tab-agentic"[^>]*role="tab"[^>]*aria-selected="false"[^>]*>Agentic<\/button>/);

  const agenticChatMarkup = renderToStaticMarkup(React.createElement(ChatView, { ...botChatProps, botChatView: 'agentic' }));
  assert.doesNotMatch(agenticChatMarkup, /class="chat-area[^"]*focused-chat[^"]*"/);
  assert.match(agenticChatMarkup, /id="bot-view-tab-focused"[^>]*aria-selected="false"/);
  assert.match(agenticChatMarkup, /id="bot-view-tab-agentic"[^>]*aria-selected="true"/);

  const normalChatMarkup = renderToStaticMarkup(React.createElement(ChatView, {
    ...botChatProps,
    botMode: false,
    avatar: null,
    botChatView: null,
    onBotChatViewChange: null,
    currentConversation: { id: 'conv-user-1', isBot: false, title: 'Normal chat' },
  }));
  assert.doesNotMatch(normalChatMarkup, /bot-view-tabs/);

  const overviewSource = readFileSync(new URL('../src/main/overview-core.js', import.meta.url), 'utf8');
  const taskFilter = overviewSource.match(/const conversations = allConversations\s*\.filter\((\(conversation\) => [^;]+)\);/);
  assert.ok(taskFilter, 'Overview filters task histories before classification');

  console.log('bot overview, activity panel, and Focused/Agentic TabStrip tests passed');
} finally {
  await vite.close();
}
