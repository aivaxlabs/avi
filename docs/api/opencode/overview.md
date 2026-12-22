# OpenCode transport (`/opencode`)

Avi Remote Control exposes an OpenCode V2-compatible HTTP and SSE transport at the origin root and under `/opencode` for compatibility with mobile clients. Existing `/opencode/*` URLs remain supported. `GET /api/health` identifies this as V2 (`healthy`, `version`, and `pid`); `/global/health` is not exposed, so clients do not misclassify Avi as OpenCode V1.

## Connection URLs & QR code pairing

Open **Settings → Remote control → OpenCode** to generate a single-use **OpenCode V2 QR code** (valid for 5 minutes). QR codes contain only an HTTPS origin (no path prefix); phone pairing requires a direct HTTPS tunnel. Local loopback remains available for desktop manual testing but cannot be used by a phone scanner.

### Local and direct tunnel

For manual V2 clients, connect to one of:

- Local origin: `http://127.0.0.1:<port>` (default port `18992`)
- Existing local prefix: `http://127.0.0.1:<port>/opencode`
- Direct tunnel manual: `https://<your-tunnel-host>`
- Existing prefixed manual URL: `https://<your-tunnel-host>/opencode` (supported for V2 clients that preserve path prefixes)
- Phone QR pairing: the direct HTTPS tunnel must route origin-root `/api/*` and `/auth/connect/*` paths to Avi. A tunnel that serves Avi only beneath `/opencode` is not compatible with native QR pairing.

Use any active Remote API key from **Settings → Remote control → Manage Keys** as the server password for direct access (the OpenCode app sends `Authorization: Basic base64("opencode:<password>")`). `Authorization: Bearer <api-key>`, `?auth_token=<base64>`, and pairing tokens from `POST /api/pair` + `GET /auth/connect/:code` are also accepted.

Unlike `/mcp` and `/rpc` (which strictly allow only `127.0.0.1` / `localhost` `Host` headers), `/opencode/*` accepts forwarded tunnel `Host` headers so direct HTTPS reverse tunnels work without host rewriting. Local binding remains `127.0.0.1` only.

## Supported OpenCode V2 surface & parity notes

### Full or high parity

- **Discovery & auth:** `GET /api/info`, `GET /api/health`, `GET /openapi.json`, `POST /api/pair`, `GET /auth/connect/:code`, Basic/Bearer/`auth_token`/cookie auth, CORS (`oc://renderer`, `tauri://localhost`, `localhost`, `*.opencode.ai`), gzip-compressed request bodies.
- **Locations & projects:** `GET /api/location`, `POST /api/location/reload`, `GET /api/project`, `PATCH /api/project/:id` (name/icon overrides + folder color persistence).
- **Models, providers & agents:** `GET /api/provider`, `GET /api/provider/:id`, `GET /api/model`, `GET /api/model/default` (`modelID`, input capabilities, and reasoning `variants`), `GET /api/agent`, `GET /api/agent/:id` (`build`, `plan`, `ultra` mapped to Avi work/ultra modes). The default model and regular catalog entries use the configured provider name in `providerID`, or the provider ID if unnamed. Model selections also accept the original provider ID.
  - **My Models** (`avi-my-models`) appears before the individual providers when the catalog is nonempty. It mirrors Avi’s **Choose model → All** list. Each entry shows the source provider in its name and uses the full Avi model key as `id`. Send the listed `providerID` and `id` unchanged when selecting a model, not the upstream `modelID`.
- **Session visibility:** Before search and pagination, `GET /api/session` hides agent-created threads unless they have a pending approval or question, are blocked, or need attention while not running. This matches the default Desktop sidebar and does not restrict direct lookup by ID.
- **Sessions & messaging:** `GET /api/session` (filtering + cursor pagination), `POST /api/session`, `GET /api/session/active`, `GET/PATCH/DELETE /api/session/:id`, `POST /api/session/:id/model`, `POST /api/session/:id/agent`, `POST /api/session/:id/prompt` (text, client-supplied idempotent `id`, `data:`/`file:`/`metadata.attachments` uploads, `steer`/`queue`), `POST /api/session/:id/command`, `POST /api/session/:id/interrupt`, `POST /api/session/:id/compact` (async response + live `session.compaction.*` events and REST compaction history), `POST /api/session/:id/fork`, `POST /api/session/:id/view`, `GET /api/session/:id/message`, `GET /api/session/:id/message/:messageID`, `GET /api/session/:id/context`, `GET /api/session/:id/diff`, `GET /api/session/:id/inbox`, `DELETE /api/session/:id/inbox/:inboxID`.
- **Live SSE (`/api/event`):** `server.connected`, 15 s `: heartbeat`, `session.created/renamed/archived/unarchived/deleted/viewed/model.selected/agent.selected`, `session.execution.started/succeeded/failed/interrupted`, `session.status`, `session.idle`, `session.step.*`, `session.text.*`, `session.reasoning.*`, `session.tool.*`, `session.usage.updated`, `session.compaction.started/ended/failed`, `session.inbox.*`, `permission.asked/replied`, `form.created/replied/cancelled`.
- **Permissions & interactive questions:** `GET /api/permission/request`, `GET /api/session/:id/permission`, `POST /api/session/:id/permission/:requestID/reply` (`once`/`always`/`reject` → `allow`/`allow_all`/`disallow`), `GET /api/form`, `GET /api/session/:id/form`, `POST /api/session/:id/form/:formID/reply`, `DELETE /api/session/:id/form/:formID`.
- **Files, commands, MCP & Git:** `GET /api/fs/list`, `GET /api/fs/find`, `GET /api/fs/read/*`, `POST /api/experimental/fs/write` (restricted to the transport's dedicated `paths.tmp` upload root), `GET /api/command`, `GET /api/mcp`, `GET /api/vcs`, `GET /api/vcs/status`, `GET /api/vcs/branch`, `GET /api/vcs/diff`.

New sessions inherit the connected Avi profile's default chat permission mode. Changing the session's model or agent does not reset the saved mode; prompts and commands in threads use that mode.

Session snapshots include the last chat activity as `time.idle` for idle sessions and the shared, persisted read watermark as `time.viewed` once viewed. `POST /api/session/:id/view` accepts the observed `{ "idle": <epoch-ms> }`; an outdated acknowledgement does not mark newer activity as viewed. Viewing a chat in Avi or OpenCode publishes `session.viewed` to connected clients.

Queued and steered prompts are listed in `/api/session/:id/inbox`, not in message history until delivered. Live clients can follow `session.inbox.enqueued`, `session.inbox.delivery.changed`, `session.inbox.delivered`, and `session.inbox.cancelled` as pending prompts change in Avi.

User attachments are returned as OpenCode V2 inline files (`data` in base64, `mime`, `source: { type: 'inline' }`, and `name` when available) in the prompt response, inbox, message history, and `session.inbox.enqueued` events. Avi omits unavailable files, files over 20 MiB, and context markers. Preview support depends on the OpenCode client and file type.

### OpenCode Mobile notifications

`GET /api/experimental/push` reports availability and device summaries for the authenticated key. `PUT /api/experimental/push/device/:deviceID` accepts a lowercase UUID, `callbackURL` on `https://opencode-mobile-release.web.app/v2/notify/<token>`, future `expiresAt` in epoch milliseconds, base64 uncompressed P-256 `publicKey`, `platform` (`android` or `ios`), `name` and optional `settings.default` (`all`, `attention` or `none`; new devices default to `all`). It returns `data.publicKey`. `PATCH` changes `paused` or `settings.default`; `DELETE` unregisters. Both return 204. Invalid registrations return 400; updating a missing device returns 404.

`POST /api/rpc/opencode-mobile-push/{info,register,update,remove}` implements [plugin protocol 1](https://github.com/opencode-mobile/push-plugin) with `input`/`output` envelopes and `deviceID` in the input. Both APIs share up to 32 devices per profile. Registrations are encrypted in Avi storage and cannot outlive their Remote API key or pairing token. Delivery uses encrypted `form`, `permission`, `turn` and silent `clear` messages, independent of SSE. No per-session push settings are implemented.

For in-app notices, `form.created` includes `sessionID`, `id` and a `form` with `metadata.kind: "question"`. `form.replied` and `form.cancelled` also cover local actions. Refresh `/api/form` and `/api/permission/request` on reconnect.

### Partial parity or unsupported (`501` or read-only stubs)

- **PTY / persistent terminals** (`/api/pty*`, `/api/experimental/persistent-pty*`): returns `501 PtyFeatureUnsupportedError` (WebSocket PTY sessions are not bridged).
- **Revert snapshots** (`/api/session/:id/revert/*`): unsupported (`501`); Avi does not maintain OpenCode snapshot trees.
- **Session move / environment / synthetic / shell / wait / export / import / stats / instructions entries**: unsupported (`501`).
- **OpenCode-specific subsystems** (worktrees CRUD, managed background `/api/shell`, plugins/integrations/credentials/websearch/voice/generate/artifacts/automations/jobs/space/machines/browser-tunnel/other plugin RPC): read-only list endpoints return empty collections so the OpenCode UI renders cleanly; mutations return `501`.
- **Live file watchers** (`/api/experimental/fs/watch`): unsupported (`501`). File writes via `POST /api/experimental/fs/write` are restricted to the server's dedicated temporary upload directory (`paths.tmp`) and capped at 10 MiB locally.
- **Saved permission ruleset CRUD** (`/api/permission/saved/*`) and changing inbox delivery from OpenCode (`PATCH /api/session/:id/inbox/:inboxID`): saved list returns `[]`, mutations return `501`.
- **Costs & detailed VCS base/init:** token counts are reported from Avi usage, while USD `cost` is reported as `0` and `/api/vcs/base` returns `null`.
- **SSE replay/durability:** `/api/event` is volatile; clients resync via REST after disconnect (same contract as OpenCode).
