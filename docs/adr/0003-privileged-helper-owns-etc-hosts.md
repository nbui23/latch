# A privileged helper owns /etc/hosts

The Electron app runs unprivileged. A root LaunchDaemon (`apps/helper-mac`) is the only process that writes `/etc/hosts`. The app reads `/etc/hosts` directly to detect the Latch markers, because a read needs no privilege.

## Install

The app installs the helper once, with one `osascript` call and one password dialog, never per session. The privileged commands go into a temp shell script, so no shell quoting goes through AppleScript. The script runs `launchctl bootout` before `bootstrap`, so a reinstall or upgrade is idempotent. It deletes the old binary before the copy, because macOS can kill a signed binary that was overwritten in place. It tries `bootstrap` up to five times, because `bootout` can return before the old job is gone. Exit code 37 from `bootout` means "not loaded" and is ignored.

At each launch the app compares the installed binary and plist with the bundled copies. If they differ, it asks to update the helper, which needs one more password. An old helper ignores fields that it does not know, such as `lockedUntil`, so it would accept a strict session and not enforce it.

## Trust boundary

The helper never trusts its client. It takes one newline-terminated JSON command per connection on `/var/run/latch.sock`, and it validates every domain again before it writes. A domain must be a bare hostname with a TLD, in `[a-z0-9.-]` only. That character set shuts out every hosts-file injection: newlines, spaces, schemes, ports, paths, wildcards and credentials.

- The socket is owned by root, group `staff`, mode 0660, so the unprivileged app can connect.
- A request is capped at 512 KiB. 5000 domains at about 50 bytes each is about 250 KiB, so anything larger is hostile.
- A read times out after 5 seconds. A client that never sends a newline would otherwise pin the single-threaded accept loop.
- The session id is only logged, so it only has to be short and printable.

## Hosts writes

The helper writes a sibling temp file with the owner and mode of the original, fsyncs it, and renames it over `/etc/hosts`.

## Lock expiry

The helper removes a strict block itself when `locked-until` passes, because the app can be closed at that time. A block without a lock has no end time in the helper, so only the app removes it. If a write without a lock joins a locked block, the whole merged block ends with the lock.
