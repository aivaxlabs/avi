# Advanced settings

Avi distributes advanced controls between **Settings → General** and **Settings → Tuning**.

## General → Chat

| Setting | Default | Effect |
|---|---|---|
| Continuation replies | Enabled | Uses the auxiliary model to suggest up to four likely user replies after a response finishes |
| Chat reasoning traces | Visible | Shows or hides reasoning and tool trace blocks |
| Default permission mode | Approve for me | Initial permission state for a new conversation |
| Message delivery mode | Queue | Enter queues; Ctrl+Enter steers |
| Terminal shell | Auto | Shell used by terminal tools |

Continuation replies are generated only when an auxiliary model is configured, the latest assistant response is complete, and no sub-agent is still working. Sending any message removes the suggestions.

With Message delivery set to Steer, the Enter and Ctrl+Enter behaviors are reversed. Avi detects installed shells with a ten-second UI timeout and checks the selected shell again before each command.

## General → Desktop

**Keep Avi in the background**, **Notify when a conversation finishes or asks a question**, and **Transparent sidebar** default to on; **Start Avi on logon** defaults to off.

- **Keep Avi in the background** — closing the window hides it in the tray;
- **Start Avi on logon** — starts Avi hidden with the operating system;
- **Notify when a conversation finishes or asks a question** — shows a system notification after a user-created main thread finishes and none of its sub-agents are still running, and whenever an agent asks a question in the chat (`ask_question`), with the first question as its text;
- **Transparent sidebar**, under **Settings → Personalization → Theme** — uses the supported operating-system window effect and active theme surfaces.

Desktop toggles save immediately. Chat, Tuning, Personality, Verbosity, and User details require **Save changes**. See [Personalities](Personalities.md) for the optional User system context and privacy guidance.

## Tuning → Context management

**Automatic compaction threshold** can be 80%, 90%, or 95%, with 90% as the default. When estimated context use crosses the threshold, Avi creates a detailed checkpoint and compacts earlier history. Use `/compress` to request manual compaction.

**Context discovery** controls how many skills the injected catalog lists. **Minimal**, the default, lists only top-level skills: a skill whose folder sits inside another skill's folder in the same source (for example `aivax/references/rag/SKILL.md` under `aivax/SKILL.md`) is omitted, and the catalog notes how many were omitted so the model reads the parent skill to route to them. Parent skills should therefore link to their sub-skills. **Full** lists every skill. Workflows, instructions, Settings → Context management, and the `$` picker are unaffected.

Click the context percentage beside the composer to open **Context usage**. Its segmented bar counts serialized characters for Avi and custom instructions, global skills/workflows, Avi and MCP tools, messages, and tool results, then scales those weights to the latest input-token usage reported by the provider. MCP instructions and tools are grouped by server. **Other** is the remaining margin for media, files, provider-specific context, and data that cannot be classified reliably.

The dialog has two tabs. **Context** shows the breakdown above. **Stats** summarizes the whole thread: p50/p95/p99 time to first token, time to connection (until the provider accepts the request and returns headers), and tokens per second per successful model request (output tokens over the whole streaming time, so hidden reasoning before the first visible token is included); cumulative input, cached (with share of input), output (with reasoning share), and total tokens; request count and request errors (failed attempts, including retried ones); and tool calls with errors split into invocation errors (unknown tool, invalid JSON, missing required arguments, or schema validation failures) and other errors. Interrupted tool calls are not counted as errors. Latency samples are recorded per request from this version on; older responses contribute one aggregate first-token sample without connection time or throughput.

The dialog offers two manual modes:

- **Quick compaction** replaces tool results before the latest four user turns with `[output truncated due to context compress - invoke this tool again]`, removes associated tool media/provider continuation data, and does not call a model. Use `/quick-compress` to run it from the composer;
- **Full compaction** runs the same detailed checkpoint flow as `/compress`.

Side chats also run quick compaction automatically before a response when their context exceeds the automatic compaction threshold minus 10 percentage points (for example, 80% with the default 90% threshold). Full automatic compaction still applies afterwards if the threshold is crossed.

## Tuning → Memory

**Default memory instructions**, enabled by default, tells agents to keep memory in `MEMORY.md` files: global knowledge in `$HOME/.agents/MEMORY.md` and project knowledge at the workspace root, kept compact (see [Context management](Context%20management.md#dynamic-runtime-context)). Disable it to inject no memory guidance and rely on your own instructions. When AIVAX Memory is enabled in **Settings → AIVAX Features**, its memory tool guidance replaces these instructions and the toggle is disabled.

**Async memory hints**, enabled by default, invokes the agent in the background in an invisible fork of the same conversation when a task in `update_tasks` advances to completed or inconclusive, when the Ultra context is recorded or revised with `ultra_set_context`, and when the current iteration ends. The fork receives a prompt encouraging it to record what was done, following the injected memory guidance: the AIVAX memory tools when AIVAX Memory is enabled, otherwise the `MEMORY.md` files. Hints are skipped when neither AIVAX Memory nor Default memory instructions is enabled. The fork uses the thread's model, reasoning effort, and permission mode, cannot ask questions, delegate, contact threads, or edit tasks, and fails instead of asking for approval. Main threads and sub-agents are covered; Plan mode and bots are not. While a hint runs, newer triggers for the same thread are coalesced into one follow-up. The fork is deleted when it finishes, and any failure is written to the trace log as `memory-hint.error`. Each hint is an extra model request with the full thread context.

## Tuning → Resource limits

**Maximum parallel threads** accepts integers from 1–1024 and defaults to 32. It limits how many model turns and context compactions stream at the same time across all threads, sub-agents, and bots. Short background calls, such as title, continuation, and Goal suggestions, are not counted. Extra turns wait in a FIFO queue, and the MCP status overlay shows how many threads are waiting for a slot. A thread waiting for a tool approval, a question, `sleep`, a sub-agent, or a semaphore does not hold a slot. Stopping a queued thread removes it from the queue, and raising the limit releases waiting threads immediately.

**Stalled thread watchdog** offers Disabled, 0.5 s, 1 s (default), or 3 s. Avi checks every 250 ms how late its event loop responds, and records how much blocking time each thread spends handling stream events and saving messages. After three stalls longer than the selected value, each within 30 seconds of the previous one, Avi stops the running thread with the most blocking time. The message ends with a `watchdog_stopped` error, `trace.log` gets a `chat.watchdog-stopped` entry, and the thread's queue is paused. Other threads keep running. The watchdog acts only when the app responds again, so it cannot end a freeze that never returns control.

Shorter stalls are recorded regardless of this setting: at the **Verbose** and **Trace + Requests** log levels, `trace.log` gets a `chat.event-loop-lag` entry for each 250 ms interval in which Avi's main process stopped responding for 100 ms or more. `lag_ms` is the longest delay in that interval and `concurrent_runs` is the number of threads running at that moment.

## Tuning → Tool execution

- **Question inactivity timeout** — 30 seconds, 2 minutes (default), 10 minutes, or Never. Applies to new structured questions in chats and Quick Chat; activity inside the question card restarts the timer. Plan-mode questions never expire. The locally persisted `questionAfkTimeoutSeconds` value is respectively `30`, `120`, `600`, or `0` for Never.
- **Tool output length** — 4,096, 8,192 (default), 32,768 characters, or Disabled/No limit. The UI estimates tokens as characters divided by four. A tool definition can set `forcedTruncationLength` in estimated tokens to override this setting for its own output, including when global truncation is disabled. Disabling truncation can exhaust the model context window.
- **Media size limit** — 5 MiB, 10 MiB, 20 MiB (default), 100 MiB, or No limit. Images, videos, audio, and PDFs larger than the limit are not sent inline: chat attachments are sent to the model as local file paths, and `read_media_file` falls back to AIVAX Media Descriptions when enabled or returns an error otherwise. AIVAX Media Descriptions has its own fixed 20 MB limit. A model can override this setting in its editor.
- **Terminal timeout** — 5–300 seconds, default 30. An individual tool call can supply its own timeout.
- **Passive tool groups** — enabled by default. Rarely used Avi tools are hidden behind one `enable_tools` tool, like passive MCP servers, so their schemas are not sent on every request: `bots` (`bots_*`), `threads` (`chat_overview`, `chat_list_folders`, `chat_list_threads`, `chat_create_thread`, `chat_approve_tool_call`, `chat_interrupt_thread`, `chat_export_thread`), `semaphores` (`list_semaphores`, `sleep_semaphore`, `release_semaphore`, `update_semaphore_status`), `task_scheduler` (`task_scheduler_*`), and `secret_vault` (`secret_vault_*`). A group becomes visible from the next model round after `enable_tools` names it or after one of its tools is called, and stays visible while that call remains in the conversation history; compaction can hide it again. Hidden tools still run if called by name. Bot threads always see the `bots` group, threads holding semaphore permits always see `semaphores`, and Plan mode and Rubber Duck supervisors are unaffected. Turn it off to send every tool on every request.

## Tuning → Orchestration

**Max concurrent sub-agents** accepts 1–128 and defaults to 16. All threads share this limit.

**Rubber Duck max turns** defaults to 20, accepts integers from 10–500, and bounds each rubber-duck analysis started with `/rubber-duck`. The analysis presents its critique to the conversation and proposes a plan; it does not act on the report by itself.

## Tuning → Quick Chat

**Quick Chat instructions** accepts up to 20,000 characters of plain text, empty by default. Avi adds it after the built-in Quick Chat prompt in every Quick Chat window and `quick_chat_invoke` call, and the model follows it as direct user instructions. A Quick Chat window also loads the selected directory's instruction files. Use this field for rules that should apply even when no directory is selected, including headless `quick_chat_invoke`. Quick questions do not receive it.

## Tuning → Diagnostics

- **Trace + Requests** — Verbose trace plus temporary diagnostic captures on HTTP, transport, parsing, inference and local application-operation errors;
- **Verbose** — detailed timings and errors;
- **Minimal** — default; errors only;
- **Disabled** — fatal errors only; operational trace logging is disabled.

Uncaught main-process and renderer errors, unhandled rejections, renderer/preload failures, and abnormal renderer or child-process termination are recorded as `FATAL` at every level. The log is `~/.aivax/trace.log`. Logs do not include prompts, messages, tool inputs, attachments, API keys, or user file paths.

In **Trace + Requests** mode, failed HTTP requests and local processing errors write diagnostic files to `$TEMP/.avi/debug/request-logs/yyyy-MM-dd-model-randomid.log`. This includes invalid SSE/tool arguments after HTTP 200, response JSON parsing, AIVAX API validation, and application-operation errors without HTTP. `trace.log` records the error and generated capture path. Built-in HTTP callers are covered; third-party plugins using their own networking are not automatically intercepted.

Captures include available request data, response headers, consumed response bytes and the error stack. Successful operations do not write capture files. Response capture is limited to 8 MiB and marks truncation; multipart and binary request bodies are omitted. Unlike operational trace, captures may contain prompts, messages and tool inputs. Credentials, cookies and user file paths are redacted, so these are diagnostic copies rather than byte-for-byte wire dumps. Review captures before sharing them. Local failures without a request contain operation details and the error, not an invented HTTP response.

For isolated startup diagnostics, launch Avi with these command-line flags:

- `--inactive-bots` keeps the bot scheduler stopped and does not resume interrupted bot runs;
- `--memory-trace` writes `app.memory-trace` samples every 250 ms with main-process CPU, memory, filesystem-operation counts, page faults, and, on Windows, process I/O throughput in bytes per second. This explicit flag records samples even when the saved diagnostic level is Disabled and adds its own small logging overhead.

## Tool approvals

Under **Approve for me**, each tool call includes a model-supplied `requires_human_approval` classification; approval is not determined solely by MCP annotations. Avi shows an inline approval card in the conversation only when the tool is not approval-exempt, approval is requested, the mode is not Full access, and no matching persistent approval exists.

**Always allow** stores a pattern based on the workspace and invocation summary and adds global permission guidance. A materially different summary can require approval again.

Full access removes the approval card but does not override higher-level runtime restrictions. Plan remains read-only under every permission mode.

**Read-only** is enforced by instruction plus the same classification. The model is told it may only read, search, query, and inspect, and must mark every state-changing call with `requires_human_approval: true`. Calls marked that way, tools that always require approval, and calls flagged by a plugin interceptor fail immediately with an error instead of showing an approval card; calls marked `false` run without approval. A misclassified write is not detected by the runtime. Threads created or messaged from a Read-only conversation, including by a Read-only bot, also run in Read-only.

## Persistence and validation

Tuning and Desktop settings are stored locally. Values outside accepted ranges are rejected or normalized. **Save changes** is disabled when the selected shell is unavailable or terminal timeout, maximum parallel threads, sub-agent concurrency, or Rubber Duck max turns values are invalid, or Quick Chat instructions exceed 20,000 characters.

See [Themes](Themes.md), [Personalities](Personalities.md), [Archive](Archive.md), and [Remote control](Remote%20control.md).
