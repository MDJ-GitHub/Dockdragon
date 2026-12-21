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

## Ad blocker

Brave's `adblock-rust` engine, compiled to WebAssembly (`src/adblock_engine.wasm`,
built from `packages/adblock/`), so Firefox needs no native code and no extra
process. Dock menu: Ad Blocker (counter, all tabs / specific list / dock apps /
exception list, add current site, edit lists).

- Blocks requests in `http-on-modify-request` (never the page itself) and hides
  ad elements on the page (`AdBlockParent` / `AdBlockChild` actor): rules for
  the site first, then generic rules for the class names and ids the page
  actually uses (read in small batches, including elements added later).
  When a request from an image, frame or Flash `<object>`/`<embed>` is blocked,
  that element is hidden too, so no empty box is left behind.
- Lists (EasyList, EasyPrivacy, uBlock filters) are downloaded in the
  background, refreshed every 4 days, compiled once and saved to
  `<profile>/dockdragon-adblock/engine.dat` (reloaded in ~20 ms at start-up).
  Change them with the pref `dockdragon.adblock.listUrls`
  (`[{"id":"x","url":"https://..."}]`).
- Extra blocklist: `src/adblock_extra.txt` (hosts format: ads, analytics,
  error trackers, social and OEM trackers) is built into the engine, and so is
  `<profile>/dockdragon-adblock/custom.txt` if you create one (hosts or Adblock
  format). The engine is rebuilt automatically when either changes.
- Flash boxes (`<object>`/`<embed>` of .swf) are hidden on every filtered page.
  Cosmetic rules are injected as a user stylesheet so a page's own
  `!important` rules cannot undo them.
- Redirect stand-ins (pref `dockdragon.adblock.stubs`, off by default because a
  tester sees a stand-in script as "ad script loaded"): a blocked script/image
  with a `$redirect` rule is answered with a harmless stub (data: URL) so
  sites keep working;
  `$removeparam` strips tracking parameters from addresses (also page
  navigations). Scriptlets (`+js(...)` rules: aopr, set-constant, json-prune,
  nowebrtc...) run in the page from a sandbox, best effort and before the
  page's own scripts when possible. These come from
  `src/adblock_resources.json`, built from uBlock Origin 1.47.4 (the last
  release in the format adblock-rust reads) by `tools\build-adblock-resources.ps1`.
  Newer uBO-only scriptlets (trusted-*, href-sanitizer...) are not included.
  Switch scriptlets off with the pref `dockdragon.adblock.scriptlets`.
- Procedural cosmetic rules (`AdBlockProcedural.sys.mjs`, runs in the page's
  process): `:has-text`, `:matches-attr`, `:matches-css(-before/-after)`,
  `:matches-path`, `:min-text-length`, `:upward`, `:xpath` and the actions
  `:remove`, `:style`, `:remove-attr`, `:remove-class`. Plain `:style()` rules
  are turned into CSS by `AdBlock.sys.mjs`; the rest go to the page as JSON.
  Hiding uses an attribute plus a user style sheet, so the page cannot undo it.
  When a blocked request's element is hidden, the empty boxes around it
  (up to 3 levels, nothing else inside) are hidden too.
- Repeat visits: each content process remembers the cosmetic data of the last
  12 sites for 6 hours and applies it at the very start of the page; the
  parent's fresh answer then confirms or replaces it. A first visit still
  waits for that answer (one message to the parent process).
- `$csp` rules (`AdBlockCsp.sys.mjs`): the parent adds the Content-Security-Policy
  they ask for to page and frame responses (`http-on-examine-response`), which
  stops inline and first-party ad scripts. Needs the wasm rebuilt
  (`tools\build-adblock.ps1`: `lib.rs` has a new `csp` export); with an old wasm
  it does nothing. Switch off with the pref `dockdragon.adblock.csp`. The status
  report shows "policies added".
- Worker requests: a Worker, SharedWorker or service worker is not always tied
  to a tab, so its requests used to skip the blocker. `pageOfWorker` finds the
  owning page from the request's principal and applies the tab rules to it.
- `PrivacyDefaults.sys.mjs` (called from `DockdragonStartup`): default-branch
  prefs for Global Privacy Control, Do Not Track and Firefox's fingerprinting
  protection with canvas and audio randomisation. about:config can override
  them; `dockdragon.privacy.defaults=false` switches the set off.
- Fingerprint shield (`FingerprintShield.sys.mjs` + `DockdragonShieldChild.sys.mjs`,
  actor `DockdragonShield`, registered from `DockdragonStartup`): canvas
  (`getImageData`, `toDataURL`, `toBlob`) and audio (`getChannelData`,
  `copyFromChannel`, analyser float data) readouts get small noise that is the
  same for one site in one session. Firefox has no audio noise of its own.
  Not covered: workers. Pref `dockdragon.privacy.shield=false` switches it off.
- Rebase notes for the three features above: new files `AdBlockProcedural`,
  `AdBlockCsp`; small hooks in `AdBlock.sys.mjs` (`cosmeticFor`, `startCsp`),
  `AdBlockChild.sys.mjs`, `AdBlockEngine.sys.mjs` and `lib.rs`; two lines in
  `src/moz.build`. No Mozilla file is touched.
- Dock apps and tabs are separate: dock apps only follow "Block ads on dock
  apps"; the specific / exception lists are for tabs only.
- Each list has mirror addresses (tried in order if one cannot be reached). A
  failed update is retried after 2, then 10, then every 30 minutes.
- Troubleshooting: Ad Blocker > "Ad blocker status..." shows one report: engine
  loaded or not, WebAssembly state, a self-test against a known ad address,
  list sizes, last update, your settings, how many requests were seen, skipped,
  checked, blocked, and the last error. Also: the menu's first line says what the blocker is doing
  ("downloading filter lists...", "unavailable: ...", or the counter). Set the
  pref `dockdragon.adblock.debug` to true and open the Browser Console
  (Ctrl+Shift+J): every 30 seconds it prints how many requests it saw, how many
  it skipped and why (`noType`, `noPage`, `outOfScope`), how many it checked,
  blocked, and how many raised errors.
- WebAssembly in browser code: Firefox blocks eval()/WebAssembly in system code
  except in allowlisted files. The first time the engine is blocked, the ad
  blocker sets the default value of `security.allow_eval_with_system_principal`
  to true for that session (never saved to the profile). To avoid that, set
  `dockdragon.adblock.allowWasm` to false and instead add
  `"resource:///modules/dockdragon/AdBlockEngine.sys.mjs"_ns,` to `evalAllowlist`
  in `dom/security/nsContentSecurityUtils.cpp`.
- Safety: every entry point is wrapped in try/catch; after 25 errors in a row
  the blocker switches itself off for the session and pages load unfiltered.
- Rebuild the wasm: `tools\build-adblock.ps1`; test the engine without
  Firefox: `node packages/adblock/test.mjs [list files]`.

## Features registry

`Features.sys.mjs` lists the optional features (Power Sleep, ad blocker, dock
status badges). `Dock.sys.mjs` has two hooks into it (`Features.addMenus`,
`Features.attach`); each feature loads on its own inside try/catch.
