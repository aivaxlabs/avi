# Shared types

Every read API returns detached JSON-like snapshots: plain data with no database rows, service objects, or live references. Timestamps are ISO 8601 strings.

```ts
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
```

## Threads

### ThreadSnapshot

Returned by `avi.threads.list`, `thread.getSnapshot()`, `thread.update()`, and `thread.compress()`.

```ts
interface ThreadSnapshot {
  id: string;
  title: string;
  model: string;
  titleStatus: string;
  projectPath: string;
  projectName: string; // Folder name (or ~/ for home); used in Sidebar conversation tooltips.
  projectDisplayPath: string;
  gitBranch: string | null;
  conversationType: 'thread' | 'side' | 'subagent' | 'bot';
  isSideChat: boolean;
  isSubagent: boolean;
  isBot: boolean;
  createdBy: 'user' | 'agent';
  parentConversationId: string | null;
  initialPrompt: string | null;
  orchestrationMode: 'plan' | 'ultra' | null;
  ultraMap: string; // Ultra scout map; empty when Ultra is off or no map was produced.
  ultraContext: UltraContext | null; // Shared team context recorded with ultra_set_context; fields in RPC types (UltraContext).
  ultraScoutedAt: string | null; // Cleared when Ultra is turned off.
  autoForwardToParent: boolean;
  nextSubagentNameIndex: number;
  contextCheckpoint: string;
  checkpointMessageId: string | null;
  contextTokens: number;
  tags: string[];
  goal: GoalSnapshot | null;
  tasks: ThreadTaskSnapshot[];
  semaphoreHoldings: SemaphoreHoldingSnapshot[];
  workStatus: 'blocked' | null;
  firstPrompt: string;
  lastSeenAt: string | null; // Last view acknowledgement; used for the New messages divider.
  needsAttention: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  isArchived: boolean;
}
```

`workStatus` is `blocked` when the Goal is blocked, an internal task is inconclusive, or an owned semaphore is blocked. It is otherwise `null`.

`needsAttention` is `true` when the latest message is an error, an interruption not caused by the user, streaming residue, or unanswered user input, and the conversation has not been acknowledged since that message last changed. Acknowledgements are persisted.

### ThreadTaskSnapshot

Returned in `ThreadSnapshot.tasks` and by `thread.tasks.list()` / `thread.tasks.replace()`.

```ts
interface ThreadTaskSnapshot {
  title: string;
  description: string;
  done: boolean;
  status: 'pending' | 'completed' | 'inconclusive';
  result: string | null;
}
```

`done` is retained for compatibility and is always equivalent to `status === 'completed'`. An `inconclusive` task requires a non-empty `result` explaining the concrete blocker.

### SemaphoreHoldingSnapshot

Returned in `ThreadSnapshot.semaphoreHoldings` and by `thread.semaphores.list()`.

```ts
interface SemaphoreHoldingSnapshot {
  name: string;
  count: number;
  maxCount: number;
  blocked?: string;
}
```

`blocked` contains the blocker summary only when the holder is blocked.

### SemaphoreReleaseSnapshot

Returned by `thread.semaphores.release()`.

```ts
interface SemaphoreReleaseSnapshot {
  name: string;
  released: number;
  remaining: number;
  activated: number;
}
```

### SemaphoreSnapshot

Returned by `avi.semaphores.list()`.

```ts
interface SemaphoreSnapshot {
  name: string;
  maxCount: number;
  waitingCount: number;
  holders: Array<{
    conversationId: string;
    count: number;
    blocked?: string;
  }>;
  queue: Array<{
    conversationId: string;
    position: number;
  }>;
}
```

### GoalSnapshot

Attached to `ThreadSnapshot.goal` when the thread runs under a Goal. `tokensTransacted` counts recorded assistant input and output tokens across the Goal, including earlier iterations; it may exceed `tokenLimit` because a complete response is counted. `activeElapsedMs` excludes paused time, and sub-agent token usage is not counted separately. Reaching either configured limit pauses the Goal.

```ts
interface GoalSnapshot {
  id: string;
  conversationId: string;
  specification: string;
  status: string;
  revision: number;
  model: string;
  reasoningEffort: string | null;
  permissionMode: string;
  activeElapsedMs: number;
  resumedAt: string | null;
  resultSummary: string | null;
  tokensTransacted: number | null;
  tokenLimit: number | null;
  timeLimitMs: number | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
}
```

### MessageSnapshot

Returned by `thread.messages.list()` and `thread.messages.get()`.

```ts
interface MessageSnapshot {
  id: string;
  conversationId: string;
  role: string;
  model: string | null;
  reasoningEffort: string | null;
  permissionMode: 'read_only' | 'ask_for_approval' | 'approve_for_me' | 'full_access' | null;
  workMode: 'plan' | 'goal' | null;
  ultraMode: boolean;
  goalId: string | null;
  hidden: boolean;
  fromAgent: boolean;
  queuePriority: boolean;
  queuePosition: number | null;
  stoppedByUser: boolean;
  status: string;
  content: string;
  segments: JsonValue[];
  edits: JsonValue[];
  attachments: JsonValue[];
  continuations: JsonValue[];
  usage: Record<string, JsonValue>;
  createdAt: string;
  updatedAt: string;
}
```

### RunSnapshot

Returned by `run.getSnapshot()`. Runs are in-memory; after completion only the stopped shape is available.

```ts
type RunSnapshot =
  | { threadId: string; running: true; startedAt: string; phase: string; model: string | null }
  | { threadId: string; running: false };
```

## Bots

### BotSnapshot

The persisted bot shape additionally includes `executionMode: 'direct' | 'orchestrator' | null`. Null inherits global bot settings; changing global settings does not overwrite the stored override.

Returned by `avi.bots.list`, `bot.getSnapshot()`, and every bot state mutation.

```ts
interface BotSnapshot {
  id: string;
  conversationId: string;
  name: string;
  description: string;
  iconSeed: string;
  personality: string | null;
  workingFolder: string | null;
  model: string;
  reasoningEffort: string | null;
  contextSize: number | null;
  activationWindow: {
    days: number[];
    startMinute?: number;
    endMinute?: number;
  };
  permissionMode: 'read_only' | 'approve_for_me' | 'full_access';
  enabled: boolean;
  status: 'active' | 'paused';
  activeAssistantMessageId: string | null;
  /** Unread important bot messages; cleared when the conversation is viewed. */
  importantUnreadCount: number;
  /** Continue with the next priority queue item after a finished run. */
  priorityAutoContinue: boolean;
  /** Recover eligible routines missed during downtime; defaults to false. */
  /** Last run time per routine ID, keyed from routines.json. */
  routineRuns: Record<string, string>;
  lastActivationAt: string | null;
  createdAt: string;
  updatedAt: string;
}
```

`activationWindow.days` uses `0` (Sunday) through `6` (Saturday); minutes are counted from midnight. Instructions live in `BOT.md` and recurring work in `routines.json` in the bot data folder; neither is a snapshot field.

### BotActivityEntry

```ts
interface BotActivityEntry {
  id: string;
  title: string;
  description: string;
  category: 'progress' | 'discovery' | 'decision' | 'completed' | 'failure';
  createdAt: string;
}
```

Activity is an explicitly written, self-contained diary persisted in `diary.json`.

## Providers

### ProviderSnapshot

Returned by `avi.providers.list`, `provider.getSnapshot()`, and `provider.update()`. API keys are never included; `hasCredentials` reports whether one is stored. Descriptor-specific fields appear as extra string properties.

```ts
interface ProviderSnapshot {
  id: string;
  name: string;
  baseUrl: string;
  interface: string;
  enabled: boolean;
  models: ModelConfig[];
  advancedSettings?: {
    singleReasoningField?: boolean;
    recoverDuplicatedToolCallArguments?: boolean;
    normalizeStreamOrder?: boolean;
  };
  hasCredentials: boolean;
  [fieldId: string]: JsonValue;
}

interface ModelConfig {
  id: string;
  instanceId: string;
  name: string;
  enabled: boolean;
  capabilities: {
    images: boolean;
    audio: boolean;
    pdfFiles: boolean;
    video: boolean;
  };
  context: { input: number; output: number };
  reasoning: string[];
  mediaSizeLimit?: 5242880 | 10485760 | 20971520 | 104857600 | null;
  customJson?: string;
  advancedSettings?: {
    singleReasoningField?: boolean;
    recoverDuplicatedToolCallArguments?: boolean;
    normalizeStreamOrder?: boolean;
  };
}
```

`mediaSizeLimit` overrides the global media size limit for this model. When omitted, the global default is 20 MiB. `customJson` is an optional serialized JSON object. Provider normalization rejects invalid JSON or non-object values and omits empty values. Built-in request formats merge it recursively into the request body after the provider's `customJson` field; plugin provider types receive it on `model` and decide whether to apply it.

### ModelSnapshot

Returned by `avi.providers.models.list()`. Each model is globally qualified as `providerId:instanceId`; `modelId` is the configured value sent to inference. Avi generates and preserves `instanceId`, and callers should treat it as opaque.

```ts
interface ModelSnapshot extends ModelConfig {
  id: `${string}:${string}`;
  modelId: string;
  providerId: string;
  providerName: string;
  interface: string;
  endpoint?: string;
  routerMode?: 'fusion';
}
```

Model router entries use `@`-prefixed IDs and `interface: 'router'`. Fallback and round-robin routers treat `plan_allowance_exhausted` as a quota error even without HTTP 429. They skip that model for 10 minutes and immediately try the next available candidate. Fusion routers also expose `routerMode: 'fusion'`, an empty `reasoning` list (the lead and sidekick efforts are fixed in the router), and the lead model's capabilities and context limits.

### ProviderTypeDescriptor

Returned by `avi.providers.types.list()` and required by `types.register()`.

```ts
interface ProviderTypeDescriptor {
  id: string;
  name: string;
  connection: string;
  models?: 'managed' | unknown;
  supportsModelListing?: boolean;
  creatable?: boolean;
  fields?: Array<{
    id: string;
    label: string;
    type?: 'text' | 'password' | 'select' | 'json';
    description?: string;
    placeholder?: string;
    default?: string;
    options?: Array<{ value: string; label: string }>;
  }>;
  modelFields?: Array<NonNullable<ProviderTypeDescriptor['fields']>[number] & { placement?: 'modelId' }>;
  advancedSettings?: Array<{ id: string; label: string; description: string }>;
  harness?: ProviderHarness;
}
```

A `json` field is edited as a multiline JSON object. Normalization trims it, rejects invalid JSON or non-object values, and stores the serialized string (empty when unset).

`modelFields` use the same shape as `fields` but are edited in the model editor and stored on each `ModelConfig` as extra string properties, which `createBody()` receives on `model`. Normalization applies the same defaults and option validation. A `select` field with `placement: 'modelId'` renders as a compact picker beside **Model ID**; other model fields render with the model details. The built-in OpenAI Compatible types declare `temperature` and `topK`; the AIVAX type adds a `routingMode` picker sent as `routing_options.preset`.

```ts
interface ProviderHarness {
  session: 'stateless' | 'stateful';
  retries: 'avi' | 'provider';
  compaction: 'avi';
  instructions: 'system' | 'context';
  toolExecution: 'avi';
}
```

`connection: 'custom'` marks endpoint-driven types that require an HTTP/HTTPS `baseUrl` and accept credentials. Fields are available to both custom and managed provider types; omitted `type` values render as text inputs.

`harness` declares which run responsibilities the provider covers. Omitted capabilities default to `stateless`, `avi`, `avi`, `system`, and `avi`; `types.list()` always returns the complete normalized object. Tool execution and compaction always remain with Avi, and registration rejects unknown capabilities or values. See [Providers](./providers.md#harness-capabilities).

### ProviderUsageSnapshot

`avi.providers.usages.register().load()` supplies the callback-bearing source shape documented in [Providers](./providers.md). Avi normalizes it to this detached snapshot before exposing it to the renderer:

```ts
interface ProviderUsageSnapshot {
  id: string;
  title: string;
  accountDetails: string;
  limits: Array<{
    label: string;
    description: string | null;
    amountConsumed: number;
    resetsAt: string | null;
    resetList: Array<{
      id: string;
      title: string | null;
      description: string | null;
      type: string | null;
      expiresAt: string | null;
    }>;
  }>;
  counters: Array<{
    label: string;
    description: string | null;
    valueString: string;
  }>;
}
```

`amountConsumed` is between `0` and `1`. Reset `id` values are opaque and short-lived; callback functions never cross the preload boundary.

## Context

```ts
interface ContextRoot {
  id: string;
  name: string;
  path: string;
}

interface ContextItem {
  path: string;
  relativePath: string;
  visibility: 'private' | 'default';
  activationMode: 'always-visible' | 'on-demand';
  invocationMode: 'assistant-only' | null;
  parentSkillPath: string | null;
  title: string;
  description: string;
  embeddable: boolean;
  userInvocable: boolean;
  tokenCount: number;
  createdAt: string | null;
}

interface ContextDocument {
  path: string;
  content: string;
}
```

## Handles and infrastructure

- `ThreadHandle`, `RunHandle` — see [Threads](./threads.md).
- `BotHandle` — see [Bots](./bots.md).
- `ProviderHandle` — see [Providers](./providers.md).
- `Disposable` — see [Lifecycle](./lifecycle.md).
- `AviEvent<T>` — see [Events](./events.md).
- `AviError` — see [Errors](./errors.md).
