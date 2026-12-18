---
name: rich-chat-visualization
description: Render callouts, findings, charts, progress bars, diffs, diagrams, equations, referenced file excerpts, tabs, auxiliary panel asides, copyable or hidden text, and message mentions in chat using supported Markdown Directives.
user-invocable: false
---
# Rich Chat Visualization

The application recognizes restricted Markdown Directives in assistant messages. Use them only when the richer presentation improves comprehension or provides a useful copy target. Ordinary prose, tables, code fences, and inline `fileref` directives remain preferable for simple responses.

Use each directive in its documented form. Do not wrap the outer directive in a Markdown code fence. Arbitrary HTML and unknown directives are not rendered as rich components.

## File references

Use the inline `fileref` text directive to reference a real workspace-relative file:

```markdown
See :fileref{path="./src/main/runtime.js" line-from="120" line-to="128"}.
```

- `path` is required. A workspace-relative path can be written as `src/file.js` or `./src/file.js`. Use `../` for a path relative to the parent folder. Use Markdown links for web URLs.
- `line-from` is optional and must be a positive integer.
- `line-to` is optional, requires `line-from`, and must be greater than or equal to it.
- The directive may be written directly or inside an inline code span; both forms render as a file reference. Fenced and indented code blocks remain literal.

## Bot and thread mentions

Use the `mention` directive to mention a bot or a thread by ID:

```markdown
::mention{bot-id="8f2c1d4e-..."}

Ask :mention{thread-id="3b9e7a10-..."} for the migration status.
```

- Use exactly one of `bot-id` or `thread-id`. A bot mention resolves to the bot's main thread.
- It renders as a link showing the bot or thread title and delivers the whole message to the mentioned target. Mention only when the target must act on or know the message.
- Inside inline code or code fences the directive stays literal and is not delivered.

## Message mentions

Use `message-mention` to reply to an earlier user message or to a part of it, like a quoted reply in a messaging app:

```markdown
::message-mention{quote="deploy on friday"}

Friday works, the build is green.
```

- It refers to the closest earlier user message, above the mention, that contains `quote`; without `quote`, to the closest earlier user message.
- It renders as a quoted line that scrolls to the referenced message when clicked. Keep `quote` short and copied verbatim.

## Callouts

Use a `callout` leaf directive as a short visual marker: a few words that name the status, such as `Not tested`, `Blocked by credentials`, `Assumption`, or `Breaking change`. Never put a full sentence or explanation in the label; write it in the following paragraph.

```markdown
::callout[Backup required]{kind="warning"}

Back up the database before running the migration; it rewrites the `orders` table in place.
```

- `kind` is optional and defaults to `info`.
- Supported kinds: `info`, `success`, `warning`, and `danger`.
- The label is required, supports inline Markdown, and should have only a few words.
- The callout has no body. Do not use a bare `::callout` followed by content, and do not use a container `:::callout`; neither renders the following content inside the callout.

Use the inline `callout` text directive, with a single colon, to highlight a short phrase inside a sentence, list item, or table cell:

```markdown
The build passed, but :callout[E2E tests were not run]{kind="warning"}.
```

- It accepts the same `kind` values and renders as a colored inline badge.
- Keep the label to a few words, such as `not run`, `unverified`, or `breaking`; the rest of the sentence carries the explanation.
- A `:callout` alone in its paragraph renders as the block form.

## Charts and progress

Use the `avi-chart` leaf directive for bar, line, pie, or progress charts. Use single quotes around `data` so its JSON can retain double quotes.

```markdown
::avi-chart{type="bar" title="Requests by method" data='[{"label":"GET","value":128},{"label":"POST","value":64}]'}
```

```markdown
::avi-chart{type="progress" title="Release readiness" data='[{"label":"Tests","value":83,"max":100},{"label":"Docs","value":6,"max":8}]'}
```

- `type` is required: `bar`, `line`, `pie`, or `progress`.
- `title` is optional and defaults to `Chart` or `Progress`.
- Supply 1–24 items with short, unique labels.
- `bar`, `line`, and `pie` items require a finite, non-negative `value`.
- `progress` items require finite numbers with `max > 0` and `0 <= value <= max`.
- Preserve the intended item order. Do not use colors, markup, expressions, `NaN`, `Infinity`, negative values, or nested datasets.

## Diffs

Use an `avi-diff` container containing exactly one fenced `diff` code block.

````markdown
:::avi-diff{title="Focused change"}
```diff
@@ -1,2 +1,2 @@
-const enabled = false;
+const enabled = true;
```
:::
````

- `title` is optional and defaults to `Diff`.
- The body must contain exactly one non-empty `diff` fence and no other content.
- Use this for focused excerpts, not entire large patches.

## Mermaid diagrams

Use a `mermaid-diagram` container containing exactly one fenced `mermaid` code block.

````markdown
:::mermaid-diagram
```mermaid
flowchart LR
  User --> Assistant
  Assistant --> Provider
```
:::
````

- Keep diagrams concise and self-contained.
- Do not include links, HTML labels, scripts, event handlers, or external assets.
- Mermaid loads only when needed, uses strict mode, sanitizes the SVG, and shows source fallback if rendering fails.

## LaTeX and KaTeX

Use the `latex` leaf directive for a compact equation and the container directive for a display equation. The leaf directive is still a block and must start on its own line.

```markdown
::latex[E = mc^2]
```

```markdown
:::latex
\frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
:::
```

- KaTeX runs locally with trust disabled and emits HTML plus MathML.
- Do not use HTML, URLs, external resources, or trusted commands in equations.
- Use ordinary prose around equations; do not put `::latex` in the middle of a paragraph.

## File mentions

Use the `avi-file-mention` container directive to display Markdown that points to a real workspace-relative file.

````markdown
:::avi-file-mention{path="./src/main/runtime.js" line-from="120" line-to="128" language="js"}
The relevant implementation contains **Markdown context** and code:

```js
const result = await runner.execute(request);
return result;
```
:::
````

- `path` is required. A workspace-relative path can be written as `src/file.js` or `./src/file.js`. Use `../` for a path relative to the parent folder. Use Markdown links for web URLs.
- `line-from` is optional and must be a positive integer.
- `line-to` is optional, requires `line-from`, and must be greater than or equal to it.
- `language` is optional. If omitted, it is derived from the file extension.
- Include only content actually read from that file and keep line attributes aligned with it.
- Use `:fileref{path="./file.js" line-from="12" line-to="18"}` when the excerpt itself does not need to be visible.

## Tabs

Use an `avi-tabs` container with one `avi-tab` container per tab to show alternative or parallel Markdown content, such as per-platform commands, before/after comparisons, or per-file summaries. The outer container needs more colons than the tabs inside it.

````markdown
::::avi-tabs[Install]{height="320"}
:::avi-tab[Windows]
Run the installer, then:

```powershell
avi --version
```
:::
:::avi-tab[macOS]
::callout[Requires macOS 13+]{kind="info"}

Open the `.dmg` and drag Avi to Applications.
:::
::::
````

- The `avi-tabs` label (or `title`) names the group for accessibility and defaults to `Tabs`.
- Each `avi-tab` label (or `title`) is its tab name; it defaults to `Tab N`.
- Supply 1–12 tabs. Only `avi-tab` containers may appear directly inside `avi-tabs`; any other content invalidates the group.
- Tab bodies render full Markdown recursively, including other directives and nested `avi-tabs` (add colons for each nesting level).
- By default, the panel height matches the tallest tab. `height` is optional, in pixels (1–2000); it fixes the height and scrolls each tab internally.

## Asides

Keep the summary in chat and use an aside for optional Markdown details. Put `::aside-toggle{id=item-01}` in a table cell, inline or on its own line. Define the matching block at the top level of the same message:

```markdown
| Item | Details |
| --- | --- |
| Import | ::aside-toggle{id=item-01} |

::aside{id=item-01}
**Import results**

- 24 rows accepted
- 2 duplicates skipped
::
```

Close the block with `::` on its own line. `:::aside` closed with `:::` also works. Multiple toggles can share one definition. IDs are case-sensitive and local to a message. The body is hidden from the transcript and opens in the auxiliary panel. Copied Markdown includes the body, so never use this to protect sensitive information.

## Hidden text

Use `:secret[example]` inline or `::secret[example]` on its own line. Use a quoted `value` attribute for a single line with Markdown delimiters: `::secret{value="example"}`. For multiple lines, put the value inside a `:::secret` container closed with `:::`.

The value is hidden by default. This is presentation only; the original remains in the chat. Use the Secret Vault for stored credentials and never include Vault values or placeholders in a message.

## Copyable text

Use `avi-copy` for plain text the user is likely to copy as a unit: commands, prompts, messages to send, configuration fragments, or identifiers. Choose the form by the content, not by habit.

For a single line, use the leaf directive with `value`:

```markdown
::avi-copy{label="Command" value="bun run renderer:build"}
```

For anything with more than one line (messages, emails, lists, multi-line commands, or config), use the container directive. Its body is the copied value:

```markdown
:::avi-copy{label="Reply to the client"}
Hi Jessica,

The integration is ready on our side. To start testing we need:

- sandbox credentials;
- the webhook URL.

Best regards,
Gabriel
:::
```

- A leaf directive must fit on one line. A line break inside `value` breaks the directive, and the raw `::avi-copy{...}` source is shown as text. Never put line breaks in `value`; use the container instead.
- `\"` is not an escape inside `value` and also breaks the directive. If the value contains double quotes, wrap it in single quotes (`value='say "hi"'`); if it contains both quote types, use the container.
- Set the title only with the `label` attribute. A `[...]` label is not a title here: on the leaf it becomes the value, and on the container it is copied as part of the body.
- Write the container body exactly as the user should paste it, starting at column 0. It is copied verbatim and is not rendered: `**bold**`, list markers, and code fences become part of the copied text, so do not wrap the body in a code fence.
- The body ends at the first line containing only `:::`, so the copied text cannot contain such a line.
- The directive is a block: it must start on its own line, never in the middle of a sentence.
- `label` is optional, defaults to `Copyable text`, and is limited to 240 characters. The value is required, must not be empty, and is limited to 20,000 characters.
- Do not use this directive for secrets, credentials, hidden reasoning, or sensitive data.

## Findings

Use the `finding` leaf directive as the heading for a prioritized review, security, or audit finding. Put evidence, impact, and recommendation in normal Markdown below it.

```markdown
::finding[Redirects can bypass SSRF protection.]{level="P1"}

**Evidence:** `path:line` or symbol and observed behavior.
**Impact:** realistic consequence and affected users or systems.
**Recommendation:** targeted fix or investigation.
```

- `level` is required: `P0`, `P1`, `P2`, or `P3`.
- The label supports inline Markdown and must remain concise.
- Do not use a container `:::finding`; it is not supported.
- Do not use finding directives for general headings or non-findings.

## Composition and fallbacks

Leaf and container directives must start on their own line. Keep a blank line before and after them. Multiple directives are allowed. Only `aside`, `avi-tabs` and `avi-file-mention` render nested Markdown and directives in their body; other containers treat their body as literal source or ignore it.

The chat renderer normalizes common, unambiguous LLM syntax mistakes, such as using the wrong directive colon count or putting a heading in `label`/`title`. Payload validation remains strict. Incomplete containers, ambiguous structures, invalid paths, levels, kinds, chart data, or oversized content remain ordinary Markdown/text. Content inside code fences is always literal. Never rely on arbitrary HTML, scripts, event handlers, inline styles, external assets, or embedded URLs.
