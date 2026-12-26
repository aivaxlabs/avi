# RPC child conversations

This page covers side chats, sub-agent listings, and Rubber Duck listings. Shared objects use the [`Conversation`](types.md#conversation) and [`Message`](types.md#message) types. Calls are ORPC `REQ` frames on the `avi-orpc-draft2` subprotocol; the wire method is the dotted form of the heading name and the JSON shown in examples is the frame content. See the [RPC overview](overview.md).

Child listings include `lastMessageRole`, `lastMessageStatus`, and `lastMessageUpdatedAt` for the latest visible message, excluding `queued` and `steered` messages. These fields are `null` if no message qualifies. A `streaming` snapshot alone does not establish failure.

## ID behavior by socket

On global `WS /rpc`, parent/child IDs are explicit parameters. On `WS /rpc/conversations/streams/:thread-id`, Avi derives the parent ID from the URL:

- scalar list methods should omit `params`;
- `side-chats:create` should omit `parentConversationId`;
- a conflicting `parentConversationId` is rejected.

## `side-chats:list`

Available on both sockets.

**Global params:** scalar parent ID wrapped in `params.payload`.

| Field | Type | Required | Description |
|---|---|---:|---|
| `params.payload` | string | yes on global | Parent conversation ID. |

**Conversation-socket params:** none.

**Result:** `Conversation[]`, containing direct side chats ordered by creation time.

## `side-chats:create`

Available on both sockets. Forks the parent's visible history into a new side chat and appends hidden side-chat instructions.

The side-chat system context defaults to exploration and discussion and prefers proposing delegation of actions to the parent. This is not a read-only restriction: an explicit user request allows execution in the side chat using its available tools and configured permissions. Sending instructions to the parent or its sub-agents also requires an explicit user request. This guidance does not change the RPC schema or tool permissions.

**Params:**

| Field | Type | Required | Description |
|---|---|---:|---|
| `parentConversationId` | string | global only | Parent conversation. Inferred from the conversation socket URL. |

**Result:** `null` when the parent does not exist or is already a side chat/sub-agent; otherwise:

| Field | Type | Description |
|---|---|---|
| `conversation` | `Conversation` | Created side chat. |
| `messages` | `Message[]` | Forked messages, including Avi's hidden side-chat instruction message. |

**Errors:** creation is rejected while forced archive cleanup is running.

Conversation-socket example:

```json
{
  "operationId": "9c0d1e2f-3a4b-4cf8-4da9-7e8f9a0b1c2d",
  "expiresAt": 1790000000000
}
```

## `side-chats:close`

Available only on global `WS /rpc`.

**Params:** scalar side-chat ID wrapped in `params.payload`.

| Field | Type | Required | Description |
|---|---|---:|---|
| `params.payload` | string | yes | Side-chat conversation ID. |

**Result:** boolean. `true` means the side chat was stopped, detached from semaphores, and hard-deleted. `false` means the ID was missing or did not identify a side chat.

## `subagents:list`

Available on both sockets.

**Global params:** scalar parent ID in `params.payload`. **Conversation-socket params:** none.

**Result:** `Conversation[]` containing direct sub-agents ordered by creation time. Each item has `conversationType: "subagent"` and its parent in `parentConversationId`. Desktop shows **Specialized Agent** when `specializedAgent` is present. Otherwise, it shows **Sidekick** if the parent uses a Fusion router and **Sub-agent** otherwise. The badge is a display label, not a separate wire field.

## `rubber-ducks:list`

Available on both sockets.

**Global params:** scalar subject/parent ID in `params.payload`. **Conversation-socket params:** none.

**Result:** `Conversation[]` containing non-archived Rubber Duck sessions and their interview threads (`conversationType: "rubber_duck_subject"`) in the subject's recursive Rubber Duck tree, ordered by creation time.

Both types have `isRubberDuck: true`. Use `conversationType` to distinguish the analyzer (`rubber_duck`) from the subject (`rubber_duck_subject`).

RPC can list these sessions but does not create them. Avi's `invoke_rubber_duck` tool starts a read-only review of a proposal, decision, or completed work and accepts a focus for the interview. See [Rubber Duck reviews](../../Sub-agents.md#rubber-duck-reviews) for the review criteria.
