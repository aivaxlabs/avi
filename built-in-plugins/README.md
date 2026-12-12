# Built-in plugins

These are ordinary trusted Plugin API v2 packages, distributed outside ASAR through `extraResources`. `.avi-plugin.json` contains inert catalog metadata; `plugin.js` is imported only after enablement and restart. Do not write settings into this directory.

Prepare with `bun run built-ins:prepare`. Each plugin owns its dependencies and lockfile. Package on the target OS/architecture; native desktop dependencies are not cross-platform build artifacts. No dependencies are downloaded at plugin runtime. Computer Use keeps `get-windows` on every OS, but preparation runs its native installer only on Windows; macOS uses its bundled executable and Linux uses system window utilities. Windows ARM64 still requires the upstream source-build fallback when no prebuilt addon is available.

Validate platform selection and installer failures locally with `bun scripts/test-prepare-built-in-plugins.mjs`. This simulates Windows/macOS/Linux on x64/ARM64 without downloading dependencies; it does not replace native-platform packaging or desktop-permission validation.

Merry Christmas is an optional, disabled-by-default built-in that contributes a static stylesheet for the main Desktop window. It works independently of the selected theme and uses the normal plugin window reload flow.

## Sources

- Browser MCP: not distributed with Avi and the exception to the no-runtime-download rule above. On its first activation the plugin installs the latest `@cypherpotato/browser-mcp` into `~/.aivax/browser-mcp` with npm, bun or pnpm, whichever runs first (about 359 MiB uncompressed on Windows x64, mostly the package's own Electron). It then starts that Electron with the package as its app, because the package launcher needs a Node.js executable that may not exist, and contributes the daemon as a managed active `streamable-http` MCP server. Activation waits for the daemon when the package is already installed, because Avi connects an active server only once; after the first installation the server connects on the next restart. `node scripts/test-browser-mcp-plugin.mjs` exercises the real install and daemon; it needs network access, so it is not part of `test:built-ins`.
- Chrome extension: adapted from the user-provided ChromeMcpElectron extension (protocol v2). The Avi bridge replaces its HTTP daemon/MCP transport. The extension name and local endpoint change to Avi / port 55334, avoiding conflict with the original daemon on 55333.
- Computer Use: JavaScript runtime from `@cypherpotato/computer-use-mcp` 1.8.0, MIT (license included). The wrapper registers native Avi tools rather than running its MCP server. The overlay, Escape shortcut, display list and screenshots use the host Electron main-process API through `import('electron')`; the overlay page runs sandboxed with a context-isolated preload. Session ownership and cancellation are handled by the wrapper.

Control cancellation cannot roll back native input or browser JavaScript already dispatched. Validate overlay/input permissions, screenshots, manual-input pausing and installer resources on each release platform. The desktop dependency directory is approximately 47 MiB uncompressed on Windows x64; installer compression changes the download size.
