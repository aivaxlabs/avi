---
description: Code Map — Avi Desktop bootstrap, IPC, renderer, provider runtime, persistence, and packaging.
embeddable: true
issued-at: 2026-12-02
valid-until: 2027-01-01
---
# Code Map

Avi Desktop is an Electron app with a React/Vite renderer and Cascadium styles. [main.js](src/main/main.js) loads [bootstrap.js](src/main/bootstrap.js), which manages the Electron startup before [runtime.js](src/main/runtime.js) initializes application services. [renderer/main.jsx](src/renderer/main.jsx) selects the normal or Quick Chat UI.

| Area | Where to start |
| --- | --- |
| UI and IPC | [renderer/App.jsx](src/renderer/App.jsx) hosts the main UI, which calls `window.chatApp` through [preload.cjs](src/preload/preload.cjs). [runtime.js](src/main/runtime.js) handles the shared `avi:invoke` IPC gateway. Reuse [existing renderer components](src/renderer/components/) and author styles in [src/styles/](src/styles/), not generated `src/renderer/styles.css`. |
| Chat and models | [chat-runner.js](src/main/chat-runner.js) orchestrates chats, [model-provider.js](src/main/model-provider.js) connects model execution, and [src/providers/index.js](src/providers/index.js) registers provider implementations. |
| Local persistence | [database.js](src/main/database.js) is the SQLite access layer; [profiles.js](src/main/profiles.js) handles profiles and [media-store.js](src/main/storage/media-store.js) handles stored media. |
| Remote access | [remote-mcp-server.js](src/main/remote-mcp-server.js) owns the remote server, including RPC, and [remote-opencode.js](src/main/remote-opencode.js) implements the OpenCode surface. The retired Avi Relay is not part of this flow. |
| Context and extensions | [context-injection.js](src/main/context-injection.js) assembles agent context from sources including [src/prompts/](src/prompts/). The plugin API and host live in [plugin-api.js](src/main/plugin-api.js), [plugin-manager.js](src/main/plugin-manager.js) and [plugin-runtime.js](src/main/plugin-runtime.js); see [Plugins.md](docs/Plugins.md). |

## Validation and packaging

- From this root, [package.json](package.json) defines `bun run dev`, `bun run styles`, `bun run syntax`, `bun run renderer:build`, and `bun run build`. Use `bun run test:context`, `bun run test:plugins`, or `bun run test:remote` for the affected boundary; see the [scripts directory](scripts/) for fixtures and runner requirements.
- `bun run package` packages the app. The manual [desktop-build workflow](.github/workflows/build-desktop.yml) builds platform installers and uploads CI artifacts; that is not a deployment.
- Use the [root guide](AGENTS.md) to choose the applicable main-process, renderer, design, prompts or plugin instruction. Consult the [README](README.md) and [docs/](docs/) for product behavior.
