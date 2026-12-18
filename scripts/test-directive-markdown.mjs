import assert from 'node:assert/strict';
import { directivesToMarkdown } from '../src/shared/directive-markdown.js';

const toggle = '::aside-toggle{id=item-01}';
assert.equal(directivesToMarkdown(toggle), '*#item-01*');
assert.equal(directivesToMarkdown(`| ${toggle} | \`${toggle}\` |`), `| *#item-01* | \`${toggle}\` |`);
for (const fence of ['::', ':::']) {
  const block = `${fence}aside{id="item-01"}\n**Body**\n\n::callout[Note]\n${fence}`;
  assert.equal(directivesToMarkdown(block), '# item-01\n\n**Body**\n\n> **Note**');
  const example = `~~~md\n${block}\n~~~`;
  assert.equal(directivesToMarkdown(example), example);
}

const markdown = directivesToMarkdown([
  '::mention{thread-id="12345678-abcd"}',
  '::message-mention{quote="deploy on friday"}',
  '::callout[Important]{kind="warning"}',
  '::avi-chart{type="bar" title="Requests" data=\'[{"label":"GET","value":12}]\'}',
  '```markdown',
  '::avi-copy{value="keep literal in code"}',
  '```',
].join('\n\n'));

assert.match(markdown, /@12345678-abcd/);
assert.match(markdown, /> deploy on friday/);
assert.match(markdown, /> \*\*Important\*\*/);
assert.match(markdown, /\*\*Requests\*\*/);
assert.match(markdown, /GET: 12/);
assert.match(markdown, /::avi-copy\{value="keep literal in code"\}/);
assert.doesNotMatch(markdown, /::callout|::avi-chart/);

// Inline directives in prose, inline code spans, tilde fences, and ordinary colons
const inlineSample = [
  'Ping :mention{bot-id="helper"} about :fileref{path="src/app.js"} and :latex{value="x^2"} :callout[Note].',
  'Keep `:mention{bot-id="helper"}` and ``:callout[literal]`` untouched.',
  'Normal colons: http://example.com 12:30 std::vector :unknown[keep] foo:mention{bot-id="x"}.',
  '~~~markdown',
  ':mention{bot-id="inside-tilde"}',
  '::callout[Inside tilde]',
  '~~~',
].join('\n');

const inlineResult = directivesToMarkdown(inlineSample);
assert.match(inlineResult, /Ping @helper about \[src\/app\.js\]\(file:\/\/src\/app\.js\) and \$x\^2\$ > \*\*Note\*\*\./);
assert.match(inlineResult, /`:mention\{bot-id="helper"\}`/);
assert.match(inlineResult, /``:callout\[literal\]``/);
assert.match(inlineResult, /http:\/\/example\.com 12:30 std::vector :unknown\[keep\] foo:mention\{bot-id="x"\}\./);
assert.match(inlineResult, /:mention\{bot-id="inside-tilde"\}/);
assert.match(inlineResult, /::callout\[Inside tilde\]/);

// Findings, file mentions, copy, latex container, charts with max/invalid JSON
assert.equal(
  directivesToMarkdown('::finding[Auth bypass]{level="p1"}'),
  '> **P1: Auth bypass**',
);
assert.equal(
  directivesToMarkdown('::finding[Invalid]{level="P9"}'),
  '::finding[Invalid]{level="P9"}',
);
assert.equal(
  directivesToMarkdown('::avi-file-mention{path="docs/Api guide.md"}'),
  '[docs/Api guide.md](file://docs/Api%20guide.md)',
);
assert.equal(
  directivesToMarkdown('::avi-copy{value="npm run build"}'),
  'npm run build',
);
assert.equal(
  directivesToMarkdown(':::avi-copy\nline 1\nline 2\n:::'),
  'line 1\nline 2',
);
assert.equal(
  directivesToMarkdown(':::latex\nE = mc^2\n:::'),
  '$$\nE = mc^2\n$$',
);
assert.equal(
  directivesToMarkdown('::avi-chart{type="progress" title="Progress" data=\'[{"label":"Done","value":3,"max":5}]\'}'),
  '**Progress**\n\n- Done: 3 / 5',
);
assert.equal(
  directivesToMarkdown('::avi-chart{type="bar" data="not-json"}'),
  '::avi-chart{type="bar" data="not-json"}',
);

// Mermaid and diff containers (both fenced and plain body, plus ::: inside code fence)
assert.equal(
  directivesToMarkdown(':::mermaid-diagram\n```mermaid\ngraph TD\n  A --> B\n```\n:::'),
  '\n```mermaid\ngraph TD\n  A --> B\n```',
);
assert.equal(
  directivesToMarkdown(':::avi-diff\n-old\n+new\n:::'),
  '\n```diff\n-old\n+new\n```',
);
assert.equal(
  directivesToMarkdown(':::mermaid-diagram\n```mermaid\nA["text"]\n:::\n```\n:::'),
  '\n```mermaid\nA["text"]\n:::\n```',
);

// Nested avi-tabs with explicit :::: and reused ::: colons, plus directives inside tabs
assert.equal(
  directivesToMarkdown([
    '::::avi-tabs',
    ':::avi-tab[First]',
    'See :mention{bot-id="ops"}',
    ':::',
    ':::avi-tab{title="Second"}',
    'Plain body',
    ':::',
    '::::',
  ].join('\n')),
  '### First\n\nSee @ops\n\n### Second\n\nPlain body',
);
assert.equal(
  directivesToMarkdown([
    ':::avi-tabs',
    ':::avi-tab[Alpha]',
    'Alpha content',
    ':::',
    ':::avi-tab[Beta]',
    'Beta content',
    ':::',
    ':::',
  ].join('\n')),
  '### Alpha\n\nAlpha content\n\n### Beta\n\nBeta content',
);

// Escaped quotes & embedded braces in attributes, plus unclosed container preservation
assert.equal(
  directivesToMarkdown('::message-mention{quote="say \\"hi\\"}"}'),
  '> say "hi"}',
);
assert.equal(
  directivesToMarkdown(':::callout\nstill here\n:mention{bot-id="after"}'),
  ':::callout\nstill here\n@after',
);

console.log('Directive Markdown tests passed.');
