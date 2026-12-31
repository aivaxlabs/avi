# Tools

Plugins can register tools globally or scope them to one thread or bot thread.

For [remote MCP tools](../../MCP%20servers.md#security), concurrent `401` responses for the same OAuth session share one refresh when a refresh token is available. A late `401` for the old access token uses the updated credentials without another refresh. Each rejected request is retried at most once after refresh.

The built-in `read_terminal_output` returns `terminal <id> | elapsed: 12ms | running` as Avi metadata on the first line. The second line is always `--- terminal output ---`. Accumulated stdout and stderr follow, even without a trailing newline. If nothing has arrived, the response ends at the separator. After exit, elapsed time stops advancing and the header shows, for example, `terminal <id> | elapsed: 6,2s | exitcode=0`. Interrupted processes report `stopped` or `signal=<name>`.

The bundled Computer Use tools preserve the `actions` format on Windows, macOS and Linux. [Computer Use scripts](#computer-use-scripts) add a capability-aware alternative. See [preparation](../../Plugins.md#computer-use).

Chat and Quick Chat require a nonempty `invocation_goal` string and a boolean `requires_human_approval`. Avi rejects conflicting metadata before requesting approval or executing the tool. When a tool already declares a property with one of those names, Avi assigns that tool an alternate metadata name from an ordered pool, so the tool keeps its declared property. Normalization strips Avi's metadata fields and validates the remaining tool input against the tool's declared input schema, preserving any properties declared by the tool itself. In **Approve for me** with **Smart Approve for Me** enabled, `@aivax/auto-lite` may flag an eligible call for approval even when `requires_human_approval` is `false`.

## Fusion assignments

The lead prompt defaults to `dispatch_sidekick` before the first edit for new, nontrivial implementation work. This is guidance, not a tool restriction. For corrections and follow-ups, use `chat_send_prompt` on the existing thread.

`dispatch_sidekick({ brief, time_budget_seconds?, reasoning_effort? })` starts an independent worker and returns its thread ID, reasoning effort, budget and status. Only a Fusion lead can dispatch. The optional `reasoning_effort` string enum lists the configured sidekick model's supported levels. Models without selectable levels omit this field. Invalid values are rejected before thread creation. Omission uses the router's sidekick default. Follow-ups retain the selected effort without changing the router.

The budget is an integer from 1 to 86400 seconds (24 hours; default 300 seconds), measured in elapsed time including tool and approval waits. Expiry interrupts that run, pauses its queue and sends the lead a `subagent_report` with `status="time_budget_exhausted"`, not a successful result. Changes are not rolled back. External processes may outlive cancellation.

Only the lead's Core `chat_send_prompt` schema adds `time_budget_seconds`. A prompt to its own idle sidekick starts a new assignment with the specified or default budget. To steer a running sidekick, omit the budget and use `mode: "steer"` explicitly (or omit `low_priority: true`); do not combine `mode` with `low_priority`. Steering keeps the original deadline. Bot destinations queue by default, so steering a bot also requires explicit `mode: "steer"`. Sidekicks cannot suspend their budget via `sleep_semaphore`. Ordinary threads and remote MCP clients keep their existing schemas. See [Fusion](../../Fusion.md).

A Fusion lead also keeps `invoke_specialized_agent`. A specialized agent it spawns runs its own model and instructions, is not a sidekick, and receives no sidekick time budget; a prompt to that child does not accept `time_budget_seconds`.

## Computer Use scripts

Start a visible session with `computer_toggle_session({action: 'start'})`. The owning conversation can submit `computer_use({session_id, code})` instead of `computer_use({session_id, actions})`. The same approval, cancellation, Escape and manual pause rules apply. End with `computer_toggle_session({action: 'end', session_id})` even on failure.

```js
// Example code body: inspect capabilities without changing focus or taking a screenshot.
return { capabilities: await computer.capabilities(), windows: await computer.windows() };
```

- Await each operation. A fresh sandbox accepts up to 16,384 source characters, 50 requests, four images, 16 MiB of guest heap and 30 seconds per call. Return JSON (up to 131,072 serialized characters). The tool returns `{ok, session_id, operations, result}` and requested images separately. No implicit preview in code mode.
- `computer.capabilities()` reports `platform`, `inputMonitor`, `accessibility`, `windowCapture` and an optional `reason`. These are capabilities, not permission grants. `computer.windows()` returns observed windows. Use `computer.window(id)` with an observed ID or `await computer.app(name).mainWindow()` for one exact application match, ignoring case.
- On Windows, `win.snapshot()` lists up to 200 controls (`elements`, `truncated`); password and offscreen controls are skipped. `win.click(ref)` invokes a control; `win.fill(ref,text)` sets a writable value. References expire after another snapshot, actions or interruptions. `win.getByRole(role,{name}).click()` and `.fill(text)` require one exact match in a complete snapshot. `win.waitFor({role,name,timeout})` polls for a match (default 3,000 ms, maximum 10,000). `win.focus()`, `win.press(keys)` and `win.type(text)` use foreground checks for keyboard input, not an atomic target lock.
- `win.screenshot()` optionally accepts `{x,y,width,height}` in original window pixels. The resulting JPEG is not a monitor coordinate map. If a control is inaccessible, inspect the image before deciding whether to continue. Denied window access never triggers automatic monitor capture. For authorized visual fallback use `computer.screenshot(monitor_id)` and `computer.action(action)` with the existing monitor-local action format except `sleep`. Script pointer actions require explicit coordinates from the last monitor screenshot, consumed after one action. Window order, identity and bounds are compared when available (`layout_checked`); this does not detect changes inside a window. On macOS and Linux use these visual operations, not Windows window methods.
- Errors reject the operation. A native timeout does not prove an action failed; reobserve before retrying. JavaScript globals, Node modules, network and filesystem handles are not shared with the plugin.

## Built-in chat tools

`notify_me({ instruction, maxObservations, intervalMinutes })` is a direct chat tool, independent of the `task_scheduler` group. Supply a nonempty, self-contained check and report instruction, an integer limit of 1–128, and an integer interval of 3, 5, 15, 30, 60, 180, 360 or 1440 minutes. It returns `{ recurringJobId, nextRunAt, intervalMinutes, maxObservations }` immediately. Each run checks once. On confirmation, the checker is instructed to call `chat_send_prompt` exactly once. Acceptance by the originating thread ends the recurring job without a separate deletion call. If the condition is unconfirmed, the checker replies with `[silence]` in the check thread only. This marker is task output, not a return value of `notify_me`. See [Waiting for a result](../../Scheduled%20jobs.md#waiting-for-a-result).

Goal completion evidence should match the requested outcome. For a review-only Goal, report verified findings without modifying the subject of the review.

`get_goal_status` is read-only and takes no arguments. For the current active or paused Goal it returns JSON with `goal_id`, `status`, `active_time_ms` (excluding pauses), `tokens_transacted` (reported input plus output), `assistant_messages` (including the current message, not individual tool calls), `token_limit`, `time_limit_ms`, `token_percent_used` and `time_percent_used`. Unset limits and their percentages are `null`. Percentages are rounded to two decimal places and may exceed 100. These metrics use only the current Goal’s thread and measure consumption, not completion.

`start_goal` accepts optional `token_limit` and `time_limit_seconds` positive integers. Omit either field for no limit; agents set a budget only when the user explicitly requests one. `set_goal_budget` accepts the same optional positive-integer fields and agents use it only for budget changes the user explicitly requests.

Goal specification, Ultra scouting, Pursuit creative scouting and approach proposals and comparison receive tool names and descriptions as planning context, not executable schemas. Discovery connects enabled passive MCP servers and lists their tools without calling them. Only the scouts receive callable tools, restricted to the Quick question read-only set. The specification and approach requests remain tool-free.

In Pursuit (an active Goal with Ultra), the Goal defines the minimum commitment. The optional Creative Scout brief is separate from `get_goal_status` and `ultra_set_context`. It guides planning and direct team members without changing acceptance terms or permissions. The orchestrator is instructed to use the shared team context to retain the strongest candidate, observations and open experiments. Direct Ultra team members receive guidance to distinguish improvement opportunities from defects without inheriting the parent Goal. When confirming completion, the agent should cite the observation that justified keeping or changing the primary result in `summary`. This is model guidance, not a semantic check on the evidence or an additional required field.

`update_goal_status` accepts an optional boolean `confirmed`. With Ultra enabled, the first valid `status: "completed"` attempt for an active Goal returns only `The Goal is still active.` instead of completion metrics, even with `confirmed: true`. After all results from that round are available, Avi adds a separate internal `user`-role prompt asking the agent to investigate and compare a better candidate, not defend the current one. It is not a visible message or new human input.

The configured Supervision model can propose one to three questions per reflection in a tool-free call. It uses the creative brief when available as the main reference for improving the latest result. It also receives the request, current specification, relevant Ultra context, up to 32 recent tool steps without arguments or outputs, the current `summary` and prior questions with short result summaries for this Goal. Avi filters repeated question text and uses a built-in question if no usable question is available. The supervisor cannot change acceptance terms or approve completion. The counter and question history persist across restarts outside the chat transcript.

In a later round, `confirmed: true` completes the Goal. Otherwise Avi keeps the Goal active for up to five reflections. The next valid completion after five reflections succeeds without confirmation. A nonempty summary remains required. Ultra accepts only one status update per round. `blocked`, non-Ultra runs and direct `goals:change` RPC calls do not trigger reflection.

`read_media_file` accepts optional `read_mode: "native" | "fast" | "high-quality"`. Omit it for the existing native-first behavior. Explicit AIVAX modes require a connected account with Media Descriptions enabled; see [AIVAX Features](../../AIVAX%20Features.md).

`generate_image` and `generate_audio` are available in Chat and Quick Chat when connected to AIVAX with the respective tool enabled and at least one model selected. With one model, the schema omits `model` and Avi uses the configured ID. With multiple models, `model` is a required string enum containing only the IDs selected for that tool. A missing required model or an unauthorized ID fails before generation.

- `generate_image({ prompt, count?, size?, referenceImages?, model? })`: `count` is 1–4 (default 1). `size` is a `WIDTHxHEIGHT` string with each side 64–4096 pixels. `referenceImages` is an array of absolute local image paths or public HTTP(S) URLs, subject to the selected model's reference limit and a maximum of 16. See [local uploads and storage](../../AIVAX%20Features.md#media-generation).
- `generate_audio({ text, voice?, format?, model? })`: speech synthesis with optional model-specific `voice` and `format` (`mp3` by default, `wav` or `ogg`). Omit `voice` to use the default.

`multi_replace_file` remains the default for focused edits. `replace_file({ filePath, oldString, newString })` is a single-edit alternative. It requires one exact match in an existing UTF-8 file and leaves the file untouched if the text is missing or ambiguous. Use an empty `newString` to delete the match.

`write_file({ filePath, content, mode? })` overwrites by default (`"overwrite"`). With `"append"`, send only the additional text, including any desired line breaks. Both modes create missing files and parent directories, report the first directory created and track the full before/after contents in `fileChanges` for changed files. Use absolute paths for both tools.

## Registration

```ts
avi.tools.register(tool): Disposable
thread.tools.register(tool): Disposable
bot.tools.register(tool): Disposable
```

All registrations require `tools.register`.

```js
const registration = avi.tools.register({
  name: 'acme_lookup',
  description: 'Look up a public Acme record by ID.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1 },
    },
    required: ['id'],
    additionalProperties: false,
  },
  forcedTruncationLength: 5_000,
  annotations: {
    readOnly: true,
    destructive: false,
    externalAccess: true,
  },
  async execute({ id }, context) {
    const response = await fetch(`https://api.acme.example/records/${encodeURIComponent(id)}`, {
      signal: context.signal,
    });
    if (!response.ok) throw new Error(`Acme returned ${response.status}.`);
    return JSON.stringify(await response.json(), null, 2);
  },
});
```

Dispose the registration to remove it immediately. Avi also removes it on plugin deactivation.

`forcedTruncationLength` is an optional positive integer measured in estimated tokens. Avi converts it to the existing output-character budget at four characters per token and uses it instead of the global **Tool output length**, including when global truncation is disabled. The field controls host-side result truncation only; it is not part of `inputSchema` or sent to the model as a tool argument. Built-in tools may also define `forcedTruncationLengthForInput(input)` to return a per-call limit instead; plugin registrations cannot use that hook and keep the static `forcedTruncationLength` only.

## Scope and precedence

Global tools participate in every ordinary non-Plan inference. Thread tools participate only in their thread. A thread registration with the same name replaces the plugin runtime's global registration in that thread.

Core, provider, and MCP tools keep the existing composition precedence. Plugins cannot register a name reserved by Avi or a static plugin contribution.

Calls to unknown tools return an error tool result so the model can correct the call. Error handling preserves the requested tool name even when no registered descriptor exists.

## Execution context

```ts
interface PluginToolContext {
  signal: AbortSignal;
  pluginId: string;
  invocationId: string;
  runId: string | null;
  threadId: string;
  botId: string | null;
  workspacePath: string | null;
  model: ModelSnapshot | null;
  reasoningEffort: string | null;
  permissionMode: string;
  workMode: string | null;
  ultraMode: boolean;
  thread: ThreadHandle;
  storage: PluginStorage;
}
```

Internal `ChatRunner`, database, Electron, and renderer objects are not part of this context.

`signal` aborts when the user stops the run. Avi records the call as interrupted at that moment and discards any value returned later, so long-running work should honor `signal` to stop its own side effects.

## Approval

`annotations.destructive: true` always forces Avi's approval path unless the thread is already running in Full access. A plugin or interceptor may increase approval requirements but cannot lower host requirements.

The model still supplies `invocation_goal` and `requires_human_approval`; Avi validates and removes these internal fields before calling the plugin handler.
