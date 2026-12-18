# Archive

Archive keeps the active conversation list small and applies local retention policies. It is not a backup system.

## Default retention

- archive old ordinary threads after 30 days;
- permanently delete archived threads after 120 days;
- permanently delete eligible disposable conversations, such as side chats and sub-agents, after 7 days;
- permanently delete completed and failed scheduled tasks after the same disposable deletion period;
- keep 30 days of bot conversation history.

In **Settings → Maintenance → Archive**, you can set each period independently. Changes are saved immediately.

- Automatic archiving and disposable deletion: 24 hours, 7 days, 30 days, or Never.
- Archived deletion: 24 hours, 30 days, 60 days, 120 days, or Never, counted from when the thread was archived.
- Bot history: 24 hours, 3 days, 7 days, or 30 days.

## Archive operations

The actions menu (... or right-click) of every Sidebar group header — a date, model, or folder group — has **Archive all**, which archives every chat currently listed in that group after a confirmation. Running chats are stopped. Hidden agent-created threads and chats removed by the tag filter are not included.

Open **Folders → Global or a working folder → Archive** to search, restore, or permanently delete archived threads in that folder. Pagination and search remain scoped to the selected folder. Global here means the home folder, not all folders.

Open **Settings → Maintenance → Archive** for the all-folder archive and global retention controls, including:

- search archived conversations by title or first prompt;
- restore a thread;
- permanently delete a thread;
- review active, archived, and total conversation counts;
- view conversation and temporary-storage size;
- run **Run forced cleanup**;
- run **Delete temporary storage**.

Permanent deletion requires confirmation, includes child conversations, and cannot be undone. Archiving or restoring a parent thread includes its persisted side chats and sub-agents.

The **Maintenance** settings page also contains a **Semaphores** tab for inspecting and resetting agent semaphores; see [Sub-agents](Sub-agents.md).

## Maintenance

Screenshots and other media returned by tools are kept per thread in `~/.aivax/media/<thread ID>`. When a thread is archived, manually or by the retention policy, its media moves to the temporary folder (`$TEMP/.avi/archived-media/<thread ID>`); restoring the thread moves it back, and deleting the thread removes it. Because archived media lives in temporary storage, **Delete temporary storage** or the operating system's temp cleanup also removes it; the archived thread stays readable, but those images are no longer available to the model.

Archive maintenance runs once at Avi startup. Startup maintenance applies the configured age limits to ordinary archived and disposable conversations and prunes bot history.

**Run forced cleanup** is intentionally more destructive. It first archives ordinary threads eligible under the automatic archive policy, then permanently deletes the entire archive, including side chats and sub-agents that are archived with their parent thread. Active, non-archived side chats and sub-agents are preserved. It also prunes bot conversation history using the configured retention window. Bot definitions and their most recent retained conversation round remain available.

After forced cleanup completes, Maintenance refreshes the archive list, pagination, retention settings, and storage statistics before showing the cleanup result. A refresh failure does not undo permanent deletions.

Bot history pruning starts at the first human message or `<bot-activation>` message inside the configured retention window and deletes every older message. If no activity falls inside the window, Avi keeps the bot's most recent round as minimal context. Bots with an active or resumable run, pending queue, or active Goal are skipped until a later maintenance run.

Deleting temporary storage can remove temporary attachments, tool outputs, logs, and cached media. It does not delete every saved conversation, but artifacts that were only temporary will no longer be available.

## Safety notes

- **Never** disables only the selected automatic policy. It does not protect conversations that are already archived from **Run forced cleanup**.
- Archived threads do not appear in the normal Sidebar or standard conversation search.
- Keep an independent backup if conversation history is important.
- Copy valuable side-chat conclusions before running forced cleanup.
- Review all retention values before running forced cleanup; permanent deletion cannot be undone.
