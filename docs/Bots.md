# Bots

Bots are autonomous AI teammates. Each bot lives in a persistent thread, is activated periodically by Avi, and works proactively: it finds work, organizes it, executes bounded work directly, and follows outcomes across activations. Worker threads are reserved for genuinely long or context-heavy deliverables, not routine exploration, research, listings, status checks, or short diagnostics.

## Global activation settings and statistics

Open **Settings → Bots**. **Activation settings** adds an optional local-time day/hour window and a simultaneous-activation limit (1–128, default 2). These rules complement each bot's own schedule. No selected days means every day; empty times allow the full day; overnight ranges are supported. Equal start/end times are rejected. The global execution mode is inherited only by bots without an individual override.

New activations wait in FIFO order among eligible bots. A queued request does not create a chat message, consume its recurring task, or display Thinking. Only automatic scheduled activations are queued; explicit activations from **Activate now**, `bots_activate`, RPC, or plugins start immediately, outside every window, Snooze, and capacity limit. The clock means **Activation queued**; the moon with **Outside activation hours** means the window is closed. Running work takes precedence in the indicator.

These controls admit new activations only. Existing turns, replies, restart resumptions, and descendant work threads continue independently, even outside hours or above a newly reduced limit. Active bot turns occupy admission capacity, but are never suspended to satisfy it. Pending requests are in-memory, deduplicated per bot, and cleared on restart, disable, deletion, or reset. Scheduled work is reconsidered on subsequent scheduler ticks. Window-blocked requests do not hold execution slots.

**Statistics** offers rolling **1d / 7d / 30d** periods and refreshes while open. Usage includes the bot's conversation and recursively created descendants, including archived threads whose history remains. Cached input is a subset of input, not added again. Costs are estimates from available configured pricing, not billing totals; unavailable or incomplete pricing is explicitly reported. The UTC consumption timeline groups recorded response timestamps by bot, not precise activation times or execution durations. Deleted history cannot be reconstructed.

## Creating a bot

Use the **+** button in the sidebar's **Bots** section. Avi creates the bot with an AIVAX Orb tied to its ID and opens its settings. Every bot needs a configured model before creation. Bots cannot use [Fusion](Fusion.md) routers.

Use the moon button beside **+** to snooze scheduled bot activations for 1 hour, 6 hours, 24 hours, or until Avi restarts. Repeated timed Snoozes add to the active deadline instead of replacing it. While Snooze is active, the menu shows the remaining time and a **Reset** action that removes it. Snooze does not stop bots that are already working, change the Work queue order, or block **Activate now**. Timed Snoozes keep their deadline if Avi restarts; **Snooze until restart** ends when Avi restarts.

Agents can read a bot's Activity diary with `bots_read_activity`. `chat_overview` summarizes active threads and recently finished turns. `bots_list` includes `workQueueItems` with zero-based IDs; pass `workQueueId` to `bots_activate` to focus that item once without advancing the recurring cursor. Refresh IDs after queue edits.

Do not use [recurring scheduled jobs](Scheduled%20jobs.md) to activate bots; configure the bot's own schedule and queues instead. A one-off scheduled task that activates a bot at a specific moment is fine.

Agents in normal threads and Quick Chat can also manage bots with `bots_list`, `bots_create`, `bots_update`, `bots_delete`, `bots_read_activity`, and `bots_activate`. Select `/create-bot` in the composer for a guided setup that checks existing bots, defines the purpose and schedule, creates the bot, verifies its configuration, and optionally starts its first activation. `bots_delete` requires approval unless the calling conversation uses **Full access**.

`bots_activate` and the sidebar's **Activate now** are explicit one-time activations: they ignore every automatic scheduling rule — enabled state, period, idle, individual and global activation hours, Snoozes, activation limit, and FIFO capacity — and never start a duplicate run. When the bot is working, the activation becomes the next item and starts right after the current run. Both paths can activate a bot with an empty Work queue; that activation reviews the bot's full scope without a specific recurring focus.

### Mentions

Bots can be mentioned with `::mention{bot-id="<bot id>"}` from any thread or bot, and can mention other bots or threads (`::mention{thread-id="<thread id>"}`) themselves in chat responses. A mention adds the full response to the bot's priority queue; prompts sent to a bot's main thread with `chat_send_prompt` are queued the same way. See [Sub-agents → Mentions](Sub-agents.md#mentions).

## Bot settings

Settings are organized by the decisions they control:

**Profile — who the bot is**

- **Name** shown in the sidebar and used as the thread title.
- **Icon** — an AIVAX Orb loaded from `https://orb.aivax.net/<bot-id>` in the sidebar, chat header, and settings. The circular 512×512 PNG is scaled to fit each view and requires network access when not cached. It is fixed by the bot ID; there is no randomize control.
- **Personality** overriding the global personality for this bot.

**Work — what it does and where**

- **Instructions** — free-form guidance injected into every activation describing responsibilities, priorities, and boundaries.
- **Work queue** — an optional ordered list of recurring tasks configured by the user. Each successful Work queue activation receives the next task as its primary focus, then advances to the following task and wraps to the beginning after the last one. Editing or reordering the list restarts the cycle from the first task; selecting a specific task under **Activate now** runs it and moves the cycle to the following task. With an empty queue, scheduled, sidebar, tool, and plugin activations still run and review the bot's full instructions, memory, and available scope without a specific recurring focus.
- **Priority queue** — work generated by Avi, not by you: mentions, sub-agent reports, prompts from other threads, and explicit activations. You cannot add items, but you can reorder or remove them; changes apply immediately. A removed item stays in its source thread but is not delivered to the bot. Messages from the same thread merge into one item. **Next work item** and any other unfocused explicit activation run the next waiting priority item first, even after a priority activation; the Work queue runs only when that queue is empty. A selected Work queue task still runs that task first. Scheduled activations still alternate: after a Work queue activation the bot handles the next priority item, and after a priority item it returns to the Work queue. Priority items do not advance the Work queue or count toward the activation limit. A manual pause, smart idle, or the activation limit stops only the Work queue; waiting priority items still activate the bot on its period. Disabled bots and activation hours still apply.
- **Continue with priority items** — when on (default), a bot that finishes a run immediately starts the next priority item, until the queue is empty, subject to the global simultaneous-activation limit. When off, priority items run only on scheduled activations. Stopping a run does not continue it.
- **Working folder** — where the bot lives. Leave empty to use a dedicated folder in `~/.aivax/bots/<bot id>`. The bot shares the general instructions, context discovery, and workspace MCP servers of this folder, plus global context and MCP servers. It also receives root and nested `BOTS.md` instructions discovered there and in `$HOME/.agents`; those bot-only instructions are never exposed to normal threads.

**MCP servers — external tools**

- **Workspace servers** are inherited from global settings and `<working folder>/.agents/mcpconfig.json`. They remain managed by the application or workspace settings.
- **Bot servers** are exclusive to one bot and stored in `<working folder>/.agents/bots/<bot id>/mcpconfig.json`. They load on every activation after inherited servers, so a bot server with the same normalized name overrides the inherited server only for that bot.

**Model — the AI resources it uses**

- **Model** and **Reasoning** used by every activation.
- **Context size** — optionally overrides the model context window for compaction and the context ring. Most bots should use the model default.

**Schedule — when it runs and pauses**

- **Enable bot** — controls whether the bot may be activated. Disabled bots remain available in the sidebar and do not run automatically, but **Activate now** still runs them once.
- **Frequency** — the interval between activations, set in minutes, hours, or days.
- **Tool permissions** — **Approve for me** (default) preserves the existing approval behavior; **Full access** runs tool calls without approval, including destructive actions. Save to apply the choice to new activations, restart resumptions, Inbox continuations, and messages sent from the bot composer. Existing turns and pending approvals are not changed.
- **Pause behavior**:
  - **Always on schedule** — runs at every interval while allowed.
  - **Pause when idle** — can sleep for four periods when there is no relevant work, too much waits for review, or too much waits for your approval.
- **Pause after repeated activations** — after N activations the bot pauses for four activation periods, then resumes automatically. This limit can be disabled. Any message you send ends the pause early and resets the counter.
- **Schedule window** — optionally restricts activation by days and time range. Overnight ranges (e.g. 22:00–06:00) are supported.

**Data — storage and conversation maintenance**

- Shows the isolated `<working folder>/.avi-bots/<bot id>/` folder where the bot's memory, Inbox, and Activity live.
- **Clear conversation** — removes main-thread messages without touching memory, Inbox conversations, Activity, or pending approvals.
- **Full reset** — keeps the bot and all of its configuration, including its identity, instructions, model, schedule, working folder, and MCP settings. It permanently removes the bot's conversation history, work threads, tasks, Goals, memory, Activity, and bot-owned files. For a custom working folder, only the isolated `.avi-bots/<bot id>/` data folder is removed; other project files are never deleted. For Avi's dedicated default working folder, operational files are removed while MCP configuration is preserved.

## Activity

Open **Bots** in the auxiliary panel and select a bot in the header to read its **Activity** — the bot's first-person diary of important work. Each entry has a title, description, category, and date; search and category filtering narrow the timeline. Entries explain the subject and result without requiring previous entries or the main chat.

Activity descriptions render the same restricted rich Markdown as chat, including findings, callouts, charts, diffs, diagrams, equations, tabs, and copyable blocks. Unsupported or invalid directives remain visible as text; raw HTML is not executed.

If the Activity file is invalid, the panel shows a loading error with expandable **Technical details** without altering the file. Legacy files are preserved, not silently migrated or replaced.

Activity is deliberately quiet: no routine reads, tool calls, repeated waiting, or checks with no change. It records meaningful progress, discoveries, decisions, completed outcomes, and failures.

### Storage and bot tools

Bot data lives under `<working folder>/.avi-bots/<bot id>/`:

- `MEMORY.md` — durable knowledge and unfinished-work context across activations.
- `diary.json` — self-contained Activity diary entries.

The bot updates `diary.json` only through its bot-only tool:

- `bot_activity_append` — writes one important diary entry.

Legacy `work-items.json`, `activity.json`, and `inbox.json` files are never read or imported. They remain untouched on disk; Activity lives in `diary.json`. An incompatible or corrupt JSON file is reported as a load error, not silently discarded. **Full reset** starts clean but permanently removes the bot's operational data, so preserve anything you still need before using it.

Avi creates a `.gitignore` inside the isolated bot folder so internal state is not committed accidentally. If `MEMORY.md` exists at the working-folder root when a bot folder is first created, Avi copies it without overwriting later isolated changes.

At each activation the bot reconciles its instructions, memory, and the activation's focus: a recurring `<focus-task>` for Work queue activations, or a `<priority-item>` with the queued messages for priority activations. A successful Work queue activation advances the Work queue. With an empty queue, Avi omits `<focus-task>` and the bot reviews its full scope. Each activation marks a checkpoint in the main conversation: earlier messages remain stored but are excluded from that activation's model context. Starting a new activation clears the previous compaction summary and token counter when advancing that boundary. Compaction within an activation still carries its condensed summary. Memory keeps the context needed to continue across these boundaries.

Bots do not get the memory tools; `MEMORY.md` is their memory. Bots perform bounded work directly with their available tools, including exploration, research, data gathering, read-only audits, status checks, and short diagnostics. To delegate, bots spawn sub-agents with `chat_spawn_subagent`, preferred over worker threads. A sub-agent's report returns to the bot automatically: during the same activation when the bot is still working, or through its priority queue in the next activation otherwise. Bot sub-agents run unattended with **Full access** unless the bot is **Read-only**, and the report is processed with the bot's own model and permission. Bots keep `chat_create_thread` for work in another folder or long-lived separate threads, which do not report back. Sub-agents and threads created by a bot are linked to its main conversation, appear under that bot's `workThreads` in `bots_list`, and get a robot icon in the sidebar.

The root bot acts as a central orchestrator and can supervise shared capacity across the entire app. It can inspect every semaphore and its full FIFO queue, including holders and waiters from unrelated threads. `bot_semaphore_release_thread` releases one holder and resumes that thread; `bot_semaphore_release_all` stops every holder and waiter on the named semaphore and removes it without resuming them. These administrative tools are available only to the root bot conversation, not to normal conversations or worker threads. Bots cannot acquire semaphore permits for themselves: `sleep_semaphore` is excluded from root bot activations.

## Approvals and the Bots panel

Each bot has its own permission mode under **Bot settings → Schedule → Tool permissions**. Existing and new bots default to **Approve for me**. Agent tools can read the mode but cannot change it or create bots with Full access; choose it through Bot settings. **Full access** skips automatic tool approval prompts, including tools marked as requiring approval; it does not grant authority beyond the bot's instructions. **Read-only** lets the bot read, search, and query without approval and blocks every tool call that would create, modify, or delete anything.

In **Approve for me**, permission handling is based on the authority already granted, not merely the category of work:

- The user's current request and the bot's recurring owner instructions authorize the stated outcome and its ordinary local completion steps. Editing, rewriting, implementing, building, testing, regenerating, and validating within that scope do not require another approval.
- Tool calls that require approval show the regular inline approval card in the bot's chat with the exact tool name, workspace path, and formatted input before **Allow** or **Deny**.
- If the user explicitly requested the sensitive action itself, that is the approval. The bot must not ask the user to repeat the same decision.

Threads the bot creates or messages run in **Full access**: unattended threads have no one to answer a permission prompt, so only the bot's own conversation uses inline tool approvals. A **Read-only** bot's threads run in Read-only instead.

## Bot chats

Every bot conversation shows a **Focused / Agentic** tab strip directly below the bot avatar at the top of the chat. Switching tabs is instant, never clears history or stops a run, and persists locally across restarts:

- **Focused** (default) shows only what the bot sends you, as chat bubbles. Reasoning, tool calls, intermediate text, and context compaction are hidden. The bot talks to you through `send_user_message` (with optional `important: true` for an unread bot badge and desktop notification), reacts to your messages with `send_user_reaction`, and asks questions through `send_user_prompt`, which replaces `ask_question`. Each `send_user_message` item becomes its own bubble: text renders Markdown in white on the theme accent, darkened when needed for contrast, and each file gets a separate bubble that previews images (click to enlarge), plays videos, and shows the first page of PDFs; clicking a PDF or other file bubble opens the file. Consecutive bot messages appear closer together with subtly squared joining corners. Hovering or focusing a bot bubble reveals its send time alongside the **React** and **Reply** buttons: **React** opens a quick emoji picker (expandable to all supported emojis) and sends a hidden `<reaction>` envelope with a truncated excerpt of the bubble to the bot (clicking the badge or picking the same emoji removes it); **Reply** attaches a removable reply marker to the composer that renders as a quoted reply above your message and scrolls back to the referenced bubble when clicked. Bots can also quote your earlier messages or excerpts with `::message-mention{quote="..."}` (available in all threads and bot chats, always matching the closest earlier user message above the mention). Bots are told to text like a person, usually one short sentence per bubble. A failed turn shows its error in the chat, with **Try again** on the latest error when the bot is idle, continuing from the last confirmed step. After a question is answered or cancelled, it stays in the chat as a question bubble marked **Answered** with your answers, or **Not answered** with a dashed border. While the bot works, a gray typing bubble appears at the end of the chat and the bot avatar at the top shows its working state. A centered divider marks the first message of each local day with its date and time (for example, **Today 1:53 PM** or **Today 13:53**, depending on the system clock format). The first unread message adds **New messages** to the same line, even when it falls in the middle of a day.
- **Agentic** shows the same underlying conversation with its full reasoning, tool calls, intermediate messages, and compaction boundaries.

Regardless of which view is active, every message you send while the bot works is a forced steer: the bot is interrupted right away, even mid-step, and continues from your message with the interrupted work still in its context. There is no queue, and a pending question is replaced by your message.

In a bot conversation there is no model picker (the bot's model is used), no permission selector, and no Plan/Goal/Ultra modes. Expand prompt, attachments, and the auxiliary panel remain available, including the **Bots** panel. Use the **Show in bots panel** chip above the composer to open that panel with the current bot selected.

Bots are told that you read the chat in **Focused** view by default (and may switch to **Agentic** to inspect reasoning or tool calls), so they must communicate through `send_user_message`, `send_user_reaction`, and `send_user_prompt`, acknowledge your message right away before looking anything up, make each question understandable on its own, and send messages at progress milestones, checkpoints, results, and blockers rather than when an automatic activation starts. Material results are also recorded in Activity. In orchestrator mode they describe the work itself rather than their workers, threads, or tools.

The chat area of a bot's main conversation carries the `bot-chat` class next to `chat-area`, plus `focused-chat` in Focused view and `has-bot-view-tabs` when the tab strip is shown, so themes and plugin styles can target bot chats. Focused bubbles use `focused-bot-bubble`.

If Avi closes or restarts while a bot is working, its current activation resumes from the interrupted response when Avi starts again. Clicking **Stop** explicitly cancels that activation, so it is not resumed after a restart.

## Sidebar

- The moon beside **+** opens the global Snooze menu for scheduled activations. The button remains highlighted while Snooze is active; open the menu to see the remaining time or reset it.
- The bot's context menu offers **Bot settings**, **Activate now**, **Snooze**, and **Delete bot...**. When the bot has a Work queue, **Activate now** opens a submenu: **Next work item** runs the next waiting priority item, and otherwise the next Work queue task. Selecting a listed item runs that task and continues the cycle after it. Long task names are truncated in the menu. Per-bot Snooze uses the same 1h, 6h, 24h, until-restart, and Reset options as global Snooze, but blocks scheduled activations only for that bot. Manual activation remains available. Delete removes the conversation; memory and Activity files stay on disk.
- The sidebar indicator reflects the bot state: a spinner while working, a green dot while active and waiting for its next activation, or a gray moon while sleeping because of Snooze, smart idle, a repeated-activation pause, a manual pause, or the schedule window. Disabled bots use a gray dot and appear dimmed. Important unread messages from `send_user_message` show an unread badge beside the bot.
