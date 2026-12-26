# Context management

Avi separates customization into six primitives:

| Need | Use |
|---|---|
| Durable rules | Instruction |
| A reusable procedure selected for a task | Workflow |
| Specialized knowledge with references or assets | Skill |
| A delegated task run with its own model and instructions | Specialized agent |
| Live tools or data from another process or service | MCP |
| A trusted install-wide JavaScript extension | Plugin |

Plan, Goal, Ultra, and generic sub-agents are runtime features, not context file types. Plugins are trusted executable extensions, not Markdown context files.

## Scopes and locations

- Installation context: `$AVI/context`;
- Global user context: `$HOME/.agents`;
- Workspace context: `$PWD` and supported nested `.agents` directories.

Use `AGENTS.md` for instructions shared by every full chat, `BOTS.md` for instructions exclusive to bot threads, `.agents/workflows/*.md` for workflows, `.agents/skills/<name>/SKILL.md` for skills, `.agents/agents/<name>.md` for specialized agents, and `.agents/mcpconfig.json` for global or exact-folder MCP configuration. Projects may centralize qualified instruction files as `.agents/AGENTS.<subject>.md`.

Runtime authority is ordered as: Avi system/runtime instructions, the direct user request, applicable project instructions, then repository conventions. Dynamic prompt roots are assembled installation → global → workspace. For duplicate skill or workflow command names, command lookup gives workspace precedence over global, installation, and registered plugin context.

Full chat uses short working instructions and encourages concise private reasoning. Agents should still explore uncertainty and run necessary checks. This is not a reply style: user requests, personality, and verbosity still guide what users see. The base prompt summarizes available chat directives and points to the built-in `rich-chat-visualization` skill for full syntax and examples.

Full-chat instructions bias agents toward completing clear action requests, making reasonable scoped assumptions, and finishing safe preparatory work before asking for input or approval. If an applicable skill or project instruction causes a pause, confirmation request, incomplete result, or change of direction, the agent must identify the exact file and rule and distinguish that requirement from its own interpretation.

## Instructions

Avi recommends `AGENTS.md` for general instructions and also recognizes compatible AGENTS/MEMORY variants, `CLAUDE.md`, `GEMINI.md`, `*.instructions.md`, and `*.agents.md`. `BOTS.md` follows the same root and nested discovery rules, but is only included in bot-thread context. Its body, path, and description are excluded from ordinary threads, side chats, sub-agents, and Quick Chat.

Instructions at the workspace root, directly under its `.agents` directory, or directly under `.agents/.user-private` are injected by default. Directly linked directories in the workspace (including Windows junctions) are also workspace instruction roots: the same rules apply within each linked directory. For any discovered instruction file, including `AGENTS.md`, `MEMORY.md`, and their variants, `embeddable: false` keeps it on demand regardless of location: the catalog lists its path and description, but Avi does not inject its body. Ordinary child directories and links deeper in the tree do not become instruction roots; their nested instructions appear by path and description and must be read by the agent when relevant. Paths remain relative to the active workspace. This does not change skill or workflow availability or selection, or global and plugin scope. Context management can list `BOTS.md` for administration even though normal conversation prompts cannot see it.

`/init` generates `AGENTS.CodeMap.md` at the workspace root for projects with code. It lists technologies, folders, rules, and reusable code, one item per line. New maps use `embeddable: true`. In full chat, Avi flags expired maps after their last valid day (`valid-until`, UTC), even if you set `embeddable: false`. See [Initialize project context](Setup%20folders%20and%20initialize%20context.md#initialize-the-project-with-init).

Avi does not implement `applyTo` matching or automatic semantic merging of nested instructions.

## Skills and workflows

Skill and workflow bodies are not embedded into the catalog. Type `$` to select a skill and `/` to select a workflow or Avi action. The accompanying user message provides the concrete task.

There is no argument schema, placeholder expansion, or automatic model selection in frontmatter. Plugin parameters are JavaScript contract fields, not workflow or skill frontmatter.

Recognized metadata includes `name` or `title`, `description`, `user-invocable: false`, and `embeddable: false`. `user-invocable: false` only hides a skill or workflow from the composer selector; it remains available to the model. Fields such as `tools`, `model`, `agent`, `hooks`, and `tags` do not control skill or workflow behavior.

## Specialized agents

A specialized agent combines a model and an instruction for one task, such as reviewing, auditing, verifying, or analyzing something. Each agent is one file in `.agents/agents/<id>.md`, where the file name is its id:

```markdown
---
name: Review Agent
description: Specialized agent for code review
model: claude-opus-5.5
reasoning-effort: xhigh
user-invocable: false
---
You are a review agent...
```

- `model` matches a configured model by qualified id (`provider:model`), then provider model id, then display name. Empty uses the invoking agent's model.
- `reasoning-effort` must be supported by that model. Empty keeps the invoking effort when the model supports it.
- `user-invocable: false` hides the agent from the `/` picker; it stays available to the model.

The body is not read like a workflow or skill. The catalog lists each agent's id, name, and description under **Specialized agents** with a hint to delegate through `invoke_specialized_agent`. That tool, shown as **Specialized Agent**, runs the agent as an isolated child thread with the agent's model, effort, and body as system instructions, and returns immediately. The agent shares the invoking workspace context (instructions, skills, workflows, MCP servers, and other specialized agents) and its final response returns as a **Specialized Agent report**. The tool is available to normal threads, Quick Chat windows, bot main threads, Fusion leads, and specialized agents themselves, only when at least one agent exists. A Fusion lead keeps it alongside `dispatch_sidekick` for fixed-role work such as an independent review; the specialized child runs its own model and is not a sidekick. Specialized agents may also call `chat_spawn_subagent`; nesting is limited to four specialized agent levels. Workspace agents take precedence over global, plugin, and installation agents with the same id.

Select `/create-agent` in the composer for a guided setup that chooses the scope, model, and reasoning effort, writes the agent instruction, and validates discovery.

## Plugins

Plugins are trusted single-file ESM `.js` extensions loaded from `~/.aivax/plugins` at startup. They can materialize managed context under `~/.aivax/plugins/.avi` (shown as `$HOME/.aivax/plugins/<plugin-id>`), but can also contribute executable tools and providers, MCP descriptors, declarative panels, themes, and personalities. They run with Avi main-process privileges and are not sandboxed.

See [Plugins](Plugins.md) for the complete contract, security model, contribution examples, installation behavior, and troubleshooting.

## Dynamic runtime context

Depending on the turn, Avi may inject personality, response verbosity, memory guidance, MCP server instructions, Plan/Goal/Ultra contracts, the Ultra map (`<ultra_map>`, orchestrator only) and team context (`<ultra_context>`), Tasks, the orchestration team, current-thread identity, and environment information.

Memory guidance depends on AIVAX Memory. When it is enabled, agents are told to use the memory tools. Otherwise, outside Plan mode and while **Settings → Tuning → Memory → Default memory instructions** is enabled (the default), agents are told to keep memory in `MEMORY.md` files: global knowledge (preferences, environment, lessons not tied to a codebase) in `$HOME/.agents/MEMORY.md`, and project knowledge in `MEMORY.md` at the workspace root (omitted when the workspace is the home folder). Both files are injected by default. If either has `embeddable: false`, the agent reads it from the catalog only when it needs to use or update it. Agents pick one file by scope without duplicating facts, create it when missing, and keep it under about 100 lines by updating existing entries rather than appending. Bots keep their own `MEMORY.md` rules. When a tool edits an instruction file such as `MEMORY.md` or `AGENTS.md`, Avi clears its context caches so the next request sees the new content.

A Quick Chat window receives the same discovered instruction files, skills, workflows, and MCP instructions as a thread in its selected directory, plus the built-in Quick Chat prompt and **Settings → Tuning → Quick Chat instructions**. Headless `quick_chat_invoke` and Quick questions do not receive discovered instruction files. The Ultra scout and Pursuit Creative Scout are exceptions: both receive the thread's discovered instructions and use the same read-only tools.

Goal preparation, both scouts, and the proposals and comparison in Ultra share the normal embedded instructions and the full discovery catalog (including nested skills, workflows and specialized agents). The planning prompt lists tool names and descriptions, grouping MCP tools by server. This can increase input tokens and connects enabled passive MCP servers for discovery. The catalog does not make these tools callable. Goal preparation, proposals and comparison have no tools.

## Context management UI

Open **Folders → Global or a working folder → Context** from the Activity Bar. Global inspects `~/.agents`; a working folder inspects its own context. **Settings → Context** remains available for the complete context-scope list, including plugin context. Each scope shows Instructions, Skills, and Workflows in separate tabs with item counts; every item lists its title, description, and approximate token count. A subdued relative file path appears after the title, relative to the selected context root (`~/.agents` for Global). Nested skills are grouped beneath their nearest parent skill in collapsible Sub-skills sections.

Use the search field to filter the current tab by title, description, or path; matching nested skills are shown as a flat list. The sort menu offers **Default** (directory depth, then larger token size first), **Token size**, **Created at (desc)**, **Created at (asc)**, **A-Z**, and **Z-A**. Creation dates come from the file system.

The **+** button beside the **...** menu asks for a name and creates a templated item in the scope's `.agents` directory: `AGENTS.<Name>.md` for instructions, `skills/<name>/SKILL.md` for skills, `workflows/<name>.md` for workflows, and `agents/<name>.md` for specialized agents in the **Agents** tab. Existing files are never overwritten. Installation and plugin context is read-only, so **+** is hidden there.

**Refine** in the page header reviews the current tab, or the whole context of the scope, with [AIVAX Instruction Refinement](https://docs.aivax.net/docs/data-processing/instruction-refinement). It requires a connected AIVAX account and shows an error otherwise. The dialog chooses the scope, **This tab** or **Whole context** (the scope's instructions, skills, and workflows reviewed together, which costs more), and the review: **Wording** (`micro`, the clarity and structure of each item) or **Architecture** (`macro`, how the items work together as one agent). Instructions are sent as `instruction`, skills as `skill` with their description, and workflows as `prompt`. Each review is billed to the AIVAX balance and counts every item against the account's instruction refinement limit. The result opens in a two-pane dialog under the score and summary. The list on the left has one row per suggestion, with its change type, highest priority, title, and affected files; findings that no suggestion resolves are listed as **Finding**. Selecting a row shows on the right the suggested change, the problems it resolves with their file and line locations, and the unified diff of each file it changes. **Apply this patch** writes that suggestion's patch to the files, and **Apply all patches** applies every pending patch after a confirmation; the files are edited directly, without a thread. A patch whose text was edited after the review, by another patch or outside the dialog, is marked **Not applied** and its files are left unchanged. Suggestions marked **No patch**, which need information only you have or content outside the reviewed items, and patches that were not applied have **Send to thread**, which starts a thread in the scope's folder (the home folder for Global) to work on the suggestion with an agent; later ones go to the same thread, and **Open thread** opens it. Read-only installation and plugin context can be reviewed, but its patches cannot be applied. Desktop bridge: `window.chatApp.context.refine({ view, items })` (`context:refine`), where each item has `path`, `kind`, `title`, and `description`; it returns the AIVAX response plus `items` (`path`, `title`) in the order of the `contextIndex` values.

The **...** menu has **Open in explorer**, which opens the scope folder, and **Refresh**, which clears Avi's context discovery caches and reloads the list so files changed outside Avi appear immediately.

Right-clicking an item opens a menu with **Details** (the same as selecting it), **Open in explorer** (reveals the file in the system file manager), and **Delete**. Delete asks for confirmation and moves the file to the system trash; for a skill, the whole skill folder is moved. Delete is disabled for read-only installation and plugin context. Desktop bridge: `window.chatApp.context.delete(path)` (`context:delete`) and `window.chatApp.context.refresh()` (`context:refresh`).

Selecting an item opens the context editor. **Content** uses Monaco, the editor from VS Code, with Markdown and YAML frontmatter highlighting, VS Code keyboard shortcuts (find, multi-cursor, Tab/Shift+Tab indentation), list continuation on Enter, Ctrl+B/Ctrl+I formatting, and Bold, Italic, Inline code, and Link in the right-click menu. Ctrl+M toggles whether Tab moves focus out of the editor, Esc closes the dialog when no editor widget is open, and Ctrl+S saves. **Properties** edits the supported frontmatter fields: name (or title), description, `embeddable` for instructions, and `user-invocable` for skills and workflows, and **Visibility**; other frontmatter is kept as written. **Visibility** moves the item between its standard location (**Default**) and `.agents/.user-private` (**Private**), keeping each kind's base path: `.agents/.user-private/AGENTS.<Name>.md` for instructions, `.agents/.user-private/skills/<name>/SKILL.md` for skills (the whole skill folder moves), and `.agents/.user-private/workflows/<name>.md` for workflows. When Avi creates `.agents/.user-private`, it also writes a `.gitignore` containing `*`, so Git ignores the folder and everything in it. Private items are discovered recursively in every `.agents` folder, with the same depth limits as `.agents`; private instructions directly in a root's `.agents/.user-private` are root instructions like those in `.agents`. Moving fails if the destination already exists. Unsaved changes require confirmation before closing. **Open externally** opens the file in the system editor.

Badges use a colored dot and text: green for **Always visible**, blue for **On demand**, and an amber diamond for invocation restrictions. Activation badges describe actual loading behavior: **Always visible** means the instruction body is injected automatically; **On demand** means the item is cataloged for explicit reading. Skills and workflows are on demand. These badges describe ordinary-chat visibility; `BOTS.md` remains bot-thread-only and its applicable root instructions are injected for bots. **Assistant only** identifies skills or workflows with `user-invocable: false`; unspecified invocation metadata has no extra badge. Avi does not currently implement a user-only activation flag.

Directory discovery and metadata reads run asynchronously with processor-count-bounded concurrency. Loading does not require a synchronous filesystem scan in the renderer. Selecting an item opens the file in its system-associated application; Avi does not include an internal Markdown editor.

## Conversation compaction

If the model rejects a chat request with `context_length_exceeded` or `context_too_large`, Avi tries to compact the conversation and retry the turn once. If the shorter request still exceeds the limit, reduce attachments or choose a model with a larger context window.

After manual or automatic checkpoint compaction, Avi tells the model to resume unfinished work from the summary. It lists available JSON snapshots newest first, with input and output token counts. Each file contains the context before that compaction, including paired tool calls and results before retry pruning. Earlier windows remain in their own snapshots. Media is referenced by path when available, not embedded. Provider reasoning and continuation data are excluded.

Snapshots are local, unencrypted temporary files under `<temp>/.avi/chat-compaction/<UTC date>/`. Treat them as sensitive conversation data. Avi hides missing files and dates older than seven days and attempts cleanup on the first snapshot write each UTC day. Clearing temporary storage removes them. Missing files or a failed write do not prevent the summary from working. Quick compression does not create a checkpoint or snapshot.

Regular copies, side chats, and Rubber Duck forks preserve the source checkpoint and its history boundary, even when that boundary is a hidden runtime message. Older history stays visible in the conversation but is not replayed to the model. The checkpoint is sent to the model as a `user` message, followed by any conversation messages after the boundary; it is not a system instruction. Forks ending before the boundary do not inherit the later checkpoint or its token counter. Sub-agents start with fresh context rather than a copy of the parent history.

When automatic compaction runs during a response, the response keeps the work done before the compaction, and the compaction marker appears at the point where it happened. The earlier text, reasoning, and tool calls stay visible but are no longer sent to the model, which continues from the checkpoint.

Automatic and manual checkpoint compaction send regular conversation messages followed by a final user request for a checkpoint. In-flight tool calls and results remain structured messages, not a JSON transcript. Provider-specific reasoning and continuation metadata are removed; assistant text, tool calls, results, and supported media are retained, including content recovered from continuation items.

For context-window errors, Avi tries the full in-flight tool history, then removes its oldest 30%, then its oldest 60%. The fourth attempt keeps that 60% reduction and also removes intermediate assistant messages from the earlier conversation, retaining complete function-call/output pairs. If the configured compactation model fails, Avi retries with the chat model using the same sequence. These percentages apply to in-flight tool-history rounds, not all conversation messages. Three consecutive failed automatic compactions stop the chat.

## Troubleshooting discovery

If an item is missing:

1. verify the active conversation folder;
2. verify the supported location and filename;
3. ensure frontmatter starts on the first line and closes with `---`;
4. check discovery depth and ignored directories;
5. determine whether `user-invocable: false` only hid it from the selector;
6. start a new turn after saving changes. Discovery results are cached for up to a minute; run `/reset-context` to reload instructions, skills, and workflows immediately. It also rereads MCP configuration and restarts MCP servers.

See [Setup folders and initialize context](Setup%20folders%20and%20initialize%20context.md).
