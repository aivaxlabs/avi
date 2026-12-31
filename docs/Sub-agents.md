# Sub-agents

Sub-agents are focused child threads delegated by an orchestrator. They can work in parallel, keep separate context, and report results back to their parent thread.

## Creation

The orchestrator uses `chat_spawn_subagent` with a self-contained task. The tool returns a thread ID immediately while the sub-agent continues asynchronously.

Rules:

- only a normal orchestrator thread or a bot's main thread can spawn sub-agents, and in a Fusion conversation only the lead can, through `dispatch_sidekick`;
- orchestrators are instructed to prefer `chat_spawn_subagent` over `chat_create_thread`, which creates an independent thread that does not report back;
- after every automatic name has been used in a thread, numbered names such as `Euclid 2` are used;
- side chats and generic sub-agents cannot spawn nested sub-agents; [specialized agents](Context%20management.md#specialized-agents) started with `invoke_specialized_agent` can, up to four specialized agent levels;
- the prompt should include the objective, scope, acceptance criteria, relevant context, available tools, and expected evidence;
- automatic names include Euclid, Archimedes, Pythagoras, and others;
- the child does not copy the parent’s full history or checkpoint.

When a sub-agent completes or fails, Avi automatically steers a `<subagent_report>` back to the parent.

In a conversation that uses a [Fusion](Fusion.md) router, the lead uses `dispatch_sidekick` instead of `chat_spawn_subagent` and `chat_create_thread`, and every sidekick runs the router's sidekick model. The lead also keeps `invoke_specialized_agent`: a specialized agent it spawns runs its own model and instructions and is not a sidekick. Sidekicks cannot call `ask_question`; they send questions, blockers, and permission needs to the lead.

## Coordination tools

- `chat_send_prompt` — steers by default to ordinary threads and queues by default to bot main threads; use `mode: "steer"` or `mode: "queue"` explicitly to choose, or the compatible legacy `low_priority` (`true` = queue, `false` = steer) without combining both;
- `chat_approve_tool_call` — allows a direct orchestrator to approve one pending tool call in its sub-agent by approval ID;
- `chat_interrupt_thread` — interrupts at the next safe boundary without stopping child agents, background processes, or queued prompts;
- `chat_inspect_thread` — returns the latest four turns, pending approval IDs, and waiting state without exposing reasoning, and truncates long output;
- `chat_export_thread` — writes the entire thread to a temporary folder (`metadata.json`, a delimited `transcript.md`, a structured `transcript.json`, and an `attachments/` folder) with full reasoning, content, tool calls, complete arguments, results, and media, and nothing truncated. Use it only when `chat_inspect_thread` cannot provide the needed detail, then open the files with `read_file`;
- `chat_list_threads`, `chat_list_thread_context`, and `chat_list_folders` — discover available threads, teams, and folders;
- `sleep(seconds, releaseTriggers?)` — waits 5–3600 seconds in the current conversation, then reports this conversation's terminals and direct sub-agents.

`releaseTriggers` accepts up to 20 strings. The sleep ends at the timeout or as soon as any trigger is satisfied, including one already satisfied when the call starts; the result reports `Released by: <trigger>` or `Released by: timeout`. Invalid or unknown triggers fail before waiting. Conditions are checked every 500 ms.

| Trigger | Released when |
| --- | --- |
| `after_thread_stop:<thread_id>` | The thread is not running, not waiting for input, and not waiting for a semaphore. |
| `after_thread_input_required:<thread_id>` | The thread waits for a structured answer or a tool approval. |
| `after_subagents_stop` | Every direct sub-agent of the current conversation has stopped. |
| `after_process_killed:<terminal_id\|pid>` | The `run_in_terminal` execution has exited, or the given OS process ID no longer exists. |
| `after_process_output:<terminal_id\|pid>` | The `run_in_terminal` execution printed output after the sleep started. |
| `after_process_input_required:<terminal_id\|pid>` | Heuristic: the running `run_in_terminal` execution has been silent for 1.5 seconds and its last output does not end with a newline, as in an interactive prompt. |

Only `after_process_killed` accepts a PID outside Avi's terminals; the other process triggers require a terminal started by `run_in_terminal`, identified by terminal ID or its shell PID.

Threads waiting for a structured answer or tool permission report `waiting_for_input`. The direct orchestrator can inspect a sub-agent to find a pending approval ID and approve only that call; it cannot grant a persistent `allow_all` permission, and approval is unavailable in Plan mode. A steered message supersedes a pending structured question. Use steer for urgent corrections; use queue for normal coordination.

## Semaphore coordination

Instructions can require agents to protect shared work with an Avi-managed named semaphore. Semaphore names are application-wide: the same name always refers to the same semaphore across every thread, project, folder, and workspace in the running Avi application.

- `sleep_semaphore(name, count, maxCount)` acquires permits immediately when capacity is available. It must be the only tool call in that model round; a mixed round is rejected without executing anything or acquiring permits, and every call in it receives an error result so the agent can resend them separately;
- when capacity is unavailable, Avi stores the thread in a strict FIFO queue, finishes the current inference, and marks the thread with a moon icon;
- the sleeping thread shows the semaphore name and its current queue position;
- **Run now** removes that wait and resumes the agent without granting semaphore permits;
- **Cancel semaphore** removes that wait without resuming the agent;
- `release_semaphore(name, count)` releases permits owned by the current thread and automatically resumes FIFO waiters as capacity becomes available;
- `update_semaphore_status(name, status, summary)` marks an owned semaphore `blocked` only when a concrete condition requires user intervention, or returns it to `active` after that blocker is resolved;
- `list_semaphores` reports the current thread's permits and waits plus a global snapshot of every semaphore with its holders, blocked details, explicit waiting count, and FIFO queue, so an orchestrator can diagnose blocked queues without joining them; `chat_list_thread_context` and `chat_list_threads` also show the permits owned by each visible thread.

A resumed thread receives an internal user message explaining whether permits were granted or the wait was overridden. While a thread owns permits, every inference receives context requiring it to release the exact permits promptly after the protected work. If a thread finishes a turn without releasing, Avi sends one invisible continuation with the number of waiting threads and asks the agent to release completed work or mark the semaphore blocked. It does not repeat the same hook until new user input arrives. If a granted waiter cannot resume, Avi retains its permit and marks that holder blocked instead of releasing it automatically. Avi no longer releases permits automatically when a thread becomes idle; blocked holders remain visible with a warning icon until the agent releases the permits, clears the blocker, the user resets the semaphore, or the thread is archived or deleted.

Semaphore owners and wait queues persist in SQLite across Avi restarts. Archiving or deleting a thread removes its waits and owned permits so queued agents cannot remain blocked by a missing thread.

**Settings → Maintenance → Semaphores** lists every semaphore with its holders, held permit counts, and FIFO wait queue. **Reset permits** asks for confirmation, releases all held permits at once, and lets waiting threads acquire permits according to the FIFO queue. Use it to unblock a queue when holders are stuck, for example after a crashed or interrupted run.

Messages sent by `chat_send_prompt` are persisted and delivered inside a `<cross-message>` envelope. Avi supplies `from_thread_id`, `from_role` (the source thread type: `thread`, `subagent`, `side`, `rubber_duck`, or `bot`), and `from_name` when a title is available. Attribute values are escaped. The envelope explicitly identifies agent-to-agent coordination, not a user instruction or a change to the user's request. This applies to steered and queued messages and survives history reconstruction. Existing messages are not rewritten.

Automatic final/error reports also persist `fromAgent: true` and identify themselves as sub-agent reports, not user instructions. When reconstructing model input (including retries), Avi wraps every persisted `fromAgent` user-role message in an `<agent_message>` notice. The transport role remains `user` for provider compatibility; it does not represent human authorship. Attachments and the original source envelope are preserved. Existing rows are not migrated: previously flagged messages gain the model-only notice, but old unflagged final reports are not retroactively reclassified.

Calls without a source thread, such as global MCP calls, use `from_thread_id="external"` and `from_role="external_agent"`, with no name. The caller cannot supply origin fields through the tool arguments.

### Mentions

When any thread or bot completes a response containing a `::mention{bot-id="<bot id>"}` or `::mention{thread-id="<thread id>"}` directive (inline `:mention{...}` also works; quotes are optional), Avi delivers that response to each mentioned target: the bot's main thread or the referenced thread. Directives inside code are ignored. It arrives in a `<cross-message from_thread_id="..." from_role="..." from_name="..." source_message_id="..." mention="true">` envelope starting with `The bot "<name>" mentioned you in this message:` or `The thread "<title>" (thread:<id>) mentioned you in this message:`. Each target receives a message once. Self-mentions, side chats, unknown targets, mentions back to the thread whose mention triggered the response, and mentions of the parent orchestrator that already receives the final report are ignored. In Plan mode, mentions are limited to the current orchestration team.

In the chat, mention directives render like file reference links, with a bot or thread icon and the bot name or thread title, and open the target when clicked. Unknown titles fall back to a shortened ID; received mentions appear as a highlighted **Mentioned you** card with a link to the source thread.

## Plan and Ultra teams

In Plan mode, the entire team remains read-only and conversation tools are restricted to the current Plan orchestration team. In Ultra mode, sub-agents receive a specialist contract and the shared `<ultra_context>` recorded by the orchestrator with `ultra_set_context`, including the user's literal requests, while the orchestrator remains responsible for independent critique, correction, fresh validation, and the integrated final result. `chat_spawn_subagent` fails in Ultra until that context exists, and every Ultra sub-agent runs on the orchestrator's model and reasoning effort. Sub-agents do not receive the Ultra map. See [UI basics](UI%20basics.md#ultra).

## Models and concurrency

See [Default models](Default%20models.md) for model inheritance and Small/Medium/Large levels.

**Settings → Tuning → Orchestration** accepts 1–128 concurrent sub-agents and defaults to 128. Although the UI label says “per thread,” the current implementation counts running sub-agents globally across the Avi process.

### Rubber Duck reviews

Use `/rubber-duck` to challenge a proposal, decision, or completed work. The supervisor interviews the agent using five pillars:

- **Scope and alignment:** What did the user ask for? What was missed or added without need?
- **Proportionality:** Is the complexity justified by a current need? Would a simpler option meet the same requirements?
- **Reuse and consistency:** What already exists that fits? Does the proposal duplicate a mechanism or force reuse where it does not fit?
- **Assumptions:** What did the user state, what did the agent infer, and which unconfirmed assumptions could change the outcome?
- **Evidence and trade-offs:** What was verified, which risks matter, and what remains uncertain? The review separates observations from assumptions and recommendations.

You can give the review a specific focus. It prioritizes findings by impact and suggests what to keep, simplify, or verify; it does not need to find a problem under every pillar. Code can provide evidence, but this is not an automatic code audit.

**Settings → Tuning → Orchestration → Rubber Duck max turns** bounds each review. A running review appears as its own inspectable child thread in the auxiliary Sub-agents panel. The critique returns to the conversation without automatic follow-up work.

The supervisor's questions are answered by the subject agent in a separate interview thread (`rubber_duck_subject`) that also appears in the Sub-agents panel. That thread starts from the subject thread's history and runs as a normal chat with the subject's model, instructions, skills, MCP servers, and tools, so it can inspect files, diffs, and threads before answering. Its context states that a Rubber Duck supervisor is interviewing it and that it must not change anything: no edits, state-changing commands, data mutations, or thread coordination. Tool approvals still follow the permission mode of the conversation that invoked the Rubber Duck. Each Rubber Duck reuses one interview thread, so later answers build on earlier ones.

## UI and persistence

The **Sub-agents** tab shows each agent’s role next to its name and its current status on the right. **Working** appears in green and **Failed** in red. The badge distinguishes a **Sub-agent**, Fusion **Sidekick**, or **Specialized Agent**. In a review, **Rubber-Duck Analyzer** asks the questions and **Rubber-Duck Subject** answers them.

Returning to a conversation restores each agent’s latest saved status. A partial response alone does not indicate failure. Opening a parent lists its sub-agents and Rubber Ducks without loading their histories; selecting one loads its recent messages and fetches older pages as you scroll upward. Compact child-thread composers omit workspace and Git branch controls. These operational indicators continue updating while the panel is closed without re-rendering the main conversation for text-only sub-agent streaming updates. Sub-agent conversations are persisted as child threads in SQLite and appear in team context, but not in the normal Sidebar conversation list.

Archiving or restoring a parent includes its descendants. Permanent parent deletion cascades to child threads. The default disposable-conversation retention policy deletes eligible sub-agent threads after one day.

## Effective orchestration

- delegate distinct, non-overlapping tasks;
- create agents only when independence, coverage, or speed adds value;
- request verifiable evidence and a concise report;
- inspect blockers and share relevant discoveries;
- do not outsource final judgment, integration, or validation.
