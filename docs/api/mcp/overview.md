# Avi Remote MCP

Remote Control exposes Avi orchestration as a stateless MCP Streamable HTTP server.

## Local endpoints

- `POST /mcp` with `Authorization: Bearer <Desktop-api-key>`
- `POST /mcp/:key` for clients that cannot set an Authorization header

Both forms use the same multi-key store. Expired or deleted keys receive HTTP `401`. The local server binds to loopback, validates Host and enables DNS-rebinding protection. Local access is independent of AIVAX Remote.

## Command endpoint

The same tools can be invoked without MCP framing through `/commands/:tool`, authenticated with `Authorization: Bearer <Desktop-api-key>` (no path credential):

```sh
curl -H "Authorization: Bearer $AVI_KEY" http://127.0.0.1:18992/commands/bots_list
curl -H "Authorization: Bearer $AVI_KEY" http://127.0.0.1:18992/commands/bots_activate -d '{"id":"<bot-id>"}'
curl -H "Authorization: Bearer $AVI_KEY" "http://127.0.0.1:18992/commands/bots_activate?id=<bot-id>"
```

- `POST` reads the arguments from a JSON object body; an empty body means `{}`.
- `GET` reads the arguments from the query string. Values of parameters declared as integer, number, boolean, object, or array are parsed as JSON (invalid values return `400`); others stay strings.
- Success returns HTTP `200` with the tool's structured result, or `{ "text": "..." }` for text results. Tool errors return `400` with `{ "error": "..." }`; unknown tools `404`; other methods `405`; missing or invalid keys `401`.

The endpoint is local only. See [Avi commands](../../api.md) for every command's arguments and results.

## Remote MCP over WAN

Remote MCP over the public WAN was discontinued together with the public relay, including instance keys (`instanceId@apiKey`). The MCP API is local-only: reach it on `127.0.0.1` or through your own HTTPS tunnel, authenticating with a Remote API key.

## Tools

- `bots_list`, `bots_create`, `bots_update`, `bots_delete`, `bots_read_activity`, `bots_activate`
- `chat_overview`, `chat_list_folders`, `chat_list_threads`, `chat_create_thread`
- `chat_send_prompt`, `chat_interrupt_thread`, `chat_inspect_thread`
- `task_scheduler_schedule_task`, `task_scheduler_cancel_task`, `task_scheduler_list_tasks`, `task_scheduler_view_task`
- `task_scheduler_create_recurring_job`, `task_scheduler_delete_recurring_job`, `task_scheduler_list_recurring_jobs`, `task_scheduler_view_recurring_job`: see [Scheduled jobs](../../Api.md#scheduled-jobs). Remote calls have no source thread, so `folderPath` defaults to the user home folder and Full access tasks are allowed.
- `quick_chat_invoke`: runs one Quick chat turn with the Quick chat tools and returns `{ text, model, toolCalls, attachments, usage }`; no session is kept. See [Avi commands](../../api.md#quick_chat_invoke).

`chat_overview({ recentMinutes: 60, limit: 20 })` returns `running` (including waiting/sleeping) and `recentlyFinished` (latest visible assistant turn completed, errored, or aborted within the window). The window accepts 1–10080 minutes; the recent-thread limit accepts 1–100. Completion means the latest turn ended, not that its Goal is permanently finished.

`chat_send_prompt` keeps its existing arguments and queue/steer behavior. Delivered text is wrapped in `<cross-message from_thread_id="..." from_role="..." from_name="...">`, with escaped runtime-derived origin attributes and an explicit agent-to-agent/not-user-instruction notice. `from_role` is the source conversation type; `from_name` is omitted when unavailable. Global MCP calls without a source conversation use `external` / `external_agent`, and the resulting run uses the permission mode selected in the target thread's composer. Threads started with `chat_create_thread` inherit the default thread permission mode; bot callers use Full access and Read-only callers stay Read-only. The persisted envelope is also included in model history. All persisted `fromAgent` user-role messages receive an additional model-only `<agent_message>` notice during normal/retry history reconstruction, including automatic sub-agent final/error reports, which now retain `fromAgent: true`. Old database rows are not migrated. See [Sub-agents](../../Sub-agents.md#coordination-tools).

`chat_list_threads` accepts `type: all | user | agent` (persisted creator), `parentThreadId` (exact ID; an empty string selects roots), and `folderPath`. Text output includes creator, concrete thread type, parent ID for children, and direct visible sub-thread count for roots. Side-chat visibility is unchanged.

`bots_read_activity({ id })` returns a bot's Activity diary and read errors. Diary descriptions remain Markdown strings in the API; Desktop Activity renders them with the same restricted visualization directives as chat.

Global bot activation hours, Snoozes, and FIFO capacity apply only to automatic scheduled activations. `bots_activate` is explicit and separate from thread prompts, ignores them, and returns `status: "started"`, `"queued_next"` when one activation waits in memory to start right after the current run, or `"start_failed"`. `chat_send_prompt` to a bot's main thread queues by default (`mode: "queue"`) and returns `Status: queued`; pass `mode: "steer"` explicitly to steer instead. `low_priority` remains compatible (`true` = queue, `false` = steer) but must not be combined with `mode`. Automatic sub-agent reports to bots continue to steer. Bot listings include `routines` and `routinesErrors`. Bot listings expose the scheduling states `queued`, `outside-window`, and `sleep`, and `effectiveExecutionMode`. Bot conversations receive `send_user_message`, `send_user_reaction`, and `send_user_prompt` instead of `ask_question`; create/update accepts `executionMode` (`direct`, `orchestrator`, or `inherit` for the global mode). Tool schemas use one JSON type per field for provider compatibility: empty strings and `0` clear optional overrides instead of `null`. See [Bots RPC](../rpc/bots.md) for global settings and 1d/7d/30d descendant statistics.

`permissionMode: "read_only" | "approve_for_me" | "full_access"` is read-only through agent tools: `bots_list` and create/update results expose the stored mode, but `bots_create` and `bots_update` reject attempts to set it, even when called directly without schema validation. Bots created through tools default to `approve_for_me`. Choose the mode in Bot settings; agent tools cannot grant themselves or other bots Full access. `full_access` skips automatic tool approvals, including destructive tools, for new bot activations, restart resumptions, and bot-composer messages; it does not change active turns.

`bots_list` returns the profile `description`. `bots_create` and `bots_update` accept up to two lines and 160 characters for this field. Use an empty string to clear it.

`bots_list` includes `instructions` from `BOT.md`, `routines` from `routines.json` with next run times, and any `routinesErrors`. Avi refreshes these fields when it detects file edits, even for disabled bots. `bots_activate({ id })` makes the bot review its full scope; instructions live in the bot's `BOT.md` and are reloaded automatically.

`bots_create` also accepts optional `instructions` (Markdown written to the new bot's `BOT.md`), `memory` (Markdown written to its `MEMORY.md`), and `routines` (an array of `{ id, name, cron, prompt, enabled? }` written to `routines.json`). These fields are create-only and are validated before anything is persisted; omitted files keep their defaults, with `MEMORY.md` inheriting project memory when present. The tool writes only inside the new bot's isolated data folder and never returns the supplied memory content in its result. `bots_update` does not accept these fields; edit the files through their existing surfaces.

Local schemas use the current Desktop model catalog.

MCP remains tool-oriented. Use [RPC WebSockets](../rpc/overview.md) for application requests and [conversation streams](../rpc/streaming.md) for live events.

## Transport and security

MCP over HTTP returns JSON or SSE as negotiated by the stateless Streamable HTTP transport. Requests are limited to 1 MiB bodies. Batching and persistent MCP sessions are not supported.

Only Content-Type, Accept, and MCP-Protocol-Version request headers are forwarded. Response headers are restricted to Content-Type, Allow, and MCP-Protocol-Version. Caller Host, Authorization, cookies, and arbitrary headers are never forwarded. Desktop synthesizes `Host: localhost` for its internal MCP request, retaining SDK DNS-rebinding checks.

Local MCP continues to require a Desktop key.

## Related documents

- [All API surfaces](../overview.md)
- [RPC API](../rpc/overview.md)
- [Remote Control setup](../../Remote%20control.md)
