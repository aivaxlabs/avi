# RPC bots

Bot methods are available only on the global `WS /rpc` endpoint. Scalar bot IDs use `params.payload` as described in the [RPC overview](overview.md#request-envelope). Desktop folder pickers are not exposed; clients provide `workingFolder` directly. Calls are ORPC `REQ` frames on the `avi-orpc-draft2` subprotocol; the wire method is the dotted form of the heading name and the JSON shown in examples is the frame content.

## Global activation settings and statistics

- `bots:settings` (no payload): returns `{ maxConcurrentBots, executionMode, activationWindow, catchUpMissedRoutines, proactiveActivations, botCollaboration }` from the existing `botSettings` preferences.
- `bots:save-settings`: accepts partial settings. `maxConcurrentBots` is an integer 1–128; `executionMode` is `direct` or `orchestrator`; `activationWindow` is null or `{ days: number[], startMinute: number | null, endMinute: number | null }`. Days are 0–6, minutes 0–1439, equal bounds are invalid. `catchUpMissedRoutines` is a global boolean and defaults to `true`. `botCollaboration` (boolean, default `true`) encourages collaboration with available bots in the model context. It does not change messaging permissions or activation schedules. `proactiveActivations` accepts only `disabled`, `few` (default, every 3 hours) or `more` (hourly). The interval is global, not per bot. Each review uses the configured auxiliary model with recent visible bot replies, routine timing and up to five delivered proactive suggestions per bot (internal history, not an RPC field), and may activate zero to three eligible bots. Reviews consider both follow-ups and new initiatives within each bot’s responsibilities, excluding results already scheduled in time. A proactive run can bypass an enabled bot’s individual Snooze, pause or activation window without resetting them. Global Snooze, global hours and concurrency still apply. Review counts, rejection stages and reason codes are local diagnostics, not settings fields. Invalid values reject the patch. Returns normalized settings and reevaluates pending activations without interrupting work.
- `bots:statistics`: accepts `{ days: 1 | 7 | 30 }` (default 7). Returns `{ days, from, to, totals, bots, timeline }`. Concurrent requests for the same profile and period share one background calculation. Bot rows include `id`, `name`, `conversationId`, `descendants`, `scheduleState`, `running`, and `totals`. Totals include tokens, input/cached/output/reasoning tokens, responses, createdThreads, cost, pricedResponses and unpricedResponses. Timeline entries contain UTC date, usageMessages, tokens, cost and per-bot consumption. Costs are null for incomplete pricing; timestamps describe response usage, not activation duration. Archived descendants with retained messages are included.

`bots:list` additionally exposes `queued`, `effectiveExecutionMode`, `importantUnreadCount` (unread important messages), and distinct `scheduleState` values `queued` and `outside-window`. These are activation admission states, not model inference. `bots:activate` can return `{ queued: true, reason }` instead of true when deferred; null means it did not start. Requests are deduplicated and do not create assistant placeholders until admitted. Global restrictions never gate existing work or restart resumptions. Pending requests are in-memory and do not survive restart.

Bot conversations always receive `send_user_message({ content: [{ type: 'text', text } | { type: 'file', file }], important? })`, `send_user_reaction({ emoji, quote? })`, and `send_user_prompt({ questions })` (the `ask_question` schema) instead of `ask_question`, request protected tool approvals through the regular `permission-request` event, and user messages sent with `chat:send` to a running bot are steered and interrupt the active run immediately.

Bot create/update accepts `executionMode: "direct" | "orchestrator" | null`; null inherits the global default. It also accepts `permissionMode: "read_only" | "approve_for_me" | "full_access"`; `read_only` blocks every tool call that requires approval instead of prompting; new/migrated bots and invalid values default to `approve_for_me`, and omitted update fields preserve the stored value. Full access skips automatic tool approvals, including destructive tools, for new activations, restart resumptions, and bot-composer messages. Existing turns are unchanged; generic `chat:send`/`chat:retry` retain their per-call permission contract.

The global `catchUpMissedRoutines` setting applies to all bots. When enabled, eligible occurrences missed while Avi was closed or suspended are recovered once per routine. Occurrences outside the bot or global activation window at their original scheduled time are skipped even with catch-up off. Eligible pending occurrences can wait for admission, which still checks the current windows, Snooze, FIFO order, and capacity. Schedules not yet observed by Avi have no known downtime history to recover.

## Bot response types

### `SnoozeState`

| Field | Type | Description |
| --- | --- | --- |
| `active` | boolean | Whether scheduler snooze is active. |
| `mode` | `"until"` \| `"until-restart"` \| null | Snooze mode. |
| `until` | ISO 8601 string \| null | End time for a timed snooze. |

### `BotRecord`

The stored bot record returned by `bots:create` and `bots:update`.

| Field | Type | Description |
| --- | --- | --- |
| `id` | string | Bot ID. |
| `conversationId` | string | Bot's main conversation ID. |
| `name` | string | Display name. |
| `description` | string | Profile summary, empty by default. |
| `iconSeed` | string | Legacy avatar seed, retained for compatibility. Avi displays `https://orb.aivax.net/<bot-id>` using `id`, independently of this value. |
| `personality` | string \| null | Personality ID, or `null` to inherit the global personality. |
| `workingFolder` | string \| null | Configured working folder, or `null` for the bot default. |
| `model` | string | Configured model ID. |
| `reasoningEffort` | string \| null | Provider-specific reasoning effort. |
| `contextSize` | number \| null | Context-window override. |
| `permissionMode` | `"read_only"` \| `"approve_for_me"` \| `"full_access"` | Persisted tool approval mode; defaults to `"approve_for_me"`. |
| `activationWindow` | object | Local-time schedule window. `days` contains unique weekday numbers from 0 (Sunday) through 6; `startMinute` and `endMinute` are nullable minutes from midnight. |
| `enabled` | boolean | Whether routines may activate the bot. |
| `status` | `"active"` \| `"paused"` | Persisted scheduler status. |
| `snoozeUntil` | ISO 8601 string \| null | Per-bot timed snooze deadline. |
| `activeAssistantMessageId` | string \| null | Active run's assistant message ID. |
| `routineRuns` | `Record<string, ISO 8601 string>` | Last run time per routine ID. |
| `lastActivationAt` | ISO 8601 string \| null | Start time of the latest activation. |
| `createdAt` | ISO 8601 string | Creation time. |
| `updatedAt` | ISO 8601 string | Last update time. |

### `BotSnapshot`

Avi refreshes the snapshot before notifying clients of watched file edits, including for disabled bots. Clients can request `bots:list` after the notification without waiting for a scheduling cycle.

`bots:list` returns every [`BotRecord`](#botrecord) field plus:

| Field | Type | Description |
| --- | --- | --- |
| `resolvedWorkingFolder` | string | Effective working folder after defaults. |
| `resolvedDataFolder` | string | Effective bot data folder. |
| `conversation` | [`Conversation`](types.md#conversation) \| null | Bot's current main conversation. |
| `running` | boolean | Whether the bot currently has an active run. |
| `snooze` | [`SnoozeState`](#snoozestate) | Per-bot snooze state. |
| `scheduleState` | `"working"` \| `"disabled"` \| `"sleep"` \| `"active"` | Derived scheduler state. |
| `activationWindowDescription` | string | Human-readable activation-window summary. |
| `importantUnreadCount` | number | Unread important messages sent through `send_user_message`. Present in bot snapshots; cleared when the conversation is viewed. |

### `ActivityEntry`

| Field | Type | Description |
| --- | --- | --- |
| `id` | string | Activity ID. |
| `title` | string | First-person account of an important result. |
| `description` | string | Self-contained description of the subject, work, and result. |
| `category` | string | One of `progress`, `discovery`, `decision`, `completed`, or `failure`. |
| `createdAt` | ISO 8601 string | Creation time. |

### `BotData`

| Field | Type | Description |
| --- | --- | --- |
| `activity` | [`ActivityEntry[]`](#activityentry) | Explicit diary entries, persisted in `diary.json`. |
| `errors` | `{ activity: string \| null }` | Read/validation error for Activity. A failed file returns `[]`. |
| `error` | string \| null | Load error (`Activity: ...`), or `null` when Activity loads successfully. |

Missing files represent empty Activity with no error. Legacy `work-items.json`, `activity.json`, and `inbox.json` files are never read or imported and remain untouched. Invalid `diary.json` produces an error, not a successful empty result. Direct reads and mutations still fail on invalid data rather than replacing it.

## `bots:list`

### Params

| Field | Type | Description |
| --- | --- | --- |
| `includeData` | boolean, optional | `false` omits `botDataByBot`. Defaults to `true`. Clients that only render the bot list can pass `false`. |

### Result

| Field | Type | Description |
| --- | --- | --- |
| `bots` | [`BotSnapshot[]`](#botsnapshot) | Configured bots with derived runtime and schedule state. |
| `botDataByBot` | `Record<string, BotData>` | Activity keyed by bot ID. Absent when `includeData` is `false`. |
| `schedulerSnooze` | [`SnoozeState`](#snoozestate) | Global scheduler snooze state. |

The method returns an empty collection/state rather than throwing when no bots exist. Bot directories load with CPU-count-bounded parallelism (`Math.max(1, availableParallelism())`) in stable bot order, per-bot failures return `[]`, and one bot's failure does not affect the others. A file that keeps the same modification time, size, and inode since the last `bots:list` is returned from memory instead of being read and validated again.

## `bots:reorder`

Saves the bot display order for the current profile. This is the order returned by `bots:list` and shown in the desktop Bots list; it does not affect activation or queue order. By default, bots are displayed in creation order. Newly created bots are appended and deleted bots are omitted.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `botIds` | array of strings | Yes | Every current bot ID exactly once, in the desired display order. |

### Result

The saved array of bot IDs. An incomplete list, duplicate ID, or unknown ID is rejected without changing the order; fetch `bots:list` again if the bot list has changed.

## `bots:save-routines`

Replaces the routine list of one bot's `routines.json`. This is what the desktop routine editor calls. Validation runs before anything is written: one invalid routine rejects the whole request and leaves the previous file untouched. Fields the method does not know are kept, both at the top level of the document and inside each routine, so the bot's own edits to other fields survive.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `botId` | string | Yes | Bot ID. |
| `routines` | array of `Routine` | Yes | The complete routine list, in order. Each entry takes `id`, `name`, `cron`, `prompt`, and `enabled`. |
| `expectedRoutines` | array of `Routine` | No | Original ordered list. Reject the write if the saved entries differ or fail validation. Derived next run times are ignored. |

### Result

The updated [`BotSnapshot`](#botsnapshot) of the bot.

### Errors

- `Bot not found.`
- `routines must be an array.`
- One `routines.json: ...` message per invalid routine, such as an invalid cron expression or a duplicate ID.

## `bots:save-instructions`

Replaces the contents of one bot's `BOT.md` instructions file atomically and reloads the cached instructions.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `botId` | string | Yes | Bot ID. |
| `instructions` | string | Yes | Full Markdown content to write to `BOT.md`. |
| `expectedInstructions` | string | No | Original Markdown, including line endings. If the file no longer matches, the write is rejected. |

### Result

The updated [`BotSnapshot`](#botsnapshot) of the bot.

### Errors

- `Bot not found.`
- `instructions must be a string.`

## `bots:snooze`

Updates the global bot scheduler snooze.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `durationMinutes` | `60` \| `360` \| `1440` | Conditional | Timed snooze duration. If a timed snooze is already active, the duration extends from its current end. |
| `untilRestart` | boolean | No | Snooze until Avi restarts. Defaults to `false`. |
| `reset` | boolean | No | Clear the current snooze. Defaults to `false`. |

Provide the option matching the desired operation. `reset` clears; otherwise `untilRestart` takes precedence over a duration.

### Result

Updated [`SnoozeState`](#snoozestate).

### Errors

- `Bot Snooze duration must be 60, 360, or 1440 minutes.`

## `bots:snooze-one`

Updates one bot's snooze.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `botId` | string | Yes | Bot ID. |
| `options` | object | No | Same `durationMinutes`, `untilRestart`, and `reset` fields as `bots:snooze`. |

### Result

Updated [`SnoozeState`](#snoozestate).

### Errors

- `Bot not found.`
- `Bot Snooze duration must be 60, 360, or 1440 minutes.`

## `bots:create`

Creates a bot and its main thread.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | No | Display name. Defaults to `"New bot"`. |
| `description` | string | No | Profile summary, up to two lines and 160 characters. Use `""` to clear it. |
| `iconSeed` | string | No | Legacy avatar seed, retained for compatibility. Avi displays `https://orb.aivax.net/<bot-id>` using `id`, independently of this value. |
| `personality` | string \| null | No | Personality ID, or `null` to inherit the global personality. |
| `workingFolder` | string \| null | No | Absolute working folder. Defaults to the bot's dedicated folder. |
| `model` | string | Yes | Model ID. There is no default. Fusion router IDs are rejected. |
| `reasoningEffort` | string \| null | No | Provider-specific reasoning effort. |
| `contextSize` | number \| null | No | Context-window override. |
| `permissionMode` | `"read_only"` \| `"approve_for_me"` \| `"full_access"` | No | Defaults to `"approve_for_me"`; invalid values use the default. |
| `activationWindow` | object | No | Local-time schedule `{ days?, startMinute?, endMinute? }`. Weekdays are 0–6 and minutes are 0–1439 or `null`. |
| `enabled` | boolean | No | Whether routines may activate the bot. Defaults to `true`. |

### Result

The stored [`BotRecord`](#botrecord), without the derived `BotSnapshot` fields from `bots:list`.

```json
{
  "operationId": "7a8b9c0d-1e2f-4ad6-4be7-5c6d7e8f9a0b",
  "expiresAt": 1790000000000,
  "params": {
    "name": "Release monitor",
    "model": "provider:model",
    "workingFolder": "C:\\Code\\project",
    "enabled": false
  }
}
```

## `bots:update`

Partially updates a bot. Changes to `workingFolder`, `model`, or `name` are synchronized to its main conversation. A Fusion router `model` is rejected.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | Yes | Bot ID. |
| `changes` | object | Yes | Partial object using `bots:create` configuration fields. It may also contain `status` and `enabled`. Instructions and routines are not configuration fields: they live in `BOT.md` and `routines.json` in the bot data folder. |

### Result

Updated [`BotRecord`](#botrecord).

### Errors

- `Bot not found.`

## `bots:delete`

Deletes a bot configuration and its managed runtime state.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `payload` | string | Yes | Bot ID. |

### Result

`true`.

### Errors

- `Bot not found.`

## `bots:clear-thread`

Clears the bot's current thread content while retaining the bot configuration.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `payload` | string | Yes | Bot ID. |

### Result

The reset [`Conversation`](types.md#conversation).

### Errors

- `Bot not found.`

## `bots:full-reset`

Performs a destructive bot reset: stops descendant work, clears pending approvals and questions, removes managed bot data while preserving `mcpconfig.json` in the default data folder, and resets scheduler state.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `payload` | string | Yes | Bot ID. |

### Result

`true`.

### Errors

- `Bot not found.`

## `bots:activate`

Starts an explicit activation separately from prompts sent to the bot's thread, bypassing enabled, individual and global activation-window, Snooze, routine schedule, and FIFO capacity checks. When the bot is free it starts immediately; when the bot is working, one explicit activation waits once in memory and starts right after the current run. Repeated requests while working keep that single waiting activation; the bot reviews its full scope. It does not start a duplicate run. If it fails to start, the waiting activation is discarded.

### Params

`payload` is either the bot ID string or an object:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `botId` | string | Yes | Bot ID. |

### Result

`true` when activation started; `{ queued: true, reason: "working" }` when it will start after the current run; `null` when activation fails to start.

### Errors

- `Bot not found.`

The former `bots:resolve-approval`, `bots:reply-pendency`, `bots:complete-pendency`, `bots:update-work-item`, `bots:remove-priority-item`, and `bots:reorder-priority-queue` operations have been removed. Prompts to a bot's main thread use the ordinary chat queue: `chat_send_prompt` queues by default for bot destinations and steers only when `mode: "steer"` is explicit (`low_priority: true` remains compatible as queue, `false` as steer; do not combine `mode` with `low_priority`). On upgrade, each pending prompt becomes a `queued` message with `fromAgent: true` on the bot’s main thread. The migration preserves order and attachments and removes the former queue in the same transaction.

Bot scheduler broadcasts such as `bots:updated`, `bots:snooze`, and `bots:work-state` are internal Electron events and are not remote RPC notifications.
