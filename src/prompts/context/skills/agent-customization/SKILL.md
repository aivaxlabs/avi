---
name: agent-customization
description: Create, update, review, or debug customization: instructions, skills, workflows, MCP configuration, and trusted plugins. Use when deciding which primitive to use, where files belong, why context was not discovered, how /workflow and $skill invocation works, which frontmatter fields are supported, or when a plugin is appropriate.
user-invocable: false
---
# Context Customization

Use this skill to customize the application with five supported primitives: **instructions, skills, workflows, MCP, and plugins**. Bots are persistent autonomous teammates, and scheduled tasks and recurring jobs run unattended prompts at a set time; both are configured through built-in agent tools rather than additional context primitives.

The application does not discover VS Code or Copilot prompt files, hooks, `.github/agents` custom-agent files, `.github` customization folders, or `.claude` skill folders. Runtime features such as Plan, Goal, Ultra, and generic sub-agents are built-in features, not additional context file types; Avi's own specialized agents live in `.agents/agents/<id>.md`.

## Choose the primitive

| Need | Use |
|---|---|
| Durable rules that should guide work in a user, project, or directory scope | Instructions |
| A repeatable procedure selected explicitly for a task | Workflow |
| Specialized knowledge or a procedure that benefits from references, scripts, examples, or assets | Skill |
| A task delegated to an isolated agent with its own model and instructions, such as review or audit | Specialized agent |
| Tools or live context from an external process, service, or API | MCP |
| A trusted install-wide JavaScript extension contributing multiple application capabilities or main-process behavior | Plugin |

Use instructions for behavior that should apply repeatedly. Use a workflow or skill for task-specific guidance so it does not consume every conversation's instruction context. Use MCP only when the agent needs a runtime integration; static guidance belongs in instructions or a skill. Use a plugin only when trusted executable extension code is necessary; plugins run with main-process privileges.

## Supported locations

`$HOME` the user's home directory, and `$PWD` the active project folder.

| Scope | Instructions | Workflows | Skills | MCP | Plugins |
|---|---|---|---|---|---|
| User-global | `$HOME/.agents/AGENTS.md` or bot-only `BOTS.md` | `$HOME/.agents/workflows/*.md` | `$HOME/.agents/skills/<name>/SKILL.md` | `$HOME/.agents/mcpconfig.json` | — |
| Project | `$PWD/AGENTS.md`, `$PWD/.agents/AGENTS.<subject>.md`, or bot-only `BOTS.md` | `$PWD/.agents/workflows/*.md` | `$PWD/.agents/skills/<name>/SKILL.md` | `$PWD/.agents/mcpconfig.json` | — |
| Project subdirectory | `<dir>/AGENTS.md`, an explicitly scoped `$PWD/.agents/AGENTS.<subject>.md`, or bot-only `BOTS.md` | `<dir>/.agents/workflows/*.md` | `<dir>/.agents/skills/<name>/SKILL.md` | Configure the project scope | — |
| Installation | Built-in context | Built-in context | Built-in context | — | `$HOME/.aivax/plugins/<id>/plugin.js` |

A bare `$PWD/context/` directory is not a context root; project skills and workflows belong under `$PWD/.agents/`.

## Discovery and scope

The runtime assembles context from two user-manageable sources:

1. User-global `$HOME/.agents` context.
2. The active workspace and its nested `.agents` directories.

Use the narrowest suitable scope. A project item can override a global command with the same type and normalized name. Avoid accidental name collisions.

Instruction files at the workspace root, directly under its `.agents`, or directly under its `.agents/.user-private` are injected by default unless `embeddable: false`. Directly linked directories in the workspace, including Windows junctions, follow the same instruction-root rules. Ordinary child directories and deeper links do not become instruction roots; their nested instruction files are listed with paths relative to the active workspace and descriptions so the agent can read applicable files before working in their scope. This does not change skill or workflow availability or selection, or global and plugin scope. Centralized subject files must state their scope explicitly and may use `embeddable: false` to remain catalog-only. `BOTS.md` uses these same rules only in bot threads; normal threads, side chats, sub-agents, and Quick Chat receive neither its contents nor its catalog entry. Skill and workflow catalogs likewise include metadata, not the full file body; the agent must read a relevant or explicitly selected item before following it.

The Settings → Context management screen shows the items discovered for each scope. Use it to verify paths, names, descriptions, and approximate context size.

## Frontmatter fields that are read

Keep frontmatter simple:

```yaml
---
name: item-name
description: Use when the task needs this specific capability or procedure.
---
```

The context loader currently reads:

- `name` or `title` for the displayed item and command name;
- `description` for catalog discovery and command help;
- `embeddable: false` on root instruction files to keep them in the available-context catalog without automatically injecting their body;
- `user-invocable: false` on skills and workflows to hide the item from the `$` or `/` composer selector.

If `name` is omitted, a skill uses its folder name and a workflow uses its filename. Put `---` on the first line. A quoted single-line description or a YAML block using `>` or `|` is supported.

Other fields such as `applyTo`, `context-embeddable`, `disable-model-invocation`, `agent`, `model`, `tools`, `hooks`, and `tags` do not control behavior. `embeddable` applies only to instruction files; skills and workflows are already cataloged without embedding their full body. `user-invocable: false` only hides the composer command; the item remains in the catalog available to the model. Do not use frontmatter to imply restrictions or capabilities that will not be enforced.

Specialized agents in `.agents/agents/<id>.md` (global `$HOME/.agents/agents/<id>.md`) also read `model` (configured model id, provider model id, or display name; empty uses the invoking model) and `reasoning-effort` (must be supported by that model). Their body is the agent's system instruction: it is never read as a workflow, but invoked with `invoke_specialized_agent` using the file name as id. The agent runs in an isolated child thread sharing the invoking context and reports back automatically. Use one only when the task benefits from isolation or a different model; otherwise prefer a workflow or skill.

Plugin parameters do not come from workflow or skill frontmatter. They are JavaScript definition and contribution fields from the versioned plugin contract.

## Creation process

1. **Inspect existing context.** Check the target scope and avoid duplicate names or conflicting guidance.
2. **Choose scope.** Use global context for personal cross-project behavior and project context for repository-specific behavior.
3. **Choose the primitive.** Follow the decision table above; do not turn every rule into a skill or every procedure into always-on instructions.
4. **Create the smallest useful item.** Keep instructions and workflows focused. Put detailed skill material in `references/` and load it only when needed.
5. **Validate discovery.** Confirm the path, frontmatter, command name, relative references, and appearance in Context management or the composer picker.
6. **Exercise the real invocation.** Select workflows with `/` and skills with `$`, then verify the agent reads the selected file and follows it.

## Invocation model

- Type `/` in the composer to find actions, workflows, and specialized agents.
- Type `$` to find skills.
- Selecting an item adds a context marker to the next message.
- The user's accompanying message supplies the task input; prompt variables and an argument schema in frontmatter are not implemented.
- Set `user-invocable: false` only when an item should remain discoverable by the model but should not appear in the composer picker.

## Unsupported VS Code concepts

Do not create these:

- `.github/prompts/*.prompt.md`;
- `.github/instructions/*.instructions.md` as a special root;
- `.github/hooks/*.json` or lifecycle hooks;
- `.github/agents/*.agent.md` or custom-agent definitions;
- `.github/skills/` or `.claude/skills/` as discovery locations;
- `applyTo` globs, prompt recommendations, model fallbacks, or per-file tool restrictions.

Some legacy instruction filenames may be recognized for compatibility, but new project guidance should use `AGENTS.md` and directory hierarchy instead of editor-specific conventions.

## References

- [Writing effective instructions](./references/agent-instructions.md)
- [Bots](./references/bots.md)
- [Instruction discovery and hierarchy](./references/instructions.md)
- [MCP configuration](./references/mcp.md)
- [Plugins](./references/plugins.md)
- [Skills](./references/skills.md)
- [Task scheduler](./references/task-scheduler.md)
- [Workflows](./references/workflows.md)
