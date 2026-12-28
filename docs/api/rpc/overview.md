# Avi RPC API

Remote Control exposes selected Electron application requests through two authenticated WebSockets that speak the ORPC Draft 2 binary protocol (`avi-orpc-draft2`) carrying UTF-8 JSON application payloads. Each method reference documents its complete parameter and result contract.

## Browser interface discovery

`rpc:discover` on either socket returns `webDesktop: null` with `--no-remote-browser`; otherwise it returns `webDesktop: { path: "/desktop/", pairing: "desktop-only", version: 1 }`. This additive descriptor identifies the [bundled interface](../../Remote%20control.md#use-avi-in-a-browser), not a permission or a new RPC v1 method. The separate paired desktop bridge reports `{ fullAccess, headless, draftScope }` through `desktop.capabilities`. The browser uses `draftScope` to isolate local drafts by paired session. It stays the same when that session reconnects after a restart. These fields grant no additional permissions to RPC clients. `remote:state` reports the effective listener settings. `enabledOverridden` and `portOverridden` flag values fixed for this process. `remote:save` accepts partial changes, rejects conflicts and invalid settings before revocation, and never persists overridden fields. `remote:state` also includes `browserEnabled`, `browserFullAccess`, `openCodeEnabled` and browser session metadata `{ browser: { sessions, pendingUntil } }` (count and Unix milliseconds or null). Codes and tokens are not included.

The phone renderer links `GET /desktop/manifest.webmanifest` and registers `GET /desktop/sw.js` in secure contexts, scoped to `/desktop/`. The offline document (`GET /desktop/offline.html`) and static files are public UI resources, not new RPC methods. The worker never caches pairing, bridge or RPC traffic. Installation does not establish a session or change the `webDesktop` discovery version.

The matching renderer exchanges an origin-bound, one-use code with `POST /desktop/pair` (`application/json`, `{ code }`). A successful request returns `200 { token, expiresAt }` with a Unix millisecond deadline; invalid, reused or expired codes return `401`. The bundled UI saves only `{ token, expiresAt }` in origin-scoped local storage to resume the session across tabs. The session is valid for up to 120 days from pairing on the same profile and origin. Restarting Avi preserves sessions but cancels unused codes. Reconnecting does not extend `expiresAt`. Full access requires the flag both at pairing and at connection time. The private `/desktop/bridge` WebSocket requires the paired origin, `avi-orpc-draft2` and `avi-desktop.<token>` subprotocols. Never put credentials in URLs. The bridge is reserved for the bundled UI. The bundled client also offers `avi-resume` so the server can report invalid credentials with a terminal close code without granting bridge access. Network failures retry indefinitely with exponential backoff. Drafts use a separate pairing-specific IndexedDB backup until synchronization. Router and host context editing require full access. A close code of `4001` ends the session; `4002` means the server blocked access but could not confirm durable revocation. Retry revocation in Desktop before restarting. Existing API keys and mobile sessions cannot authenticate it, and browser sessions cannot authenticate `/rpc`. Third-party clients should continue using the following RPC v1 sockets.

## WebSockets

- `ws://127.0.0.1:<port>/rpc` — global operations for folders, regular threads, child conversations, search, bots, sidebar status, and tags.
- `ws://127.0.0.1:<port>/rpc/conversations/streams/:thread-id` — isolated control and events for one conversation.

Every upgrade must offer the `avi-orpc-draft2` WebSocket subprotocol; the server selects only that protocol and rejects upgrades without it. Authentication is separate from the subprotocol: native clients send `Authorization: Bearer <api-key>`, browsers offer the base64url credential subprotocol described in [Authentication](authentication.md). Both mechanisms are accepted, and both still require the ORPC subprotocol.

## Wire frames

All RPC traffic uses binary WebSocket messages; a text message closes the socket with close code `1002`. Each frame is an ASCII decimal length, a space, an ASCII header, one LF, and opaque content:

```text
<length> ORPC/1 REQ<base-id> <method> <part> <final>
<content>
```

```text
<length> ORPC/1 RES<base-id> <part> <final>
<content>
```

- `<length>` counts every payload byte after the prefix — header, LF separator, and content — and excludes the prefix digits and the separating space.
- Requests and responses are multipart. Reconstruct each base-id independently from parts in arbitrary arrival order; completion requires every part through the declared final part.
- This Avi binding carries exactly one complete frame per binary WebSocket message. It targets 64 KiB frames, limits any frame to 1 MiB, each reconstructed request/response to 32 MiB, aggregate transfer to 64 MiB, and a transfer to 8192 parts. Malformed or oversized framing closes the socket (`1002` protocol, `1009` limit).
- Base IDs use `[0-9a-zA-Z_.@]+`, max 64 bytes; control IDs are reserved. `REQ` and `RES` use the same base-id and no execution-id field.

The complete framing, reconstruction, and recovery rules are specified in the bundled [ORPC Draft 2 specification](orpc-spec.md). Avi application content is UTF-8 JSON, decoded only after a request or response is fully reassembled. The Avi binding requires `CHECKSEND` with lowercase `sha256:<64 hex>` after every reconstructed request and response; execution proceeds or succeeds only after every supplied hash matches, and unsupported algorithms produce `CHECKFAIL`. `PING/PONG` provides heartbeats; `EXIT/BYE` performs graceful shutdown, and the transport must not close before `BYE` except on error or loss.

## Archive maintenance

`archive:save` takes a complete settings object. Values are in days (`1` means 24 hours). `archiveAfterDays` and `deleteDisposableAfterDays` accept `1`, `7`, `30`, or `null`; `deleteArchivedAfterDays` accepts `1`, `30`, `60`, `120`, or `null`. `null` disables that policy. `botHistoryRetentionDays` accepts `1`, `3`, `7`, or `30`. Invalid settings are rejected.

`archive:maintenance` accepts archive-list options `{ query, page, pageSize }` and returns the fully resolved archive state `{ settings, conversations, pagination, stats }` plus `maintenance: { archived, deletedArchived, deletedDisposable, prunedBotMessages }`. All archive-list options (`archive:state`, `archive:save`, `archive:restore`, `archive:delete`, `archive:maintenance`) also accept an optional `folderPath`: when supplied, the archived list, count, and pagination are filtered before pagination to archived threads whose resolved `projectPath` exactly matches the resolved `folderPath`. An omitted `folderPath` preserves the existing all-folder behavior; an explicit home path scopes the list to home only. The request completes only after the post-cleanup archive refresh resolves; a refresh failure rejects the request but does not roll back completed deletions. Concurrent forced cleanup requests are rejected while cleanup or its refresh is in progress.

## Plugin management

`plugins:list` returns plugin inventory with `builtIn: boolean`, `apiVersion` (null when not loaded), and `compatibilityWarnings: string[]` per record, plus `builtInPluginsDir`, `pluginsDir`, `pluginApi: { minVersion, version }`, failures `restartRequired` and `reloadRequired`. `plugins:set-enabled` accepts `{ id, enabled }` for either category and applies the change immediately; `plugins:set-enabled`, `plugins:sideload`, and `plugins:remove` responses include `restartRequired` and `reloadRequired`. `plugins:reload-window` takes no payload and reloads the main window while preserving running thread state. For built-ins, the preference is saved to the user's SQLite database before success is returned; a write failure rejects the request without changing the inventory or restart flag. Startup imports legacy `.avi-built-in-state.json` only when no database state exists. Request and response shapes are unchanged. `plugins:remove` rejects built-ins. `plugins:install-chrome-extension` takes no payload, opens the bundled Chrome extension folder, copies its path to the desktop clipboard and returns `{ extensionPath }`; the user completes Load unpacked in Chrome. It does not install an extension silently or publish it to the Chrome Web Store.

## Method names

`rpc:discover` and the method reference pages use application names with a colon (`folders:list`). ORPC method tokens do not allow `:`, so the wire method replaces it with a dot (`folders.list`). The server maps the dotted wire name back to the application name before dispatch. Both forms name the same method; this reference shows application names in headings and the JSON request body in examples.

## Request envelope

Each call carries exactly one operation; batching is not supported. The request content is UTF-8 JSON:

```json
{
  "operationId": "0b8df0a2-6c39-4ac0-9e51-5f0d0e0f0a01",
  "expiresAt": 1790000000000,
  "params": { "payload": "C:\\Code\\project" }
}
```

| Field | Type | Required | Description |
|---|---|---:|---|
| `operationId` | string | yes | Operation token of 16–64 characters from `A–Z a–z 0–9 _ -`. Generate a fresh UUID per logical operation and keep it stable across transport retries of that operation. |
| `expiresAt` | number | yes | Epoch-millisecond deadline. Clients use `now + 180 s`; the server accepts deadlines up to `now + 240 s` and rejects expired tokens. |
| `params` | object | no | Named method parameters. Positional arrays are not supported. |

For handlers whose Electron contract accepts one scalar, place it in `params.payload` (as above).

On the conversation socket, Avi infers the conversation ID from the URL. Do not repeat it. Conflicting `conversationId`, `parentConversationId`, or update `id` values are rejected.

Keyboard bindings can be inspected and edited through [Keyboard shortcuts RPC](shortcuts.md).

## Cancellation is delivery-only

`CANCEL` and `CANCELACK` stop further delivery where possible; they do not undo application effects already started. A timeout, transport loss, or cancellation is not proof that nothing happened. The stable application `operationId` remains unchanged across retries so the application can deduplicate effects; ORPC itself does not guarantee exactly-once execution.

## Response envelope

Success:

```json
{"result":[]}
```

Failure:

```json
{
  "error": {
    "code": -32603,
    "message": "Application request failed",
    "data": { "name": "Error", "message": "Conversation not found." }
  }
}
```

| Error code | Meaning |
|---:|---|
| `-32700` | The content is not valid UTF-8 JSON (invalid UTF-8 bytes and invalid JSON both answer with this envelope; ORPC content is byte-opaque). |
| `-32600` | Invalid request, invalid or expired operation token, or conflicting duplicate operation. |
| `-32601` | The method is not available on this socket. |
| `-32603` | The application handler or conversation-scope adapter rejected the request. `error.data` contains `name`, `message`, and optional `code` or `status`. |
| `"LIMIT"` | An application-level cap was exceeded: journal entries or size, global in-flight operations, or a result too large for the journal. |
| `"OUTCOME_UNKNOWN"` | The operation was reserved but its outcome is unavailable — see [Retries and idempotency](#retries-and-idempotency). |

`code` is a number for the protocol codes above or a string for application-level conditions; both travel in the same `error.code` field. Local violations never produce envelopes: a frame that breaks ORPC framing or size limits closes the socket (`1002` protocol, `1009` limit).

## Retries and idempotency

Transport recovery is bounded and automatic: an incomplete delivery is retried at most **once** with a fresh base-id and the same method/body — including the same application `operationId` — under a 60-second per-attempt timeout and a 150-second overall budget. `CHECKFAIL`, `RESEND`, and `LOCKED` use fresh retry IDs; `RESEND` acknowledges whole-transfer recovery. At most 64 operations run concurrently, the queue is capped at 64 MiB, and transmission is limited to 1 MiB/s and 64 frames/s.

The server journals operations durably in SQLite (`remote_operations`, pruned by `expiresAt`, capped at 4096 entries / 64 MiB). Repeating the same `(identity, scope, resource, operationId)` with the same method-and-body fingerprint returns the recorded response once the operation completes; a different body under a known `operationId` is rejected as a token conflict. If the server reserved the operation and crashed before storing a result, repeats receive `OUTCOME_UNKNOWN` instead of re-executing: a pending operation is never silently re-run. Inspect application state before issuing a new operation for the same intent.

Deduplication covers only journalized operations: it is not exactly-once. An operation may execute more than once — for example, when a duplicate arrives before the first execution records its outcome, or after the journal entry expires — and every bounded attempt ends in a response or an explicit failure.

## Concurrency

Each socket allows at most 64 concurrent client calls, and the server executes at most 64 requests per peer at once. In addition, in-flight operations from every socket are tracked in a global map capped at 64; entries stay until their handler completes, so duplicates arriving after a client timeout cannot spawn unbounded executions. The client refuses to exceed its per-socket call budget locally; exceeding the server's per-peer execution limit closes the socket (`1009`); exceeding the global in-flight cap or the journal limits returns a `LIMIT` envelope.

## Events (server to client)

Conversation notifications are acknowledged ORPC calls in the server-to-client direction. Avi sends `REQ` frames with the dotted event method (`conversation.ready`, `conversation.event`) and this content:

```json
{
  "eventId": "11e7a1a2-3c4d-4e5f-8a61-7b0c1d2e3f41",
  "expiresAt": 1790000000000,
  "params": { "sequence": 17, "conversationId": "thread-id", "event": { "type": "message" } }
}
```

The client must answer with a final `RES`; Avi treats the literal bytes `OK` as acceptance. `eventId` deduplicates redelivery: the same event repeated under a new request id returns `OK` without re-emitting, and conflicting content under a known `eventId` fails. Expired events (`expiresAt` in the past) are rejected. Event payloads are documented in [Conversation notifications](streaming.md).

## Discovery and models

`rpc:discover` (wire `rpc.discover`) is available on both sockets. It returns Avi `appVersion`, the instance `profile` `{ id, name, color }` (`id` is `"default"` and `color` is `null` for the Default profile; see [Profiles](../../Profiles.md)), API versions `{ core: 2, rpc: 1, mcp: { latest, supported } }`, the selected socket `scope`, the ORPC transport descriptor `{ protocol, framing, limits }`, and exact sorted `methods` (application names) and `capabilities` arrays. Clients must use the advertised RPC v1 contract; there is no fallback to an earlier RPC version.

`models:list` is available on the global socket and returns `{ models, lastModel, defaultModels, messageDeliveryMode }`: the provider model catalog used by Avi's model picker and `chat:send`, the last selected model, the current default-model preferences, and the authoritative `"queue"` or `"steer"` Message delivery mode from Avi settings. Remote composers use that mode for Enter and the opposite mode for Ctrl+Enter.

`defaultModels.intelligence.levels` lists saved slider positions from left to right as `{ id, modelId, reasoningEffort }`. Reordering preserves each level's `id`. A `null` effort means the model default (medium when supported, otherwise the first supported effort or none). An empty array means no slider is configured.

`defaultModels.rules` is additive to the existing `defaultModels` object and has the shape `[{ modelId, role, instructions }]`. `role` is one of `main`, `bot`, `subagent`, or `all`; an empty configuration is `[]`. `modelId` may identify a concrete model or a virtual router. Existing Desktop model-settings status/save operations are unchanged; there is no new RPC endpoint for rules. Save validation rejects malformed entries, blank model IDs or instructions, unsupported roles, and duplicate `(modelId, role)` pairs. Unavailable model IDs are retained and reported as warnings.

## Server inventory

Check `rpc:discover.methods` on the global socket before calling `server:info` without parameters. The read-only result contains:

- `activeProfileId`: the string ID of the profile serving the connection.
- `profiles`: local profiles as `{ id, name, color, running }`. The default profile has `color: null`; other colors are hex strings. `running` is a boolean. This call cannot switch profiles.
- `mcpServers`: the active profile's global MCP snapshot as `{ name, enabled, status, toolCount }`. `enabled` is a boolean, `status` is a runtime string such as `ready` or `disabled`, and `toolCount` counts currently loaded tools. Folder and bot servers are omitted.
- `skills`: non-private skills as `{ name, scope, userInvocable }` from `global`, `installation` and `plugin` catalogs. Names are display labels, not unique IDs. `userInvocable: false` indicates an assistant-only skill. Use conversation `context:commands` for available commands in a project.

Client parameters cannot select directories. The response omits host path fields, MCP configuration, credentials, diagnostic details, skill descriptions and file contents. Inventory failures return `-32603` (`Server information unavailable`) without underlying error details. Conversation sockets reject this method with `-32601`.

## Remote server status

Desktop-only key management uses `window.chatApp.remote.createKey(payload)`, `copyKey(id)`, and `removeKey(id)` (logical IPC `remote:create-key`, `remote:copy-key`, `remote:remove-key`). Copy actions write the secret in the main process and return only `{ copied: true }`; they are not exposed on global RPC.

Desktop-only `rotateKey(id)` (`remote:rotate-key`) replaces the secret atomically and returns metadata-only remote state, preserving ID, label, creation time, and expiration. It rejects missing key IDs and remains unavailable on RPC. Rotation invalidates the old key for subsequent authentication, not existing connections or running actions. The reserved credentials section starts collapsed and values start masked.

Authenticated global `/rpc` clients can invoke `remote:state` with no payload. It is also advertised by `rpc:discover`; it is not a conversation-stream method. The existing Desktop `window.chatApp.remote.state()` returns the same contract:

| Field | Type | Meaning |
| --- | --- | --- |
| `enabled` | boolean | Saved Remote preference |
| `port` | number | Configured local MCP/RPC port |
| `running` | boolean | Local server is listening |
| `startError` | string | Local startup error, or empty |
| `apiKeys` | array | Key metadata (`id`, `label`, `createdAt`, `expiresAt`, `expired`), never key values |

`running` describes local availability. The state never contains API key values. Remote mutations remain Desktop-only; this method is read-only.

## Overview dashboard

`orchestration:overview` loads database reads and aggregation in a background worker; concurrent requests for the same range share the in-flight calculation. The response shape is unchanged. Its `ongoing`, `requiresAttention`, and `recentlyCompleted` arrays contain only conversations with `conversationType: "thread"` and `createdBy: "user"`. Agent-created threads are excluded before task-history classification. The `metrics` aggregation continues to include all conversation types; the task filter does not change model usage totals.

## Reference

- [ORPC Draft 2 specification](orpc-spec.md)
- [Shared types](types.md)
- [Authentication and API keys](authentication.md)
- [Working folders](folders.md)
- [Sidebar status and tags](sidebar.md)
- [Application updates](updates.md)
- [Threads, messages, composer state, tasks, and recovery](conversations.md)
- [Child conversations](child-threads.md)
- [Bots](bots.md)
- [Task scheduler](task-scheduler.md)
- [Chat, queue, semaphores, and Goals](chat.md)
- [Conversation notifications](streaming.md)
- [Remote MCP](../mcp/overview.md)
- [All API surfaces](../overview.md)
