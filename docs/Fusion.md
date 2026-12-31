# Fusion

Fusion is a model router mode that pairs two models. The **lead** is a frontier model that talks to you, explores, plans, decides, and verifies. The **sidekick** is a cost-effective model that executes the work the lead delegates. The lead keeps the intelligent work; the sidekick takes the laborious work.

## Creating a Fusion router

Open **Settings → Routers**, add a router, and choose **Fusion** as the routing mode. Select:

- **Lead model** and its reasoning effort;
- **Sidekick model** and its default reasoning effort.

Both use the same model and reasoning pickers as **Settings → Models**. The lead's effort stays fixed. The lead can choose the sidekick's effort per dispatch. The composer shows no reasoning selector for a Fusion router. The router catalog entry advertises the lead model's capabilities and context limits, because the sidekick receives only text briefs. Fusion routers cannot contain other routers, and the lead and sidekick may be the same model.

## How a Fusion conversation runs

Select the Fusion router in the composer like any other model. The conversation runs on the lead model.

- The lead receives the `dispatch_sidekick` tool instead of `chat_spawn_subagent` and `chat_create_thread`. The tool starts a thread that reports back automatically. The lead also keeps `invoke_specialized_agent` for fixed-role work with its own model and instructions, such as an independent review or audit; the sidekick remains the default for delegated execution, and a specialized agent is not a sidekick and receives no sidekick time budget. The lead can choose a higher `reasoning_effort` for difficult debugging or risky changes and a lower one for routine work. Only levels supported by the sidekick are offered. Omitting the option uses the router default. Follow-ups on the same thread retain the chosen effort.
- The lead keeps discovery, design, planning, decisions, and the final result. It delegates **one autonomous outcome per brief**: the sidekick executes, self-reviews, runs the validations, fixes what fails, and retests until the acceptance criteria hold or it is genuinely stuck, so most work costs one brief and one report instead of a chain of milestones.
- A brief is concise and self-contained: objective, scope in files or systems, decisions already made, constraints, acceptance criteria with the checks that prove them, and what to report. The sidekick sees only the brief, never the conversation.
- Once the scope and acceptance criteria are clear, the lead is instructed to dispatch new, nontrivial work **before the first edit**. A known fix belongs in the brief. The lead implements directly only if the entire task is trivial (such as one typo), delegation is unavailable, or the sidekick repeatedly fails. Several small edits can still add up to a nontrivial task.
- The lead asks for an intermediate checkpoint only when risk, irreversibility, or an open decision justifies the extra round trip.
- The lead continues the same sidekick thread with `chat_send_prompt` for corrections and follow-up work, so the sidekick keeps its context and cache. A new sidekick is for a new outcome; parallel sidekicks are only for independent outcomes with disjoint scopes, because they share one working tree.
- Sidekicks escalate real uncertainty, blockers, and permission needs to the lead with `chat_send_prompt`. They send no routine progress reports.
- Sidekick reports are short: changed files, validation run and its outcome, deviations from the brief, and open issues or blockers, without diffs, file contents, or long logs. The lead inspects the files itself.
- The lead verifies by risk: it judges the report against the acceptance criteria and checks the files and evidence that carry them, rechecking or rerunning where risk, integration, or doubtful evidence warrants it, and skipping checks that cannot change the outcome. It does not redo delegated work.

## Time budget

Every dispatch carries a **time budget**:

- The lead sets `time_budget_seconds` on `dispatch_sidekick`, an integer from `1` to `86400` (24 hours) with a default of `300`, sized to the outcome.
- The budget is elapsed wall-clock time for that worker only, and it includes waits. Each worker counts independently, so parallel sidekicks do not share one clock.
- When the budget runs out, Avi interrupts the sidekick's run and notifies the lead automatically with a budget-expiry report. The lead then inspects what changed and either stops or resumes that same idle sidekick through `chat_send_prompt` with a fresh `time_budget_seconds`.
- Expiry is an interruption, not a revert: edits already made remain, and external processes are not guaranteed to have stopped. The lead accounts for that when it decides what to do next.
- A fresh budget applies only to an idle sidekick. Steering a sidekick that is still running must omit `time_budget_seconds` and queueing delivery (`mode: "queue"` or `low_priority: true`); use `mode: "steer"` explicitly if needed, without combining it with `low_priority`, because a new budget while the previous run is active is rejected.

## Automatic reporting

Sidekick reports and budget-expiry notifications reach the lead on their own, so the lead never polls a running sidekick. It waits for the automatic report, inspects the result, and decides: accept, send a correction to the same thread, resume with a new budget, or stop.

## Permissions

Permissions come only from the lead conversation. Sidekicks cannot use `ask_question` or create threads or sub-agents. A sidekick sends questions, permission needs, and blockers to the lead with `chat_send_prompt`, and the lead resolves pending sidekick approvals with `chat_approve_tool_call` or asks you, exactly as with ordinary sub-agents.

## Ultra and Plan modes

With Ultra, the lead applies Ultra's maximum quality standards and scope discipline without Ultra's sub-agent team: it keeps the core design and integration, delegates execution as autonomous outcomes, adds an explicit checkpoint only where risk, irreversibility, or an open decision justifies it, and reviews every delegated change adversarially before accepting it. Ultra raises its skepticism to the maximum and requires fresh validation that covers the result after the last relevant correction, while still leaving execution to the sidekick and returning material defects to it. Sidekicks never become Ultra specialists.

In Plan mode the lead may dispatch read-only sidekicks for focused lookups and consolidation, but keeps the exploration that shapes the plan. Plan mode forbids edits and every other mutating action for the lead and its sidekicks alike, whatever the permission level, and Plan-mode prompts stay limited to the current orchestration team.

## Instructions by role

Avi injects delegation instructions by role instead of keeping them in the base instructions:

| Role | Delegation instructions |
| --- | --- |
| Main (default) | Execute directly and use sub-agents for independent supporting work. |
| Ultra | Ultra orchestrator contract with an independent-critique team. |
| Fusion lead | Lead contract with `dispatch_sidekick`, the autonomous-outcome brief, time budgets, risk-based verification, and permission rules. |
| Ultra + Fusion | Lead contract plus Ultra's maximum rigor, without team delegation. |
| Fusion sidekick | Sidekick contract: own the brief end to end, escalate real blockers, report concisely. |

Sub-agents, side chats, Quick questions, and headless `quick_chat_invoke` receive no delegation instructions. A Quick Chat window uses the main role, so it receives the same delegation instructions as an ordinary thread.

## Bots

Bots cannot use Fusion routers. Creating or updating a bot with a Fusion router is rejected, Fusion routers are hidden from the bot model picker, and a router used by a bot cannot be changed to Fusion.
