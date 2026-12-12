# Context

The context namespace reads discovered context and registers plugin-owned runtime resources. It does not edit user instruction, skill, or workflow files.

## Reading

```ts
avi.context.roots.list(options?): ContextRoot[]
avi.context.items.list({ path }): Promise<ContextItem[]>
avi.context.items.read(id): Promise<ContextDocument | null>
```

`context.read` is required to list roots and items. `context.readContents` is required to read full contents when a host reader is available. `ContextRoot`, `ContextItem`, and `ContextDocument` are defined in [Shared types](./types.md).

Roots include global, installation, static plugin contribution, and active runtime plugin roots.

Directory discovery and item reads are asynchronous and bounded by the host's available processor count. Results preserve deterministic path ordering and existing cache, depth, timeout, and symlink-cycle rules. For workspace listings, symlinks to directories immediately under the requested workspace (including Windows junctions) also qualify as instruction roots. Their root-level instructions follow the same `activationMode` rules as those in the workspace itself, and their paths remain relative to the requested workspace. If discovery also reaches a linked directory through an ordinary child directory, its root instructions use the direct link's path.

Items expose `relativePath` relative to the requested root with `/` separators, `visibility` (`private` for items under `.agents/.user-private`, otherwise `default`), `activationMode` (`always-visible` for automatically embedded ordinary-chat root instructions, otherwise `on-demand`), `invocationMode` (`assistant-only` for skills/workflows with `user-invocable: false`, otherwise null), `parentSkillPath` (the nearest discovered ancestor skill's absolute path, otherwise null), and `createdAt` (ISO file creation time, falling back to modification time, or null when unreadable). Instruction files with `embeddable: false`, including `AGENTS.md`, `MEMORY.md`, and their variants, have `activationMode: on-demand` in every scope. There is no supported user-only metadata flag. `BOTS.md` remains bot-only regardless of the ordinary-chat activation badge.

`AGENTS.CodeMap.md` is an instruction, not a separate item type. The [bundled `/init` workflow](../../Setup%20folders%20and%20initialize%20context.md#initialize-the-project-with-init) writes the map as Markdown lists. Read it as a document, not a structured API response with a fixed set of sections.

## Registration

```js
const resource = await avi.context.register({
  id: 'acme-guidance',
  title: 'Acme guidance',
  kind: 'instructions',
  scope: { type: 'thread', threadId },
  content: 'Use the Acme tools. Never expose Acme credentials.',
});
```

Registration requires `context.register` and returns a `Disposable` resource with an `id`.

Kinds:

```text
instructions
skill
workflow
```

Scopes:

```ts
{ type: 'global' }
{ type: 'thread', threadId: string }
{ type: 'bot', botId: string }
{ type: 'workspace', path: string }
```

Resources are materialized below the plugin's managed runtime-context root and participate in ordinary context discovery only when their scope matches the invocation. Disposal removes the managed resource.

Static `contributions.context` remains appropriate for installation-wide files known at load time. Use runtime registration for per-thread, per-bot, or per-workspace resources.
