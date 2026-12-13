# Session tree for the npm CLI

`codex-tree` groups independent Desktop and TUI chats by the thread that created
them. Select a title in the browser to open its `codex://threads/<id>` link.
The tree is a companion view. It does not modify the Desktop sidebar, start
model turns, change permissions or deliver messages.

From a checkout with Node 18+ and a compatible local `codex` on PATH, run
the following from the repository root. The packaged CLI also provides the
`codex-tree` executable.

```sh
node codex-cli/bin/codex-tree.js --cwd /path/to/project
node codex-cli/bin/codex-tree.js --cwd /path/to/project --cwd /path/to/worktree --live
node codex-cli/bin/codex-tree.js --id "$HUB_ID" --id "$CHILD_ID" --json
node codex-cli/bin/codex-tree.js --cwd /path/to/project --html > sessions.html
```

- Default scope is the current directory. Repeat exact directories to include
  worktrees or other projects. Alternatively, pass up to 100 exact thread IDs.
  Missing parents appear as separate roots. Unnamed chats use a short ID.
- Open the private loopback URL printed by `--live`. Visible pages refresh every
  15 seconds. Close the process with Ctrl+C. Keep the URL and snapshots private.
- The view reads account-scoped, non-archived history over App Server stdio.
  Use an App Server supporting `currentAccountOnly`, `thread/items/list` and
  `thread/turns/list` (tested on CLI 0.172.0). First items may contain prompt
  text in memory. The page and JSON only include labels, folder basenames,
  identifiers, timestamps, relationships and last saved turn status.
- The first recognized `codex_app` or `codex_tui` creation item determines
  the display parent of an independent session. Forks do not inherit this link.
  A display link grants no authority to send messages or run commands.
- A latest turn initiated by `send_message_to_thread` points back to its sender.
  The stronger **Callback** label requires that the sender is a direct child and
  its latest turn ID matches the receiver's root turn ID. Other deliveries show
  **From**. Select the badge to reveal the sender. This is a latest-turn view,
  not a durable delivery log. Older servers and incomplete history may omit links.
- A completed turn does not imply a finished assignment. A separate reader can
  reconstruct an active Desktop turn as interrupted, so such turns are marked
  **Unconfirmed**.

Run the focused tests with `node --test codex-cli/tests/session-tree.test.mjs`.
