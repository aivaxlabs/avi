# RPC conversation notifications

Connect to the isolated, bidirectional conversation endpoint:

```http
GET /rpc/conversations/streams/<thread-id> HTTP/1.1
Upgrade: websocket
Connection: Upgrade
Authorization: Bearer <api-key>
Sec-WebSocket-Protocol: avi-orpc-draft2
```

Requests accepted by this socket are documented under [threads and messages](conversations.md), [child conversations](child-threads.md), and [chat and Goals](chat.md). This page documents server events.

## Event delivery

Events are acknowledged ORPC calls in the server-to-client direction: Avi sends an `ORPC/1 REQ` frame with the dotted event method (`conversation.ready`, `conversation.event`) and an envelope that wraps the event payload:

| Field | Type | Description |
| --- | --- | --- |
| `eventId` | string | Stable event identifier used to deduplicate redelivery. |
| `expiresAt` | number | Epoch-millisecond acceptance deadline (`now + 180 s`). A client may reject an expired event; the server keeps the channel open and the client recovers skipped events through `conversations:context` when it detects a sequence gap. |
| `params` | object | Event payload documented per event below. |

The client must answer with a final `RES` frame; Avi treats the literal bytes `OK` as acceptance. Repeating the same event under a new request id returns `OK` without re-emitting it; conflicting content under a known `eventId` fails. See [RPC overview](overview.md#events-server-to-client).

## `conversation:ready`

Avi sends this event immediately after a successful WebSocket upgrade. The `params` are:

| Field | Type | Description |
| --- | --- | --- |
| `sequence` | `0` | Initial sequence marker for this socket. |
| `conversationId` | string | Conversation ID inferred from the URL. |
| `recoveryMethod` | `"conversations:context"` | Method to call for authoritative recovery state. |

```json
{
  "eventId": "5c0f3c2a-8a41-4c6e-9c7f-1e2d3a4b5c6d",
  "expiresAt": 1790000000000,
  "params": {
    "sequence": 0,
    "conversationId": "thread-id",
    "recoveryMethod": "conversations:context"
  }
}
```

## `conversation:event`

Detailed chat events are wrapped in this event. The `params` are:

| Field | Type | Description |
| --- | --- | --- |
| `sequence` | number | Per-socket event sequence. Starts at 1 and increments for every forwarded event. |
| `conversationId` | string | URL conversation ID. Events for other conversations are not forwarded. |
| `event` | object | Original `chat:event` payload. It always contains the same `conversationId`. |

```json
{
  "eventId": "8d1e4f3b-9b52-4d7f-8d80-2f3e4b5c6d7e",
  "expiresAt": 1790000000000,
  "params": {
    "sequence": 17,
    "conversationId": "thread-id",
    "event": {
      "type": "message",
      "conversationId": "thread-id",
      "message": {}
    }
  }
}
```

## Conversation event types

Every event includes `type` and `conversationId`; the table lists its additional fields.

| `event.type` | Additional fields | Description |
| --- | --- | --- |
| `message` | `message`: [`Message`](types.md#message); `previousStatus`?: string | New or updated persisted message. A queue-to-steer promotion includes the previous status. An explicit user Stop persists `stoppedByUser: true` on the aborted message. Streamed text, reasoning, tool calls, and tool results arrive through message segment updates. Tool-call segments are lightweight projections; retrieve omitted arguments, result, and media through [`conversations:tool-call-details`](conversations.md#conversationstool-call-details). |
| `conversation` | `conversation`: [`Conversation`](types.md#conversation) | Updated conversation metadata or state. |
| `message-delete` | `messageId`: string; `wasPending`?: boolean | A persisted message was deleted. `wasPending: true` identifies a queued or steered message. |
| `run-state` | `running`: boolean; `startedAt`?: number | Authoritative active-run state, including tool execution and finalization. `startedAt` is Unix time in milliseconds and is present only when `running` is true. Persisted message status does not replace this state: a message may finish before the run does or remain `streaming` after a crash. |
| `block-state` | `blocked`: boolean | Whether the conversation is currently blocked. |
| `queue-order` | `steerMessageIds`: string[]; `queuedMessageIds`: string[]; `messageIds`: string[] | Current steer, ordinary queue, and combined message order. |
| `mcp-waiting` | `waiting`: boolean | Whether startup is waiting for MCP configuration or connection. |
| `tasks` | `tasks`: [`Task[]`](types.md#task) | Complete current task list. |
| `error` | `message`: string | Conversation-level execution error. |
| `permission-request` | `approvalId`: string; `toolName`: string; `invocationSummary`: string; `workspacePath`: string; `input`: any JSON value | Tool execution requires a decision. Resolve with [`chat:resolve-approval`](chat.md#chatresolve-approval). |
| `permission-cancelled` | `approvalId`: string | A pending approval is no longer actionable. |
| `permission-resolved` | `approvalId`: string; `decision`: string | An approval was resolved. |
| `question-request` | `questionId`: string; `questions`: [`Question[]`](types.md#question) | Structured user input is required. Answer with [`chat:answer-question`](chat.md#chatanswer-question). |
| `question-answered` | `questionId`: string; `answers`: array of `{ question, answer }` | A pending question was answered. Each answer is a string or, for multiple choice, an array of strings. |
| `question-cancelled` | `questionId`: string; `reason`?: `"afk"` | A pending question request was cancelled. |
| `subagent-created` | `subagent`: [`Conversation`](types.md#conversation) | A sub-agent conversation was created for this parent. |
| `rubber-duck-created` | `rubberDuck`: [`Conversation`](types.md#conversation); `rootConversationId`: string | A Rubber Duck conversation or its interview thread (`rubber_duck_subject`) was created for this root thread. |

`semaphore-state` is a global internal chat event without `conversationId`. It is deliberately **not** forwarded to conversation WebSockets. Recover the current owned wait and global semaphore snapshot through [`conversations:context`](conversations.md#conversationscontext).

The global `WS /rpc` endpoint does not receive `conversation:ready` or `conversation:event` events.

## Reconnection and recovery

Sequence numbers are scoped to one socket and do not continue across reconnects. After reconnecting:

1. Wait for `conversation:ready` with `sequence: 0`.
2. Call `conversations:context` on the same socket.
3. Replace local conversation, message, queue, run, approval, question, semaphore, task, and child-thread state with that result.
4. Process newly received `conversation:event` events in increasing sequence order.

The context snapshot is authoritative; clients should not infer missed events from sequence values across different sockets.
