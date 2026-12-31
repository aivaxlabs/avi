# RPC chat and Goals

These methods are available on `WS /rpc/conversations/streams/:thread-id`. The server infers and enforces `conversationId` from the URL, so omit it unless a method table states otherwise. Responses use the shared objects in [RPC types](types.md). Calls are ORPC `REQ` frames on the `avi-orpc-draft2` subprotocol; the wire method is the dotted form of the heading name and the JSON shown in examples is the frame content.

### Assistant message asides

RPC preserves the original message text. Resolve each `::aside-toggle{id=item-01}` against a top-level `::aside{id=item-01}` block closed by a line containing `::` in that same message. Multiple toggles can reference one block, including from table cells. Desktop opens the Markdown body in the auxiliary panel. For plain Markdown compatibility, emit `*#item-01*` for the toggle and `# item-01` followed by a blank line and the body for the block.

## `chat:send`

Sends a user message, steers or queues it behind an active run, or waits for an owned semaphore. When the thread is waiting on a structured question or a tool approval, the message cancels that pending request, interrupts the waiting turn, and continues with the message at the next boundary.

For voice messages, select a model with `capabilities.audio` and include an `input_audio` [attachment](types.md#attachment). Avi Mobile sends mono PCM16 at 16 kHz as a complete RIFF/WAVE file in standard padded base64, without a data URL prefix. Desktop checks the container and metadata and passes the audio directly to supported models without transcribing it. Stay within both the 10 MiB upload limit and the model's media limit: unsupported or over-model-limit media becomes a file reference.

When inserting a message switches models in delivery order (steered first, then queued), all pending messages after it inherit its `model`. Each keeps its own permissions, work mode, Ultra flag and supported reasoning effort. An incompatible effort switches to the incoming message's supported effort or the model default. The conversation stream emits `message` updates for affected messages.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `model` | string | Yes | Configured model ID. |
| `messageId` | string | No | Unique client-generated message ID (1–128 ASCII letters, digits, `_` or `-`). Match the user message event and the send result by this ID, regardless of arrival order. If omitted or invalid, Avi generates an ID. |
| `text` | string | No | Message text. May be empty when attachments are present. |
| `attachments` | [`Attachment[]`](types.md#attachment) | No | Message attachments. Defaults to `[]`. |
| `delayMinutes` | integer | No | Schedule delivery in 3, 5, 10, 30, 60, 120, 240, 360 or 720 minutes. Overrides `steer`. Other durations are rejected. |
| `steer` | boolean | No | Prefer steering an active run instead of ordinary queueing. Defaults to `false`. |
| `reasoningEffort` | string \| null | No | Provider-specific reasoning effort. Defaults to `null`. |
| `permissionMode` | [`PermissionMode`](types.md#common-scalar-types) | No | Tool approval behavior. For threads with a saved composer mode, uses that mode. Otherwise defaults to `"approve_for_me"`. |
| `workMode` | `"plan"` \| `"goal"` \| null | No | Explicit Plan or active-Goal work mode. Defaults to `null`. Desktop Pursuit is represented by `"goal"` together with `ultraMode: true`; no Pursuit enum value is added. |
| `ultraMode` | boolean | No | Enables Ultra orchestration. Defaults to `false`; it cannot be combined with Plan mode. Together with `workMode: "goal"`, it represents Desktop Pursuit. |
| `queuePriority` | boolean | No | When queueing during an active run, insert before non-priority messages. Defaults to `false`. |
| `project` | object | No | Project metadata forwarded to the run. Defaults to `{}`. |

`userInitiated` is always forced to `true`. Supplying a non-null `goalId` is rejected; start a Goal with `goals:start` or continue it with `workMode: "goal"`.

Sending with `workMode: "goal"` reuses the existing Goal without auxiliary preparation or changes to its `specification` or `revision`. Sending a message never changes the Goal state: it does not start, resume, restart, pause, or stop an existing Goal. After `completed`, `blocked`, or `cancelled`, messages are sent as ordinary turns outside the Goal. A paused Goal remains paused; use `goals:change` with `resume` to resume automatic iterations. Use `goals:change` with `edit` to explicitly replace the specification. Follow-up criteria stay in conversation history and guide execution without rewriting the persisted objective. Goal instructions require executing unmet work, not merely assessing it, except when the user explicitly requests status-only reporting.

The base prompt keeps the main implementation with the agent and encourages parallel delegation of independent exploration, research, analysis, and tests. It prefers multiple bounded assignments when several independent tasks exist, prohibits duplicating delegated work, and requires inspecting, guiding, and integrating sub-agent work. Session-specific instructions define any different division of work or scope restrictions. The effective Ultra mode additionally requires the orchestrator to retain the main and most demanding implementation, using sub-agents for bounded, less demanding supporting tasks and independent critique; Plan delegation remains read-only. Mode-specific responsibilities are injected only for the active mode. This is an instruction policy, not a tool-availability restriction; the request schema is unchanged.

### Result

[`SendResult`](types.md#sendresult). Use `queued` and `message.status` to distinguish immediate, steered, queued, and semaphore-waiting messages.

```json
{
  "operationId": "8b9c0d1e-2f3a-4be7-4cf8-6d7e8f9a0b1c",
  "expiresAt": 1790000000000,
  "params": {
    "model": "provider:model",
    "text": "Inspect the failing tests",
    "permissionMode": "approve_for_me",
    "queuePriority": true
  }
}
```

### Errors

- `Set workMode to goal or use goals:start instead of supplying goalId.`
- `This conversation is replacing a message. Try again when it finishes.`
- `Ultra mode cannot be used with Plan mode.`
- `The selected model is no longer configured. Choose another model in Settings.`
- `Write a message or attach a file.`

## `chat:replace-user-message`

Replaces an editable user message, deletes subsequent run history, and sends the replacement. Pending `queued` and `steered` messages retain their IDs, delivery modes, and order. An existing Goal keeps its state and revision. Replacing its first request with Goal and Ultra enabled resets the scout and team context for an active Goal and prepares the new text again unless the specification was manually edited. Other replacements preserve the specification. A new Goal is created only when `workMode` is `"goal"` and the thread has no Goal. The replacement user message persists its model, reasoning effort, work mode, and Ultra flag; these parameters become the restored composer selection when the thread is reopened.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `messageId` | string | Yes | User message to replace. Queued, steered, hidden, and agent-authored messages are not editable. |
| `model` | string | Yes | Model used for the replacement run. |
| `text` | string | Yes | Replacement text. |
| `attachments` | [`Attachment[]`](types.md#attachment) | No | Replacement attachments. |
| `reasoningEffort` | string \| null | No | Provider-specific reasoning effort. |
| `permissionMode` | [`PermissionMode`](types.md#common-scalar-types) | No | Tool approval behavior. |
| `workMode` | `"plan"` \| `"goal"` \| null | No | Replacement work mode. |
| `ultraMode` | boolean | No | Enables Ultra orchestration. |

### Result

[`SendResult`](types.md#sendresult).

### Errors

- `This message cannot be edited.`
- `This conversation is already replacing a message.`
- The applicable `chat:send` validation errors.

## `chat:react`

Adds, replaces, or removes a user emoji reaction on a Focused bot message bubble (`send_user_message` item) and delivers a hidden `<reaction>` envelope with a truncated excerpt of that bubble to the bot.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `targetId` | string | Yes | Bubble identifier (`<messageId>:<segmentIndex>:<itemIndex>`). |
| `emoji` | string \| null | No | Supported reaction emoji (`❤️`, `👍`, `👎`, `😂`, `😮`, `😢`, `👀`, `💔`, `🎉`, `🙏`, `🔥`, `✅`), or `null` to remove the reaction. Defaults to `null`. |

### Result

[`SendResult`](types.md#sendresult).

### Errors

- `Reactions are only available in bot chats.`
- `emoji must be one of: ...`
- `This message cannot receive reactions.`

## `chat:retry`

Retries an assistant response. With `resumeFromFailure`, Avi uses the same persisted-message serialization as ordinary continuation: confirmed tool results, media, and model/interface-compatible provider continuation are preserved, and only tools without recorded results execute again. Recovery includes the source user prompt when it has status `error`, `aborted`, or `waiting_mcp`, including an interruption before MCP initialization finished. If compaction already covered that prompt, recovery uses the checkpoint instead of replaying discarded history.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `model` | string | Yes | Model used for the retry. |
| `assistantMessageId` | string | Yes | Assistant message to retry. |
| `resumeFromFailure` | boolean | No | Resume from preserved failure/tool history instead of restarting the response. Defaults to `false`. |
| `permissionMode` | [`PermissionMode`](types.md#common-scalar-types) | No | Tool approval behavior. Defaults to `"approve_for_me"`. |

### Result

| Field | Type | Description |
| --- | --- | --- |
| `conversation` | [`Conversation`](types.md#conversation) | Updated conversation. |
| `message` | [`Message`](types.md#message) \| null | Target assistant message when recovery starts. `null` for a full restart or an already-active run. |
| `queued` | boolean | `true` when a run is already active; this call does not enqueue another retry. `false` when starting recovery or a full restart. |

An invalid recovery target or missing eligible prompt/checkpoint rejects the request through the normal RPC error envelope; it no longer returns a successful no-op. Use the conversation's `run-state` events to track execution, because a run can finish before the reply arrives. The returned recovery message is the pre-resume snapshot; message events carry its updated status.

## `chat:expand-prompt`

Expands a draft through the configured auxiliary model and replaces supported `%...%` placeholders.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `prompt` | string | Yes | Draft prompt to expand. Must contain non-whitespace text. |

### Result

A string containing the expanded prompt.

### Errors

- `Write a prompt before expanding it.`
- `Configure an auxiliary model to expand prompts.`
- `The configured auxiliary model is unavailable.`
- `Conversation not found.`
- Placeholder or auxiliary JSON validation errors.
- `The auxiliary model attempted to call a tool.`

## `chat:translate-prompt`

Translates a draft to English. Uses the AIVAX translation API (`/api/v1/generations/translate`) when an AIVAX account is connected; otherwise uses the configured auxiliary model, or `model` when no auxiliary model is configured.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `prompt` | string | Yes | Draft prompt to translate. Must contain non-whitespace text. |
| `model` | string | No | Chat model ID used when AIVAX is not connected and no auxiliary model is configured. |

### Result

A string containing the translated prompt.

### Errors

- `Write a prompt before translating it.`
- `Connect AIVAX, configure an auxiliary model, or select a chat model.`
- `The selected model is unavailable.`
- `AIVAX returned an empty translation.` or an AIVAX API error.
- `The model did not return a translated prompt.`
- `The model attempted to call a tool.`

## `chat:resolve-approval`

Resolves a pending tool approval for this conversation. `allow_all` also persists permission guidance.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `approvalId` | string | Yes | Pending approval ID. |
| `decision` | `"allow"` \| `"allow_all"` \| `"disallow"` | Yes | Approval decision. |

### Result

Boolean: `true` when a matching pending approval was resolved; `false` when it does not exist, belongs to another conversation, or the decision is invalid.

Successful resolution can emit a [`permission-resolved`](streaming.md#conversation-event-types) event.

## `chat:question-activity`

Restarts the configured inactivity timeout of a pending structured question without submitting answers. **Settings → Tuning → Question inactivity timeout** applies to new questions and persists as `questionAfkTimeoutSeconds`: `30`, `120` (default), `600`, or `0` (Never), in seconds. Plan-mode questions remain exempt from expiration.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `conversationId` | string | Yes | Conversation owning the request (injected by conversation-scoped RPC). |
| `questionId` | string | Yes | Pending question request ID. |

Returns `true` for a matching pending request, including Plan mode; `false` for a missing or differently scoped request. Resolved or expired questions are never reopened. Clients should report pointer movement, clicks, keyboard input, and scrolling inside the question UI, not unrelated page activity.

Desktop bridge: `window.chatApp.chat.questionActivity({ conversationId, questionId })`. Quick Chat uses `window.chatApp.quickChat.questionActivity({ sessionId, questionId })` through the local-only `quick-chat:question-activity` channel, which enforces window ownership of the session and returns the same boolean result.

Quick questions are Desktop-only and have no RPC, MCP, or Core API method. The main window uses `window.chatApp.quickQuestion`:

| Method | Logical IPC | Description |
| --- | --- | --- |
| `open(context)` | `quick-question:open` | Creates an in-memory read-only session and returns its Quick Chat session state. `context` is `{ source, workspacePath?, threadId?, botId?, attachments? }`; `source` is `"chat"`, `"files"`, `"git-review"`, or `"goal"`. `"goal"` requires `threadId` of a thread with an active or paused Goal, uses its history through the latest message plus a Goal progress context, and offers no tools. Up to four `context_marker` attachments are kept; `file_reference` and `directory_reference` markers with an absolute `filepath` are expanded with file text or a directory listing. A missing or invalid `workspacePath` falls back to `$HOME`. |
| `ask({ sessionId, text })` | `quick-question:ask` | Sends a question or follow-up. The first question carries the context. Returns `{ message, model }`; rejects while an answer is running. |
| `fork(sessionId)` | `quick-question:fork` | Copies the session into a new ordinary thread in the workspace and closes the session. Returns `{ conversation }`. Rejects while running or before the first question. |
| `close(sessionId)` | `quick-question:close` | Stops and discards the session. Returns `false` for an unknown session. |
| `onEvent(callback)` | `quick-question:event` | Receives `message`, `run-state`, and `error` events with `sessionId`, in the same shapes as `quick-chat:event`. |

The Quick Chat window is also desktop-only. It is a temporary thread, not an in-memory session. `window.chatApp.quickChat`:

| Method | Logical IPC | Description |
| --- | --- | --- |
| `open(payload?)` | `quick-chat:open` | Opens a maximizable window. `payload` may be `{ projectPath }` for an existing directory; omitted, it starts in `$HOME`. Returns `{ conversationId, sessionId }`. Rejects when the Quick chat model is missing or the directory does not exist. |
| `fork(conversationId)` | `quick-chat:fork` | Converts that window's temporary conversation into an ordinary thread, opens it in the main window, and closes the Quick Chat window without deleting it. The caller must own the window. Returns `{ conversation }`. |

The window receives the same `chat:event` stream as the main window for its conversation, and uses `window.chatApp.chat` for send, stop, retry, compaction, questions, and approvals.

### Directory changes (Desktop bridge only)

For ordinary threads and Quick Chat windows, `window.chatApp.conversations.setProject({ conversationId, projectPath })` (`conversations:set-project`) updates the working folder immediately. To switch when a message is delivered instead, the Desktop composer passes `project.path` and `changeDirectory: true` to `chat:send`. Queue and Steer defer the switch until delivery. Neither `conversations:set-project` nor the `changeDirectory` option is part of public RPC v1. See [Core threads](../core/threads.md#threadhandle).

## `chat:answer-question`

Answers or cancels a pending structured question request.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `questionId` | string | Yes | Pending question request ID. |
| `cancelled` | boolean | No | Cancel without submitting answers. Defaults to `false`. |
| `answers` | object[] | Yes unless cancelled | Exactly one answer per requested question, in the same order. Each object contains `question` and `answer`. |
| `answers[].question` | string | Yes | Must match the corresponding pending question text. |
| `answers[].answer` | string \| string[] | Yes | Non-empty string for text/single-choice questions; non-empty deduplicated string array for multiple-choice questions. |

### Result

Boolean: `true` when the matching pending request was handled; `false` when it does not exist or belongs to another conversation.

### Errors

- `Every question must have exactly one answer.`
- `Answer <number> does not match its question.`
- `Answer <number> must contain selected options.`
- `Answer <number> must be non-empty.`

## `chat:context-usage`

Calculates current context-window usage.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `model` | string | No | Model used to resolve a context limit. |
| `contextLimit` | number | No | Explicit context-window limit override. |

### Result

[`ContextUsage`](types.md#contextusage).

## `chat:statistics`

Aggregates request latency, token usage, estimated token cost, and tool-call statistics for the thread.

### Params

The URL supplies `conversationId`. Omit `params` for full statistics or pass `{ "costOnly": true }` for the estimate alone.

### Result

[`ThreadStatistics`](types.md#threadstatistics), or just `{ cost }` when `costOnly` is `true`.

## `chat:compress-quick`

Removes replaceable historical tool-result content without calling a model.

### Params

Omit `params`; the URL supplies `conversationId`.

### Result

| Field | Type | Description |
| --- | --- | --- |
| `conversation` | [`Conversation`](types.md#conversation) | Updated conversation. |
| `messages` | [`Message[]`](types.md#message) | Updated persisted messages. |
| `replacedResults` | number | Number of tool results replaced. |
| `charactersRemoved` | number | Number of characters removed from stored context. |

### Errors

- `Wait for the current response to finish before compressing context.`
- `Conversation not found.`

## `chat:compress`

Creates and persists a context checkpoint using the configured compactation model, falling back to the chat model. A compression message records a `context-compression` segment with `inputTokens` and `outputTokens`.

`contextCheckpoint` remains the summary alone. When projecting it into model history, Avi adds a resume instruction and references to available [temporary snapshots](../../Context%20management.md#conversation-compaction), newest first. A failed snapshot write does not fail `chat:compress`.

The request contains normalized conversation and in-flight tool messages followed by a final user checkpoint instruction. Provider-specific reasoning/continuation metadata is excluded while semantic content and paired tool calls/results are retained. Context-window retries use full in-flight tool history, then remove the oldest 30%, then 60%, then retain the 60% cut while also pruning intermediate assistant messages. The chat-model fallback uses the same sequence. The request and response schema is unchanged.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `model` | string | No | Model used to summarize context. |

### Result

Updated [`Conversation`](types.md#conversation), including `contextCheckpoint`, `checkpointMessageId`, and `contextTokens`.

### Errors

- Active-run compression errors.
- `The model returned an empty context checkpoint.`
- `The model attempted to call a tool while compressing the context.`

## `chat:cancel-queued`

Cancels one queued, steered or delayed message owned by this conversation. Delayed messages have `status: queued` and an ISO `deliverAt`. They cannot be reordered or steered while delayed. When due, Desktop clears `deliverAt` and dispatches the message or appends it to the active queue.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `messageId` | string | Yes | Queued or steered user message ID. |

### Result

| Field | Type | Description |
| --- | --- | --- |
| `conversation` | [`Conversation`](types.md#conversation) | Updated conversation. |
| `cancelled` | boolean | `true` when the message was cancelled. A non-queued or foreign message returns `false` with unchanged order. |
| `queueOrder` | [`QueueOrder`](types.md#queueorder) | Current combined order. |
| `steerMessageIds` | string[] | Current steer-group IDs. |
| `queuedMessageIds` | string[] | Current ordinary queue IDs. |

## `chat:snooze-delayed`

On a conversation stream, pass `messageId` (string) and `minutes` (integer: 3, 5 or 10). Adds that time to the existing deadline, or to the current time if already overdue. Only visible delayed user messages in this conversation are eligible. Returns `{ messageId, deliverAt }` and emits a `message` event with the updated ISO deadline.

## `chat:send-queued-immediately`

On a conversation stream, pass `messageId` (required string) for a visible pending user message in that conversation, including a delayed prompt. Sending now clears its timer. Avi stops the active turn and its sub-agents if needed, then starts just that message with its saved settings and attachments. Other Steer and Queue items remain paused in order after the reply. This action does not bypass a semaphore wait.

Returns the dispatched `message`, remaining `queueOrder` (also `messageIds`), `steerMessageIds` and `queuedMessageIds`. A stale or foreign ID is rejected before interrupting the turn.

## `chat:reorder-queued`

Reorders one queue group and can promote an ordinary queued message to steering. The supplied `messageIds` must cover the target group exactly; otherwise no reorder occurs. If no run is active, promotion or `dispatchNext` can start the next run. A model switch introduced by promotion or reordering applies to the remaining messages after that switch, just as on send.

A manually resumed Steer batch uses the last item's model, effort and mode, with the most restrictive permission in the batch. If any item requires Plan mode, it takes precedence over Goal and Ultra. Each message keeps its ID and emits its own status update. The returned order excludes the entire dispatched batch.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `messageIds` | string[] | No | Complete desired order for the selected group. Defaults to `[]`. |
| `queueType` | `"queue"` \| `"steer"` | Yes | Group being reordered. |
| `steerMessageId` | string \| null | No | Ordinary queued message to promote to steering. Defaults to `null`. |
| `dispatchNext` | boolean | No | When idle, dispatch all steered messages in order in one turn, or one ordinary queued message if there are no steers. Defaults to `false`. |

### Result

| Field | Type | Description |
| --- | --- | --- |
| `reordered` | boolean | Whether the requested order was valid and applied. |
| `steered` | boolean | Whether `steerMessageId` was promoted. |
| `queueOrder` | [`QueueOrder`](types.md#queueorder) | Current combined order. |
| `steerMessageIds` | string[] | Current steer-group IDs. |
| `queuedMessageIds` | string[] | Current ordinary queue IDs. |

## `chat:run-semaphore-now`

Bypasses the current semaphore wait and runs this thread now.

### Params

Omit `params`, or set `params.payload` to the same conversation ID as the URL.

### Result

`true`.

### Errors

- `This thread is not waiting for a semaphore.`

## `chat:cancel-semaphore`

Cancels this thread's semaphore wait.

### Params

Omit `params`, or set `params.payload` to the same conversation ID as the URL.

### Result

Boolean: `true` when a wait existed and was cancelled; otherwise `false`.

## `chat:stop`

Stops the thread and its sub-agents, pauses an active Goal, and preserves queued messages. A tool that is executing is interrupted immediately; its result is not awaited.

### Params

Omit `params`, or set `params.payload` to the same conversation ID as the URL.

### Result

Always `true`.

## `goals:start`

Creates an active Goal and sends its initial prompt. Except for the initial Ultra request replacement described above, auxiliary preparation runs only at creation; an existing active or paused Goal is rejected before any auxiliary call. For follow-up messages, use `chat:send` with `workMode: "goal"` rather than starting another Goal.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `model` | string | Yes | Model used for the Goal run. |
| `specification` | string | Yes | Complete Goal objective and acceptance criteria. |
| `reasoningEffort` | string \| null | No | Provider-specific reasoning effort. |
| `permissionMode` | [`PermissionMode`](types.md#common-scalar-types) | No | Tool approval behavior. For threads with a saved composer mode, uses that mode. |
| `project` | object | No | Project metadata forwarded to the run. |
| `attachments` | [`Attachment[]`](types.md#attachment) | No | Initial Goal attachments. |
| `ultraMode` | boolean | No | Enables Ultra orchestration for the Goal. Set to `true` when starting a Goal in Desktop Pursuit mode; RPC adds no separate Pursuit enum. |
| `tokenLimit` | positive safe integer \| `null` | No | Cumulative assistant input and output token ceiling. Omitted or `null` means unlimited. |
| `timeLimitMs` | positive safe integer \| `null` | No | Cumulative active-time ceiling in milliseconds. Omitted or `null` means unlimited. |

The initial prompt is always sent; clients cannot disable it. While Pursuit preparation is pending, the returned Goal starts with the original specification. With an Auxiliary model, Avi prepares the minimum commitment and independently requests an English Creative Scout brief in parallel, then emits the updated conversation before Ultra planning. The brief is internal guidance, not part of `specification` or a new RPC field. Manual specification edits take precedence. The active-time budget includes this preparation.

### Result

All [`SendResult`](types.md#sendresult) fields plus:

| Field | Type | Description |
| --- | --- | --- |
| `goal` | [`Goal`](types.md#goal) | Newly active Goal. |

### Errors

- `Goal specification is required.`
- `This conversation already has an active Goal.`
- Applicable send/model validation errors.

## `goals:change`

Changes the active Goal lifecycle. Desktop converts amounts in the selected units to `tokenLimit` in tokens and `timeLimitMs` in milliseconds. RPC callers send numbers or `null`.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `action` | `"pause"` \| `"resume"` \| `"edit"` \| `"budget"` \| `"stop"` \| `"completed"` \| `"blocked"` \| `"discard"` | Yes | Lifecycle operation. |
| `specification` | string | For `edit` | Replacement Goal specification. |
| `tokenLimit` | positive safe integer \| `null` | For `budget` | Cumulative assistant input and output token ceiling; `null` removes it. Omit to leave unchanged. |
| `timeLimitMs` | positive safe integer \| `null` | For `budget` | Cumulative active-time ceiling in milliseconds; `null` removes it. Omit to leave unchanged. |
| `summary` | string | For `completed`/`blocked` | Required completion or blocker summary. |
| `stopRun` | boolean | No | Whether to stop the active run when changing state. Defaults to `true`. |

For an active or paused Goal, `action: "budget"` changes only supplied fields, and `null` removes that limit. Budgets default to unlimited. When either cumulative ceiling is reached, Avi pauses the Goal; token usage can exceed its ceiling because a full assistant response is counted. Active elapsed time excludes pauses, and sub-agent usage is not counted separately. A user can raise or remove a limit and resume the Goal from its strip.

`stop` cancels messages queued for the Goal and can emit `message-delete` events.

`completed` requires evidence covering the full objective and follow-up criteria. `blocked` is instructed as a last resort after investigating permitted alternatives and completing independent work; its summary must identify attempted approaches and results, why alternatives cannot advance the remaining work, and the minimum dependency needed to resume. The API validates the required summary, not the truth of the model's evidence. Goal authorization remains scoped to the objective and does not bypass runtime approvals, restrictions, or cancellation.

### Result

| Field | Type | Description |
| --- | --- | --- |
| `result` | [`Goal`](types.md#goal) \| Goal metrics | Goal object for `pause`, `resume`, `edit`, `budget`, `stop`, and `discard`; metrics object for `completed` and `blocked`. |
| `conversation` | [`Conversation`](types.md#conversation) \| null | Updated conversation. |

The completed/blocked metrics object has these fields:

| Field | Type | Description |
| --- | --- | --- |
| `goal_id` | string | Goal ID. |
| `status` | `"completed"` \| `"blocked"` | Final status. |
| `tokens_transacted` | number | Tokens transacted during the Goal. |
| `started_at` | ISO 8601 string | Goal start time. |
| `elapsed_ms` | number | Total elapsed wall-clock milliseconds. |
| `active_time_ms` | number | Milliseconds spent active rather than paused. |
| `summary` | string | Completion or blocker summary. |
| `final_response_instruction` | string | Instruction used to produce the final response. |

### Errors

- `This conversation does not have an active Goal.`
- `Only a completed, blocked, or cancelled Goal can be discarded.`
- `The Goal is already paused.`
- `The Goal is not paused.`
- `Goal specification is required.`
- `A completion or blocker summary is required.`
- `Unknown Goal action.`
