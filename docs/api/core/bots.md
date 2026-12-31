# Bots

The bots namespace delegates all state changes to BotManager, preserving scheduling, runtime markers, folders, and thread ownership.

Create and update accept `description`, a profile summary of up to two lines and 160 characters. Snapshots return `''` for bots without a description. Omit it to preserve the current value or pass `''` to clear it. This does not change the bot’s instructions. Each bot’s main thread automatically receives the `name`, optional `description`, `conversationId` (thread ID) and scheduling availability (`enabled` or `sleeping`) of other enabled bots in its model context. Disabled bots are excluded. This does not add fields to Core snapshots.

The model-callable `send_user_message` accepts optional `important: boolean` (default `false`) alongside `content`. An important message increments the bot's persisted `importantUnreadCount` and emits a desktop notification independently of completion-notification preferences. Viewing the conversation through Desktop, RPC, or a compatible client clears the counter.

## Activation admission

Global activation hours and simultaneous-activation capacity complement individual schedules. They gate only new automatic activations: explicit `activate()` calls start immediately, and existing turns, replies, restart resumptions and descendant threads continue. The RPC/MCP bot listing exposes `queued`, `scheduleState` (`queued` or `outside-window` when admission is deferred), and `effectiveExecutionMode`; Core handles retain the persisted snapshot shape. Create/update accepts `executionMode: 'direct' | 'orchestrator' | null`; null inherits the global default. Global settings and consumption statistics are available through the [Bots RPC methods](../rpc/bots.md).

## Tool permissions

Create/update accepts `permissionMode: 'read_only' | 'approve_for_me' | 'full_access'`, exposed in bot snapshots. `read_only` blocks every tool call that requires approval instead of prompting, and the bot's threads inherit Read-only. New and migrated bots default to `approve_for_me`; invalid values normalize to that default, while omitted update fields preserve the stored mode. `full_access` skips automatic tool approvals, including forced approvals for destructive tools. The setting applies to new activations, restart resumptions, and bot-composer messages; it does not change active turns. Generic chat send/retry APIs retain their per-call permission contract.

The Core API remains writable under `bots.manage`: installed plugins are trusted, unsandboxed main-process code, not untrusted agents. Plugins must not expose permission changes through model-callable tools or forward untrusted tool input to these methods. Built-in `bots_create`/`bots_update` reject `permissionMode`; the UI and authenticated application RPC retain write access.

## Namespace

```ts
avi.bots.list(options?): Promise<Page<BotSnapshot>>
avi.bots.get(id): Promise<BotHandle | null>
avi.bots.create(input): Promise<BotHandle>
```

Example:

```js
const bot = await avi.bots.create({
  name: 'Acme Monitor',
  workingFolder: 'C:\\Code\\repos\\acme',
  model: 'provider:model',
  reasoningEffort: 'medium',
  activationWindow: { days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1080 },
  enabled: true,
});
// Instructions and recurring work live in the bot data folder, in BOT.md and routines.json.
```

## BotHandle

Value types `BotSnapshot` and `BotActivityEntry` are defined in [Shared types](./types.md). `ThreadHandle` and `ThreadSnapshot` are defined in [Threads](./threads.md) and [Shared types](./types.md).

```ts
bot.id: string
bot.getSnapshot(): Promise<BotSnapshot>
bot.update(patch): Promise<BotSnapshot>
bot.activate(options?): Promise<ThreadHandle>
bot.pause(): Promise<BotSnapshot>
bot.resume(): Promise<BotSnapshot>
bot.enable(): Promise<BotSnapshot>
bot.disable(): Promise<BotSnapshot>
bot.getThread(): Promise<ThreadHandle>
bot.clearThread(): Promise<ThreadSnapshot>
bot.delete(): Promise<boolean>
bot.activity.list(): Promise<BotActivityEntry[]>
bot.tools.register(tool): Disposable
```

`activate()` uses BotManager's normal activation path, separately from prompts sent to the bot's thread (which queue by default for bot destinations and steer only when explicitly requested); the bot reviews its full scope. When it advances the conversation's history boundary, it clears the previous compaction summary and token counter; memory provides cross-activation continuity. It does not execute a custom plugin callback in place of the bot runtime. When the bot is working, `activate()` waits once in memory and starts right after the current run.

## Activity

`activity.list()` returns a detached persisted snapshot. Activity entries are first-person, self-contained accounts of important work, not automatic logs of routine calls. They persist in `diary.json` in the isolated bot data folder. Legacy `work-items.json`, `activity.json`, and `inbox.json` files are never read or migrated and remain untouched on disk.

Core `activity.list()` retains fail-fast behavior: an invalid `diary.json` raises `CONFLICT` with the load error. The RPC `bots:list` snapshot instead exposes per-bot errors for the Bots panel, loading bot directories with CPU-count-bounded parallelism in stable bot order.

The former `bot.inbox.*`, `bot.approvals.*`, and `bot.workState.get()` APIs and the `bots.approvals.resolve` capability have been removed. Bot conversations now use inline chat tools and standard inline tool approvals.

## Capabilities

- `bots.read`: list and inspect bots and obtain their thread handles.
- `bots.manage`: create, update, pause, enable, clear, or delete bots.
- `bots.run`: activate bots.
- `bots.readState`: read bot Activity entries.
