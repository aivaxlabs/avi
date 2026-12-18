# Tools

Plugins can register tools globally or scope them to one thread or bot thread.

The bundled Computer Use tools keep the same names, arguments, and result shapes on Windows, macOS, and Linux. Their platform-specific preparation installs the `get-windows` native addon only on Windows; this packaging detail does not change tool registration or invocation contracts. See [Computer Use preparation](../../Plugins.md#computer-use).

Chat and Quick Chat require a nonempty `__invocation_goal` string and a boolean `__requires_human_approval`. Avi rejects conflicting metadata before requesting approval or executing the tool. Normalization preserves the tool’s declared input properties.

## Built-in chat tools

`notify_me({ instruction, maxObservations, intervalMinutes })` is a direct chat tool, independent of the `task_scheduler` group. Supply a nonempty, self-contained check and report instruction, an integer limit of 1–128, and an integer interval of 3, 5, 15, 30, 60, 180, 360 or 1440 minutes. It returns `{ recurringJobId, nextRunAt, intervalMinutes, maxObservations }` immediately. Each run checks once. On confirmation, the checker is instructed to call `chat_send_prompt` exactly once. Acceptance by the originating thread ends the recurring job without a separate deletion call. If the condition is unconfirmed, the checker replies with `[silence]` in the check thread only. This marker is task output, not a return value of `notify_me`. See [Waiting for a result](../../Scheduled%20jobs.md#waiting-for-a-result).

Goal completion evidence should match the requested outcome. For a review-only Goal, report verified findings without modifying the subject of the review.

`get_goal_status` is read-only and takes no arguments. For the current active or paused Goal it returns JSON with `goal_id`, `status`, `active_time_ms` (excluding pauses), `tokens_transacted` (reported input plus output), `assistant_messages` (including the current message, not individual tool calls), `token_limit`, `time_limit_ms`, `token_percent_used` and `time_percent_used`. Unset limits and their percentages are `null`. Percentages are rounded to two decimal places and may exceed 100. These metrics use only the current Goal’s thread and measure consumption, not completion.

`start_goal` accepts optional `token_limit` and `time_limit_seconds` positive integers. Omit either field for no limit; agents set a budget only when the user explicitly requests one. `set_goal_budget` accepts the same optional positive-integer fields and agents use it only for budget changes the user explicitly requests.

In Pursuit (an active Goal with Ultra), the orchestrator is instructed to use the shared team context to retain the strongest candidate, observations and open experiments. Direct Ultra team members receive guidance to distinguish improvement opportunities from defects without inheriting the parent Goal. When confirming completion, the agent should cite the observation that justified keeping or changing the primary result in `summary`. This is model guidance, not a semantic check on the evidence or an additional required field.

`update_goal_status` accepts an optional boolean `confirmed`. With Ultra enabled, the first valid `status: "completed"` attempt for an active Goal returns only `The Goal is still active.` instead of completion metrics, even with `confirmed: true`. After all results from that round are available, Avi adds a short, built-in self-critique prompt as a separate `user`-role message to the model context. Avi generates this message; it is not new human input or a visible chat message attributed to the user. In a later round, `confirmed: true` completes the Goal. Otherwise Avi keeps the Goal active for up to five reflections. Prompts are shuffled per Goal without repetition. Reflection does not call an auxiliary model or change acceptance terms. The next valid completion after five reflections succeeds without confirmation. The count persists across restarts. A nonempty summary remains required. Ultra accepts only one status update per round. `blocked`, non-Ultra runs and direct `goals:change` RPC calls do not trigger reflection.

`read_media_file` accepts optional `read_mode: "native" | "fast" | "high-quality"`. Omit it for the existing native-first behavior. Explicit AIVAX modes require a connected account with Media Descriptions enabled; see [AIVAX Features](../../AIVAX%20Features.md).

`write_file({ filePath, content })` creates missing parent directories of `filePath` before writing. When directories were created, the result text adds a line naming the first created directory; the arguments and `fileChanges` shape are unchanged.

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

`forcedTruncationLength` is an optional positive integer measured in estimated tokens. Avi converts it to the existing output-character budget at four characters per token and uses it instead of the global **Tool output length**, including when global truncation is disabled. The field controls host-side result truncation only; it is not part of `inputSchema` or sent to the model as a tool argument.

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

The model still supplies `__invocation_goal` and `__requires_human_approval`; Avi validates and removes these internal fields before calling the plugin handler.
