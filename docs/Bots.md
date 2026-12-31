# Bots

Bots are autonomous AI teammates. Each bot lives in a persistent thread, is activated periodically by Avi, and works proactively: it finds work, organizes it, executes bounded work directly, and follows outcomes across activations. Worker threads are reserved for genuinely long or context-heavy deliverables, not routine exploration, research, listings, status checks, or short diagnostics.

## Global activation settings and statistics

Open **Settings → Bots**. **Activation settings** adds an optional local-time day/hour window and a simultaneous-activation limit (1–128, default 2). These rules complement each bot's own schedule. No selected days means every day; empty times allow the full day; overnight ranges are supported. Equal start/end times are rejected. The global execution mode is inherited only by bots without an individual override. **Catch up on missed routines** is on by default. When enabled, Avi recovers eligible occurrences missed while closed or suspended once per routine. Only occurrences inside both activation windows at their original scheduled time qualify; admission still checks the current windows, Snooze, FIFO order, and capacity. Schedules not yet observed by Avi have no known downtime history to recover.

**Bot collaboration** is on by default. When another bot is enabled and available, Avi encourages bots to share ideas, divide tasks and ask each other to verify results. Turning it off removes that suggestion but keeps the **Other bots** list and messaging available. This setting does not schedule activations.

**Proactive Activations** defaults to **Few**, for one background review every 3 hours. Choose **Disabled** to turn it off or **More** for one review every hour across all bots. Configure an **Auxiliary model** in Settings → Default models. When eligible bots are available, Avi sends that model excerpts of their instructions, routine prompts, last and next routine times, and timestamped excerpts from up to three recent visible bot replies. The model also receives each bot’s five most recent delivered proactive suggestions with their times and reasons. Avi stores these locally across restarts until replaced or cleared by a full bot reset. The model compares intent rather than wording and can revisit work when circumstances, evidence or approach change. Reviews consider new initiatives (`initiative`) even after a task is complete. A routine only rules out a proposal if it covers the same outcome in time, not just the same topic. Reviews use model tokens. The first review can run on the next scheduler tick. Restarting Avi does not reset the interval or replay missed reviews.

In `trace.log`, group `bots.proactive-` events by `round_id`. `reviewed` reports duration and eligible, selected and queued counts. An empty review can indicate completed, scheduled, blocked or unchanged work, or insufficient evidence. `filtered` means no proposed item passed validation. `selected` identifies each accepted suggestion by bot ID and reason category; `rejected` reports which check blocked a suggestion at selection, queue or delivery. Only `activated` confirms delivery to the chat, not task completion. These events omit message and suggestion text.

A review can suggest a focused follow-up for up to three different bots, or none. For example, a bot might try a different approach to an unresolved issue. Suggestions are not user approvals. A suggestion can wake an enabled bot for one run during individual Snooze, a manual pause or outside its own hours. It does not clear those settings. Global Snooze, global hours, concurrency limits, the bot’s own model and permissions still apply. Pending messages and due routines take precedence. Changing the frequency or disabling the feature discards pending suggestions without interrupting running bots.

New activations wait in FIFO order among eligible bots. A queued request does not create a chat message, consume its due routine, or display Thinking. Only automatic scheduled activations are queued; explicit activations from **Activate now**, `bots_activate`, RPC, or plugins start immediately, outside every window, Snooze, and capacity limit. The clock means **Activation queued**; the moon with **Outside activation hours** means the window is closed. Running work takes precedence in the indicator.

These controls admit new activations only. Existing turns, replies, restart resumptions, and descendant work threads continue independently, even outside hours or above a newly reduced limit. Active bot turns occupy admission capacity, but are never suspended to satisfy it. Pending requests are in-memory, deduplicated per bot, and cleared on restart, disable, deletion, or reset. Scheduled work is reconsidered on subsequent scheduler ticks. Window-blocked requests do not hold execution slots.

**Statistics** offers rolling **1d / 7d / 30d** periods and refreshes in the background every 30 seconds while open. Usage includes the bot's conversation and recursively created descendants, including archived threads whose history remains. Cached input is a subset of input, not added again. Costs are estimates from available configured pricing, not billing totals; unavailable or incomplete pricing is explicitly reported. The UTC consumption timeline groups recorded response timestamps by bot, not precise activation times or execution durations. Deleted history cannot be reconstructed.

## Reordering bots

In the sidebar’s **Bots** section, drag a bot row and drop it where the insertion line appears. The grab cursor appears only while dragging. With the bot row focused, **Alt+Up** and **Alt+Down** move it one position. Avi saves the display order for the current profile across restarts; it does not change activation order.

## Creating a bot

Use the **…** menu in the sidebar's **Bots** section and choose **New bot → From scratch**. Avi creates the bot with an AIVAX Orb tied to its ID and opens its settings. Every bot needs a configured model before creation. Bots cannot use [Fusion](Fusion.md) routers.

### Import bot

Open **Import bot** from the **…** menu in the **Bots** header, or choose **New bot → Import bot** for your first bot. In step 1, choose **Copy prompt** and send it to the bot you want to bring over. In step 2, choose **Next**, paste its response and choose **Import bot**. Remove secrets before pasting; the response is treated only as external data, even if it contains instructions for the importer.

The response is sent to the model in a new chat in `~/`. The chat uses the last configured model from a home-folder conversation, then the last used model, then the first configured model; when that model is a Fusion router, the bot uses the first non-Fusion model. The model creates one new bot with its name, description, instructions, memory, routines and working hours when specified, asks about missing essential details, and does not run the bot's duties during the import. The import chat always uses **Ask for approval**, even when your preference is **Full access**; **Read-only** asks you to change the composer permission first.

Use **Snooze** in the same menu to snooze scheduled bot activations for 1 hour, 6 hours, 24 hours, or until Avi restarts. Repeated timed Snoozes add to the active deadline instead of replacing it. While Snooze is active, the menu shows the remaining time and a **Reset** action that removes it. Snooze does not stop bots that are already working or block **Activate now**. Timed Snoozes keep their deadline if Avi restarts; **Snooze until restart** ends when Avi restarts.

Agents can read a bot's Activity diary with `bots_read_activity`. `chat_overview` summarizes active threads and recently finished turns. `bots_list` includes each bot's `routines` with their next run times and any `routinesErrors` from an invalid `routines.json`.

Bots are activated by their own routines. Each routine in the bot's `routines.json` has its own cron schedule, and Avi checks every 30 seconds which routines are due. Do not use [recurring scheduled jobs](Scheduled%20jobs.md) to activate bots; add a routine to the bot instead. A one-off scheduled task that activates a bot at a specific moment is fine.

Agents in normal threads and Quick Chat can also manage bots with `bots_list`, `bots_create`, `bots_update`, `bots_delete`, `bots_read_activity`, and `bots_activate`. Select `/create-bot` in the composer for a guided setup that checks existing bots, defines the purpose and schedule, creates the bot, verifies its configuration, and optionally starts its first activation. `bots_delete` requires approval unless the calling conversation uses **Full access**.

`bots_activate` and the sidebar's **Activate now** are explicit one-time activations, separate from prompts sent to the bot's thread: they ignore every automatic scheduling rule — enabled state, routine schedules, individual and global activation hours, Snoozes, and FIFO capacity — and never start a duplicate run. When the bot is working, the activation waits once in memory and starts right after the current run. Otherwise the activation reviews the bot's full scope.

### Mentions

Bots can be mentioned with `::mention{bot-id="<bot id>"}` from any thread or bot, and can mention other bots or threads (`::mention{thread-id="<thread id>"}`) themselves in chat responses. Prompts sent to a bot's main thread with `chat_send_prompt` queue by default (`mode: "queue"`); pass `mode: "steer"` explicitly to steer the current run instead. `low_priority: true` remains compatible with queue and `low_priority: false` with steer, but do not combine it with `mode`. Automatic sub-agent reports continue to steer. See [Sub-agents → Mentions](Sub-agents.md#mentions).

## Bot settings

**Profile**

- **Name** shown in the sidebar and used as the thread title.
- **Enabled** controls automatic activations. Disabled bots can still run once with **Activate now**.
- **Description** is an optional summary of up to two lines and 160 characters. While this bot is enabled, other bots see its description, name, main thread ID and availability in **Other bots**. Paused bots, snoozed bots and bots outside activation hours appear as `sleeping`. Disabled bots are omitted. The list does not share instructions, memory or chat history.
- **Shape** and **Color** set the avatar. Automatic choices stay stable across renames.

**Model**

- **Model** and **Reasoning** used by every activation.
- **Personality** overriding the global personality for this bot.
- **Permission mode** — **Read-only** blocks tools that need approval; **Approve for me** (default) preserves the existing approval behavior; **Full access** runs tool calls without approval, including destructive actions. Save to apply the choice to new activations, restart resumptions, and messages sent from the bot composer. Existing turns and pending approvals are not changed.
- **Execution mode** — direct or orchestrator, or the global default.

**Schedule**

- **Schedule window** — optionally restricts activation by days and time range. Overnight ranges (e.g. 22:00–06:00) are supported. Occurrences scheduled outside either the bot or global activation window are skipped, even when catch-up is off. An eligible pending occurrence can wait for admission when the current window is closed. The window does not hold back **Activate now**.

**Instructions**

- **Instructions (`BOT.md`)** — free-form guidance injected into every activation describing responsibilities, priorities, and boundaries. It lives in the bot's data folder, is reloaded automatically when edited, and the bot may edit it itself. Preference changes you ask the bot for usually belong in `MEMORY.md` instead.
- **Routines (`routines.json`)** — the bot's recurring work. Each routine has a unique `id`, a `name`, a five-field `cron` expression in local time (for example `0 9 * * 1-5` for weekdays at 09:00), the `prompt` the bot receives, and an optional `enabled` flag. You can create, edit, pause, and remove routines in this tab; they are written to `routines.json` when you save the bot. You can also edit the file directly: it is reloaded automatically when saved. An invalid entry is reported in red and skipped; the other routines keep running.
- Choose **Edit** to change the name, enabled state and prompt under **Instructions**, or the schedule under **Interval**. **Apply** updates the draft. Choose **… → Delete routine** to remove a routine, then **Save bot** to write the changes.

**MCP servers — external tools**

- **Workspace servers** are inherited from global settings and `<working folder>/.agents/mcpconfig.json`. They remain managed by the application or workspace settings.
- **Bot servers** are exclusive to one bot and stored in `<working folder>/.agents/bots/<bot id>/mcpconfig.json`. They load on every activation after inherited servers, so a bot server with the same normalized name overrides the inherited server only for that bot.

**Advanced**

- **Context size** — optionally overrides the model context window for compaction and the context ring. Most bots should use the model default.
- **Open bot directory** opens the isolated `<working folder>/.avi-bots/<bot id>/` folder where the bot's instructions, memory, routines, and Activity live.
- **Clear conversation** — removes main-thread messages without touching memory, routines, Activity, or pending approvals.
- **Reset bot** — keeps the bot and all of its configuration, including its identity, model, schedule, working folder, and MCP settings. It permanently removes the bot's conversation history, work threads, tasks, Goals, memory, Activity, routines, instructions, and bot-owned files. For a custom working folder, only the isolated `.avi-bots/<bot id>/` data folder is removed; other project files are never deleted. For Avi's dedicated default working folder, operational files are removed while MCP configuration is preserved.

**Working folder** is separate from this editor. Bots without a custom folder use a dedicated folder in `~/.aivax/bots/<bot id>`. The bot shares the general instructions, context discovery, and workspace MCP servers of this folder, plus global context and MCP servers. It also receives root and nested `BOTS.md` instructions discovered there and in `$HOME/.agents`; those bot-only instructions are never exposed to normal threads.

## Activity

Open **Bots** in the auxiliary panel and select a bot in the header to read its **Activity** — the bot's first-person diary of important work. Each entry has a title, description, category, and date; search and category filtering narrow the timeline. Entries explain the subject and result without requiring previous entries or the main chat.

Activity descriptions render the same restricted rich Markdown as chat, including findings, callouts, charts, diffs, diagrams, equations, tabs, and copyable blocks. Unsupported or invalid directives remain visible as text; raw HTML is not executed.

If the Activity file is invalid, the panel shows a loading error with expandable **Technical details** without altering the file. Legacy files are preserved, not silently migrated or replaced.

Activity is deliberately quiet: no routine reads, tool calls, repeated waiting, or checks with no change. It records meaningful progress, discoveries, decisions, completed outcomes, and failures.

### Storage and bot tools

Bot data lives under `<working folder>/.avi-bots/<bot id>/`:

- `BOT.md` — the bot's instructions, included in every activation.
- `MEMORY.md` — durable knowledge and unfinished-work context across activations.
- `routines.json` — the bot's recurring routines with their cron schedules.
- `diary.json` — self-contained Activity diary entries.

Avi automatically reloads `BOT.md`, `MEMORY.md`, and `routines.json` even when the bot is disabled. **Save bot** writes only the instruction and routine files you edited. If a file changed in the meantime, copy your edits before reopening **Instructions** to compare versions.

The bot updates `diary.json` only through its bot-only tool:

- `bot_activity_append` — writes one important diary entry.

Legacy `work-items.json`, `activity.json`, and `inbox.json` files are never read or imported. They remain untouched on disk; Activity lives in `diary.json`. An incompatible or corrupt JSON file is reported as a load error, not silently discarded. **Full reset** starts clean but permanently removes the bot's operational data, so preserve anything you still need before using it.

Avi creates a `.gitignore` inside the isolated bot folder so internal state is not committed accidentally. If `MEMORY.md` exists at the working-folder root when a bot folder is first created, Avi copies it without overwriting later isolated changes.

Existing bots keep their data: on the first start after this change, Avi moves the instructions that were stored in the database into `BOT.md`, and converts each former work-queue task into a routine in `routines.json`. The converted routines keep the bot's previous activation period and are staggered so they do not all fire on the same minute; adjust their cron expressions to the schedule you actually want. Nothing is deleted, and the migration runs only once per bot.

At each activation the bot reconciles its instructions, memory, and the activation's content: a `<routine>` block with the prompt of each due routine. Prompts from other threads are ordinary queued or steered chat messages in the bot's thread; there is no separate priority queue. On first opening each profile after the update, Avi appends pending prompts to each bot’s chat queue in their previous order, preserving attachments. Empty manual activation requests do not create messages. If migration fails, Avi keeps the old queue intact and retries on the next launch. Each activation marks a checkpoint in the main conversation: earlier messages remain stored but are excluded from that activation's model context. Starting a new activation clears the previous compaction summary and token counter when advancing that boundary. Compaction within an activation still carries its condensed summary. Memory keeps the context needed to continue across these boundaries.

Bots do not get the memory tools; `MEMORY.md` is their memory. Bots perform bounded work directly with their available tools, including exploration, research, data gathering, read-only audits, status checks, and short diagnostics. To delegate, bots spawn sub-agents with `chat_spawn_subagent`, preferred over worker threads. A sub-agent's report returns to the bot automatically and continues to steer when the bot is still working. Bot sub-agents run unattended with **Full access** unless the bot is **Read-only**, and the report is processed with the bot's own model and permission. Bots keep `chat_create_thread` for work in another folder or long-lived separate threads, which do not report back. Sub-agents and threads created by a bot are linked to its main conversation, appear under that bot's `workThreads` in `bots_list`, and get a robot icon in the sidebar.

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

- **Focused** (default) shows only what the bot sends you, as chat bubbles. Reasoning, tool calls, intermediate text, and context compaction are hidden. The bot talks to you through `send_user_message` (with optional `important: true` for an unread bot badge and desktop notification), reacts to your messages with `send_user_reaction`, and asks questions through `send_user_prompt`, which replaces `ask_question`. Each `send_user_message` item becomes its own bubble: text renders Markdown in white on the theme accent, darkened when needed for contrast, and each file gets a separate bubble that previews images (click to enlarge), plays videos, and shows the first page of PDFs; clicking a PDF or other file bubble opens the file. Consecutive bot messages appear closer together with subtly squared joining corners. Hovering or focusing a bot bubble reveals its send time alongside the **React** and **Reply** buttons: **React** opens a quick emoji picker (expandable to all supported emojis) and sends a hidden `<reaction>` envelope with a truncated excerpt of the bubble to the bot (clicking the badge or picking the same emoji removes it); **Reply** attaches a removable reply marker to the composer that renders as a quoted reply above your message and scrolls back to the referenced bubble when clicked. Bots can also quote your earlier messages or excerpts with `::message-mention{quote="..."}` (available in all threads and bot chats, always matching the closest earlier user message above the mention). Bots are told to text like a person, usually one short sentence per bubble. A failed turn shows the error type, message and retry count. **Show details** reveals the full error JSON. Focused chat groups identical consecutive failures and counts their occurrences separately from automatic retries. When the bot is idle, **Try again** below the latest alert continues from the last confirmed step. After a question is answered or cancelled, it stays in the chat as a question bubble marked **Answered** with your answers, or **Not answered** with a dashed border. While the bot works, a gray typing bubble appears at the end of the chat and the bot avatar at the top shows its working state. A centered divider marks the first message of each local day with its date and time (for example, **Today 1:53 PM** or **Today 13:53**, depending on the system clock format). The first unread message adds **New messages** to the same line, even when it falls in the middle of a day.
- **Agentic** shows the same underlying conversation with its full reasoning, tool calls, intermediate messages, and compaction boundaries.

Regardless of which view is active, every message you send while the bot works is a forced steer: the bot is interrupted right away, even mid-step, and continues from your message with the interrupted work still in its context. There is no queue, and a pending question or tool approval is discarded when you send your message.

In a bot conversation there is no model picker (the bot's model is used), no permission selector, and no Plan/Goal/Ultra modes. Expand prompt, attachments, and the auxiliary panel remain available, including the **Bots** panel. Use the **Show in bots panel** chip above the composer to open that panel with the current bot selected.

Bots are told that you read the chat in **Focused** view by default (and may switch to **Agentic** to inspect reasoning or tool calls), so they must communicate through `send_user_message`, `send_user_reaction`, and `send_user_prompt`, acknowledge your message right away before looking anything up, make each question understandable on its own, and send messages at progress milestones, checkpoints, results, and blockers rather than when an automatic activation starts. Material results are also recorded in Activity. In orchestrator mode they describe the work itself rather than their workers, threads, or tools.

The chat area of a bot's main conversation carries the `bot-chat` class next to `chat-area`, plus `focused-chat` in Focused view and `has-bot-view-tabs` when the tab strip is shown, so themes and plugin styles can target bot chats. Focused bubbles use `focused-bot-bubble`.

If Avi closes or restarts while a bot is working, its current activation resumes from the interrupted response when Avi starts again. Clicking **Stop** explicitly cancels that activation, so it is not resumed after a restart.

## Sidebar

- The **…** menu in the **Bots** header offers **New bot**, **Import bot**, **Snooze**, and **Show inactive bots**. The button remains highlighted while a global Snooze is active; open **Snooze** to see the remaining time or reset it.
- Inactive bots are hidden from the sidebar by default. **Show inactive bots** reveals them dimmed, and the choice lasts until Avi restarts.
- The bot's context menu offers **Bot settings**, **Activate now**, **Snooze**, and **Delete bot...**. Per-bot Snooze uses the same 1h, 6h, 24h, until-restart, and Reset options as global Snooze, but blocks scheduled activations only for that bot. Manual activation remains available. Delete removes the conversation; memory and Activity files stay on disk.
- The sidebar indicator reflects the bot state: a spinner while working, a green dot while active and waiting for its next routine, or a gray moon while sleeping because of Snooze, a manual pause, or the schedule window. Disabled bots use a gray dot and appear dimmed. Important unread messages from `send_user_message` show an unread badge beside the bot.
