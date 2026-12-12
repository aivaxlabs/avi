# Setup folders and initialize context

A conversation folder is its workspace: files, `:fileref{path="./path"}` references, terminal working directory, project context, and folder-scoped MCP servers.

## Select a folder

Before the first message, open the folder picker in the composer and choose **Home**, a recent folder, or **Choose folder**. Avi stores the absolute path and detects the Git branch when available.

The picker lists up to 30 distinct recent projects, ordered by their conversations' latest activity. Archived or deleted conversations do not contribute projects, and search filters only this recent list.

After the thread is created, the folder is locked. Create a new conversation to use a different workspace.

## Initialize the project with `/init`

Use Avi's bundled `/init` workflow instead of creating the instruction hierarchy by hand:

1. Start a new conversation in the folder you want to initialize.
2. Type `/` in the composer and select **init**.
3. Send a concrete request such as `Initialize this project's agent context.`
4. Review the proposed and completed changes before accepting them.

`/init` inspects the repository, existing instructions, manifests, source layout, commands, tests, and maintained documentation. It then creates or improves a concise root `AGENTS.md` and adds nested `AGENTS.md` files only for materially distinct project areas. If the existing hierarchy is already sufficient, it should leave it unchanged rather than rewrite it cosmetically.

For projects with source code, `/init` also creates or refreshes `AGENTS.CodeMap.md` at the workspace root. It converts older prose and tables to flat lists that cover each project area, with one short item per line. It keeps accurate manual notes. Workspaces without project-owned code do not get an empty map.

Under **Architecture**, look for:

- **Technology stack:** languages, runtimes, frameworks, and drivers.
- **Folder mapping:** one `/path -> responsibility` per line, starting at the repository root.
- **Rules:** which parts of the project work together and which boundaries to respect.
- **Extensions, components, helpers and conventions:** names to search for, when to use them, and short examples.

Two more lists cover build, test, and deployment procedures and the instructions, skills, workflows, and specialized agents to consult before editing.

The map records its issue date (`issued-at`) and its last valid day (`valid-until`) as UTC dates in `YYYY-MM-DD` format, normally 30 days apart. After that date, the agent is prompted to suggest refreshing it with `/init` or manually. To refresh it manually, verify the paths and commands against the current project before updating both dates.

The workflow may create or update instruction files inside the selected workspace. It does not authorize application-code changes, dependency installation, staging, commits, publishing, deployment, or writes outside the workspace.

A typical result is:

```text
project/
├── AGENTS.md
├── AGENTS.CodeMap.md
└── src/
    └── AGENTS.md
```

## Add specialized context only when needed

`/init` creates the project's instruction hierarchy and Code Map. Add other primitives separately when the project genuinely needs them:

- `.agents/workflows/*.md` for repeatable procedures selected with `/`;
- `.agents/skills/<name>/SKILL.md` for specialized knowledge selected with `$`;
- `.agents/mcpconfig.json` for live tools or external data.

Bare `project/context`, `project/skills`, and `project/workflows` directories are not Avi context roots. Use `.agents` for project workflows, skills, and MCP configuration.

## Discovery limits

Context discovery has a maximum depth of six and a five-second timeout. It ignores common dependency, build, cache, and source-control directories such as `.git`, `node_modules`, `dist`, and `build`.

Nested instructions are cataloged for on-demand reading; they are not automatically injected or semantically merged. Use them only for areas with materially different rules.

## Verify the setup

- **Context** shows the expected Instructions, Skills, and Workflows.
- `/` and `$` show user-invocable items.
- **MCP servers** shows the global scope and the exact project folder.
- A new thread displays the expected folder and Git branch.

See [Context management](Context%20management.md) and [MCP servers](MCP%20servers.md).
