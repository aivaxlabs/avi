# Auxiliary panels

Runtime panels remain declarative. Plugins cannot inject React components, HTML scripts, or renderer JavaScript.

## Built-in desktop Files actions

Files and Git Review share the same unified diff viewer. For chat edits, hidden lines come from the recorded `after` snapshot, without reading the working copy. For **View diff**, `files.diff` supplies the patch and `files.read` supplies expandable context when a text preview is available. Files selections keep the `file_citation` marker with `source="diff"`; removed lines use the original line numbers.

For recorded chat edits, Desktop compares the first `before` and last `after` snapshot for each file in the summary. Line counts and the Files diff treat CRLF and LF as equivalent. Each replaced line counts as one removal and one addition. Unchanged lines between edits can fall inside the **Undo** range but do not contribute to either count.

Chat `:fileref` and `:::avi-file-mention` directives accept workspace-relative paths with or without `./`. Markdown links to local files use the same actions and retain their labels. The existing confirmation for references outside the workspace still applies.

For Markdown images, Desktop calls `attachments.preview` with `kind: 'image_url'`, `path` and `workspacePath`. The main process resolves relative paths against that workspace and verifies membership, including managed folder links, before issuing a temporary preview URL. No external file permission is granted by embedding an image.

The desktop preload bridge exposes `files.read`, `files.open`, `files.reveal`, and `files.copyPath` through the existing logical `files:*` handlers. Their payload contains `folderPath`, `filePath`, and optional `allowExternalReference`. The local `files.relativePath({ folderPath, filePath })` bridge maps verified absolute paths and `file://` URLs to project-relative paths, including the folder names of active links in managed workspaces. It returns `null` for outside paths. If the mapping fails or returns `null`, Desktop requests confirmation before using `allowExternalReference: true`. The underlying file actions still require this opt-in for absolute paths and traversal outside the root. `files.reveal` resolves the physical path before selecting the item in the OS file manager. `shell.openTerminal(targetPath)` starts the configured interactive shell with that working directory, not a one-shot command.

Selecting code in a Files preview or diff lets the user add a contextual citation to the chat composer. **Annotate** attaches the selected excerpt and a comment without sending a message or changing the file. Opening a diff reveals its file in the navigation tree when available; otherwise the panel shows it under **Current diff**. The Files and Git Review navigation columns are resizable in split view.

These desktop operations are not new plugin capabilities or remotely exposed RPC methods; the public plugin panel registration contract below is unchanged.

## Built-in desktop Git Review actions

`window.chatApp.gitReview` uses the `avi:invoke` gateway. These desktop operations are documented alongside Core panels, not exposed as new plugin capabilities or remote RPC methods. `conversationId` determines the workspace; repository paths must belong to its discovered catalog.

| Method / logical channel | Payload | Result |
| --- | --- | --- |
| `repositories` / `git-review:repositories` | `{ conversationId, refresh? }` | `{ root, repositories: [{ id, name, path, directory }] }` |
| `index` / `git-review:index` | `{ conversationId, repositoryPath, refresh? }` | Metadata, `hasHead`, `version`, `conflicts`, lightweight `files` without diffs |
| `file` / `git-review:file` | `{ conversationId, repositoryPath, filePath, staged?, unstaged? }` | Status, `diff`, destination `content`, `binary`, optional `message` |
| `mutate` / `git-review:mutate` | `{ conversationId, repositoryPath, action, path?, message?, confirmed?, version? }` | Action result or rejected request |
| `plan` / `git-review:plan` | `{ conversationId, repositoryPath, model?, messageOnly? }` | AI commit plan for the selected repository |
| `commit` / `git-review:commit` | `{ conversationId, repositoryPath, commits }` | Executed plan covering current changed files |
| `push` / `git-review:push` | `{ conversationId, repositoryPath }` | `{ pushed, message, conflicts, branch, canResolveWithAgent }` |

The desktop panel uses the existing status strip and spinner while action promises and index refreshes are pending, with separate commit/push labels and `aria-busy`. Progress is indeterminate; these IPC methods do not emit progress events.

`plan` with `messageOnly: true` generates exactly one message from staged previews only (128,000-character input limit), without staging or committing. Generate commits and Generate commits + push use the side-chat fork and chat-send flow with the selected repository and the `/multi-commit` workflow marker. Git Review looks up that workflow in the available command catalog and includes its absolute path in the marker text; if the workflow is unavailable, it reports the issue instead of opening the planning chat. Workflow selections from the composer use the same absolute-path marker. Catalog entries are resolved by ID in this order: workspace, global, installation, then plugin; the first matching ID wins. Both actions and `plan` prefer the configured auxiliary model and effort. Otherwise they use the current chat model (`model` for `plan`) with its lowest supported reasoning effort, or `null` if unavailable.

File previews with `unstaged: true` compare the working tree against the index; `staged: true` compares the index against HEAD and takes precedence. With neither flag, the legacy combined preview remains available.

Actions are `stage`, `unstage`, `discard`, `ignore`, and `commit`. `path` is a repository-relative file/folder or `.` for all current changes. Manual commit requires staged changes and a message of 1–10,000 characters; it never stages implicitly. Discard requires `confirmed: true` and the reviewed index `version`, and rejects symbolic links, directories/submodules, and sensitive configuration before mutation. Ignore appends an anchored literal rule without replacing existing entries or untracking files. Pathspecs are literal; mutation invalidates repository-scoped caches.

Discovery coalesces requests for 30 seconds; status caches for 1.5 seconds. Explicit refresh bypasses TTLs. Versions include HEAD, status, Git index metadata, and changed-file metadata. Preview cache keys include canonical repository, path, scope, version, and file metadata, with at most 12 entries. Legacy `state(conversationId)` remains available for eager review; the UI uses split catalog/index/file requests. Panel expansion is transient local layout state; plugin registration is unchanged.

## API

```ts
avi.panels.register(descriptor): PanelRegistration
avi.panels.list(): PanelSummary[]
```

Registration requires `panels.register`. Listing all runtime panels requires `panels.manage`.

```js
const panel = avi.panels.register({
  id: 'acme-status',
  title: 'Acme status',
  async load(context) {
    return {
      sections: [{
        id: 'service',
        title: 'Service',
        items: [{ id: 'health', label: 'Health', value: 'Online' }],
        actions: [{ id: 'refresh', label: 'Refresh', kind: 'primary' }],
      }],
    };
  },
  async invokeAction(action, input, context) {
    if (action !== 'refresh') throw new Error(`Unknown action: ${action}`);
    panel.refresh();
    return { refreshed: true };
  },
});
```

Panel IDs are exposed to the renderer as `plugin:<plugin-id>:<panel-id>`.

## Registration handle

```ts
panel.id: string
panel.disposed: boolean
panel.refresh(): AviEvent
panel.dispose(): void
```

`refresh()` emits `panel.refresh.requested` for observers. The renderer also reloads a panel through its existing declarative panel flow when opened or an action completes.

The `load` and `invokeAction` contexts contain the current conversation snapshot and `workspacePath`.
