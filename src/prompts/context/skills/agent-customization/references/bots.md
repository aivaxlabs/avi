# Bots

Use bots for persistent, proactive responsibilities that should survive across activations. Use a regular thread or `chat_spawn_subagent` for one-off work.

## Agent tools

Normal threads and Quick Chat can manage bots with:

- `bots_list`: lists every bot, its main thread, directly associated work threads, full configuration, folders, and runtime state.
- `bots_create`: creates a persistent bot and main conversation.
- `bots_update`: changes selected configuration fields without replacing the full configuration.
- `bots_delete`: removes the bot and its main conversation. Persistent files and work threads remain available. This is destructive and requires approval outside Full access.
- `bots_read_activity`: reads a bot's Activity diary entries.
- `bots_activate`: starts an immediate activation while ignoring every automatic rule: enabled, period, idle, individual and global windows, Snoozes, activation limit, and FIFO capacity. Without `workQueueId`, a waiting priority item runs first; otherwise the next Work queue item runs. An empty Work queue and an empty priority queue review the bot's full scope without a recurring focus task. It never starts a duplicate run for a bot that is already running.

These tools are intentionally unavailable inside autonomous bot conversations. A bot may coordinate its worker threads, but it must not create or control other bots.

## Configuration

`bots_create` requires `name` and a configured `model`. Other fields are optional:

- `workingFolder`: absolute project folder. If omitted, a dedicated folder under `~/.aivax/bots/` is created.
- `instructions`: recurring responsibilities, priorities, boundaries, and completion signals.
- `workQueue`: ordered recurring tasks distributed round-robin across successful activations. The current item is supplied as the activation's focus. An empty list activates without a recurring focus task.
- `reasoningEffort` and `contextSize`: model-specific overrides. Use an empty string or `0` to restore the model default.
- `personality`: optional personality ID, or an empty string to inherit the global setting.
- `executionMode`: `direct`, `orchestrator`, or `inherit` for the global setting.
- `activationMode`: `static` runs every due period; `smart` can request idle time when no meaningful work remains.
- `activationPeriodMinutes`: positive interval between automatic activations.
- `maxActivations`: consecutive activation limit before cooldown; `0` means unlimited.
- `activationWindow`: local-time `{ days, startMinute, endMinute }`, with weekdays `0` through `6` representing Sunday through Saturday. An empty `days` array means every day. Overnight windows are supported.
- `enabled`: controls automatic activation. An explicit `bots_activate` call can still run a disabled bot once.

`bots_update` accepts the same fields inside `changes`. Send only fields that should change.

## Context and storage

A bot inherits global and working-folder context. `BOTS.md` follows instruction discovery rules but is exposed only to bot threads. Use it for durable bot-only workspace rules; keep one bot's specific purpose in its `instructions` field.

Runtime-owned data lives under `<working folder>/.avi-bots/<bot id>/`: `MEMORY.md` and `diary.json`. The Activity file stores a first-person diary of important results, with a title, description, category, and date. It is not a general task board or a log of routine calls; old bot work state is not migrated.

In its conversation, the bot communicates with the user through `send_user_message`, `send_user_reaction`, and `send_user_prompt` (instead of `ask_question`), and records material diary entries through `bot_activity_append`. Users can switch the conversation view between **Focused** (showing only chat bubbles, reactions, and prompts) and **Agentic** (showing reasoning, tool calls, and every message) directly below the bot's avatar without clearing history. Protected tool calls show the regular inline approval card in the chat.

Deleting a bot does not delete its data folder. **Full reset** keeps configuration but removes conversation history, work threads, tasks, Goals, memory, Activity, and bot-owned files. Custom project files and MCP settings are preserved.

Bots execute bounded exploration, research, data gathering, audits, status checks, and short diagnostics directly. They delegate with `chat_spawn_subagent`, whose report returns to the bot automatically, and reserve `chat_create_thread` for work in another folder or long-lived, separate threads that do not report back. Sub-agents and worker threads are associated with the bot's main conversation and appear under `workThreads` in `bots_list`.

Any thread or bot can mention `::mention{bot-id="<bot id>"}` or `::mention{thread-id="<thread id>"}` in a completed response; Avi delivers the full text to each target in a `<cross-message mention="true">` envelope. Mentions, sub-agent reports, and `chat_send_prompt` messages to a bot are added to its priority queue and handled in a later activation, not immediately.

## Creation sequence

1. Call `bots_list` and avoid duplicate responsibilities.
2. Confirm the recurring purpose, working folder, configured model, and schedule.
3. Call `bots_create`.
4. Call `bots_list` to verify persisted configuration and resolved folders.
5. Call `bots_activate` only when an immediate first activation is wanted.

Use `/create-bot` for this guided sequence.
