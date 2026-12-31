---
name: create-bot
description: Create and configure an autonomous bot with a working folder, model, routines, instructions, and a verified first activation.
---
# Create a bot

Create the smallest bot configuration that can reliably own the requested responsibility. Use a regular thread or sub-agent instead when the work is temporary rather than persistent and proactive.

## Procedure

1. **Inspect existing bots.** Call `bots_list` before creating anything. Avoid duplicate responsibilities and reuse an existing bot when an update is sufficient.
2. **Establish the purpose.** Determine the bot's recurring responsibilities, expected outcomes, boundaries, and working folder from the conversation and available project context. Ask only when a wrong assumption would materially change the bot.
3. **Choose the runtime.** Select a configured model appropriate for the recurring work and a supported reasoning effort.
4. **Choose the schedule.** Write one routine per recurring responsibility in the bot's `routines.json`, each with its own cron expression; use the activation window in `bots_create`/`bots_update` to restrict when the bot may run at all. Keep the bot disabled initially only when setup is incomplete or the user requests it.
5. **Write focused instructions.** Put responsibilities, priorities, completion signals, delegation expectations, and explicit boundaries in the bot's `BOT.md`. Do not duplicate general instructions. Put durable bot-only workspace rules in `BOTS.md` at the appropriate global, workspace, or nested scope.
6. **Create the bot.** Call `bots_create` with the agreed configuration and, when available, the initial `instructions`, `memory`, and `routines` fields. Those fields are validated and written to the new bot's isolated data folder before the bot is registered; omit a field to keep its default. Use an absolute working folder when the bot manages a project; omit it only when a dedicated isolated bot folder is appropriate.
7. **Add or revise files when needed.** If the bot already exists or you need to change files later, write `routines.json` in the bot's data folder (returned by `bots_list` as `dataFolder`) with a `version: 1` document; each routine needs a unique `id`, a short `name`, a five-field `cron`, and a `prompt`. Avi validates and reloads the file automatically. `bots_update` does not accept file contents.
8. **Validate configuration.** Call `bots_list` and verify the returned bot ID, main thread, resolved folders, model, routines with their next run times, enabled state, and that `routinesErrors` is empty.
9. **Activate when ready.** Call `bots_activate` for a first run when the user requested an immediately usable bot. This explicit activation is separate from `chat_send_prompt` to the bot's thread (queue by default for bot destinations, steer only explicitly), ignores automatic scheduling rules including a disabled state, and when the bot is already running waits once in memory instead of duplicating the run.
10. **Report the result.** Provide the bot ID, main thread ID, working and data folders, model, routines, activation result, and any remaining setup or unverified behavior.

## Safety

- `bots_delete` removes the bot conversation and requires the normal destructive-action approval path. Bot memory and Activity files remain on disk.
- Do not let one autonomous bot create, edit, delete, or activate other bots. Bot-management tools are for normal and Quick Chat coordination.
- Do not claim a first activation succeeded unless `bots_activate` returned `started`; `queued_next` means it will start after the current run, not that it already ran.

Use [the bot-management reference](../skills/agent-customization/references/bots.md) for field semantics and lifecycle constraints.
