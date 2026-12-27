# Plugins

Plugins extend Avi with trusted JavaScript executed in the Electron main process. A package has an ECMAScript module entrypoint named `plugin.js` and can be installed from a `.js` file or a `.zip` archive containing that entrypoint and optional supporting files.

> **Security boundary:** plugins are not sandboxed. Importing a plugin executes code with Avi's operating-system and main-process privileges. Review all source before installation.

Plugins can import `electron` to create their own windows, global shortcuts, screen captures, and other main-process resources; Avi does not provide a wrapper for them. Release those resources on deactivation and leave Avi's windows and shortcuts untouched; see [Electron main-process modules](./api/core/overview.md#electron-main-process-modules).

The current public contract is **Plugin API v2**. Avi accepts a range of API versions, from `minApiVersion` to `apiVersion` in the factory argument (currently v2–v2); see [API version compatibility](#api-version-compatibility).


## Minimal plugin

```js
export default ({ apiVersion, definePlugin }) => definePlugin({
  apiVersion,
  id: 'hello-avi',
  name: 'Hello Avi',
  version: '1.0.0',
  capabilities: [],
});
```

A runtime plugin declares capabilities and registers resources during activation:

```js
export default ({ definePlugin }) => definePlugin({
  apiVersion: 2,
  id: 'acme-tools',
  name: 'Acme tools',
  version: '1.0.0',
  capabilities: ['tools.register', 'events.subscribe', 'storage'],

  async activate(avi) {
    avi.tools.register({
      name: 'acme_status',
      description: 'Read Acme service status.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: { readOnly: true },
      async execute(_input, context) {
        const response = await fetch('https://status.acme.example/api', {
          signal: context.signal,
        });
        if (!response.ok) throw new Error(`Status request failed (${response.status}).`);
        return JSON.stringify(await response.json());
      },
    });
  },
});
```

See [Core API — Plugin API v2](./api/core/overview.md) for the complete runtime contract.

Bot integrations read bot Activity through `bot.activity.list()`. Bot create/update and snapshots also expose `permissionMode: 'read_only' | 'approve_for_me' | 'full_access'`, defaulting to `approve_for_me`. See [Bots](./api/core/bots.md) for capabilities, Activity, and permission behavior.

## Built-in and installed plugins

**Settings → Plugins** separates **Built-in** plugins shipped with Avi from **Installed** JavaScript/ZIP packages. Built-ins use the same trusted Plugin API v2, tools, context and lifecycle as other plugins, but start disabled. Enabling or disabling them applies immediately, as described in [Applying changes](#applying-changes).

Built-in sources are distributed in `resources/built-in-plugins/` (`built-in-plugins/` in development). Avi reads `.avi-plugin.json` metadata without importing disabled code. Enablement is stored in the user's `~/.aivax/aivax.sqlite` database (`session_values`, key `builtInPluginState`), outside the installation directory, so replacing the installation preserves the preference. On first use, Avi imports the legacy `plugins/.avi-built-in-state.json` if present, preserving enabled and disabled choices; the legacy file is left untouched and ignored once database state exists. Missing legacy state starts with all built-ins disabled. Invalid or unreadable legacy state is reported without marking migration complete, allowing a retry after the file is repaired. Database failures are surfaced instead of silently resetting saved preferences. Managed context and plugin storage remain under the ordinary plugin directory. Built-in IDs are reserved and cannot be removed or overwritten through sideloading.

### Merry Christmas

Enable **Merry Christmas** under **Settings → Plugins** and choose **Reload window** when prompted. **New chat** shows a snowy village in daylight or moonlight to match your theme. The village sits behind your custom background. Your image keeps its size, position, opacity and blend mode.

During a conversation, the village fits into the lower-left margin and disappears when there is no room beside the messages. Holly lines the bottom of the chat and snowfall moves to the edges. Snow rests on the composer and small lights twinkle below it. With reduced motion enabled, snow stops falling and the lights stay warm white.

### Browser MCP

Controls a dedicated browser window through the [`@cypherpotato/browser-mcp`](https://www.npmjs.com/package/@cypherpotato/browser-mcp) package, which is not distributed with Avi. The first time the plugin is active, it installs the latest version into `~/.aivax/browser-mcp` in the background with npm, bun or pnpm, whichever is available; this needs network access and can take a few minutes. Restart Avi after that first installation: Avi connects the server once at startup, before the download has finished. Later starts reuse the installation; delete the folder to install the latest version again.

After the installation, and on every later start, the plugin starts the package's daemon, an Electron process of its own that listens on `127.0.0.1:55332` without authentication, and stops it on deactivation. A daemon that is already running on that port is reused and left running. Set `BROWSER_MCP_SENTINEL_PORT` before starting Avi to use another port.

The tools come from a managed, always active MCP server contributed by the plugin: `mcp_plugin-browser-mcp-host_browser_toggle_session`, `mcp_plugin-browser-mcp-host_browser_get_context`, `mcp_plugin-browser-mcp-host_browser_run_actions` and `mcp_plugin-browser-mcp-host_browser_import_session`. The plugin also contributes an instruction that gives Browser MCP precedence over the other browser tools, unless the user asks for another tool or the task needs the user's own Chrome profile, and a `browser-mcp` skill with a short `SKILL.md` plus topic files under `references/` (sessions, interaction, reading, frames, files, network, state, environment, dialogs, troubleshooting).

Sessions are real windows on the desktop and share one profile stored in `~/.browser-mcp`. Only Windows has been validated.

### Chrome Integration

Provides `chrome_get_context`, `chrome_manage_tab`, `chrome_run_actions`, a `chrome-integration` skill split into a short `SKILL.md` plus topic files under `references/` (interaction, reading, frames, tabs, files, network, state, emulation, dialogs, troubleshooting), and a settings page with the default action timeout. Its WebSocket bridge runs only while the plugin is active, on `127.0.0.1:55334`; no external Node installation or MCP daemon is required.

Open its Settings page and click **Install extension in Chrome**. This opens the bundled extension folder and copies its path. In each desired Chrome profile, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select that folder. There is no Chrome Web Store listing or silent installation. Reload the extension after an Avi update. Chrome may display a debugger-access banner. A port conflict makes activation fail explicitly.

`chrome_get_context` lists live ephemeral tab IDs with title, sanitized URL, state, `active` and `opener_tab_id`. `chrome_manage_tab` opens, navigates, reloads, goes back or forward, activates and closes tabs. `chrome_run_actions` runs an async function body with a `browser` helper in an isolated world, so page CSP and Trusted Types do not block it; page globals are reached through `browser.evaluate`. `frame_id` (from `browser.frames()`) runs the code inside a cross-origin iframe, `snapshot: false` skips the post-action snapshot, and tabs opened by the actions are returned as new tab IDs.

The helper targets elements by snapshot ref (`@N`), CSS selector, `text=` or coordinates, and dispatches real mouse, touch and keyboard input through the debugger (key events, modifiers held with `keyDown`/`keyUp`, F-keys, HTML5 drag and drop). It also covers `waitFor`, select, check, file upload (including file choosers and dropped files), full-page and element screenshots, PDF, downloads, the clipboard, console and network logs with response bodies, request interception (`route` to block, fulfill or continue), extra headers, HTTP credentials, network throttling, cookies including httpOnly, storage clearing, site permissions, dialogs, and emulation of viewport, device presets, user agent, locale, timezone, geolocation, color scheme, media and CPU. Generated PDFs, downloads and uploads are written to the workspace (or the system temporary folder) and returned as absolute paths.

Background tabs frozen by Chrome are resumed before each action so timers and waits complete. Chrome refuses debugger access while another extension's frame is injected into the page, so before attaching Avi unloads iframes that point to other extensions (`chrome-extension://<other id>`), including those inside shadow roots, and keeps unloading new ones on every navigation until the debugger detaches. Overlays from other extensions, such as password manager dropdowns, therefore do not work in a tab while Avi controls it. If the attach is still refused, Avi retries once and then reports the blocking frame URLs so that extension can be closed or disabled for the site. Cookies, storage, permissions (applied through Chrome content settings) and routes affect the user's real profile and the whole tab until cleared. Extension 0.3.0 uses bridge protocol 3, requires Chrome 125 and adds the `contentSettings`, `downloads`, `scripting` and clipboard permissions; an older extension is rejected with a message to reload it in `chrome://extensions`. Extension 0.4.0 adds the `tabGroups` permission: tabs that Avi opens or attaches to join an **Avi** tab group in their window and display a non-interactive **Avi** banner at the top of the page while they stay in that group. Browser actions require the usual Avi permissions. Cancellation stops waiting but cannot undo already dispatched browser actions.

### Computer Use

Provides `computer_get_context`, `computer_focus_window`, `computer_toggle_session`, `computer_use` and a `computer-use` skill. The bundled backend preserves monitor-local screenshot coordinates at any display scaling, including monitors with different scales, a visible overlay, Escape to stop (an agent-sent Escape key reaches the focused application instead), and a five-second pause after manual input when the input monitor is available. Control sessions are owned by their initiating conversation. Cancellation ends that conversation's session; native input already dispatched cannot be rolled back.

`computer_use` accepts an ordered `actions` array or an async JavaScript `code` body, never both. Scripts can inspect controls, group deterministic operations and request images explicitly. A fresh QuickJS WebAssembly context runs in a disposable worker of Avi's Electron runtime. The script gets a limited `computer` API, not the plugin's Node or Electron privileges. Approval applies to the whole script; desktop actions can still affect applications and data. See [Computer Use scripts](api/core/tools.md#computer-use-scripts).

On Windows a session starts an Electron utility process on demand for UI Automation and Windows Graphics Capture with D3D11. No separate Node installation or permanent service is needed at runtime. The utility closes with the session; a native timeout disables this backend for the remainder of that session without retrying the action. Screen capture and input through the existing monitor backend remain explicit alternatives when authorized. The overlay and image resizing use the host Electron. macOS may require Accessibility and Screen Recording permissions; Linux focus support uses `xdotool` when available. Native behavior must be validated on each supported release platform.

### Background Processes

Runs executables in the background while Avi is open. After enabling it, open **Background Processes** in the Activity Bar. Each process has an executable, optional arguments (one string passed as written; on macOS and Linux the command line is run by the system shell), an optional absolute working directory (defaulting to `$HOME`), a retry policy (**After 2 seconds**, **After 5 seconds**, or **Do not retry**), and an enabled state. Retries apply to every exit that was not requested from the page.

Add or edit a process in its modal; saving restarts it with the new configuration when it is enabled. Each row can start, stop, restart, enable, disable, edit, or remove its process, and **Logs** shows the newest 10 KiB of stdout and stderr. Logs are kept in memory only. Stopping lasts until the process is started again, re-enabled, or Avi restarts; disabling persists.

On Windows, each executable is a direct child of Avi in Avi's kill-on-close Job Object, so Windows terminates it and its descendants when Avi exits, crashes, or is killed, including by the installer. `.cmd` and `.bat` files run through `cmd.exe`. Stopping a process uses `taskkill /T /F`. On macOS and Linux, each process runs under a small supervisor connected to Avi through an IPC channel; when the process is stopped or Avi exits, the channel closes and the supervisor terminates the process group. Configuration is stored in the plugin's isolated storage. Processes run with your user permissions, so only add programs you trust.

Run `bun run built-ins:prepare` before using enabled built-ins from a fresh development checkout. `bun run package` prepares dependencies automatically and requires packaging on the target OS and architecture. All runtime dependencies are included in the dedicated resources directory; the user's reference project paths are never used at runtime. On Windows, preparation installs the `get-windows` addon and builds the Computer Use addon for the host architecture (see [build prerequisites](../built-in-plugins/README.md)). macOS and Linux keep their existing window enumeration and monitor backends. Run `bun run test:computer-use` after preparation.

## Other reference plugins

### Child Processes

The included **Child Processes** plugin starts configured programs or shell commands when Avi starts and applies saved configuration changes immediately. Each entry uses one command line containing the program and its arguments, plus an optional working directory (defaulting to `$HOME`), retry delay, and finite or unlimited retries. A process is retried only after an unsuccessful exit.

Each managed program runs under a dedicated supervisor connected to Avi. Normal shutdown asks the supervisor to terminate the complete process tree; if Avi exits unexpectedly, closure of the inherited IPC channel triggers the same cleanup. On Windows the supervisor uses `taskkill /T /F`; on macOS and Linux it terminates the managed process group.

Open the plugin's **Child Processes** auxiliary panel to start, stop, or restart each process independently and inspect combined timestamped stdout, stderr, lifecycle, retry, and non-zero exit messages. A manual stop lasts until the process is started from the panel or Avi starts again. The in-memory log retains only the newest 1 MiB per configured process and can be cleared from the panel.

Configuration is persisted in Avi's isolated plugin storage. Because plugins are trusted main-process code, only configure programs and commands you trust.

## Static contributions

Definitions may still declare validated static contribution arrays:

```js
contributions: {
  context: [],
  mcps: [],
  tools: [],
  auxiliaryPanels: [],
  shortcuts: [],
  themes: [],
  stylesheets: [],
  personalities: [],
  providers: [],
}
```

Use static contributions for resources known at load time. Use runtime registration in `activate(avi)` for per-thread resources, dynamic tools, event subscriptions, storage, interceptors, or deterministic cleanup.

A definition can also declare a top-level `settings` array. Avi renders its sections and JSON Schema-backed editors under **Settings → Plugins** while the plugin retains its `getValue`, `validate`, and `setValue` handlers in the main process. Settings cannot inject HTML or renderer JavaScript. See [Plugin settings](./api/core/settings.md).

Contribution descriptors remain JSON-like, and functions are accepted only in documented top-level handlers. IDs use this ASCII pattern:

```text
^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$
```

Use lowercase kebab-case IDs. Collisions are checked case-insensitively.

### Keyboard shortcuts

Plugin API v2 supports static `shortcuts` contributions:

```js
shortcuts: [{
  id: 'open-status',
  title: 'Open plugin status',
  pattern: 'Control+Alt+P',
  supportsGlobal: true,
  global: false,
  async execute() {
    // Perform the plugin action in the main process.
  },
}]
```

`id`, `title`, `pattern` (including an empty string), and `execute` are required. `supportsGlobal` and `global` are optional booleans, defaulting to false. Global defaults require `supportsGlobal: true`. IDs are collision-checked case-insensitively across plugins. Only serializable descriptors reach the renderer; `execute()` receives no arguments and its return value is ignored. Rejected handlers report an error to the app. Plugins are trusted code and must bound their own work.

Bindings appear in **Settings → Keyboard shortcuts** with the plugin ID and can be edited, disabled, or reset. User overrides are stored separately from plugin sources. Conflicting patterns do not prevent plugin loading: the later conflicting binding is inactive and displays an error until edited. Contribution installation, removal, and enabled-state changes follow the normal plugin lifecycle and apply immediately. Desktop registrations are released when Avi exits. See [Keyboard shortcuts](Keyboard-shortcuts.md).

### Context

A static context item is `{ path, content }`. Paths are relative, cannot escape with `..`, and are materialized under `plugins/.avi/<plugin-id>/context/`. This is managed output; edit the plugin source, not the materialized files.

### MCP servers

An MCP item is `{ id, name, config }`. Config uses Avi's existing `stdio`, `streamable-http`, or legacy `sse` shape. Plugin MCP servers are managed and read-only in ordinary settings. Never hard-code credentials in plugin source.

### Chat tools

A static tool is `{ name, description, inputSchema, forcedTruncationLength?, execute }`. `forcedTruncationLength` is a positive estimated-token limit that overrides the global tool-output setting for that tool. Runtime tools add scoping, annotations, handles, and cleanup; see [Tools](./api/core/tools.md).

### Auxiliary panels

A static panel is `{ id, title, load, invokeAction? }`. Panels return declarative sections, items, and actions. They cannot inject React, HTML scripts, or renderer JavaScript. See [Panels](./api/core/panels.md).

### Action pages

Plugins with the `actionPages.register` capability can add full pages to the Activity Bar with `avi.actionPages.register()` in `activate(avi)`. Plugin pages appear after a separator below Folders, with a Lucide icon name or an SVG icon. An `html` page supplies a complete HTML/CSS/JavaScript document rendered in a sandboxed iframe that talks to the plugin through `window.avi.invoke()`; a `native` page returns the same declarative sections as auxiliary panels and is rendered with Avi's components. See [Action pages](./api/core/action-pages.md).

### Themes

A theme is `{ id, name, tagline, css, emptyChatBackground? }`. Theme CSS should define `--background-transparent-0` through `--background-transparent-5` as translucent counterparts of its six background surfaces; Avi uses those tokens for the transparent Sidebar. Themes may also set the `--control-*` tokens listed in [Themes](./Themes.md) to retune buttons, dropdowns, toggles, and fields; prefer them over selectors that target individual controls. Theme CSS is trusted global presentation input and must be reviewed for remote URLs, overlays, unreadable states, and overly broad selectors.

The [desktop theme creator](./Themes.md#create-a-theme) generates a standard API v2 plugin with a single static theme contribution and no capabilities. Saving applies that theme in the current window immediately. The generated plugin can be managed like a sideloaded theme.

### Stylesheets

A static stylesheet is `{ id, css }`, where `css` is trusted CSS applied to the main Desktop window independently of the selected theme. Declare it in `contributions.stylesheets`; no capability is required. It cannot inject renderer JavaScript. Stylesheet changes follow the normal plugin window reload flow.

### Personalities

A personality is `{ id, name, description, instructions }`. Instructions become model context when selected but do not grant tools, permissions, or runtime authority.

### Model providers and usage

A provider contribution uses `{ descriptor, createBody, request, eventsFrom }` with optional `getContributions`, `getState`, `invokeAction`, `refresh`, `remove`, `releaseSession`, and `listAvailableModels` (required when `descriptor.supportsModelListing` is true; see [model listing](./api/core/providers.md#model-listing)). Avi awaits `refresh` after provider configuration is saved, enabling asynchronous discovery before the synchronous model catalog is read. Its `getContributions` result can include `usageProviders` alongside models, tools, and auxiliary panels. `descriptor.harness` declares whether the provider keeps model sessions or retries requests itself; tool execution and compaction always stay with Avi. See [harness capabilities](./api/core/providers.md#harness-capabilities).

Provider and model configurations can include `advancedSettings` booleans advertised by the provider type. See [Providers](./api/core/providers.md) for inheritance, Chat completions reasoning, optional recovery of duplicated tool arguments and per-request stream ordering.

Plugins can also register standalone account usage with `avi.providers.usages.register()` and the `providers.usages.register` capability. Usage providers expose limits, formatted counters, and confirmed reset callbacks in the composer without adding user-manageable settings. Dynamic provider registration, usage providers, and write-only credential management are documented in [Providers](./api/core/providers.md).

## API version compatibility

A definition declares `apiVersion`, the API it was written against, and optionally `minApiVersion`, the oldest API it still works with (defaults to `apiVersion`). Avi loads the plugin when that range overlaps the range it supports:

- `apiVersion` below Avi's minimum: rejected as retired.
- `minApiVersion` above Avi's current version: rejected with a message asking to update Avi.
- `apiVersion` within Avi's range: strict validation; unknown fields, capabilities, or contribution types are errors.
- `apiVersion` newer than Avi's current version, with `minApiVersion` within range: loaded in **compatibility mode**. Unknown definition and settings fields, capabilities, contribution types, and contribution fields are ignored instead of rejecting the plugin. Known fields keep full validation.

Ignored items are listed in the plugin record's `compatibilityWarnings`, shown on the plugin card in Settings → Plugins, and traced as `plugin.compatibility-mode`. A plugin built for a newer Avi should declare `minApiVersion` and feature-detect through `avi.apiVersion` instead of failing when an ignored feature is missing.

```js
export default ({ definePlugin }) => definePlugin({
  apiVersion: 3,
  minApiVersion: 2,
  id: 'portable-plugin',
  name: 'Portable plugin',
  version: '1.0.0',
  capabilities: ['storage'],
});
```

## Loading and installation

- Packages live at `~/.aivax/plugins/<plugin-id>/` in packaged builds and at `plugins/<plugin-id>/` in development. Plugins, their materialized context, and their storage survive Avi updates and reinstalls.
- Avi 0.8.0 and earlier stored packages under `$INSTALL_DIR/plugins/`, which updates deleted. On startup Avi moves packages and `.avi-storage` from that folder and from the installer's rescue copy (`~/.aivax/plugins-migration`) into `~/.aivax/plugins`. An existing destination is never overwritten; the conflicting legacy copy is kept and reported as a startup failure.
- Enabled entrypoints are `plugin.js`; disabled entrypoints are `plugin.js.disabled`.
- Imports and factories have a 10-second timeout.
- Import, validation, collision, materialization, or activation failure rejects the plugin.
- Definitions require a strict semantic `version`.
- Installation stages and validates the package before replacing an existing version.
- Downgrades require native confirmation.
- Startup and activation failures are recorded in plugin status, `trace.log`, and startup warnings.

### Applying changes

Enable, disable, install, update, and removal apply immediately in the running process. Enabling or installing imports and activates the plugin; disabling, updating, or removing deactivates the loaded version first, running its `onDeactivate()` handlers, `deactivate(reason)`, and tracked disposables. Managed MCP servers and keyboard shortcuts are refreshed at once.

The interface reads themes, stylesheets, personalities, auxiliary panels, and provider types when the window loads. When a change affects them, **Settings → Plugins** shows **Reload window**, which reloads only the window; running threads, approvals, and questions are kept.

**Restart Avi** is suggested only when:

- the plugin declares `requiresRestart: true` and is disabled or updated while loaded;
- a deactivation handler, `deactivate()`, or a tracked dispose fails or times out, so untracked state may remain; the plugin is not imported again in that process;
- an update replaces a loaded package that contains other JavaScript modules, because relative imports stay cached by the runtime.

Declare `requiresRestart: true` when the plugin keeps state that `deactivate()` cannot release, such as module-level timers, servers, or native handles. Plugins without the field are applied immediately.

ZIP packages are bounded by entry count and uncompressed size and reject symbolic links, duplicate case-insensitive paths, absolute paths, and path traversal.

Updating from Avi 0.8.0 or earlier, the Windows installer copies `$INSTALL_DIR\plugins` to `~/.aivax/plugins-migration` before removing the previous version. Plugins already deleted by an earlier update cannot be recovered and must be installed again.

## API reference

- [All API surfaces](./api/overview.md)
- [Core API overview and capabilities](./api/core/overview.md)
- [Lifecycle](./api/core/lifecycle.md)
- [Threads and runs](./api/core/threads.md)
- [Bots](./api/core/bots.md)
- [Scheduler](./api/core/scheduler.md)
- [Tools](./api/core/tools.md)
- [Events](./api/core/events.md)
- [Tool interceptors](./api/core/interceptors.md)
- [Panels](./api/core/panels.md)
- [Action pages](./api/core/action-pages.md)
- [Plugin settings](./api/core/settings.md)
- [Providers](./api/core/providers.md)
- [Context](./api/core/context.md)
- [Storage](./api/core/storage.md)
- [Errors](./api/core/errors.md)
