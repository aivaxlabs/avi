# AIVAX Features

AIVAX Features is an optional external integration for persistent memory, richer web tools, image and audio generation, semantic thread search, and Semantic Grep. Avi’s core local conversations and local search do not require it.

The page separates each session into tabs: Account, Memory, Web, Media, Search, Semantic Grep, and Enhancements.

## Connect an account

1. Open **Settings → AIVAX Features**.
2. Select **Sign in with AIVAX**. Avi opens the AIVAX console in your browser.
3. Sign in if needed, review the permissions requested by **Avi Desktop**, choose how long the access lasts (1, 7, 90, or 365 days), and approve.

The console returns the access token to a temporary address on `127.0.0.1` that only Avi listens to, and Avi stores it encrypted in local secure storage. The request expires after 10 minutes; **Cancel** stops waiting. Avi requests every application permission except realtime voice and API key management. An account connected before Avi requested text inference must disconnect and sign in again before the [AIVAX provider](./Adding%20providers.md#aivax) can run models. To revoke access, remove **Avi Desktop** from **Authorized applications** in the console account page; when the token expires or is revoked, Avi disconnects and you sign in again. A connected account can display its current balance, usage during the last 24 hours, plan, a refresh action, a link to add balance, and **Disconnect**.

## Persistent memory

All AIVAX features are disabled by default. To enable memory:

1. connect the account;
2. select an existing **Memory collection** or create one;
3. enable **Enable memory features**.

The memory toggle remains unavailable without both an account and a collection. When enabled, agents receive memory guidance and the memory search and write tools become available. Store only knowledge that should remain useful beyond the current conversation.

`memory_write` receives a document title and stores it under a normalized name: accents are removed, the text is lowercased, and every run of characters other than ASCII letters and digits becomes a hyphen (`Decisão de Arquitetura` becomes `decisao-de-arquitetura`, up to 120 characters). Writing the same title again updates that memory. Every write also records these metadata keys, with `null` when a value is unavailable:

| Key | Value |
| --- | --- |
| `directory` | Working folder of the writing thread. |
| `model_name` | Provider model identifier of the writing thread. |
| `task_title` | Thread title at write time. |
| `thread_id` | Thread ID, or the Quick Chat session ID. |
| `thread_role` | `orchestrator`, `subagent`, `side_chat`, or `quick_chat`. |
| `parent_thread_id` | Parent thread of a sub-agent or side chat. |
| `device_name` | Computer host name. |
| `device_id` | Stable Avi device ID. |

`memory_search` accepts an optional [document filter](https://docs.aivax.net/docs/filters/document-filters), such as `tags has "decision" and updatedAt >= now-7d` or `metadata.thread_role = "subagent"`, to restrict results by tags, name, content, dates, or metadata. The bundled `memory-filters` skill teaches agents the complete filter syntax and the Avi metadata keys. By default (`detailed: "off"`), the search summarizes the top 50 matching memories (minimum score 0.2, with references) and returns the summary text with each result's title and references. With `detailed: "on"`, the search returns the top 20 unsummarized memories as a JSON array with `id`, `name`, `createdAt`, `updatedAt`, `score`, `metadata`, and `content` for each result instead of the summarized listing.

## Web and media utilities

- **AIVAX advanced fetch** — expanded extraction for HTML, images, documents, and OCR;
- **AIVAX web search** — web search with country, language, and domain filters;
- **AIVAX Media Descriptions** — converts local images, videos, audio, and PDFs to text when requested or when the selected model cannot read that media type directly.

These utilities depend on the external service. By default, `read_media_file` sends supported media directly to the selected model and falls back to Media Descriptions for unsupported or oversized media. Its optional `read_mode` changes this behavior:

- `native` requires direct model support and never falls back to Media Descriptions.
- `fast` uses OCR for PDFs, speech transcription for audio, and `InferenceLow` for images and videos. OCR and transcription extract text rather than interpreting the full media and ignore `extractionGuidance`.
- `high-quality` sends it using `InferenceHigh`, which can cost more.

Both description modes require a connected account and the Media Descriptions feature enabled; otherwise they fail without sending the file. Media sent for description leaves the computer, has a 20 MB limit, and can consume AIVAX balance. The optional `extractionGuidance` is forwarded to Media Descriptions; it is ignored by OCR, speech transcription, and direct model reading.

## Media generation

In **Settings → AIVAX Features → Media**, open the model picker for image or audio generation. Compare capabilities and prices from the AIVAX catalog, select the models the agent may use, save, then enable the tool. Saving an empty selection turns the tool off. An existing single-model selection is preserved.

With one allowed model, Avi uses it automatically. With several, the agent must choose one for each request. Image and audio selections are independent. Avi rejects other models before uploading references or requesting generation.

- **Image generation** adds `generate_image`. It accepts a `prompt`, an optional `count` from 1 to 4, and an optional `size` such as `1024x768` (64–4096 pixels per side). The model may adjust the requested dimensions. For `referenceImages`, give absolute local paths (PNG, JPEG, WebP, or GIF) or public HTTP(S) URLs. The picker shows how many references each model supports, up to 16. Avi checks that limit before uploading any files. Local references are uploaded to the AIVAX Shell I/O sandbox, published through a temporary public address, and deleted after the request. Generated images are saved under `<workspace>/.aivax/generated-images` and shown in the chat.
- **Audio generation** adds `generate_audio` (text-to-speech). It accepts `text`, an optional `voice` supported by the selected model, and an optional `format` (`mp3` by default, `wav`, or `ogg`). Omit `voice` for models without voice selection or to use the default. The audio is saved under `<workspace>/.aivax/generated-audio`.

Both tools write local files, so they follow the thread's approval mode. Generation is billed to the AIVAX account. Disconnecting the account disables both toggles; the selected models are kept.

### Create a skill from a tutorial video

Attach one tutorial video, select `/teach-skill` from the composer, and describe the skill you want. Avi sends the selected video to AIVAX Teach Skill, converts the returned tutorial into a local Avi `SKILL.md`, and validates its structure. The workflow chooses project or user-global scope from the tutorial's applicability and asks when that choice is materially ambiguous. It does not overwrite an existing same-name skill unless the request clearly asks for an update.

The video leaves the computer for external processing and the request can consume AIVAX balance. An AIVAX account must be connected. Failed or empty generation does not create a partial skill.

## In-app search

Select a dedicated **Thread search collection** to enable semantic thread search. Do not use the Memory collection or a collection containing other documents: Avi synchronizes the complete thread-search corpus with `sync` mode, which removes remote documents that are not part of the current corpus.

Avi synchronizes the collection when the app opens, when the collection is selected, and every 15 minutes. Synchronization streams JSONL over the v2 WebSocket import (`/api/v2/collections/<id>/documents/index-jsonl?insert-mode=sync`) and finishes with `END`. Each eligible conversation contributes at most its three most recent completed `user → assistant` turns. Each turn is a separate document containing the conversation title, user message, and assistant response; every component is limited to approximately 256 tokens. Hidden messages, agent-authored user messages, incomplete responses, archived conversations, deleted conversations, side chats, and sub-agent threads are excluded.

Search uses AIVAX semantic search with RRF reranking, a minimum score of `0.2`, and up to 20 results. Each semantic match is resolved by thread ID against local threads, so deleted threads never appear and the folder, last-update, and archive filters use the thread's current data. Avi requests up to 60 candidates when a folder or date filter is active; a filtered search may still return fewer matches than local search. If indexing or remote search fails, Avi records the failure in `~/.aivax/trace.log` and local thread search remains available. A successful index logs elapsed time and the WebSocket completion counts (received, updated, skipped, removed) without logging message content. The WebSocket import does not return a per-request credit total.

## Semantic Grep

Semantic Grep indexes directories you choose into a dedicated collection, then gives agents `file_search` for the current chat directory. Agents are encouraged to try it before `rg` when they do not already know the exact text, symbol, or file. It does not replace `rg`: exact symbols, strings, and configuration keys still belong to `rg` or a similar tool, and so does any search that returns no matches.

1. Connect the account.
2. Open **Settings → AIVAX Features → Semantic Grep**.
3. Select a dedicated collection. Do not reuse the Memory or Thread search collection: indexing uses `sync` mode and removes remote documents that are not part of the current directories.
4. Choose a reranker. The default is `rrf`. The other built-in choices are `none`, `lexical`, and `smart`.
5. Add one or more directories, or accept a recommendation.

Recommendations come from frequent chat directories. When a frequent directory is a Git worktree, Avi suggests that worktree's root rather than the main checkout. A managed Avi workspace suggests its linked folders instead of the workspace directory itself.

With at least one directory and a collection, Avi indexes in the background when the app opens, when the directory list or collection changes, and every 15 minutes. The same v2 WebSocket import runs in `sync` mode, so files removed from the directories are removed from the collection. The indexer skips VCS metadata, dependency folders, common build output, lockfiles, generated files, and files larger than 1 MB. Symbolic links and directory junctions inside the tree are followed; a repeated real path is skipped so a cycle cannot loop. Changing the directory list or collection while an index is running aborts that run and starts another with the new list. Only recognized text extensions are uploaded, in chunks of about 6,000 characters.

Inside a Git repository, whether it is a configured directory, a subfolder, or the repository that contains a configured directory, only files listed by `git ls-files --cached --others --exclude-standard` are indexed. Files excluded by `.gitignore`, `.git/info/exclude`, or the global excludes file are skipped, and the existing skip rules still apply. Nested repositories and submodules are scanned as their own repositories. If `git` cannot be run, the folder is scanned without Git filtering.

Each repository is indexed once. Worktrees that share a Git common directory belong to the same repository, and Avi reads that from the `.git` files without running `git`. Only one of them is indexed: the main worktree, if it is inside the configured directories, or otherwise the linked worktree with the shortest path, with ties broken alphabetically. This also applies when the worktrees are configured as separate directories. Submodules and separate clones have their own Git directories and are indexed independently. Duplicate worktree documents already in the collection are removed by the next `sync`.

The session shows indexing state and, after a sync that can read account usage, the document-embedding cost during that window. That cost is account-wide for the window, so other embedding work in the same minute can be included.

`file_search` is added only while the account is connected, a collection is selected, and at least one directory is configured. It searches by `metadata.real_path startswith` the current chat directory, not a path supplied by the model. A parent folder still finds indexed children below it. When the chat directory is in a linked worktree that was not indexed, `file_search` searches the matching folder in the indexed worktree of the same repository. It maps each result to the same relative path in the current worktree and drops results whose file does not exist there. Line ranges come from the indexed worktree, so they can be offset on another branch. If the query has no matches, the tool tells the agent to use `rg` or a similar exact search. Each indexed chunk stores `source_line_start` and `source_line_end`. Results start with a summary of the matches, followed by one line per file, `score  relative/path:start-end`, with every matching range on that line. They do not include file contents. Tool output is forcibly truncated at 6,000 characters. A chunk indexed before those fields existed is listed by path only until the next sync; that sync updates metadata without re-embedding unchanged text.

## Enhancements

The Enhancements tab replaces local model work with AIVAX services. Each toggle is off by default, consumes AIVAX balance, and falls back to Avi’s usual behavior when the AIVAX request fails.

| Enhancement | Effect |
| --- | --- |
| **Fast Compress** | Manual and automatic context compression send the conversation transcript to `/api/v1/generations/summarize` with the compaction instructions instead of using the compactation model. Media is replaced by a type placeholder. On failure, the compactation model runs as usual. |
| **Fast Name** | New thread titles are generated by the AIVAX summarization model instead of the auxiliary model. On failure, the title is the first 48 characters of the prompt. Goal improvement still uses the auxiliary model. |
| **Smart Approve for Me** | In **Approve for me**, when the agent sets `requires_human_approval` to `false`, Avi asks the `@perplexity/pplx-decider-flash` decision model whether the call still needs approval and shows the approval card when the danger probability is 0.5 or higher. Tools declared read-only, tools that never need approval, and already approved actions are not evaluated. If the decision fails or takes more than 30 seconds, the agent’s value is kept. |

## Context refinement

**Refine** on the Context page sends the current tab, or the scope's whole context (instructions, skills, and workflows), to `/api/v1/generations/instruction-refinement` and lists the suggested fixes with the unified diff of each one, which can be applied to the files one by one or all at once. Without a connected account the button shows an error. See [Context management](Context%20management.md#context-management-ui).

## Security, cost, and availability

Tool queries and source content may be sent to AIVAX as required by the selected feature. Thread search stores the eligible excerpts in the selected remote RAG collection until a later successful synchronization removes them or the collection is deleted. Availability can depend on network access, account state, plan, balance, indexing progress, and service health. Select collections carefully to avoid mixing unrelated contexts.

**Disconnect** removes the local access token. It does not delete remote collections or their documents. Non-secret feature settings remain in Avi’s local database, but remote search and synchronization pause until an account is connected again.

## Troubleshooting

If memory cannot be enabled, verify both the account connection and selected Memory collection. If semantic thread search is unavailable, verify that a different, dedicated Thread search collection is selected and allow time for AIVAX to index queued documents. If a tool is missing, confirm its toggle and start a new turn so the runtime context and tool catalog are rebuilt. `file_search` appears only after Semantic Grep has a collection and at least one directory; a new turn is required after that change too. Account or service failures do not prevent core local conversations or basic local thread search.
