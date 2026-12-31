# Bots

Use bots for persistent, proactive responsibilities that should survive across activations. Use a regular thread or `chat_spawn_subagent` for one-off work.

## Agent tools

Normal threads and Quick Chat can manage bots with:

- `bots_list`: lists every bot, its main thread, directly associated work threads, full configuration, folders, routines, and runtime state.
- `bots_create`: creates a persistent bot and main conversation.
- `bots_update`: changes selected configuration fields without replacing the full configuration.
- `bots_delete`: removes the bot and its main conversation. Persistent files and work threads remain available. This is destructive and requires approval outside Full access.
- `bots_read_activity`: reads a bot's Activity diary entries.
- `bots_activate`: starts an immediate activation while ignoring every automatic rule: enabled state, activation hours, Snoozes, and FIFO capacity; the bot reviews its full scope. It is separate from `chat_send_prompt` to the bot's thread, which queues by default for bot destinations and steers only with explicit `mode: "steer"` (legacy `low_priority: true` = queue, `false` = steer; never combine `mode` with `low_priority`). Automatic sub-agent reports continue to steer. When the bot is already running, a manual activation waits once in memory for the next run and never starts a duplicate.

These tools are intentionally unavailable inside autonomous bot conversations. A bot may coordinate its worker threads, but it must not create or control other bots.

## Configuration

`bots_create` requires `name` and a configured `model`. Other fields are optional:

- `workingFolder`: absolute project folder. If omitted, a dedicated folder under `~/.aivax/bots/` is created.
- `reasoningEffort` and `contextSize`: model-specific overrides. Use an empty string or `0` to restore the model default.
- `personality`: optional personality ID, or an empty string to inherit the global setting.
- `executionMode`: `direct`, `orchestrator`, or `inherit` for the global setting.
- `activationWindow`: local-time `{ days, startMinute, endMinute }`, with weekdays `0` through `6` representing Sunday through Saturday. An empty `days` array means every day. Overnight windows are supported.
- `enabled`: controls automatic activation. An explicit `bots_activate` call can still run a disabled bot once.
- `instructions`, `memory`, and `routines`: create-only initial file content for the new bot's `BOT.md`, `MEMORY.md`, and `routines.json`. `instructions` and `memory` are Markdown strings; `routines` is an array of `{ id, name, cron, prompt, enabled? }`. Avi validates them before persisting anything and writes only inside the new bot's isolated data folder. Omitted fields keep their defaults, with `MEMORY.md` inheriting project memory when present.

`bots_update` accepts the same configuration fields inside `changes`, but not `instructions`, `memory`, or `routines`. Send only fields that should change.

## Instructions and routines

Bot instructions and recurring work live as files in the bot data folder, not in the bot configuration:

- `BOT.md`: durable responsibilities, priorities, boundaries, and completion signals, injected into every activation. The bot may edit this file itself; user-requested working-style changes belong in `MEMORY.md`.
- `routines.json`: the bot's recurring routines. Each entry has an `id`, a short `name`, a five-field `cron` expression (for example `0 9 * * 1-5` for weekdays at 09:00), a `prompt` describing the scheduled work, and an optional `enabled` flag. Avi validates the file on every save and reloads it automatically; invalid entries are reported in `bots_list` (`routinesErrors`) and skipped without disabling the others.

Create routines through `bots_create`'s `routines` field when creating the bot, or by writing `routines.json` in the bot's data folder (exposed as `dataFolder` in `bots_list`) for later changes, not by scheduling external jobs.

## Context and storage

A bot inherits global and working-folder context. `BOTS.md` follows instruction discovery rules but is exposed only to bot threads. Use it for durable bot-only workspace rules; keep one bot's specific purpose in its `BOT.md`.

Runtime-owned data lives under `<working folder>/.avi-bots/<bot id>/`: `BOT.md`, `MEMORY.md`, `routines.json`, and `diary.json`. The Activity file stores a first-person diary of important results, with a title, description, category, and date. It is not a general task board or a log of routine calls.

## Scheduling behavior

The Avi scheduler checks every bot's routines every 30 seconds and starts an activation when one is due. A missed occurrence (while Avi was closed or the bot was busy) runs once on the next tick instead of once per missed occurrence, and it is never dropped for being late. Bot-level Snooze, the global Snooze, the global activation window, and the bot's own activation window still gate scheduled routine activations; the windows act as a mask, so a routine due outside them runs once when they open. Routine admission remains FIFO; there is no priority queue, and retired on-disk priority items are inactive and not redelivered.
