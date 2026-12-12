import React, { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Sidebar } from '../../src/renderer/components/Sidebar.jsx';

function TestApp() {
  const activationCalls = useRef([]);

  window.__harness = { activationCalls: activationCalls.current };

  return (
    <Sidebar
      conversations={[]}
      bots={[{
        id: 'bot-1',
        conversationId: 'bot-conversation-1',
        name: 'Release bot',
        iconSeed: 'release-bot',
        enabled: true,
        running: false,
        scheduleState: 'active',
        routines: [{ id: 'triage', name: 'Triage failures', cron: '0 9 * * 1-5', prompt: 'Triage.', enabled: true }],
        routinesErrors: [],
      }]}
      models={[]}
      selectedId={null}
      running={{}}
      runStartedAt={{}}
      completedUnseen={{}}
      approvalPending={{}}
      inputPending={{}}
      semaphoreWaiting={{}}
      collapsed={false}
      orchestrationOpen={false}
      homePath="/home/test"
      chatTags={[]}
      folderColors={{}}
      onNewChat={() => {}}
      onQuickChat={() => {}}
      onSelect={() => {}}
      onSelectBot={() => {}}
      onBotSettings={() => {}}
      onDeleteBot={() => {}}
      onActivateBot={(botId) => activationCalls.current.push({ botId })}
      onSnoozeBot={() => {}}
      onSearch={() => {}}
      onOpenOrchestration={() => {}}
      onFork={() => {}}
      onArchive={() => {}}
      onOpenProject={() => {}}
      onOpenTerminal={() => {}}
      onCopyPath={() => {}}
      onCopyThreadId={() => {}}
      onSettings={() => {}}
      onSetConversationTags={() => {}}
      onSetFolderColor={() => {}}
      onSaveChatTags={() => {}}
      onToggleCollapsed={() => {}}
    />
  );
}

createRoot(document.getElementById('root')).render(<TestApp />);
