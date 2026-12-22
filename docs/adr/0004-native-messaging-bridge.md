# Native-messaging bridge between the extension and the app

The browser extension cannot open a Unix socket, so Chromium spawns a small native-messaging host (`apps/nm-host`). The host relays each length-prefixed frame from the browser to the app's UI socket as one JSON line, and pushes every session-state line that the app broadcasts back to the browser. The host only guarantees that what it forwards is JSON. The extension validates every message (see ADR-0005).

## UI socket

The UI socket is separate from the helper socket and is unprivileged. It lives at `<os.tmpdir()>/latch-ui.sock` and the app recreates it at each launch. `/var/run` is root-owned on macOS, so the unprivileged app cannot bind there. `apps/nm-host` derives the same path from `$TMPDIR`, with the same `/tmp` fallback as `os.tmpdir()`. Every frame is one newline-delimited JSON message, and the server drains every frame in a chunk because a pipelined client can send several in one write.

`get_state` and `subscribe_state` both mean "tell me the state now". `subscribe_state` also registers the socket for every later change, so a browser that starts mid-session blocks without a poll. When the app or the host cannot understand an inbound message, it answers with an `error` message, so a receiver can tell a reported failure from an unparseable payload. A reported failure is not a session update, so the extension leaves its blocking state alone.

## Push, not poll

- The host sends one request per connection and retries three times, which covers an app that is still starting.
- The host keeps one subscription open for its whole life. An app that is down tends to stay down for hours, so reconnects back off to once a minute.
- Both host threads write to stdout. Each holds the stdout lock for a whole frame, so frames never interleave. A frame is capped at 1 MiB, which is Chromium's own limit.
- The extension holds exactly one port. A second `connectNative` spawns a second host and orphans the first. A pending backoff counts as an attempt in flight.
- The extension never stops retrying. Nothing polls, so giving up would be a permanent blocking outage. A returned port does not prove the host is up, because `connectNative` returns a port even when the host fails to spawn. Only a received message proves it.
- The MV3 keep-alive alarm is a wake, not a poll. Its only job is to notice a dead bridge and reconnect.

## How the extension blocks

The primary mechanism is `webNavigation.onErrorOccurred`. A site blocked in `/etc/hosts` fails with `net::ERR_NAME_NOT_RESOLVED` or `net::ERR_CONNECTION_REFUSED`, and the extension redirects the tab to the blocked page. As a second layer, `declarativeNetRequest` dynamic rules redirect before DNS resolution, so the blocked page shows even before the connection fails.

## Registration and extension id

The extension manifest carries a fixed public key, so the extension id stays the same across reloads and updates. Native messaging and blocked-page redirects depend on that id.

Chrome allows one manifest per host name. A dev launch overwrites the registration of the packaged app, and the reverse is also true: the last launch wins. This is accepted because both point at a binary that exists. In a packaged app the host is `Contents/Resources/nm-host/latch-nm-host`. In dev it is the Cargo release build at the repo root, four levels above `apps/desktop/dist/main`.
