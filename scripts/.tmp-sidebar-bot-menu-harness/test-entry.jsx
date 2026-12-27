import React, { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ImportBotDialog } from '../../src/renderer/components/ImportBotDialog.jsx';
import { Presence } from '../../src/renderer/components/Overlay.jsx';
import { Sidebar } from '../../src/renderer/components/Sidebar.jsx';

window.chatApp = {
  restrictedBrowser: false,
  headless: false,
  chat: { statistics: async () => ({ cost: null }) },
};

const harness = {
  activationCalls: [],
  newBotCalls: [],
  importBotCalls: [],
  importCalls: [],
  snoozeBotsCalls: [],
  importBehavior: 'resolve',
  pendingImport: null,
  setBots: null,
};
window.__harness = harness;

const fixtureBots = [{
  id: 'bot-1',
  conversationId: 'bot-conversation-1',
  name: 'Release bot',
  iconSeed: 'release-bot',
  enabled: true,
  running: false,
  scheduleState: 'active',
  routines: [{ id: 'triage', name: 'Triage failures', cron: '0 9 * * 1-5', prompt: 'Triage.', enabled: true }],
  routinesErrors: [],
}, {
  id: 'bot-2',
  conversationId: 'bot-conversation-2',
  name: 'Sleeping bot',
  iconSeed: 'sleeping-bot',
  enabled: false,
  running: false,
  scheduleState: 'disabled',
  routines: [],
  routinesErrors: [],
}];

function TestApp() {
  const [bots, setBots] = useState(fixtureBots);
  const [importOpen, setImportOpen] = useState(false);

  useLayoutEffect(() => {
    harness.setBots = setBots;
  }, [setBots]);

  function recordActiveElement(target) {
    const active = document.activeElement;
    target.push({
      activeElement: active?.getAttribute?.('aria-label') ?? active?.textContent?.trim() ?? '',
    });
  }

  return (
    <>
      <Sidebar
        conversations={[]}
        bots={bots}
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
        onNewBot={() => recordActiveElement(harness.newBotCalls)}
        onImportBot={() => {
          recordActiveElement(harness.importBotCalls);
          setImportOpen(true);
        }}
        onSnoozeBots={(options) => harness.snoozeBotsCalls.push(options)}
        onBotSettings={() => {}}
        onDeleteBot={() => {}}
        onActivateBot={(botId) => harness.activationCalls.push({ botId })}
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
      <Presence when={importOpen}>{() => (
        <ImportBotDialog
          onImport={async (response) => {
            harness.importCalls.push(response);
            harness.pendingImport = null;
            if (harness.importBehavior === 'reject') throw new Error('Import failed');
            if (harness.importBehavior === 'pending') {
              return new Promise((resolve, reject) => {
                harness.pendingImport = { resolve, reject };
              });
            }
            return undefined;
          }}
          onClose={() => setImportOpen(false)}
        />
      )}</Presence>
    </>
  );
}

createRoot(document.getElementById('root')).render(<TestApp />);
