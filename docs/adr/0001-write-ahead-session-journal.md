# Write-ahead session journal and crash recovery

Latch edits `/etc/hosts` through a privileged helper, and the app can crash between any two steps. So `session.json` is a write-ahead journal. The app writes the intent before it calls the helper, and the result after the helper returns.

- Start: write `starting` with intent `will_write_hosts`, call `write_block`, write `active`.
- Stop: write `stopping` with intent `will_remove_hosts`, call `remove_block`, write idle (`null`).

If `remove_block` fails, the journal stays at `stopping`. The app does not write idle, so crash recovery finishes the stop on the next launch. `SessionManager.commit` writes the journal and publishes the new state in one step, so the record on disk and the state in memory always agree.

If `write_block` fails, the app calls `remove_block` and writes idle. The helper handles one request at a time, so a successful remove also undoes a write whose reply was lost. If the remove fails too and the markers are in `/etc/hosts`, the block is live, so the app keeps the session as `active`.

## Recovery policy

At launch, before the UI exists, the app compares the journal with the Latch markers in `/etc/hosts`. Either signal alone starts recovery (OR semantics): an interrupted status, or leftover markers.

| Journal status | Hosts markers | Action | Asks the user |
|---|---|---|---|
| idle or missing | present | auto-clean | No |
| idle or missing | absent | nothing | No |
| starting | absent | reset to idle | No |
| starting | present | dialog | Yes |
| active | present | dialog | Yes |
| active | absent | reset to idle | No |
| stopping | present | auto-clean | No |
| stopping | absent | reset to idle | No |

The app asks only for `starting` and `active` with markers, because the user can still have a session worth resuming. For `stopping`, the user already asked to stop, so the app finishes the job without a prompt. `getRecoveryPolicy` is an exhaustive switch over `SessionStatus`, so a new status fails the build until someone decides its row. Launch-time cleanup is best effort: if it fails, the markers stay and the next launch detects them again.

## Atomic writes

`session.json` and `config.json` both go through `writeFileAtomicSync`: write a temp file, fsync it, rename it over the target. A reader never sees a half-written file, even after a power loss.

- The temp file mode is set with an explicit chmod. `openSync` applies `mode` only when it creates the file, so a temp file left by an earlier crash would keep a wider mode through the rename. The chmod runs only when the caller passes a mode, because chmod ignores umask and a default would publish 0666.
- The fsync of the parent directory is best effort. The data is already committed at that point, and some file systems refuse fsync on a directory. An error there would report a failed write that actually landed.
- `config.json` is written with mode 0600 because preferences are per-user data. A lost preference edit is survivable, but a lost journal is not, so the session store stays a separate, schema-validated store. Do not replace it with a general-purpose JSON store.
