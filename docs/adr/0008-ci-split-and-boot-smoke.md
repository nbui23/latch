# CI split and the boot smoke test

macOS runners bill at 10 times the Linux rate. So every push and pull request runs typecheck, lint, unit tests and `cargo test` on Ubuntu. The helper and the host use only standard Unix APIs, so their Rust tests run on Linux. The macOS job (build, package) runs only on pushes to `main` and on release tags. Packaging on CI sets `CSC_IDENTITY_AUTO_DISCOVERY=false`, because CI has no signing identity.

The rest of the suite runs against source, so a throw inside `app.whenReady()` was invisible: a live process with no window, no IPC and exit code 0. The boot smoke test launches the built main bundle under the real Electron binary and asserts a window and the IPC handlers. It skips itself unless `dist/main/index.js` exists, so the macOS job builds first.

- The test redirects every app path into a temp directory. `--user-data-dir` also scopes the single-instance lock, so a running copy of Latch cannot interfere.
- The fixture answers the helper-install dialog with Cancel, because the dialog would hang a headless run. The dev renderer URL is not served under test, so its rejected `loadURL` is ignored.
- The fixture polls for the window because the bundle boots across several awaits.
- The macOS job installs Pillow because `generate-brand-assets.mjs` rasterizes the icons with PIL during `build:mac`.
