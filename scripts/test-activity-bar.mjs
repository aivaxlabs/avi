import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActivityBar } from '../src/renderer/components/ActivityBar.jsx';

const render = (props) => renderToStaticMarkup(React.createElement(ActivityBar, {
  active: 'home',
  onSelect: () => {},
  updateAvailable: false,
  ...props,
}));

const defaultMarkup = render();
assert.doesNotMatch(defaultMarkup, /activity-count-badge/);

const zeroMarkup = render({ counts: { home: 0 } });
assert.doesNotMatch(zeroMarkup, /activity-count-badge/);

const positiveMarkup = render({ counts: { home: 4 } });
assert.match(positiveMarkup, /aria-label="Home, 4 chats need attention or review"/);
assert.match(positiveMarkup, /title="Home, 4 chats need attention or review"/);
assert.match(positiveMarkup, /class="activity-count-badge"[^>]*>4<\/span>/);

const cappedMarkup = render({ counts: { home: 120 } });
assert.match(cappedMarkup, /aria-label="Home, 120 chats need attention or review"/);
assert.match(cappedMarkup, /title="Home, 120 chats need attention or review"/);
assert.match(cappedMarkup, /class="activity-count-badge"[^>]*>99\+<\/span>/);

const overviewMarkup = render({ active: 'overview', counts: { home: 2 } });
assert.match(overviewMarkup, /aria-label="Tasks overview" aria-current="page"/);
assert.match(overviewMarkup, /aria-label="Home, 2 chats need attention or review"/);
assert.doesNotMatch(overviewMarkup, /aria-label="Inbox/);

const updatedSettingsMarkup = render({ updateAvailable: true });
assert.match(updatedSettingsMarkup, /aria-label="Settings, update available"/);
assert.match(updatedSettingsMarkup, /class="activity-update-badge"/);

const selectedMarkup = render({ active: 'settings' });
assert.match(selectedMarkup, /aria-label="Settings" aria-current="page"/);

const activityLabels = [...defaultMarkup.matchAll(/aria-label="([^"]+)"/g)].map((match) => match[1]);
assert.deepEqual(activityLabels, ['Main navigation', 'Home', 'Tasks overview', 'Folders', 'Scheduled jobs', 'Secret Vault', 'Profiles', 'Settings']);
assert.match(render({ active: 'scheduled-jobs' }), /aria-label="Scheduled jobs" aria-current="page"/);

const appSource = readFileSync(new URL('../src/renderer/App.jsx', import.meta.url), 'utf8');
const countsStart = appSource.indexOf('  const activityCounts = useMemo(() => ({');
const countsEnd = appSource.indexOf('  }), [conversations, approvalPending, inputPending, completedUnseen]);', countsStart);
assert.ok(countsStart >= 0 && countsEnd > countsStart, 'App should derive ActivityBar counts in a memo.');
const deriveCounts = new Function(
  'conversations', 'approvalPending', 'inputPending', 'completedUnseen',
  `return ${appSource.slice(countsStart).slice(0, countsEnd - countsStart).replace('  const activityCounts = useMemo(() => ', '')}});`,
);
const conversations = [
  { id: 'approval' },
  { id: 'input' },
  { id: 'blocked', workStatus: 'blocked' },
  { id: 'attention', needsAttention: true },
  { id: 'completed' },
  { id: 'running-only', running: true },
  { id: 'semaphore-only', semaphoreWaiting: true },
  { id: 'ordinary' },
];
const counts = deriveCounts(
  conversations,
  { approval: true },
  { input: true },
  { completed: true },
);
assert.deepEqual(counts, { home: 5 });

console.log('activity bar tests passed');
