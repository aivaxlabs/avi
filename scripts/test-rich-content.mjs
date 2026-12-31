import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MentionContext, Message } from '../src/renderer/components/Message.jsx';

function renderMessage(content) {
  const message = createElement(Message, {
    message: {
      id: 'assistant-message',
      role: 'assistant',
      status: 'completed',
      content,
      segments: [],
      attachments: [],
      edits: [],
      continuations: [],
      usage: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:01.000Z',
    },
    modelName: 'Test model',
    workedMessages: [],
    runActive: false,
    questionPending: false,
    showContinuations: false,
    onOpenFileReference() {},
  });
  const value = { bots: [], threads: [], onOpenAside() {} };
  return renderToStaticMarkup(createElement(MentionContext, { value }, message));
}

function renderCrossMessage(attributes) {
  const message = createElement(Message, {
    message: {
      id: 'incoming',
      role: 'user',
      fromAgent: true,
      attachments: [],
      content: `<cross-message ${attributes}>Review complete</cross-message>`,
    },
  });
  const bots = [{ id: 'reviewer', conversationId: 'bot-thread', name: 'Reviewer' }];
  return renderToStaticMarkup(createElement(MentionContext, { value: { bots } }, message));
}

const botMessage = renderCrossMessage('from_thread_id="bot-thread" from_role="bot" from_name="Old title"');
assert.match(botMessage, /Message from bot Reviewer/);
assert.match(botMessage, /blob-avatar/);
assert.doesNotMatch(botMessage, /From thread/);

const botMention = renderCrossMessage('from_thread_id="deleted" from_role="bot" from_name="Ops" mention="true"');
assert.match(botMention, /Mentioned you/);
assert.match(botMention, />Ops</);
assert.doesNotMatch(botMention, /blob-avatar/);

const threadMessage = renderCrossMessage('from_thread_id="other" from_name="Reviewer"');
assert.match(threadMessage, /From thread/);
assert.doesNotMatch(threadMessage, /blob-avatar/);

for (const content of [
  '[Local file](file:///C:/My%20Files/example.txt)',
  ':fileref{path="C:/My Files/example.txt"}',
  ':fileref{path="./example.txt"}',
]) {
  assert.match(renderMessage(content), /file-reference-link/);
}
assert.match(renderMessage('[Local file](file:///C:/My%20Files/example.txt)'), /href="file:\/\/\/C:\/My%20Files\/example.txt"/);
assert.doesNotMatch(renderMessage('[Unsafe](javascript:alert%281%29)'), /href="javascript:/);

const charts = [
  ['bar', 'Requests', '[{"label":"GET","value":12},{"label":"POST","value":8}]'],
  ['line', 'Latency', '[{"label":"Mon","value":10},{"label":"Tue","value":15}]'],
  ['pie', 'Status', '[{"label":"Success","value":90},{"label":"Error","value":10}]'],
];
for (const [type, title, data] of charts) {
  const markup = renderMessage(`::avi-chart{type="${type}" title="${title}" data='${data}'}`);
  assert.match(markup, new RegExp(`rich-chart-${type}`));
  assert.match(markup, /<figcaption>/);
}

const progress = renderMessage('::avi-chart{type="progress" title="Release" data=\'[{"label":"Tests","value":83,"max":100},{"label":"Docs","value":6,"max":8}]\'}');
assert.match(progress, /rich-chart-progress/);
assert.match(progress, /role="progressbar"/);
assert.match(progress, /aria-valuemax="100"/);
assert.match(progress, /aria-valuenow="83"/);
assert.match(progress, />83 \/ 100</);

for (const [kind, expectedClass] of [
  [undefined, 'callout-info'],
  ['success', 'callout-success'],
  ['warning', 'callout-warning'],
  ['danger', 'callout-danger'],
]) {
  const attributes = kind ? `{kind="${kind}"}` : '';
  const markup = renderMessage(`::callout[**Important** operation.]${attributes}`);
  assert.match(markup, new RegExp(`directive-heading callout-heading ${expectedClass}`));
  assert.match(markup, /<strong>Important<\/strong>/);
}

const longCallout = renderMessage(`::callout[${'Long label. '.repeat(40)}]{kind="warning"}\n\nAfter.`);
assert.match(longCallout, /directive-heading callout-heading callout-warning/);
assert.doesNotMatch(longCallout, /::callout/);

const inlineCallout = renderMessage('Build passed, but :callout[**E2E** not run]{kind="warning"} yet.');
assert.match(inlineCallout, /<p>Build passed, but <span class="inline-callout callout-warning">/);
assert.match(inlineCallout, /<strong>E2E<\/strong> not run<\/span><\/span> yet\.<\/p>/);
assert.doesNotMatch(inlineCallout, /directive-heading/);
assert.match(renderMessage('Note :callout[default kind] here.'), /inline-callout callout-info/);
assert.match(renderMessage('Bad :callout[kind]{kind="neutral"} here.'), /:callout\[kind\]/);

const diff = renderMessage([
  ':::avi-diff{title="Focused change"}',
  '```diff',
  '@@ -1 +1 @@',
  '-const oldValue = 1;',
  '+const newValue = 2;',
  '```',
  ':::',
].join('\n'));
assert.match(diff, /class="copyable-panel avi-diff"/);
assert.match(diff, /aria-label="Focused change"/);
assert.match(diff, /avi-diff-line hunk/);
assert.match(diff, /avi-diff-line deleted"><span class="avi-diff-sign">-<\/span><span class="avi-diff-text">const oldValue = 1;/);
assert.match(diff, /avi-diff-line added"><span class="avi-diff-sign">\+<\/span><span class="avi-diff-text">const newValue = 2;/);
assert.match(diff, /<ins>\+1<\/ins><del>-1<\/del>/);

const mermaid = renderMessage([
  ':::mermaid-diagram',
  '```mermaid',
  'flowchart LR',
  '  A --&gt; B',
  '```',
  ':::',
].join('\n'));
assert.match(mermaid, /mermaid-visualization is-loading/);
assert.doesNotMatch(mermaid, /flowchart LR/);

const leafLatex = renderMessage('::latex[E = mc^2]');
assert.match(leafLatex, /latex-visualization is-loading/);
const blockLatex = renderMessage(':::latex\n\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n:::');
assert.match(blockLatex, /latex-visualization is-loading/);

const fileMention = renderMessage([
  ':::avi-file-mention{path="./src/demo.js" line-from="4" line-to="5" language="js"}',
  'This excerpt contains **Markdown** and a list:',
  '',
  '- `const total = 1 < 2;`',
  ':::',
].join('\n'));
assert.match(fileMention, /class="copyable-panel file-mention"/);
assert.match(fileMention, />demo\.js, lines 4-5</);
assert.match(fileMention, /title="Open \.\/src\/demo\.js"/);
assert.match(fileMention, /<strong>Markdown<\/strong>/);
assert.match(fileMention, /<ul>/);
assert.match(fileMention, /<code>const total = 1 &lt; 2;<\/code>/);

const tabs = renderMessage([
  '::::avi-tabs[Comparison]',
  ':::avi-tab[**Before**]',
  'Plain text with a list:',
  '',
  '- item',
  ':::',
  ':::avi-tab{title="After"}',
  '::callout[Nested]{kind="success"}',
  '',
  '```js',
  'const value = 1;',
  '```',
  ':::',
  '::::',
].join('\n'));
assert.match(tabs, /<section class="rich-tabs" aria-label="Comparison">/);
assert.match(tabs, /role="tab" aria-selected="true"[^>]*>Before<\/button>/);
assert.match(tabs, /role="tab" aria-selected="false"[^>]*>After<\/button>/);
assert.equal(tabs.match(/role="tabpanel"/g)?.length, 2);
assert.match(tabs, /<ul>/);
assert.match(tabs, /directive-heading callout-heading callout-success/);
assert.match(tabs, /language-javascript/);
assert.doesNotMatch(tabs, /class="rich-tabs-panels has-height"/);
assert.doesNotMatch(tabs, /:::/);

const fixedTabs = renderMessage('::::avi-tabs{height="240"}\n:::avi-tab\nOne\n:::\n::::');
assert.match(fixedTabs, /class="rich-tabs-panels has-height" style="height:240px"/);
assert.match(fixedTabs, /aria-label="Tabs"/);
assert.match(fixedTabs, />Tab 1<\/button>/);

const invalidInnerTabs = renderMessage([
  ':::::avi-tabs',
  '::::avi-tab[Outer]',
  ':::avi-tabs',
  '::avi-tab[Inner]',
  ':::',
  '::::',
  ':::::',
].join('\n'));
assert.equal(invalidInnerTabs.match(/<section class="rich-tabs"/g)?.length, 1);
assert.match(invalidInnerTabs, /::avi-tab\[Inner\]/);

const deepTabs = renderMessage([
  '::::::avi-tabs',
  ':::::avi-tab[Outer]',
  '::::avi-tabs',
  ':::avi-tab[Inner]',
  'Deep **content**',
  ':::',
  '::::',
  ':::::',
  '::::::',
].join('\n'));
assert.equal(deepTabs.match(/<section class="rich-tabs"/g)?.length, 2);
assert.match(deepTabs, /<strong>content<\/strong>/);

for (const invalidTabs of [
  '::::avi-tabs\nLoose text\n:::avi-tab\nOne\n:::\n::::',
  '::::avi-tabs{height="tall"}\n:::avi-tab\nOne\n:::\n::::',
  '::::avi-tabs{height="0"}\n:::avi-tab\nOne\n:::\n::::',
  ':::avi-tabs\n:::',
  ':::avi-tab[Alone]\nOne\n:::',
]) {
  assert.doesNotMatch(renderMessage(invalidTabs), /rich-tabs|role="tab"/);
}

const copy = renderMessage('::avi-copy{label="API token" value="abc<123"}');
assert.match(copy, /aria-label="API token"/);
assert.match(copy, />Copy</);
assert.match(copy, /abc&lt;123/);

for (const [content, expected] of [
  [':AVI-CHART{type="bar" source=\'[{"label":"GET","value":1}]\' label="Requests"}', /aria-label="Requests"/],
  [':::avi-chart{type="pie" data=\'[{"label":"Yes","value":1}]\'}\n:::', /rich-chart-pie/],
  [':avi-copy{title="Command" source="bun test"}', /aria-label="Command"/],
  [':::avi-copy{label="Command"}\nbun test\n:::', /aria-label="Command"/],
  [':callout{kind="WARNING" label="Careful"}', /callout-warning/],
  [':::callout{kind="success" title="Recovered"}\nIgnored body\n:::', /callout-success/],
  [':latex{value="E = mc^2"}', /latex-visualization/],
  [':avi-file-mention{path=".\\demo.js" source="const demo = 1"}', /class="copyable-panel file-mention"/],
  ['::avi-diff{label="Patch" value="-old\\n+new"}', /aria-label="Patch"/],
  [':::avi-diff\n-old\n+new\n:::', /class="copyable-panel avi-diff"/],
  [':mermaid-diagram{source="flowchart LR; A --&gt; B"}', /mermaid-visualization/],
  [':::mermaid-diagram\nflowchart LR\nA --&gt; B\n:::', /mermaid-visualization/],
]) {
  assert.match(renderMessage(content), expected);
}

const plan = renderMessage('<execution-plan>1. Inspect\n2. Implement</execution-plan>');
assert.match(plan, /class="copyable-panel execution-plan"/);
assert.match(plan, /aria-label="Execution plan"/);
assert.match(plan, /Copy Execution plan/);

const mixed = renderMessage([
  'Before',
  '',
  `::avi-chart{type="bar" data='${charts[0][2]}'}`,
  '',
  'After',
].join('\n'));
assert.match(mixed, /<p>Before<\/p>/);
assert.match(mixed, /rich-chart-bar/);
assert.match(mixed, /<p>After<\/p>/);

const fenced = `\`\`\`markdown\n::avi-copy{value="not rendered"}\n\`\`\``;
assert.match(renderMessage(fenced), /language-markdown/);
assert.doesNotMatch(renderMessage(fenced), /class="copyable-panel"/);

for (const invalid of [
  '::avi-chart{type="area" data=\'[{"label":"A","value":1}]\'}',
  '::avi-chart{type="bar" data="not json"}',
  '::avi-chart{type="bar" data=\'[{"label":"A","value":-1}]\'}',
  '::avi-chart{type="bar" data=\'[{"label":"A","value":1},{"label":"A","value":2}]\'}',
  '::avi-chart{type="progress" data=\'[{"label":"A","value":101,"max":100}]\'}',
  '::avi-chart{type="progress" data=\'[{"label":"A","value":1,"max":0}]\'}',
  '::callout[Unsupported]{kind="neutral"}',
  ':::avi-diff\n```js\n-old\n+new\n```\n:::',
  ':::mermaid-diagram\n```js\nA --> B\n```\n:::',
  ':::avi-file-mention{path="https://example.test/file.js" line-from="1"}\ntext\n:::',
  ':::avi-file-mention{path="./file.js" line-from="4" line-to="2"}\ntext\n:::',
  '::avi-copy{label="Empty"}',
]) {
  const markup = renderMessage(invalid);
  assert.doesNotMatch(markup, /rich-chart|copyable-panel|directive-heading|mermaid-visualization/);
  assert.match(markup, /avi-|callout|mermaid/);
}

assert.doesNotMatch(renderMessage('<script>alert(1)</script>'), /<script>/);
assert.doesNotMatch(renderMessage('::avi-chart{type="bar" data="[]"}'), /rich-chart/);
for (const incomplete of [
  ':::avi-file-mention{path="./file.js"}\nPartial body',
  ':::avi-diff\n```diff\n-old\n+new\n```',
  ':::mermaid-diagram\n```mermaid\nflowchart LR\nA --> B\n```',
  ':::latex\nE = mc^2',
]) {
  const markup = renderMessage(incomplete);
  assert.doesNotMatch(markup, /copyable-panel|mermaid-visualization|latex-visualization/);
  assert.match(markup, /:::/);
}

const mentionMarkup = renderMessage('::message-mention{quote="deploy on friday"}\n\nFriday works.');
assert.match(mentionMarkup, /class="message-mention"[^>]*>.*deploy on friday/);
assert.doesNotMatch(mentionMarkup, /::message-mention/);
assert.match(renderMessage('`::message-mention{quote="x"}`'), /::message-mention/);

const toggle = '::aside-toggle{id=item-01}';
const table = `| Details |\n| --- |\n| ${toggle} |\n| ${toggle} |`;
const details = '::aside{id=item-01}\n**Panel only**\n::';
const chat = renderMessage(`${table}\n\n${details}\n\nAfter`);
assert.equal(chat.match(/<td><button[^>]+title="Open #item-01/g)?.length, 2);
assert.match(chat, /After/);
assert.doesNotMatch(chat, /Panel only|::aside/);
assert.match(renderMessage(toggle), /<em>#item-01<\/em>/);
assert.doesNotMatch(renderMessage(`${toggle}\n\n::aside{id=item-01}\nStill streaming`), /Still streaming/);
assert.match(renderMessage(`\`item\`\n\n\`\`\`md\n${details}\n\`\`\``), /Panel only/);

console.log('Rich content tests passed.');
