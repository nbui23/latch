# Menu-bar app shell

Latch keeps running with no window open. Closing the window hides it, and the app quits only from the tray or with Cmd+Q. So the `window-all-closed` handler does nothing on purpose.

Window visibility and dock-icon visibility move together, so `WindowManager` owns both. The dock icon can hide only while the menu-bar icon shows, unless the user turned on the preference to keep it. Dock changes are suppressed while the app quits.

The tray caches the last visual state and status label. Everything the tray shows (icon, title, menu items, tooltip) is a function of that pair, so an unchanged pair skips the rebuild of the native menu. The pure parts live in `tray-state.ts` and have unit tests. `tray-controller.ts` is only the Electron code around them.
