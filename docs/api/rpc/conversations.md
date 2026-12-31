# RPC threads, messages, and composer state

Thread administration uses the global `WS /rpc` endpoint. Thread-local reads and composer state use `WS /rpc/conversations/streams/:thread-id`; that endpoint infers the conversation ID from the URL. Methods marked **Both** are available on both endpoints.

See [shared types](types.md) for complete response object fields. Scalar parameters use `params.payload` as described in the [RPC overview](overview.md#request-envelope).

## Method availability

| Method | Socket |
| --- | --- |
| `conversations:list` | Global |
| `conversations:create` | Global |
| `conversations:update` | Both |
| `conversations:archive` | Global |
| `conversations:delete` | Global |
| `conversations:fork` | Global |
| `conversations:search` | Global |
| `conversations:set-tags` | Global |
| `composer-state:get` | Conversation |
| `composer-state:save` | Conversation |
| `conversations:messages` | Conversation |
| `conversations:tool-call-details` | Conversation |
| `conversations:context` | Conversation |
| `mentions:list` | Conversation |
| `context:commands` | Conversation |
| `files:diff` | Conversation |
| `attachments:read` | Conversation |
| `tasks:list` | Conversation |

## `conversations:list`

Returns visible top-level and child threads, ordered by `updatedAt` descending. Archived conversations and conversations without a non-hidden message are omitted. `gitBranch` and `workStatus` are refreshed before return.

### Params

Omit `params`.

### Result

[`Conversation[]`](types.md#conversation).

## `conversations:create`

Creates a thread with the connected Avi profile's default permission mode saved in its composer. Every field is optional.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `title` | string | No | Display title. Defaults to `"New chat"`. |
| `model` | string | No | Model identifier. Defaults to an empty string. |
| `projectPath` | string | No | Working folder. Defaults to the server user's home folder. |
| `gitBranch` | string \| null | No | Associated Git branch. Defaults to `null`. |
| `conversationType` | `"thread"` \| `"side-chat"` \| `"subagent"` \| `"rubber-duck"` | No | Conversation kind. Defaults to `"thread"`. |
| `createdBy` | `"user"` \| `"agent"` | No | Creator classification. Invalid values become `"user"`. |
| `parentConversationId` | string \| null | No | Parent thread ID for a child conversation. Defaults to `null`. |
| `initialPrompt` | string \| null | No | Initial prompt metadata. Defaults to `null`. This method does not run the prompt. |
| `orchestrationMode` | `"plan"` \| `"ultra"` \| null | No | Initial orchestration mode. Invalid values become `null`. |
| `autoForwardToParent` | boolean | No | Whether agent output is automatically forwarded to its parent. Defaults to `false`. |
| `titleStatus` | string | No | Title-generation status. Defaults to `"pending"`. |

### Result

The created [`Conversation`](types.md#conversation).

```json
{
  "operationId": "5e6f7a8b-9c0d-4eb4-2fc5-3a4b5c6d7e8f",
  "expiresAt": 1790000000000,
  "params": {
    "title": "API thread",
    "model": "provider:model",
    "projectPath": "C:\\Code\\project"
  }
}
```

## `conversations:update`

Updates selected thread metadata. On the conversation socket, `id` is inferred from the URL; supplying a different ID is rejected.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | Global only | Conversation ID. Inferred and enforced on the conversation socket. |
| `title` | string \| null | No | New title. `null` preserves the existing value. |
| `model` | string \| null | No | New model identifier. `null` preserves the existing value. |
| `titleStatus` | string \| null | No | New title status. `null` preserves the existing value. |
| `orchestrationMode` | `"plan"` \| `"ultra"` \| null | No | Omission preserves the current mode; `null` clears it. Any other supplied value is normalized to `null`. |
| `contextCheckpoint` | string \| null | No | New compacted-context checkpoint. `null` preserves the existing value. |
| `checkpointMessageId` | string \| null | No | New checkpoint message ID. `null` preserves the existing value. |
| `contextTokens` | number \| null | No | New checkpoint token count. `null` preserves the existing value. |

### Result

Updated [`Conversation`](types.md#conversation), or `null` when the ID does not exist. This method does not throw merely because the ID is unknown.

## `conversations:archive`

Archives one or more conversations, stops active runs in them and their children, and clears their semaphore waits.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `payload` | string or string[] | Yes | Conversation ID, or an array of IDs to archive together. |

### Result

Fresh visible [`Conversation[]`](types.md#conversation), using the same filtering and ordering as `conversations:list`.

## `conversations:delete`

Stops the conversation and children, clears their semaphore waits, hard-deletes child conversations, and soft-deletes the selected parent conversation.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `payload` | string | Yes | Conversation ID. |

### Result

Fresh visible [`Conversation[]`](types.md#conversation), using the same filtering and ordering as `conversations:list`.

## `conversations:fork`

Copies the visible message history and context checkpoint into a new thread titled `<source title> - Copy`. Streaming messages are copied as completed partial-response snapshots; the source execution is unchanged and no execution is started in the copy.

### Params

The scalar form uses `params.payload` with the source conversation ID. To fork through a particular message, put this object in `params.payload`:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `conversationId` | string | Yes | Source conversation ID. |
| `throughMessageId` | string | No | Copies messages through this message when it exists. If omitted, all non-hidden messages and the context-checkpoint boundary (even when hidden) are copied. |

### Result

`null` when the source is invalid; otherwise:

| Field | Type | Description |
| --- | --- | --- |
| `conversation` | [`Conversation`](types.md#conversation) | New copied conversation. Load its copied history through `conversations:messages`. |

```json
{
  "operationId": "6f7a8b9c-0d1e-4fc5-3ad6-4b5c6d7e8f9a",
  "expiresAt": 1790000000000,
  "params": {
    "payload": {
      "conversationId": "source-thread",
      "throughMessageId": "message-42"
    }
  }
}
```

## `conversations:search`

Searches messages and returns at most 20 deduplicated threads, ordered by score and then `updatedAt` descending, or by the thread's last update when `sort` is `updated`. An empty query returns the 20 most recently updated threads that match the filters. Avi uses semantic assistant-message search when configured and falls back to local lexical search if that path fails.

Every result is resolved by thread ID against the local database: deleted threads and threads that no longer exist are never returned, and title, folder, `updatedAt`, and `archivedAt` always come from the thread, not from the indexed excerpt. Filters are applied to that thread record; filtered semantic searches request up to 60 candidates.

### Params

`payload` is either the query string or an object:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `query` | string | No | Search query. Empty lists recent threads. |
| `folderPath` | string or `null` | No | Only threads whose working folder resolves to this path. |
| `updatedAfter` | string or `null` | No | ISO timestamp; only threads last updated at or after it. Invalid values are ignored. |
| `includeArchived` | boolean | No | Defaults to `false`. When `true`, archived threads are included and carry `archivedAt`. |
| `sort` | `relevance` or `updated` | No | Defaults to `relevance`. `updated` orders by the thread's last update, newest first. |

### Result

[`ConversationSearchResult[]`](types.md#conversationsearchresult).

## `conversations:set-tags`

Replaces a conversation's tags. Empty strings are removed and duplicates are removed while preserving the first occurrence.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `conversationId` | string | Yes | Conversation ID. |
| `tags` | string[] | Yes | Complete replacement tag list. |

### Result

Updated [`Conversation`](types.md#conversation), or `null` when the conversation does not exist.

## `composer-state:get`

Returns the composer state for the URL conversation. Model, reasoning effort, work mode, and Ultra selection come from the latest visible, non-agent-authored user message (including queued or steered messages), rather than an older saved selection. Cancelled messages do not participate. Draft text, attachments, and permission mode remain independently persisted. Without a qualifying message, saved draft selections are used. For a Side Chat, only messages sent after the fork's hidden boundary qualify; copied parent messages supply context but cannot restore the parent's Goal, Plan, or Ultra selection. Rubber Duck remains a conversation type, not a work-mode value. This restoration also applies to the `composer` snapshot in `conversations:context`.

Legacy video attachments may be materialized and persisted during this read. Attachments with an absolute local `path` that no longer exists are removed from the saved draft during this read.

Drafts for a thread that does not exist yet are stored per folder through [`composer-draft:get` and `composer-draft:save`](folders.md#composer-draftget).

### Params

Omit `params`, or set `params.payload` to the same conversation ID as the URL.

### Result

[`ComposerState`](types.md#composerstate), or `null` when neither a saved draft nor a qualifying user message exists.

### Remote attachment uploads

`composer-state:save`, `chat:send` and `goals:start` accept embedded attachments up to **10 MiB (10,485,760 decoded bytes) per file**. The remote boundary validates actual content, not the caller's `size` metadata. Existing `dataUrl`, `base64` and text representations are unchanged. ORPC Draft 2 splits the JSON operation into multipart frames and verifies integrity before dispatch; no separate upload/chunk endpoint is required. The complete encoded request remains limited to 32 MiB, including base64 expansion and the operation envelope. Send larger groups in separate messages.

## `composer-state:save`

Persists the composer draft for the URL conversation. Omit `destinationPath`: only the full Desktop bridge can set a draft destination. Replacing a draft without that field clears the pending choice without moving the thread.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `permissionMode` | [`PermissionMode`](types.md#common-scalar-types) | No | For threads with a saved mode, preserves that mode. Otherwise defaults to `"approve_for_me"`. |
| `model` | string | No | Selected model. Defaults to an empty string. |
| `reasoningEffort` | string \| null | No | Provider-specific reasoning effort. Defaults to `null`. |
| `workMode` | `"plan"` \| `"goal"` \| null | No | Work mode. Invalid values become `null`. |
| `ultraMode` | boolean | No | Ultra mode flag. Defaults to `false` and is forced to `false` when `workMode` is `"plan"`. |
| `draftText` | string | No | Draft text. Defaults to an empty string. |
| `draftUpdatedAt` | string | No | ISO 8601 edit time for conditional saves. Desktop caps future times at its current time. An older or equal edit returns the existing draft unchanged. Omit to replace unconditionally with the server time. |
| `delayMinutes` | integer | No | Selected delay for the next send. Saving a draft does not schedule delivery. |
| `attachments` | [`Attachment[]`](types.md#attachment) | No | Draft attachments. Defaults to `[]`. |

### Result

The saved [`ComposerState`](types.md#composerstate), including the persisted draft attachments.

### Errors

- `Conversation not found.`

## `conversations:messages`

Returns a bounded page of persisted messages for the URL conversation. The initial page contains the newest messages in chronological order. Reading can migrate legacy video attachments. For side chats, pages start after the hidden side-chat instruction message, so the parent history copied by the fork is omitted from display while remaining in the model context.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | No | Page size from 1 to 500. Defaults to 100. |
| `cursor` | string | No | Opaque cursor returned by the previous page. Cursors are scoped to the URL conversation. |

### Result

[`MessagePage`](types.md#messagepage). Tool-call segments are lightweight projections: `argumentsText`, `resultText`, and `mediaContent` are omitted, while `conversationId`, `messageId`, `detailsAvailable`, `hasArguments`, `hasResult`, and `hasMediaContent` describe the deferred details.

## `conversations:tool-call-details`

Returns the deferred payload for one tool-call segment owned by the URL conversation.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `messageId` | string | Yes | Message containing the tool-call segment. |
| `segmentId` | string | Yes | Tool-call segment ID. |

Only these fields are accepted. The URL supplies `conversationId`.

### Result

[`ToolCallDetails`](types.md#toolcalldetails).

### Errors

- `Message not found in conversation.`
- `Tool call not found.`

## `conversations:context`

Returns the authoritative recovery snapshot for the URL conversation, including bounded messages, the composer snapshot, context usage, queue state, active run state, approvals, questions, semaphore state, tasks, and child conversations. Queue calculations always use the complete history, not only the returned message page.

### Params

The same `limit` and `cursor` fields as `conversations:messages`.

### Result

[`ConversationContext`](types.md#conversationcontext). Its messages use the same lightweight tool-call projection as `conversations:messages`; retrieve deferred fields through `conversations:tool-call-details`.

### Errors

- `Conversation not found.`

## Conversation-scoped workspace helpers

`mentions:list` accepts optional `query` and returns `{ paths, servers }`. `context:commands` takes no parameters and returns the available skills and workflows (`{ id, type, name, description, path }`, where `path` is the absolute host path). Desktop composer actions are internally classified as `interceptor` commands and excluded from the RPC response, including workflows whose names match those reserved actions. Skills with the same names remain available. Avi Workspace therefore receives no interceptor commands such as `/side`, `/quick-compress`, or `/optimize-prompt`. `files:diff` accepts only `filePath` and returns Avi's workspace diff response. All three methods force the URL conversation's `projectPath`; caller-provided folder paths are ignored.

The [desktop composer picker](../../UI%20basics.md#commands-and-mentions) keeps the highlighted result visible during keyboard navigation. This does not change RPC results or their ordering.

## `attachments:read`

Reads an attachment only after validating `messageId` and `attachmentId` ownership against the URL conversation's messages. It never accepts a filesystem path, and only the documented parameters are accepted; any other field is rejected.

### Params

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `messageId` | string | Yes | Owning message ID. |
| `attachmentId` | string | Yes | Attachment ID on that message. |
| `offset` | non-negative integer | No | Byte offset. Defaults to 0. |
| `limit` | integer | No | Decoded bytes from 1 to 524288. Defaults to 262144. |

### Result

`{ messageId, attachmentId, name, mime, size, offset, data, cursor, hasMore }`, where `data` is base64 and `cursor` is the next byte offset or `null`.

## `tasks:list`

Returns the current task list for the URL conversation.

### Params

Omit `params`, or set `params.payload` to the same conversation ID as the URL.

### Result

[`Task[]`](types.md#task).
