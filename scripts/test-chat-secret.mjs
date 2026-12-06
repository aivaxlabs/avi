import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownSegment } from '../src/renderer/components/Message.jsx';
import { SecretMessageScope } from '../src/renderer/components/ChatSecret.jsx';

const render = (text) => renderToStaticMarkup(createElement(
  SecretMessageScope,
  null,
  createElement(MarkdownSegment, { text, finalized: true }),
));

for (const { markdown, value, tag } of [
  { markdown: 'Before :secret[mock-inline-value] after.', value: 'mock-inline-value', tag: 'span' },
  { markdown: '::secret[mock-leaf-value]', value: 'mock-leaf-value', tag: 'div' },
  { markdown: '::secret{value="mock-value-[]"}', value: 'mock-value-[]', tag: 'div' },
  { markdown: ':::secret\nmock-first-line\nmock-second-line\n:::', value: 'mock-first-line', tag: 'div' },
]) {
  const markup = render(markdown);
  assert.match(markup, new RegExp(`<${tag} class="chat-secret`));
  assert.match(markup, />Copy<\/button>/);
  assert.match(markup, />View<\/button>/);
  assert.match(markup, /aria-haspopup="menu"/);
  assert.ok(!markup.includes(value));
}

const literal = render('```markdown\n::secret[example-only]\n```');
assert.doesNotMatch(literal, /class="chat-secret/);
assert.match(literal, /::secret\[example-only\]/);
console.log('Chat secret rendering passed');
