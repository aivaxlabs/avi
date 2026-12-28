# Remote control

Remote Control exposes authenticated MCP, RPC, and OpenCode V2 APIs on a loopback-only local server. To reach Avi over the network, run your own HTTPS tunnel to the local port and manage it yourself; there is no built-in WAN bridge. This is an experimental integration surface, not remote desktop control.

For OpenCode V2 mobile clients, use **Settings → Remote control → OpenCode**. To enable **Generate pairing code**, start the local server and make sure at least one Remote API key is active. QR pairing requires a direct HTTPS tunnel that exposes the Avi port at the tunnel origin root so `/api/*` and `/auth/connect/*` reach Avi; native QR readers reject URLs containing a `/opencode` path prefix. Local loopback remains available for desktop manual testing.

In OpenCode Mobile, enable notifications for the connected Avi server and allow notifications on your phone. No server plugin is needed. Choose **Attention** for questions and approval requests, or **All** to include completed and failed turns. Leave Avi running with Remote Control enabled. Push uses the OpenCode Mobile relay with end-to-end encryption; the phone may show question text and tool details on its lock screen. Disable previews in your phone settings if needed.

In-app notices use the live connection independently of push. Answer or cancel a request in either app to clear it. After reconnecting, clients can reload pending requests. The client controls whether a notice is shown while you are viewing that conversation.

OpenCode follows the default Avi sidebar filter. Chats started by agents appear only when they are blocked, await your approval or reply, or need attention after a run stops. Enabling agent-created chats in the Desktop sidebar does not change the OpenCode list.

Avi shares its conversation read state with compatible OpenCode V2 clients. Queued and steered prompts appear as pending until delivered; changes made in Avi are reflected in clients that support the V2 inbox.

## Enable the server

Local Remote Control is disabled by default. When enabled without any keys, Avi creates a `Default` API key on startup. Saved disabled preferences are respected.

Use **Local** and **Manage Keys** to configure access. The **Avi App** and **OpenCode** tabs have independent phone pairing flows.

1. Open **Settings → Remote control → Local**.
2. Choose a port. The default is `18992`; a change is applied when the field loses focus.
3. Open **Manage Keys** and create at least one API key. Give it a label and, optionally, an expiration.
4. Turn the server on in **Local**.
5. For Avi App, pair as described below. For manual MCP or RPC setup, copy the key into your client.

The UI shows **Listening** or **Not listening** and startup errors such as a port already being in use. There is no Endpoint settings section; the stable routes are listed below.

## Start Avi from a terminal

- **Windows:** the installer adds `avi` to your user PATH.
- **macOS:** drag `Avi.app` into Applications and open it once from there, not from the mounted DMG.
- **Linux:** keep the executable AppImage in a permanent location and launch it once.

Open a new terminal and run `avi --version`. On Linux and macOS, Avi creates `~/.local/bin/avi` without `sudo`. If you move the app, launch it from the new location to refresh the command. Avi leaves existing third-party commands alone.

If `~/.local/bin` is missing from PATH, Avi adds a marked block to the current shell's startup files: `.zshrc` for Zsh, `.bashrc` and the active login profile for Bash, `.profile` for sh/dash/ksh, or `fish/conf.d/avi.fish` under the Fish config root. For other shells or symlinked profiles, add `~/.local/bin` to PATH yourself. To uninstall, remove the app and the launcher marked `# Avi Desktop CLI (net.aivax.avi)`, then remove the matching block or Fish file. The block is inactive without the launcher.

Start a profile in one terminal:

```sh
avi --profile Work --headless --remote-control --remote-control-port 18992 --remote-browser --no-remote-opencode
```

In another terminal, check the service and request a private one-time code:

```sh
avi --profile Work remote status
avi --profile Work remote pair-browser
```

Open the returned URL, enter the code and keep the first process running. Run `avi --profile Work remote revoke-browsers --yes` to disconnect every browser.

- `--profile NAME` selects an existing name or ID, or creates a profile if the name is new. Use the same profile for subsequent commands.
- `--headless` runs Electron without the main window, tray or Quick Chat window. It does not enable the server by itself.
- `--remote-control` / `--no-remote-control` controls the entire listener, including MCP, RPC and HTTP APIs. `--remote-control-port PORT` accepts 1–65535. Omitted settings use saved preferences.
- `--remote-browser` / `--no-remote-browser` and `--remote-opencode` / `--no-remote-opencode` control individual routes. Both are available by default when Remote Control runs.
- **Danger: `--browser-dangerous-full-access` grants administrative access to browsers paired with this flag enabled**, including provider credentials, Secret Vault, plugins, profiles, remote keys and host actions. Use only on a trusted device and origin. Previously restricted browsers must pair again to gain full access. Restart without this flag to restore restrictions. Native dialogs still require access to the host.

Launch options apply only to that process. For example, `avi --remote-control` starts the listener without saving **On**, even when you edit the port. Fields controlled by flags are locked until restart. `--no-remote-control` temporarily stops access without revoking pairings. Specifying a route or port alone does not turn on the listener; in headless mode, add `--remote-control` if it is off. Stop the profile before changing launch flags. Run management commands separately; they use the running profile when available. Pairing, sending a thread message and activating a bot require a running instance.

Unknown options are rejected. Use `--` before positional text beginning with a dash. Forwarded commands time out after 30 minutes of inactivity. Closing the client cancels an active Quick Chat; check for completed changes before retrying other commands. Standalone commands such as `info` skip plugin activation, so model counts may exclude dynamically registered providers.

Run `avi --help` or `avi GROUP --help`. Groups: `profiles`, `threads`, `quickchat`, `job`, `context`, `maintenance`, `providers`, `models`, `plugins`, `personalization`, `settings`, `routers`, `bots`, `vault`, `remote`, `info`. For example, `avi info --json` prints compact profile statistics. `avi quickchat "Explain this project"` uses a configured model with read-only tools in the current directory or `--project PATH` and may incur provider charges. Context management defaults to the global folder; pass `--project PATH` for project context.

Use `--data -` for JSON from stdin or `--data @FILE` for a protected JSON file (4 MiB maximum). Inline JSON is rejected for provider, vault and MCP credential writes. Review destructive actions before passing `--yes`. Do not log pairing codes or key-management output.

## Use Avi in a browser

1. Configure your models in Avi Desktop and turn on **Settings → Remote control → Local**. Leave Avi running.
2. Open **Browser**. For local use leave the tunnel field blank and choose **Open in browser**. The default address is `http://127.0.0.1:18992/desktop/`.
3. For another device, use a dedicated trusted HTTPS origin. Forward only `/desktop/*` including WebSocket upgrades, rewrite the upstream `Host` to `127.0.0.1:<port>`, and preserve `Origin` and WebSocket subprotocols. Disable request body and credential logging. Enter that HTTPS origin without a path in Desktop and open the displayed address on the other device.
4. Select **Generate code** in Desktop and paste the code into that browser. The code is single-use, expires in five minutes and replaces any unused code. A Remote API key is not a browser code.

**Only pair your own trusted browser.** This grants control of the active profile, including reading files, running tools and approving changes on the computer. The browser remembers the session for this origin, not the one-time code. The session lasts up to **120 days** from pairing. You can restart the browser or Avi and reconnect to the same profile at the same address without extending that deadline. If the browser blocks site storage, you can still use the current page, but must pair again after reloading. Clearing site storage also forgets the session.

Choose **Remote control → Disconnect** in the browser to forget the session immediately and end it on the server, or **Browser → Revoke all browser access** in Desktop to end every browser session and cancel any pending code. Turning off Remote Control in settings revokes browser sessions. Invalid settings leave sessions and pending codes intact. If revocation is not confirmed, retry **Revoke all browser access** in Desktop before restarting Avi. Exporting a profile does not transfer browser access. Rotating a Remote API key does not revoke browser access.

The browser runs the same React application; no separate Workspace installation is needed. Files selected for upload come from the browser device (10 MiB per file). Project paths refer to the computer running Avi. Appearance preferences are browser-local. By default, manage providers, routers, host context files, profiles, Secret Vault, plugins, MCP configuration, access keys and updates in Desktop. Native windows open on the host, not in the browser.

If a connection drops while Avi is open, keep typing. A floating notice appears after more than three seconds without a response. A slow ping only shows a slow connection notice. Avi retries automatically while the session remains valid, doubling the delay from half a second up to 30 seconds with no attempt limit. Phones may pause retries in the background. Check the conversation before repeating a pending action: Avi does not replay sends or approvals.

The browser backs up unsynced draft text and attachments in IndexedDB for this pairing, separately for each chat or new-chat folder. On reconnect or reopening the same session, the most recent edit wins, including an empty draft. The browser removes the backup once Desktop confirms the save or returns a newer version. Clearing site data removes local backups. If site storage is blocked or full, keep the tab open until changes sync.

### On a phone

Open the HTTPS `/desktop/` URL in your phone's normal browser. The touch layout is based on phone identification, not window size: narrowing a desktop window does not enable it. Browsers requesting a desktop site may also use the desktop layout. The mobile targets are iPhone Safari (iOS 17.4+) and Chrome 120+ on Android 10 or later.

- **iPhone:** in Safari, use Share → Add to Home Screen and choose Open as Web App if offered.
- **Android:** use the browser menu → Install app or Add to Home screen, when offered.
- **Pair inside the app** after opening its icon. Installation is optional and does not extend authorization. Browser tabs and the installed app can have separate sessions. If the session ends, generate a fresh code.

Tap the menu for chats and settings. The system Back action dismisses the drawer or auxiliary panel and returns from settings to chat. Return in the composer inserts a line break; use the send button to submit. The microphone still requires permission when you choose to record.

After a successful visit, supported browsers can show a retry page if the computer is unreachable. The service worker stores only the offline page, its icon and stylesheet. Pairing, chats and actions still need a live connection; nothing is queued for automatic replay. If a connection breaks, check the thread before repeating an action. When an update is ready, finish your work and close all Avi web tabs and the installed window before reopening. Updates never force a reload during editing.

### Testing the web renderer

Run `bun run build` before `bun run test:cli` or `bun run test:web-desktop`. The headless server serves `/desktop/` from `dist/index.html`, not Vite's dev server. `bun run test:web-desktop` checks attachment handling, authorization and the built UI in Chromium without a preload. Run `bun run test:remote` for settings precedence and invalid saves. `bun run test:cli` covers options, cancellation, the Windows launcher, management commands and headless session recovery and revocation across restarts.

## Pair Avi App

1. Use a trusted HTTPS tunnel that forwards `POST /rpc/pair` and WebSocket upgrades at `/rpc` and `/rpc/conversations/streams/*` to your local port. Set the upstream `Host` to `127.0.0.1:<port>`, preserve authentication and WebSocket headers, and disable request body and credential logging.
2. Under **Settings → Remote control → Avi App**, enter the HTTPS origin (for example, `https://your-tunnel.example`) without a path. Select an active key; a dedicated key per phone lets you revoke them independently.
3. Choose **Generate pairing code** and scan it in Avi App. Anyone with the QR can obtain full RPC access. Keep it private. Refreshing replaces the previous unused code; it expires within five minutes.

The phone receives an [RPC-only credential](api/rpc/authentication.md#avi-app-pairing) for up to 30 days, never longer than the selected key. Rotate or delete that key to disconnect linked phones and invalidate their credentials. Pair again after expiry. OpenCode pairing codes are not interchangeable.

## Endpoints

- HTTP MCP: `/mcp`
- HTTP MCP with path credential: `/mcp/:key`
- HTTP + SSE OpenCode V2 transport (loopback or direct tunnel): `/opencode/*` (see [OpenCode transport](api/opencode/overview.md))
- HTTP command invocation (`GET` or `POST`) of the MCP tools: `/commands/:tool` (see [Avi commands](api.md))
- global RPC WebSocket (ORPC Draft 2): `/rpc`
- isolated conversation RPC WebSocket: `/rpc/conversations/streams/:thread-id`

Use `Authorization: Bearer <api-key>` with `/mcp`, `/commands/:tool`, and native WebSocket clients. Browser RPC clients offer `avi-orpc-draft2` and `avi-api-key.<base64url UTF-8 key>` as WebSocket subprotocols; native clients may authenticate with the Authorization header but every client must still offer `avi-orpc-draft2`, which is the only protocol the server selects. Never place an RPC key in a URL or query string. `/mcp/:key` remains available only for MCP clients that cannot set an Authorization header.

## API keys

Remote Control supports multiple keys. New keys contain 6 cryptographically random lowercase letters/digits; existing keys remain valid. Each key has a label, creation time, optional expiration, and a **...** menu: **Copy API Key** and **Delete**. Expired keys remain visible for diagnosis but cannot authenticate. Deleting the last key turns Remote Control off.

Secret values are encrypted through Electron secure storage and copied by the main process. Expanding the section keeps values masked; **Show** explicitly retrieves one secret, **Hide** clears it, and collapsing the section clears the revealed value. **Rotate** requires confirmation and replaces the underlying API key while preserving its name and expiration. The old API key stops authenticating new requests; update all clients using it. Avi App sockets associated with the rotated key disconnect. Ordinary API-key connections and running actions are not cancelled. Normal state responses contain metadata only; secrets reach the renderer only through an explicit reveal. Existing single-key installations migrate to a non-expiring key labelled `Default` without changing the secret.

## Security boundary

The server binds only to `127.0.0.1`. RPC and MCP require a localhost or 127.0.0.1 Host authority even through a tunnel. MCP DNS-rebinding protection remains enabled.

MCP clients must supply a Remote API key. RPC clients must supply a Remote API key or a paired Avi App credential. Avi compares local credentials with timing-safe equality, rejects expired keys, and limits HTTP and WebSocket messages to 1 MiB.

## Default chat permission

New threads created through OpenCode, Avi Workspace, or the RPC API start with **Settings → Tuning → Default permission mode** from the connected Avi profile. The mode is saved in the thread's composer, so changing the profile default does not replace the saved mode.

## MCP

The stateless Streamable HTTP MCP server exposes bot and chat orchestration tools. See [Remote MCP API](api/mcp/overview.md).

## RPC WebSockets

Both RPC WebSockets speak ORPC Draft 2 (`avi-orpc-draft2`): binary length-prefixed frames carrying UTF-8 JSON operation envelopes (`operationId`, `expiresAt`, `params`) with dotted wire methods over the colon application names, and acknowledged server events. See the [RPC overview](api/rpc/overview.md) and the bundled [ORPC Draft 2 specification](api/rpc/orpc-spec.md).

`WS /rpc` handles administrative/global folder, thread, search, and bot operations. It does not receive detailed conversation events.

`WS /rpc/conversations/streams/:thread-id` is bidirectional and isolated to one conversation. It accepts prompt, attachment, Goal/Plan/Ultra, queue/steer, interruption, retry/edit, question, and approval operations and emits sequenced, acknowledged ORPC events for that conversation's chat events.

See:

- [API reference](api/overview.md)
- [OpenCode transport](api/opencode/overview.md)
- [RPC overview](api/rpc/overview.md)
- [Shared RPC types](api/rpc/types.md)
- [Authentication](api/rpc/authentication.md)
- [Working folders](api/rpc/folders.md)
- [Threads, messages, composer state, and tasks](api/rpc/conversations.md)
- [Child conversations](api/rpc/child-threads.md)
- [Bots](api/rpc/bots.md)
- [Chat, queue, semaphores, and Goals](api/rpc/chat.md)
- [Conversation notifications](api/rpc/streaming.md)
