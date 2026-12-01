import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Sidebar } from '../src/renderer/components/Sidebar.jsx';

globalThis.window = {
  localStorage: {
    getItem: () => 'folder',
  },
};

const bot = {
  id: 'important-bot',
  conversationId: 'important-thread',
  name: 'Important bot',
  running: true,
  scheduleState: 'working',
  importantUnreadCount: 3,
};
const props = {
  conversations: [],
  bots: [bot],
  selectedId: null,
  running: {},
  completedUnseen: {},
  approvalPending: {},
  inputPending: {},
  onNewChat: () => {},
  onQuickChat: () => {},
  onSelect: () => {},
  onSelectBot: () => {},
  onBotSettings: () => {},
  onDeleteBot: () => {},
  onActivateBot: () => {},
  onSearch: () => {},
  onOpenOrchestration: () => {},
  onFork: () => {},
  onArchive: () => {},
  onOpenProject: () => {},
  onOpenTerminal: () => {},
  onCopyPath: () => {},
  onCopyThreadId: () => {},
  onSettings: () => {},
  collapsed: false,
  orchestrationOpen: false,
  onToggleCollapsed: () => {},
  homePath: 'C:\\Users\\test',
};

const markup = renderToStaticMarkup(React.createElement(Sidebar, props));
const badgeMarkup = markup.slice(markup.indexOf('Important bot'));
assert.match(badgeMarkup, /title="Important unread messages"/);
assert.match(badgeMarkup, /aria-label="3 important unread messages"/);
assert.match(badgeMarkup, />3<\/span>/);
assert.doesNotMatch(badgeMarkup, /run-spinner/);
assert.doesNotMatch(
  renderToStaticMarkup(React.createElement(Sidebar, { ...props, bots: [{ ...bot, importantUnreadCount: 0 }] })),
  /Important unread messages/,
);
console.log('Important bot badge tests passed.');
