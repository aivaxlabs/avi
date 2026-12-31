# UI basics

The Avi window has an Activity Bar and a shared page composer. Home contains the chat Sidebar, conversation area, message composer, and auxiliary panel; Tasks overview, Folders, and Settings reuse the same page surface.

**New chat** shows a centered welcome message above the composer. Goal, task and queue strips expand the composer's frame above the input. The folder picker and usage meters stay below it on a transparent background. Messages sent immediately slide once from the input into the conversation, including the first message in a new chat. Queued and steered messages skip this animation. Arriving bot bubbles, status changes and strips use short transitions. With reduced motion enabled, these changes appear immediately.

## Workspaces

Choose **Create workspace** below **Select a folder** in the composer picker. Enter a name, add folders, and save. Avi creates `~/.aivax/workspaces/<name>` with directory symlinks (junctions on Windows, without administrator privileges). Edit link names to distinguish folders with the same basename.

Workspaces behave like ordinary folders, with their own context, skills, workflows, and MCP configuration. The sidebar changes only the folder icon and adds **Edit workspace** to its menu. Both remain available as conversations update during a run. Removing a linked folder removes only the link, never its target or workspace context files. Broken links remain visible and removable. The workspace name is fixed after creation. Like ordinary folders, workspaces appear in recent folders/sidebar after they have a conversation; unused workspaces can be reopened with **Select a folder**.

Context and file search follow symlinks everywhere, retaining existing exclusions, depth limits, and cycle protection. Directly linked directories, including Windows junctions, also act as workspace instruction roots; ordinary child directories and deeper links do not. See [Context management](Context%20management.md#instructions) for embedding rules. MCP keeps its normal scope: global configuration plus the selected folder's `.agents/mcpconfig.json`, including symlinked configuration paths. Linked child folders do not automatically contribute MCP servers.

## Sidebar

Hover over a chat or focus it with the keyboard to see its total estimated token cost in USD. **Context usage → Stats** breaks the estimate down by **Main thread**, **Sub-agents** (including specialized agents, Fusion sidekicks, Rubber Duck reviews and side chats), and **Harness** (auxiliary models, supervision and other background work linked to the chat). Other statistics cover only the selected thread.

Avi uses the same model prices as **Overview** for input, cached input and output. **(partial)** means only some recorded responses could be priced. A dash means no estimate is available. Older auxiliary calls without a thread ID are excluded. These estimates do not represent actual charges.

The Activity Bar provides **Home**, **Tasks overview**, **Folders**, **Scheduled jobs** (see [Scheduled jobs](Scheduled%20jobs.md)), and **Secret Vault** (see [Secret Vault](Secret%20Vault.md)), with the profile icon and **Settings** fixed at the bottom. The profile icon opens, adds, and edits profiles; see [Profiles](Profiles.md). Pages contributed by enabled plugins appear after a separator below Secret Vault; hover one to see its title and plugin. Home is the default and keeps **New chat**, **Quick chat**, conversation search (**Search chats**, Control+K: before typing it lists the 12 most recent chats with their folder, age, and status such as Working, Awaiting approval, Blocked, or Completed; filter by **folder**, **last update**, and **Archive** (**Do not include** by default, or **Include**, which marks archived threads and restores one when you open it), and sort results by best match or most recently updated; matching terms are highlighted; ↑/↓, Enter, and Esc navigate, open, and close), bots, and chronological/model/folder grouping in the existing Sidebar. Right-click a folder, or open its actions menu, and choose **Quick chat** to open a temporary chat in that directory. See [Side and quick chats](Side%20and%20quick%20chats.md). Collapsing the chat Sidebar leaves its main action icons beneath the expand button. In windows 700 px wide or narrower, the Activity Bar and Sidebar are hidden behind a menu button at the top left. The button opens them as an opaque drawer over the chat without moving it; select a destination or conversation, click outside the drawer, press Escape, or press `Control+B` to close it. The Sidebar cannot be resized in this mode. Switching Activity Bar destinations keeps the current chat mounted, including its unsent message.

**Folders** lists known working folders, with **Global** pinned above the scrolling list. **Filter folders** searches names and paths without hiding Global; long names truncate, and only the folder list scrolls. Open a folder to access **MCP Servers**, **Context**, **Threads**, and **Archive**. Global uses the home folder for threads and MCP servers and `~/.agents` for context. Threads and Archive show only the selected folder; global retention and cleanup remain in Settings → Maintenance. Use **All folders** to return to the list.

The **Home** badge counts chats awaiting approval or input, blocked chats, chats marked as needing attention, and unseen completions awaiting review, counting each chat once. Running or semaphore-waiting chats alone do not increase it. The badge hides at zero and displays `99+` above 99; its tooltip exposes the full count.

With transparency enabled, the Activity Bar remains transparent, the chat Sidebar has a light tint, and the shared composer carries the subtle edge shadow on every page. Opaque mode uses theme-aware borders.

Folder menus can open the project or terminal, copy the path, open context management, and pick a color from a predefined palette that tints the folder icon. Thread menus can fork a conversation, copy its thread ID, attach colored tags, or archive it. Tags are managed from **Tags → Manage tags**, where you can create, rename, recolor, and delete them; Avi ships with the Review, Important, and Blocked tags. The sidebar filter menu can show agent-created threads, which are hidden by default (an agent-created thread that is not running and is awaiting approval or input, is blocked, or ended its last run in error or interrupted is always shown), and filter conversations by one or more tags (chats matching any selected tag are kept), regardless of the active grouping. Status indicators identify running work, unseen completions, pending approvals, and questions waiting for input.

Hovering over a conversation shows its details. The **Folder** field displays only the folder name, not its full path.

## Conversation area

Chat and Quick Chat skip updates that lack a message or its ID and continue displaying subsequent messages.

The center area displays messages, reasoning, and tool traces when **Chat reasoning traces** is set to **Visible**. File, image, audio, and PDF support depends on the capabilities declared by the selected model. Chats open at the end of the conversation. Avi loads recent history first and fetches older pages as you scroll upward, including in an opened auxiliary thread.

Messages from a bot in another thread show its name and avatar. If the bot is no longer available, Avi shows a bot icon and the saved sender name or short thread ID. Select the ID on the right to open the source thread.

The first completed answer with text after its last tool call stays visible above late messages from bots, other threads, or sub-agents. Those messages and the assistant’s follow-up replies appear below the answer, not in **Worked for**. An automatic follow-up to a late agent report does not jump to the end if you have scrolled up.

While the assistant works, the status line under the message shows the most recent of these: the goal of the tool being invoked, the status the model sends as a single bold reasoning line (also used by the Ultra scout), or **Thinking** when there is neither. When several tools are invoked together, the line shows the latest tool first and then, every 3 seconds, each of the other tools in the order they were invoked, ending on the latest. Each change cross-fades into the next.

An expanded reasoning and tool block is at most 150 px tall. Longer blocks scroll inside, fade at the edges that have more content, and follow the newest line while the assistant works unless you scroll up. Expanding a tool's input and output lets the block grow to 60% of the window height.

Chat activity formats tool identifiers into readable labels: underscores, hyphens, and colons become spaces, repeated separators are consolidated, and the first letter is capitalized. For example, `esse:formato_aqui` appears as **Esse formato aqui**. Names that are already readable remain unchanged apart from initial capitalization. This affects only presentation; tool calls, arguments, and results keep their original identifiers.

From the second message you send, **message markers** appear as small ticks floating on the left edge of the conversation, one per message you sent. Hover or focus a tick to highlight it and preview the message; click it to jump there, loading older history when needed. With more than 15 messages, the markers show the first 5 and the last 10, separated by a gap.

The built-in `get_chat_attachments` tool returns local paths and stable `attachmentIndex` values for images, audio, and videos attached by the user in the current chat. When an attachment exists only in the model inference payload, Avi first materializes it under managed temporary storage. The returned `temporary` and `materialized` fields identify temporary files and copies created by the current call. Temporary copies can be removed from **Settings → Maintenance → Archive → Delete temporary storage**.

When a response fails, the alert shows the error type, message and number of automatic retries, excluding the first request. **Show details** reveals the full error JSON or the recorded error segment for plain-text failures. **Try again** stays outside the alert.

Message actions may retry or resume a response, fork from a point in history, undo recorded file edits, open `:fileref{path="src/file.js"}` references (`./` is optional), or implement a completed Plan. **Try again** remains hidden while the current thread is actively running, then becomes available if generation fails, Avi closes, or the app crashes, regardless of side chats or sub-agents. After **Stop** finishes, the interrupted response can also be resumed. Recovery uses the interrupted prompt even if MCP initialization had not finished, or its checkpoint if context compaction already covered it. Confirmed tool results and media are preserved; tools with no recorded result may execute again. Live runtime state—not persisted message status—controls execution indicators. If recovery cannot start, Avi displays the error instead of silently ignoring the click. A provider may still reject the retried request; **Try again** does not bypass provider restrictions.

Desktop treats local Markdown links like `[Download](./dist/example.mcaddon)` as file references. Right-click to copy the path or reveal the file. Workspace images like `![Preview](./preview.png)` appear centered in chat with the alt text underneath. Select the image to enlarge it and press Escape to close. Unavailable previews appear as file references instead.

Select a **#item-01** button in a reply or table to read the matching Markdown details in the auxiliary panel. Opening another item replaces the details in that tab. IDs are local to each reply. Copying the reply includes the details, even if you never opened them.

Assistant replies can show hidden text with `:secret[example]` inline, `::secret[example]` on its own line, or a `:::secret` block closed with `:::` for multiple lines. **Copy** copies the value without revealing it, **View** toggles it, and the arrow beside **View** opens **View all** for that message. This only changes how the reply is displayed; the original stays in the message. For storing credentials, use [Secret Vault](Secret%20Vault.md).

Tool approvals appear inline at the end of the conversation, like structured questions, instead of a modal dialog. The card shows the model's stated goal, the tool name, the folder, and each argument in full. **Allow** runs the call once, **Always allow** runs it and remembers this command for the folder, and **Deny** (or `Escape` while the card has focus) rejects it. When several tool calls wait at once, the card shows how many more are pending and moves to the next one after each decision. Approvals for side chats and sub-agents appear inside their auxiliary panel; the sidebar marks the conversation while an approval is waiting. Sending a message from the composer while an approval is pending cancels the request and sends the message instead.

Structured questions show a hint for the answer mode: **Select one** uses radio buttons, **Select all that apply** uses checkboxes for marking several options, and **Write your answer** uses a text box. Choice questions can include a short description under each option, rendered as Markdown, and always offer **Other** for a typed answer. Structured questions in chats and Quick Chat expire after two minutes of inactivity by default. Change **Question inactivity timeout** under **Settings → Tuning** to 30 seconds, 2 minutes, 10 minutes, or Never; the choice applies to new questions. Moving the pointer, clicking, typing, or scrolling inside the question card restarts the period without submitting or clearing your answers. Activity elsewhere does not extend it. Plan-mode questions do not expire.

## Auxiliary panel

The resizable right panel can show:

- **Files** — workspace tree, search, file contents, and diffs;
- **Sub-agents** — delegated threads and their status;
- **Tasks** — the current thread checklist;
- panels contributed by enabled providers.

Side chats open as separate private conversation panels. The forked parent history remains in the side chat's model context but is not displayed; the panel shows only messages sent after the fork. When a side chat's context is within 10 percentage points of the automatic compaction threshold, Avi runs quick compaction before the next response.

Use **Expand auxiliary panel**, between **+** and close, to widen it toward 80% of the window and temporarily compact the sidebar. The chat stays visible; the expansion reserves 320 px for it where the window permits. **Restore panel width** restores your normal layout without overwriting saved widths.

In windows 700 px wide or narrower, the auxiliary panel and the Inbox panel open over the whole window. Resizing and **Expand auxiliary panel** are unavailable there; close the panel to return to the chat.

### Files

**Edited files** and the chat total count only added and removed lines. For example, inserting four lines near the top and four near the bottom shows `+8 -0`, regardless of how many lines separate the edits.

Open a file from **Edited files** or choose **View diff** in the file tree to see the same numbered rows and change map as in **Git Review**. Click a colored marker to jump to a change. Use the arrows to reveal surrounding lines or click the hidden line count to show the entire section.

Opening a diff highlights its file in the sidebar and expands any parent folders. When the file is not visible in the tree, Files lists it under **Current diff**. Select text in a preview or diff, choose **Annotate**, and then **Add to chat** to put the excerpt and comment in the composer without sending a message.

In both **Files** and **Git Review**, drag the divider beside the file list to resize it. You can also focus **Resize file list** with Tab and use the arrow keys. In narrow panels, Files switches between the list and the preview.

### Git Review

Choose **Git Review** from **+**, then select one repository above the changed-file tree. Discovery includes nested repositories and linked workspace folders, up to three directory levels and 20 repositories, excluding dependency/generated folders. Only the active repository's index and selected file's diff are loaded. Refresh rescans the catalog and active index. A spinner and action-specific status appear while Git operations run, then change to the result after the index refresh. File previews also show a loading spinner.

The tree marks added, modified, deleted, renamed, untracked, and conflicted files; a dot marks staged changes. Folders do not display change counts; those with more than 100 changed files still start collapsed. Context menus group actions with icons and separators. Right-click a file/folder for stage, unstage, confirmed discard, add to `.gitignore`, mention in chat, open, show in explorer, and copy path. Root menus also offer stage/unstage, confirmed discard, push, and agent code review. Discard explicitly confirms removal of both staged and unstaged changes for the selected path. Ignore rules do not stop tracking already tracked files.

The tree has **Unstaged** and **Staged changes** roots. Partially staged files appear in both; selecting an entry opens its corresponding diff. Commits use staged changes only. The diff offers **Unstaged** against the index and **Staged changes** against HEAD, with syntax highlighting for recognized languages using Avi's shared light/dark code palette. Arrows reveal 20 unchanged lines from either edge of a **hidden lines** block; clicking its count reveals the entire block. The right-hand map jumps to changed blocks. Select code to add a comment, mention it in chat, send it to a side chat, or ask a [Quick question](Side%20and%20quick%20chats.md#quick-questions); annotations preserve the highlighted selection.

Commit controls adapt to the navigation column width; the action buttons wrap into separate rows in narrow panels. **Commit** and **Commit + push** commit staged changes only. A failed push does not undo a successful local commit. The sparkle dropdown offers **Generate commit message**, which fills the message from staged changes without committing, and **Generate commits**, which forks a side chat and immediately asks the model to execute the multi-commit workflow only in the selected repository. Only **Generate commits + push** also requests a push. All three actions use the auxiliary model and its configured reasoning effort when set. Otherwise, they use the current chat model at its lowest supported reasoning effort. AI generation may incur model costs.

Discard removes the selected staged, unstaged, and untracked changes after confirmation. Nested repositories are independent. Symbolic links/submodules and sensitive configuration (`.env`, `.env.*`, `appservice.ini`) require separate handling; back up sensitive configuration first. Binary files, working files larger than 2 MiB, and previews exceeding 10,000 combined content/diff lines show an explicit notice instead of rendering a potentially blocking text view.

## Composer

Use **+ → Attach Secret** to supply one or more [conversation-only credentials](Secret%20Vault.md#attach-a-secret-to-one-conversation). New secret values are excluded from saved drafts.

Before a thread exists, the composer keeps one draft per working folder: text, attachments, model, reasoning effort, permission mode, and Plan/Goal/Ultra selection (with Goal and Ultra shown together as Pursuit) survive switching threads, tabs, or restarting Avi, and selecting that folder again restores them. Attachments are references to the original files, not copies; an attachment whose file was moved or deleted is removed when the draft is reopened. The same rule applies to unsent thread attachments.

Choose **Pursuit** from the composer’s **+** menu or type `/pursuit` to select Pursuit mode. It combines Goal and Ultra; enabling Goal and Ultra separately in either order also shows one **Pursuit** chip. Select that chip’s **×** to remove both modes from the draft. If a Goal is already active or paused, exiting Pursuit keeps the Goal and only turns Ultra off.

Opening a thread restores the model, reasoning effort, Plan/Goal mode, and Ultra selection from its latest user message, showing Goal and Ultra together as Pursuit, including a confirmed edit or a queued message. Unsent text and attachments remain saved separately; changing a selection without sending does not override the last message when reopening the thread. Rubber Duck is a separate thread type and remains unchanged. In a Side Chat, the parent's copied messages do not restore its Goal, Plan, or Ultra selection; only the Side Chat's own later messages can do so. Bot threads retain their configured model and mode restrictions.

Editing a message keeps model changes local until you send the replacement. Cancelling the edit does not change the thread's model. Sending the edit saves the selected parameters on the replacement message. Pending messages stay in **Queue** or **Steer** in their original order.

The model picker has two modes. When **Settings → Models → Model slider** defines at least three levels, the picker opens as an intelligence slider: each level applies a configured model and reasoning effort, and **Advanced** switches to direct selection. In advanced mode, **Model** lists favorite models plus **Explore models**, and **Effort** lists the reasoning levels supported by the selected model. Changing models clears an incompatible reasoning effort. Model names containing `(Fast)` or `- Fast` show that text as a lightning icon after the name instead; long labels truncate without separating the icon, and nested menus flip inward when the viewport edge is too close. When editing a sent message, the model picker opens below the model chip and in front of the folder and usage row.

To [change folders mid-chat](Setup%20folders%20and%20initialize%20context.md#change-folders-mid-chat), select a folder below the composer for your next message, or choose **Move** from the thread's sidebar menu to switch immediately.

With GPT-6.3 Astra on OpenAI Subscription or a [configured Responses model](Adding%20providers.md), open **Effort → Persistent** after **Max**, then select a deadline. OpenAI Subscription offers **30min, 1h, 2h, 4h, 8h, 12h, or 24h**. Custom Responses models offer **24h** only. The chip shows the selection, for example **GPT-6.3 Astra - Persistent - 2h**. This is the initial time limit, not a countdown. Tool waits count toward it. The model can finish sooner and may use substantially more tokens. If the deadline expires, send a new message to continue.

### Sending while work is running

- **Queue** keeps the message for a later turn.
- **Steer** prioritizes the message at the next safe execution boundary.
- **Delayed** holds a prompt until its timer ends. Choose `/delay`, select 3, 5, 10 or 30 minutes, or 1, 2, 4, 6 or 12 hours, then press Send to start the countdown. Click the delay chip before sending to remove it.

Under **Delayed**, open **… → Snooze** to add 3, 5 or 10 minutes to the countdown. **Send now** clears the timer and sends just this prompt, interrupting any active turn.

Use the trash button to cancel or **… → Edit message** to cancel and return the text and attachments to the composer. Choose `/delay` again to reschedule. If the assistant is busy at delivery time, the prompt joins **Queue** without interrupting it. Avi checks overdue prompts when reopened. Archived chats wait until restored.

Choose the default behavior in **Settings → General → Message delivery mode**. `Enter` uses the configured behavior and `Ctrl+Enter` uses the opposite. Pending messages can be reordered or canceled.

To send just one pending message, open its **…** menu in **Steer** or **Queue** and choose **Send immediately**. Avi interrupts the current turn if needed. The other messages stay paused in their original order, even after the reply.

Sending a message from the composer while a structured question or a tool approval is pending discards that request: Avi cancels it, interrupts the waiting turn, and sends your message right away.

When the chat is stopped, click the send arrow with an empty composer to resume. Avi sends all **Steer** messages together in the displayed order, then processes **Queue** one message at a time. The batch uses the last Steer message's model and effort, the most restrictive permission, and Plan mode if any message requires it.

In both lists, icons before the message show the first three attachments. An ellipsis (…) indicates more attachments. Hover over the icons to see all attachment names.

Badges below a pending message show only what changes at that point: model, reasoning effort, chat mode, Ultra or permissions. Avi compares messages in delivery order, starting with **Steer**, then **Queue**. When a message switches models, all messages already waiting behind it use the new model. Each keeps its own permissions, mode and compatible reasoning effort.

### Commands and mentions

Type `/` to open Avi actions and workflows, or `$` to open skills. These selectors open only at the start of the message or after whitespace, so paths and other inline `/` characters do not interrupt writing. Selected workflows and skills stay highlighted in the draft. Built-in actions still run when selected.

Type `@` at the start of the message or after whitespace to mention an enabled global or project MCP server, a file or directory under the current project, or optional `@thread` and `@memory` context. Workspace paths are fuzzy-matched from an asynchronous in-memory index that refreshes after five minutes. Selected mentions stay highlighted like workflows and skills.

Press Backspace just after a highlight to remove the whole reference and its context. For example, `/code-review check @file.cs with $unslop-ui` stays in the conversation as written. Avi adds the resolved paths to the model’s context without showing separate attachment cards.

Use Up and Down to move through the picker. The list scrolls to keep the highlighted result visible without moving focus out of the composer. Press Tab or Enter to select it, or Escape to close the picker.

## Local files and terminals

Click a `file:///` link or a file reference to preview it in Files. Avi recognizes absolute paths and file URLs inside the current project or its linked workspace folders. Files shows the workspace folder name even when a review uses the physical path. External or unverified paths still require confirmation. Right-click a file reference or an item in **Edited files** for **Open**, **Copy path**, and **Open in explorer**; Open retains the file preview or edit diff. The menus support arrow keys and Escape. Explorer reveals the physical target when the workspace uses symbolic links.

Use **Open in terminal** on a sidebar folder to start the configured interactive shell in that folder. The terminal stays open for commands.

## Work and orchestration modes

### Normal

You can ask for a progress update without pausing the task. Avi should answer briefly and continue the authorized work. If you point out that the result differs from what you agreed, Avi should correct it and check the result. Asking only for an explanation, review, diagnosis, or proposal does not authorize changes.

Normal mode executes the request under the active instructions and permission mode.

### Plan

Plan is strictly read-only, including under Full access. It disables MCP and provider tools, restricts terminal commands to investigation, and permits only read-only Plan orchestration. A completed plan is written to `.agents/plannings/<timestamp>/<title>.md`.

Plan persists on the conversation and is incompatible with Ultra. Enabling Plan or sending Plan messages does not change an existing Goal; Plan turns run without the Goal contract, and the Goal keeps its state.

For a plan in a message, choose **Start in Pursuit mode** from its menu to start that plan as a Goal with Ultra enabled. Avi asks for confirmation because Pursuit may use significantly more time and resources.

### Goal

Goal creates a persistent objective with a specification, revision, elapsed time, and status. You can pause, resume, edit, or stop it. Avi continues until the Goal is `completed`, `blocked`, or `cancelled`, and resumes continuing Goals after application startup. Interrupting active inference normally pauses rather than cancels the Goal. A finished Goal can be discarded from its strip; discarding clears the strip and the thread's blocked warning, and a new Goal can be started afterwards.

During longer Goals, Avi encourages the agent to check active time, tokens, assistant message count and budget usage at milestones and before costly steps. The percentages describe budget use, not how much work is complete.

The Goal strip shows the tokens transacted so far (assistant input plus output tokens for the Goal's messages, including earlier iterations) before the elapsed time. While the Goal is active or paused, open **Goal limits** from the strip. Enter an amount and choose its unit: tokens, thousands or millions for token usage; seconds, minutes or hours for active time. Decimal points and commas work. Clear a field to remove its limit. Reaching either cumulative limit pauses the Goal; token usage can exceed its limit because a full assistant response is counted, and only active time counts toward the time limit. Sub-agent usage is not counted separately. Resume the Goal from its strip after adjusting or removing a limit. The gauge button asks a [Quick question](Side%20and%20quick%20chats.md#quick-questions) about its progress: the Quick chat model answers, without tools, with an estimated completion percentage, estimated time to completion, what it is doing now, what is done, what remains, and what is making it harder.

Goal authorizes the work necessary to achieve and verify the objective within its scope, without redundant permission requests or handing executable work back to you. Runtime approvals, safety rules, explicit restrictions, pauses, cancellations, and revoked authorization still apply. The auxiliary model prepares the specification only when creating a Goal. Subsequent Goal messages reuse the existing objective, without auxiliary preparation or automatic changes to its specification or revision. Follow-up criteria remain in conversation history and guide execution. Sending in Goal mode after completion, blocking, or cancellation reactivates the same Goal; discard it first to create a different objective. Asking whether a criterion is met also directs the agent to close gaps within the requested scope, unless you explicitly ask only for a status report. For a review-only Goal, this means checking and reporting findings, not changing the material under review. Editing the Goal specification remains an explicit replacement.

Blocking is a last resort: the agent must investigate the cause, try materially different permitted alternatives, and finish independent work first. A blocker report must explain what was tried, why remaining alternatives cannot work, and the minimum input or external change needed to resume. Difficulty, missing verification, and a failed attempt alone are not blockers. These are execution instructions, not a guarantee that a model will always follow them.

Agents can also keep an internal task list for substantial work. If a turn ends with pending tasks, Avi sends one invisible continuation asking the agent to finish them; it does not repeat the same hook until new user input arrives. A task can be marked `inconclusive` only for a concrete blocker that requires the user. Threads with a blocked Goal, an inconclusive task, or a blocked owned semaphore show a warning icon and `Blocked` status in the sidebar; blocked state suppresses other automatic completion hooks until it is resolved.

### Ultra

Ultra persists on the conversation and requires a model-driven production, independent critique, correction, and fresh-validation loop. The orchestrator implements the main, most important, and most demanding work directly; sub-agents handle bounded, less demanding supporting tasks and independent critique, not the core implementation. It can be combined with Goal, but not Plan. Ultra does not grant authority beyond the user request, permissions, and runtime rules.

**Pursuit** treats the Goal as the minimum commitment. With an **Auxiliary model** configured, Avi prepares the Goal and runs a separate **Creative Scout** in parallel. Before technical planning, the Creative Scout can inspect the thread and files, search the web and look up memory using the same read-only tools as the Ultra scout, where enabled. It proposes an English brief with ambitious alternatives and concrete benefits. Research can take multiple model calls. It does not change your prompt, acceptance criteria, permissions or reply language. If the brief is unavailable, work continues without it.

**Ultra** uses the commitment and brief to plan resources, assignments, execution and independent review. Once there is something to try, the agent looks for situations, tools and methods you may not have mentioned. If a different approach could make a substantial difference, the agent is asked to compare actual results under similar conditions and get independent feedback while the choice is still open. For example, it might audition two narrations on the same excerpt rather than just check the volume. It can keep the original when it works better.

Pursuit can take hours or days. It has no minimum duration or required number of alternatives. The agent is instructed to preserve useful observations and the next experiment in the shared context, respect your scope, approvals and budgets, and stop when the requested result is verified and no concrete, worthwhile improvement remains within those limits.

**Final Reflection** asks the Pursuit agent to try to surpass its best result, even if it has found no defects. For example, it might compare two performances of the same passage before choosing a narration. The agent is asked to preserve the original, try a promising alternative within your constraints and keep the stronger result.

If you set a **Supervision model** in Settings → Models, each reflection can make one additional model request. Avi sends the initial request when available, the Goal specification, the creative brief, relevant Ultra context, recent tool names, purposes and statuses, the agent’s result summary and earlier reflections for this Goal. The supervisor uses the brief as its main reference, looking for benefits still missing from the latest result and building on previous experiments. It proposes up to three questions. It has no tools and does not decide whether to finish. If it is unset, unavailable or returns no usable new questions, Avi uses a built-in question.

The reflection appears only in model context, not as a message from you. No reply is required. The agent can confirm completion after the first reflection or request another direction. After five reflections, the next valid completion succeeds without confirmation. The count and question history persist per Goal across pauses and restarts.

When the scout identifies a meaningful choice, **Exploring alternatives** runs two independent, tool-free requests to the auxiliary model in parallel. **Comparing alternatives** weighs their benefit, risks and cost before execution. This can add three auxiliary calls within the scout timeout. Routine tasks skip this step. The recommendation is advisory; if comparison fails, Avi keeps the scout findings.

With or without a Goal, Ultra asks reviewers to assess both correctness and how well the result serves its intended audience. The orchestrator and direct Ultra team members can revisit the creative brief across rounds. Avi reuses it only for the same Goal and revision.

On the first Ultra run of a thread or at the start of a new Pursuit Goal, when an **Auxiliary model** is configured, Avi runs an Ultra scout while the message shows **Mapping the task** followed by the goal of the scout's latest tool call, such as **Mapping the task: Read the importer spec**. **Stop** also stops the scout; the stopped run does not count as mapped, so the next Ultra message maps the task again. The scout works on a fork of the thread history (old tool results are quick-compressed when the history is large), in Read-only mode with only the Quick question reading and search tools, and writes a map: understanding, kind of work, verified findings, open questions, risks, plan, and suggested team of parallel supporting assignments. The orchestrator receives it as `<ultra_map>`, a hypothesis to verify, not instructions. The scout blocks the first round for up to five minutes; if it fails or times out, the run continues without a map and the scout is not retried. Without an auxiliary model, the scout is skipped. Turning Ultra off clears the map and team context, so turning it on again maps the task again.

Before its first sub-agent, the Ultra orchestrator records the shared team context with `ultra_set_context` (objective, motivation, expected outcome, constraints, decisions, out-of-scope items, current state). Avi attaches up to six of the latest literal Ultra requests from the user (16,000 characters in total) and delivers the context to every Ultra sub-agent as `<ultra_context revision="N">`; when the literal request and the context disagree, the request wins. A revision reaches running sub-agents on their next model request, not in the middle of a long tool call. `chat_spawn_subagent` fails in Ultra until the context exists. Ultra sub-agents always run on the orchestrator's model and reasoning effort, and the orchestrator is encouraged to delegate independent supporting work to several focused sub-agents in parallel.

The base instructions keep the main implementation with the agent and encourage sub-agents for exploration, research, analysis, and tests that can proceed independently in parallel. When several independent tasks exist, the agent prefers separate, bounded assignments across multiple sub-agents rather than concentrating them in one. It avoids duplicating delegated work, inspects progress and results, guides sub-agents when needed, and integrates their evidence. The base prompt does not reference specific mode names; session-specific instructions define any different division of work or scope restrictions, including read-only Plan delegation.

### Tasks overview

**Tasks overview** in the Activity Bar opens on the **Tasks overview** tab and also includes **Models summary**.

**Tasks overview** shows only user-created threads in **Recently completed**, **Tasks requiring attention**, and **Ongoing tasks**. Threads created by agents, bots, sub-agents, and side chats are excluded from these lists. **Models summary** still includes usage from all conversation types.

The **Tasks overview** page is an observability surface, not an execution mode. It summarizes Tasks and Goals, recent activity, work requiring attention, model responses, token use, and model rankings over a selected time range.

## Settings

Navigation groups use the same horizontal separator and spacing throughout, including around AIVAX Features.

Settings, dialogs, and panels share one set of controls. Buttons are soft pills, and the dark **primary** button marks the single action that completes the page or dialog. A button with a divider runs its main action on the left and opens related actions on the right. Dropdowns look like buttons with a chevron and size to the selected value. Every on/off option is a toggle switch. Short values use single-line fields that brighten and show the theme accent while you type. Longer configuration text, such as instructions, custom JSON, and MCP arguments, environment variables, or headers, appears as a button with its line count (for example, **12 lines**). Select it to edit in a full editor, then choose **Apply** or press **Ctrl+S** to update the draft. Changes are saved when you save the page.

Settings contains General, Tuning, Personalization, Providers, Models, Context, MCP servers, AIVAX Features, Maintenance, Profiles, Remote control, and About Avi. **Profiles** imports and exports profiles. The **Models** page has **Auxiliar models**, **Sub-agents**, **Rules**, and **Model slider** tabs; one **Save default models** action persists the complete draft. Maintenance groups archived-conversation management and temporary-storage cleanup with the Semaphores inspector.

Packaged installations check GitHub for updates at startup and every six hours. A green highlight and badge on the **Settings** button, plus a green banner in **General**, announce a newer release. Choose **Install update** to download the matching installer; finish active work first because Avi closes and reopens during installation. **About** always provides update status and a manual update check, including download progress and failure details. General only shows the card when an update is available. See [Automatic updates](Automatic%20updates.md) for platform requirements.

See [Sub-agents](Sub-agents.md), [Side and quick chats](Side%20and%20quick%20chats.md), and [Advanced settings](Advanced%20settings.md).
