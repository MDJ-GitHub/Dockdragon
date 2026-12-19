# Dockdragon

Firefox ESR 153 fork with a dock of pinned, isolated web apps.

This repo holds only Dockdragon's own files. Firefox's source and the build
output live outside it:

- Firefox source: `C:\Home\Documents\Projects\Dockdragon\mozilla-source\firefox`
- Build output:   `C:\ddobj`

## Workflow

1. Edit files in `src/`.
2. PowerShell, from this folder: `powershell -ExecutionPolicy Bypass -File tools\sync.ps1`
3. MozillaBuild shell, in the firefox folder: `./mach build` then `./mach run`

`MOZCONFIG` must point at this repo's `mozconfig`:
`export MOZCONFIG=/c/Home/Documents/Projects/Dockdragon/Dockdragon/mozconfig`

One edit is made to a Mozilla file, by `sync.ps1`: one line in
`browser/components/moz.build` (`DIRS += ["dockdragon"]`). js-ctypes and the
rest of Firefox's C++ are not touched.

## Tray

Windows system tray icon showing the total unread count of all dock apps.

- Close (X, Alt+F4, taskbar) hides the window to the tray; nothing is closed.
  Private windows and popups still close normally.
- Double-click the tray icon to restore; right-click for the menu.
- `-dockdragon-tray` on the command line starts hidden (used by "Start with
  Windows"). Starting Dockdragon again while it runs restores the window.
- Pref `dockdragon.tray.darkMenus` (default true) lets the tray menu follow
  the system's dark mode (uses undocumented uxtheme calls).
- The tray window, icon and menu live in `TrayWorker.js`, a ChromeWorker with
  its own message pump (js-ctypes callbacks are only safe inside a ctypes call
  made by JS, which a worker thread guarantees). `TrayNative.sys.mjs` is the
  main-thread proxy and also shows/hides browser windows. If the worker fails
  to start, there is no tray and windows close normally.

## Power Sleep

Unloads tabs that have not been used for a while. A sleeping tab stays in the
tab strip (greyed out); selecting it loads it again. It uses Firefox's own tab
discarding, so history and form data come back.

- Menu: Dock options, section "Power Sleep" (tick boxes for all inactive tabs /
  specific list only / dock apps / global dock timer / ignore pinned / ignore
  exception list, timeouts, add or edit the lists, "sleep now" actions).
- Dock apps and tabs are separate. Tabs only follow the tab settings (their own
  timer, default 10 min) and never affect dock apps. Dock apps follow, in this
  order: "Allow power sleeping for dock apps" off = never sleep; the app's own
  "Power Sleep (minutes)" (Add/Edit window) at 0 = never sleep; then the app's
  timer, or the global dock timer (default 20 min) when "Use global timer" is
  on. Only "Power sleep all tabs now" can force a dock app set to 0 to sleep.
- Firefox's own low-memory tab unloading is never used on dock apps: every dock
  tab is marked undiscardable, and only Power Sleep can put them to sleep.
- Never sleeps: the tab on screen, tabs playing sound, in picture-in-picture or
  sharing the camera/screen, pages with an unsaved-changes warning, non-web pages.
- Settings are prefs `dockdragon.powersleep.*`.
- Rebase notes: all code is in `PowerSleep.sys.mjs`. The only other edits are
  its line in `moz.build` and one try/catch hook in `Dock.sys.mjs`
  (`PowerSleep.addMenu`). Remove the hook and the feature is gone.

## Dock status badges

`DockStatus.sys.mjs`: a small badge at the bottom left of a dock app icon:
half moon = asleep, no-wifi = no internet while the app loads, exclamation =
Firefox could not load the page (connection, certificate, blocked). Separate
module; only hook is the try/catch call in `Dock.sys.mjs`.
