# Remote control

Remote Control exposes authenticated MCP, RPC, and OpenCode V2 APIs on a loopback-only local server. To reach Avi over the network, run your own HTTPS tunnel to the local port and manage it yourself; there is no built-in WAN bridge. This is an experimental integration surface, not remote desktop control.

For OpenCode V2 mobile clients, use **Settings → Remote control → OpenCode**. To enable **Generate pairing code**, start the local server and make sure at least one Remote API key is active. QR pairing requires a direct HTTPS tunnel that exposes the Avi port at the tunnel origin root so `/api/*` and `/auth/connect/*` reach Avi; native QR readers reject URLs containing a `/opencode` path prefix. Local loopback remains available for desktop manual testing.

In OpenCode Mobile, enable notifications for the connected Avi server and allow notifications on your phone. No server plugin is needed. Choose **Attention** for questions and approval requests, or **All** to include completed and failed turns. Leave Avi running with Remote Control enabled. Push uses the OpenCode Mobile relay with end-to-end encryption; the phone may show question text and tool details on its lock screen. Disable previews in your phone settings if needed.

In-app notices use the live connection independently of push. Answer or cancel a request in either app to clear it. After reconnecting, clients can reload pending requests. The client controls whether a notice is shown while you are viewing that conversation.

OpenCode follows the default Avi sidebar filter. Chats started by agents appear only when they are blocked, await your approval or reply, or need attention after a run stops. Enabling agent-created chats in the Desktop sidebar does not change the OpenCode list.

Avi shares its conversation read state with compatible OpenCode V2 clients. Queued and steered prompts appear as pending until delivered; changes made in Avi are reflected in clients that support the V2 inbox.

## Enable the server

Local Remote Control is disabled by default. When enabled without any keys, Avi creates a `Default` API key on startup. Saved disabled preferences are respected.

Use **Local** and **Manage Keys** to configure access. The **Avi App** and **OpenCode** tabs have independent phone pairing flows.

1. Open **Settings → Remote control → Local**.
2. Choose a port. The default is `18992`; a change is applied when the field loses focus.
3. Open **Manage Keys** and create at least one API key. Give it a label and, optionally, an expiration.
4. Turn the server on in **Local**.
5. For Avi App, pair as described below. For manual MCP or RPC setup, copy the key into your client.

The UI shows **Listening** or **Not listening** and startup errors such as a port already being in use. There is no Endpoint settings section; the stable routes are listed below.

## Pair Avi App

1. Use a trusted HTTPS tunnel that forwards `POST /rpc/pair` and WebSocket upgrades at `/rpc` and `/rpc/conversations/streams/*` to your local port. Set the upstream `Host` to `127.0.0.1:<port>`, preserve authentication and WebSocket headers, and disable request body and credential logging.
2. Under **Settings → Remote control → Avi App**, enter the HTTPS origin (for example, `https://your-tunnel.example`) without a path. Select an active key; a dedicated key per phone lets you revoke them independently.
3. Choose **Generate pairing code** and scan it in Avi App. Anyone with the QR can obtain full RPC access. Keep it private. Refreshing replaces the previous unused code; it expires within five minutes.

The phone receives an [RPC-only credential](api/rpc/authentication.md#avi-app-pairing) for up to 30 days, never longer than the selected key. Rotate or delete that key to disconnect linked phones and invalidate their credentials. Pair again after expiry. OpenCode pairing codes are not interchangeable.

## Endpoints

- HTTP MCP: `/mcp`
- HTTP MCP with path credential: `/mcp/:key`
- HTTP + SSE OpenCode V2 transport (loopback or direct tunnel): `/opencode/*` (see [OpenCode transport](api/opencode/overview.md))
- HTTP command invocation (`GET` or `POST`) of the MCP tools: `/commands/:tool` (see [Avi commands](api.md))
- global RPC WebSocket (ORPC Draft 2): `/rpc`
- isolated conversation RPC WebSocket: `/rpc/conversations/streams/:thread-id`

Use `Authorization: Bearer <api-key>` with `/mcp`, `/commands/:tool`, and native WebSocket clients. Browser RPC clients offer `avi-orpc-draft2` and `avi-api-key.<base64url UTF-8 key>` as WebSocket subprotocols; native clients may authenticate with the Authorization header but every client must still offer `avi-orpc-draft2`, which is the only protocol the server selects. Never place an RPC key in a URL or query string. `/mcp/:key` remains available only for MCP clients that cannot set an Authorization header.

## API keys

Remote Control supports multiple keys. New keys contain 6 cryptographically random lowercase letters/digits; existing keys remain valid. Each key has a label, creation time, optional expiration, and a **...** menu: **Copy API Key** and **Delete**. Expired keys remain visible for diagnosis but cannot authenticate. Deleting the last key turns Remote Control off.

Secret values are encrypted through Electron secure storage and copied by the main process. Expanding the section keeps values masked; **Show** explicitly retrieves one secret, **Hide** clears it, and collapsing the section clears the revealed value. **Rotate** requires confirmation and replaces the underlying API key while preserving its name and expiration. The old API key stops authenticating new requests; update all clients using it. Avi App sockets associated with the rotated key disconnect. Ordinary API-key connections and running actions are not cancelled. Normal state responses contain metadata only; secrets reach the renderer only through an explicit reveal. Existing single-key installations migrate to a non-expiring key labelled `Default` without changing the secret.

## Security boundary

The server binds only to `127.0.0.1`. RPC and MCP require a localhost or 127.0.0.1 Host authority even through a tunnel. MCP DNS-rebinding protection remains enabled.

MCP clients must supply a Remote API key. RPC clients must supply a Remote API key or a paired Avi App credential. Avi compares local credentials with timing-safe equality, rejects expired keys, and limits HTTP and WebSocket messages to 1 MiB.

## Default chat permission

New threads created through OpenCode, Avi Workspace, or the RPC API start with **Settings → Tuning → Default permission mode** from the connected Avi profile. The mode is saved in the thread's composer, so changing the profile default does not replace the saved mode.

## MCP

The stateless Streamable HTTP MCP server exposes bot and chat orchestration tools. See [Remote MCP API](api/mcp/overview.md).

## RPC WebSockets

Both RPC WebSockets speak ORPC Draft 2 (`avi-orpc-draft2`): binary length-prefixed frames carrying UTF-8 JSON operation envelopes (`operationId`, `expiresAt`, `params`) with dotted wire methods over the colon application names, and acknowledged server events. See the [RPC overview](api/rpc/overview.md) and the bundled [ORPC Draft 2 specification](api/rpc/orpc-spec.md).

`WS /rpc` handles administrative/global folder, thread, search, and bot operations. It does not receive detailed conversation events.

`WS /rpc/conversations/streams/:thread-id` is bidirectional and isolated to one conversation. It accepts prompt, attachment, Goal/Plan/Ultra, queue/steer, interruption, retry/edit, question, and approval operations and emits sequenced, acknowledged ORPC events for that conversation's chat events.

See:

- [API reference](api/overview.md)
- [OpenCode transport](api/opencode/overview.md)
- [RPC overview](api/rpc/overview.md)
- [Shared RPC types](api/rpc/types.md)
- [Authentication](api/rpc/authentication.md)
- [Working folders](api/rpc/folders.md)
- [Threads, messages, composer state, and tasks](api/rpc/conversations.md)
- [Child conversations](api/rpc/child-threads.md)
- [Bots](api/rpc/bots.md)
- [Chat, queue, semaphores, and Goals](api/rpc/chat.md)
- [Conversation notifications](api/rpc/streaming.md)
