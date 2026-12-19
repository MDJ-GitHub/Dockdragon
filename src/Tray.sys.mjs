// Dockdragon's system tray (Windows).
//
// - The icon is the total unread count of all dock apps (see TrayText).
// - X, Alt+F4 and the taskbar's close button hide the window instead of
//   closing it. Nothing is closed or stopped; "Quit Dockdragon" in the tray
//   menu is the real quit.
// - Double-click restores, right-click shows the menu, hovering shows the
//   unread list.
//
// The tray icon and menu are owned by a small helper program
// (dockdragon-tray.exe); TrayNative.sys.mjs talks to it and shows/hides
// windows. If that cannot start, there is no tray and windows close
// normally (so nothing can get stuck).

import {
  clearTimeout,
  setTimeout,
} from "resource://gre/modules/Timer.sys.mjs";
import { Badges } from "resource:///modules/dockdragon/Badges.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";
import {
  iconText,
  TICK_MENU,
  tooltip,
} from "resource:///modules/dockdragon/TrayText.sys.mjs";
import { layout } from "resource:///modules/dockdragon/TrayGlyphs.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
});

const HTML_NS = "http://www.w3.org/1999/xhtml";
const RED = "#ff3b30";
const START_FLAG = "dockdragon-tray";
const RUN_KEY = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE = "Dockdragon";
const THEME_KEY =
  "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";

const ID = {
  open: 1,
  newWindow: 2,
  newPrivate: 3,
  quit: 4,
  autostart: 5,
  appBase: 100,
};

let native = null; // TrayNative, or null when the tray is not available
let started = false;
let allowClose = false; // true while the browser is really quitting
// Close-to-tray only starts once start-up and session restore are over.
// Before that Firefox closes transient windows itself, and hiding those
// would leave invisible zombie windows behind.
let closeGuardArmed = false;
let lightTheme = false;
let lastSignature = "";
let refreshTimer = 0;
let autostartUntil = 0; // windows opened before this time start hidden
const windows = new Map(); // win -> { api, hideable }
const hiddenWindows = new Set();

// ---------------------------------------------------------------------
// Windows registry: system theme and "Start with Windows"
// ---------------------------------------------------------------------

function openKey(path, access) {
  const key = Cc["@mozilla.org/windows-registry-key;1"].createInstance(
    Ci.nsIWindowsRegKey
  );
  key.open(Ci.nsIWindowsRegKey.ROOT_KEY_CURRENT_USER, path, access);
  return key;
}

// The tray follows the *system* theme (the taskbar), not the browser theme.
function readLightTheme() {
  try {
    const key = openKey(THEME_KEY, Ci.nsIWindowsRegKey.ACCESS_READ);
    try {
      return key.readIntValue("SystemUsesLightTheme") === 1;
    } finally {
      key.close();
    }
  } catch (e) {
    return false;
  }
}

function autostartEnabled() {
  try {
    const key = openKey(RUN_KEY, Ci.nsIWindowsRegKey.ACCESS_READ);
    try {
      return key.hasValue(RUN_VALUE);
    } finally {
      key.close();
    }
  } catch (e) {
    return false;
  }
}

function setAutostart(on) {
  try {
    const key = openKey(RUN_KEY, Ci.nsIWindowsRegKey.ACCESS_ALL);
    try {
      if (on) {
        const exe = Services.dirsvc.get("XREExeF", Ci.nsIFile).path;
        key.writeStringValue(RUN_VALUE, `"${exe}" -${START_FLAG}`);
      } else if (key.hasValue(RUN_VALUE)) {
        key.removeValue(RUN_VALUE);
      }
    } finally {
      key.close();
    }
  } catch (e) {
    console.error("[Dockdragon] could not change Start with Windows", e);
  }
}

// ---------------------------------------------------------------------
// The icon
// ---------------------------------------------------------------------

function makeCanvas(size) {
  // Browser windows first: the hidden window can throw on some builds.
  const getters = [...windows.keys()].map(win => () => win.document);
  getters.push(() => Services.appShell.hiddenDOMWindow.document);
  for (const getDoc of getters) {
    try {
      const canvas = getDoc().createElementNS(HTML_NS, "canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        return ctx;
      }
    } catch (e) {
      // try the next document
    }
  }
  return null;
}

// The icon is drawn from plain rectangles on a 32 x 32 grid (scaled to the
// real icon size), so it is crisp at any DPI and needs no font:
//   - two blocky digits, 13 x 28 each, stroke 4-5, bottom aligned
//   - a red dot at the top right, overlapping the corner of the last digit,
//     with a thin clear ring around it so it reads as a separate badge
//   - a tick (no digits, no dot) when nothing is unread
// Returns RGBA pixels, or null when no canvas is available.
function renderIcon(total, size, light) {
  const ctx = makeCanvas(size);
  if (!ctx) {
    console.error("[Dockdragon] tray: no canvas available to draw the icon");
    return null;
  }
  const t = iconText(total);
  const color = light ? "#000000" : "#ffffff";
  const k = size / 32;
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = color;

  let right = size; // x just after the last digit
  let top = 0; // y of the top of the digits
  if (t.tick) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 5.5 * k;
    ctx.lineJoin = "miter";
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(3.5 * k, 17 * k);
    ctx.lineTo(12 * k, 25.5 * k);
    ctx.lineTo(28.5 * k, 6.5 * k);
    ctx.stroke();
  } else {
    // One path for all the bars, so overlapping bars blend as one shape and
    // soft edges (see TrayGlyphs.sys.mjs) are not drawn twice.
    const out = layout(t.text, size);
    ctx.beginPath();
    for (const [x, y, w, h] of out.rects) {
      ctx.rect(x, y, w, h);
    }
    ctx.fill();
    right = out.right;
    top = out.top;
  }

  if (t.dot) {
    // Dockium's dot (radius 5.5 on the 32 grid) made 1 px smaller across
    // (the "- 0.5"), centred on the top-right corner of the last digit. It is
    // kept inside the icon, so on a 32 px icon (digits start 4 px from the
    // top) it sits a little lower than the corner.
    const r = Math.max(1.5, 5.5 * k - 0.5);
    const cx = right - 0.5;
    const cy = Math.max(r, top + 0.5);
    // clear ring first: a thin gap between the dot and the digit under it
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(cx, cy, r + Math.max(0.5, 0.6 * k), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = RED;
    ctx.fill();
  }
  return ctx.getImageData(0, 0, size, size).data;
}

function snapshot() {
  return {
    total: Badges.total(),
    rows: Store.apps.map(app => ({
      name: app.name,
      count: Badges.get(app.id),
    })),
  };
}

function refresh(force = false) {
  if (!native) {
    return;
  }
  pushMenu(); // cheap when nothing changed
  const { total, rows } = snapshot();
  const tip = tooltip(total, rows);
  const size = native.iconSize();
  const signature = [lightTheme, size, total, tip].join("|");
  if (!force && signature === lastSignature) {
    return;
  }
  lastSignature = signature;
  try {
    const pixels = renderIcon(total, size, lightTheme);
    native.update(pixels, size, tip);
  } catch (e) {
    console.error("[Dockdragon] tray icon update failed", e);
  }
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh(), 150);
}

// ---------------------------------------------------------------------
// Hiding and restoring browser windows
// ---------------------------------------------------------------------

function hwndOf(win) {
  try {
    const base = win.docShell.treeOwner
      .QueryInterface(Ci.nsIInterfaceRequestor)
      .getInterface(Ci.nsIBaseWindow);
    const text = String(base.nativeHandle || "").trim();
    const n = /^0x/i.test(text) ? parseInt(text, 16) : parseInt(text, 10);
    return Number.isFinite(n) ? n : 0;
  } catch (e) {
    console.error("[Dockdragon] could not get the window handle", e);
    return 0;
  }
}

function hideWindow(win) {
  const hwnd = hwndOf(win);
  if (!native || !hwnd) {
    return false;
  }
  native.hideWindow(hwnd);
  hiddenWindows.add(win);
  return true;
}

function showWindow(win) {
  hiddenWindows.delete(win);
  const hwnd = hwndOf(win);
  if (native && hwnd) {
    native.showWindow(hwnd);
  }
  try {
    win.focus();
  } catch (e) {
    // fine
  }
}

function restoreAll() {
  const list = [...hiddenWindows].filter(win => !win.closed);
  hiddenWindows.clear();
  for (const win of list) {
    showWindow(win);
  }
  if (!list.length) {
    const top = lazy.BrowserWindowTracker.getTopWindow();
    if (top && !top.closed) {
      showWindow(top);
    }
  }
}

// Normal windows hide instead of closing. Private windows and popups close
// as usual (a hidden private window would defeat the point of it).
function isHideable(win) {
  try {
    return (
      win.document.documentElement.getAttribute("windowtype") ===
        "navigator:browser" &&
      !isPrivate(win) &&
      win.toolbar?.visible !== false
    );
  } catch (e) {
    return false;
  }
}

function isPrivate(win) {
  try {
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
      "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
    );
    return PrivateBrowsingUtils.isWindowPrivate(win);
  } catch (e) {
    return false;
  }
}

function guardClose(win) {
  // A capturing listener on the window also sees the "close" event of every
  // <dialog> inside it (prompts, the add-app window, "make default browser").
  // Those must pass untouched, or the dialog never finishes and the whole
  // window stays blocked. Only the window's own close request is ours.
  const isWindowClose = e => {
    const t = e.target;
    return (
      t === win ||
      t === win.document ||
      t === win.document.documentElement ||
      (win.windowRoot && t === win.windowRoot)
    );
  };
  const onClose = e => {
    if (
      !isWindowClose(e) ||
      allowClose ||
      !closeGuardArmed ||
      !native ||
      !hwndOf(win)
    ) {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    console.log("[Dockdragon] tray: close request turned into hide");
    hideWindow(win);
  };
  // The event may be aimed at the window or at its root; listen on both.
  win.addEventListener("close", onClose, true);
  win.windowRoot?.addEventListener("close", onClose, true);

  // Closing from inside the browser (Ctrl+Shift+W, File > Close Window, the
  // dock's own close button) calls window.close().
  const originalClose = win.close;
  win.close = function (...args) {
    if (!allowClose && closeGuardArmed && native && hwndOf(win)) {
      console.log("[Dockdragon] tray: window.close() turned into hide");
      hideWindow(win);
      return undefined;
    }
    return originalClose.apply(this, args);
  };

  // Clicking a web notification asks the page's window to take focus; if the
  // window is hidden, bring it back.
  win.addEventListener(
    "DOMWindowFocus",
    () => {
      if (hiddenWindows.has(win)) {
        showWindow(win);
      }
    },
    true
  );
}

// ---------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------

function openApp(app) {
  restoreAll();
  for (const [win, info] of windows) {
    if (info.hideable && !win.closed && info.api?.openApp) {
      info.api
        .openApp(app)
        .catch(e => console.error("[Dockdragon] open from tray failed", e));
      return;
    }
  }
}

function quitBrowser() {
  restoreAll(); // so any "are you sure?" prompt is visible
  allowClose = true;
  Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
  // If something cancelled the quit, closing hides again.
  setTimeout(() => {
    allowClose = false;
  }, 5000);
}

// ---- tray menu icons -------------------------------------------------
// Drawn like the tray icon: in the colour of the menu text, so they follow
// the Windows light / dark app theme. Dock apps show their own icon.

function readAppsLight() {
  try {
    const key = openKey(THEME_KEY, Ci.nsIWindowsRegKey.ACCESS_READ);
    try {
      return key.readIntValue("AppsUseLightTheme") === 1;
    } finally {
      key.close();
    }
  } catch (e) {
    return false;
  }
}

// Line icons on a 16 x 16 grid, scaled to the menu icon size.
function menuGlyph(name, size, light) {
  const ctx = makeCanvas(size);
  if (!ctx) {
    return null;
  }
  const k = size / 16;
  const ink = light ? "#1b1b1b" : "#ffffff";
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = Math.max(1.2, 1.35 * k);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const line = (x1, y1, x2, y2) => {
    ctx.beginPath();
    ctx.moveTo(x1 * k, y1 * k);
    ctx.lineTo(x2 * k, y2 * k);
    ctx.stroke();
  };
  const windowFrame = () => {
    ctx.beginPath();
    ctx.roundRect(2 * k, 3 * k, 12 * k, 10 * k, 1.8 * k);
    ctx.stroke();
    line(2, 6.2, 14, 6.2);
  };
  switch (name) {
    case "open":
      windowFrame();
      break;
    case "window":
      windowFrame();
      line(8, 8, 8, 11.4);
      line(6.3, 9.7, 9.7, 9.7);
      break;
    case "incognito":
      line(1.5, 8, 14.5, 8);
      ctx.beginPath();
      ctx.moveTo(4 * k, 8 * k);
      ctx.lineTo(5.4 * k, 3.2 * k);
      ctx.lineTo(10.6 * k, 3.2 * k);
      ctx.lineTo(12 * k, 8 * k);
      ctx.closePath();
      ctx.fill();
      for (const cx of [5, 11]) {
        ctx.beginPath();
        ctx.arc(cx * k, 11.6 * k, 2 * k, 0, Math.PI * 2);
        ctx.stroke();
      }
      line(7, 11, 9, 11);
      break;
    case "rocket":
      ctx.beginPath();
      ctx.moveTo(8 * k, 1.5 * k);
      ctx.bezierCurveTo(10 * k, 3 * k, 11 * k, 5.1 * k, 11 * k, 7.5 * k);
      ctx.lineTo(11 * k, 10 * k);
      ctx.lineTo(5 * k, 10 * k);
      ctx.lineTo(5 * k, 7.5 * k);
      ctx.bezierCurveTo(5 * k, 5.1 * k, 6 * k, 3 * k, 8 * k, 1.5 * k);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(8 * k, 6.4 * k, 1.1 * k, 0, Math.PI * 2);
      ctx.stroke();
      line(5, 8.5, 3, 11);
      line(3, 11, 5, 11);
      line(11, 8.5, 13, 11);
      line(13, 11, 11, 11);
      line(8, 11.6, 8, 14);
      break;
    case "quit":
      ctx.beginPath();
      ctx.arc(8 * k, 8.8 * k, 5 * k, -Math.PI / 2 + 0.65, (3 * Math.PI) / 2 - 0.65);
      ctx.stroke();
      line(8, 2.2, 8, 7.6);
      break;
  }
  return { rgba: ctx.getImageData(0, 0, size, size).data, size };
}

const appIconCache = new Map();

function letterIcon(ctx, name, size) {
  let hue = 0;
  for (const ch of name) {
    hue = (hue * 31 + ch.charCodeAt(0)) % 360;
  }
  ctx.fillStyle = `hsl(${hue} 55% 45%)`;
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, size * 0.22);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `600 ${Math.round(size * 0.62)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText((name.trim()[0] || "?").toUpperCase(), size / 2, size / 2 + size * 0.04);
}

async function appMenuIcon(app, size) {
  const key = `${app.id}|${size}|${app.name}|${(app.icon || "").length}`;
  if (appIconCache.has(key)) {
    return appIconCache.get(key);
  }
  let result = null;
  const ctx = makeCanvas(size);
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    let drawn = false;
    if (app.icon) {
      try {
        const img = ctx.canvas.ownerDocument.createElementNS(HTML_NS, "img");
        img.src = app.icon;
        await img.decode();
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(0, 0, size, size, size * 0.22);
        ctx.clip();
        ctx.drawImage(img, 0, 0, size, size);
        ctx.restore();
        drawn = true;
      } catch (e) {
        // fall back to a letter below
      }
    }
    if (!drawn) {
      ctx.clearRect(0, 0, size, size);
      letterIcon(ctx, app.name || "?", size);
    }
    result = { rgba: ctx.getImageData(0, 0, size, size).data, size };
  }
  appIconCache.set(key, result);
  return result;
}

let menuApps = []; // the apps behind the menu items, for handlePick
let menuPushing = false;
let menuDirty = false;

// Sends the current menu to the helper, which shows it on right-click. Called
// whenever something the menu shows may have changed; the helper is only
// told when the result actually differs.
async function pushMenu() {
  if (!native) {
    return;
  }
  if (menuPushing) {
    menuDirty = true;
    return;
  }
  menuPushing = true;
  try {
    do {
      menuDirty = false;
      await buildAndSendMenu();
    } while (menuDirty);
  } catch (e) {
    console.error("[Dockdragon] tray menu failed", e);
  } finally {
    menuPushing = false;
  }
}

async function buildAndSendMenu() {
  if (!native) {
    return;
  }
  const size = native.iconSize();
  const light = readAppsLight();
  const apps = Store.apps.slice();

  // Decoding app icons can take a moment the first time; don't wait forever.
  const icons = await Promise.race([
    Promise.all(apps.map(app => appMenuIcon(app, size).catch(() => null))),
    new Promise(resolve => setTimeout(() => resolve(null), 1500)),
  ]);
  if (!native) {
    return;
  }

  const items = [
    { id: ID.open, label: "Open Dockdragon", bold: true, icon: menuGlyph("open", size, light) },
    { id: ID.newWindow, label: "New Window", icon: menuGlyph("window", size, light) },
    { id: ID.newPrivate, label: "New Incognito Window", icon: menuGlyph("incognito", size, light) },
    { separator: true },
  ];
  if (apps.length) {
    apps.forEach((app, i) => {
      const count = Badges.get(app.id);
      const name = app.name || "";
      items.push({
        id: ID.appBase + i,
        label: name.length > 40 ? name.slice(0, 39) + "\u2026" : name,
        // only apps with unread items show a number; nothing at the far right otherwise
        detail: app.disabled ? "off" : count > 0 ? String(count) : "",
        disabled: !!app.disabled,
        icon: icons?.[i] || null,
      });
    });
  } else {
    items.push({ id: 0, label: "No Dock Apps", disabled: true });
  }
  items.push(
    { separator: true },
    {
      id: ID.autostart,
      label: "Start with Windows",
      detail: autostartEnabled() ? TICK_MENU : "", // far right, like the app rows
      icon: menuGlyph("rocket", size, light),
    },
    { id: ID.quit, label: "Quit Dockdragon", icon: menuGlyph("quit", size, light) }
  );
  menuApps = apps;
  native.setMenu(items, !light);
}

// The helper tells us which menu item was clicked.
function handlePick(picked) {
  switch (picked) {
    case 0:
      return;
    case ID.open:
      restoreAll();
      return;
    case ID.newWindow:
      lazy.BrowserWindowTracker.openWindow({});
      return;
    case ID.newPrivate:
      lazy.BrowserWindowTracker.openWindow({ private: true });
      return;
    case ID.quit:
      quitBrowser();
      return;
    case ID.autostart:
      setAutostart(!autostartEnabled());
      pushMenu(); // the tick changed
      return;
    default: {
      const app = menuApps[picked - ID.appBase];
      if (app) {
        openApp(app);
      }
    }
  }
}

function onNativeEvent(kind, arg) {
  switch (kind) {
    case "restore":
      restoreAll();
      break;
    case "pick":
      handlePick(arg);
      break;
    case "failed":
      // The tray thread died. Never leave windows hidden with no way back.
      restoreAll();
      native = null;
      setLastTabBehavior(false);
      console.error("[Dockdragon] tray stopped; windows close normally now");
      break;
    case "settings":
      // Theme, DPI or display changed. The signature in refresh() includes
      // the theme and the icon size, so this redraws only when needed; the
      // menu icons depend on the app theme, so rebuild those too.
      lightTheme = readLightTheme();
      refresh();
      pushMenu();
      // Explorer applies a new DPI / monitor a little after the message, so
      // look again and redraw the icon at the new size if it changed.
      for (const ms of [600, 2500]) {
        setTimeout(() => {
          refresh();
          pushMenu();
        }, ms);
      }
      break;
  }
}

// ---------------------------------------------------------------------
// Start-up
// ---------------------------------------------------------------------

const quitObserver = {
  observe(subject, topic) {
    if (topic === "quit-application-granted") {
      allowClose = true; // the browser is going down: let windows close
    } else if (topic === "quit-application") {
      native?.destroy();
    }
  },
};

async function armCloseGuard() {
  try {
    const { SessionStore } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    await Promise.race([
      SessionStore.promiseAllWindowsRestored,
      new Promise(resolve => setTimeout(resolve, 10000)),
    ]);
  } catch (e) {
    // arm anyway after the delay below
  }
  setTimeout(() => {
    closeGuardArmed = true;
    console.log("[Dockdragon] tray: close-to-tray is on");
  }, 2000);
}

// Closing the last tab opens a new tab page instead of closing the window
// (with the tray, closing would only hide the window and leave it invisible).
// This changes Firefox's default for "browser.tabs.closeWindowWithLastTab", so
// a value the user set themselves still wins. Popups still close normally.
// Turn it off with dockdragon.tray.newTabOnLastClose = false.
function setLastTabBehavior(on) {
  try {
    const wanted =
      on && Services.prefs.getBoolPref("dockdragon.tray.newTabOnLastClose", true);
    Services.prefs
      .getDefaultBranch("")
      .setBoolPref("browser.tabs.closeWindowWithLastTab", !wanted);
  } catch (e) {
    console.error("[Dockdragon] tray: last-tab behaviour not changed", e);
  }
}

function startNative() {
  if (started) {
    return;
  }
  started = true;
  if (lazy.AppConstants.platform !== "win") {
    return;
  }
  try {
    const { TrayNative } = ChromeUtils.importESModule(
      "resource:///modules/dockdragon/TrayNative.sys.mjs"
    );
    const candidate = new TrayNative(onNativeEvent);
    if (!candidate.init()) {
      throw new Error("tray helper could not be started");
    }
    native = candidate;
  } catch (e) {
    console.error("[Dockdragon] tray is not available", e);
    native = null;
    return;
  }
  armCloseGuard();
  setLastTabBehavior(true);
  lightTheme = readLightTheme();
  Badges.onChange(scheduleRefresh);
  Store.onChange(scheduleRefresh);
  Services.obs.addObserver(quitObserver, "quit-application-granted");
  Services.obs.addObserver(quitObserver, "quit-application");
  refresh(true);
  console.log("[Dockdragon] tray started");
}

export const Tray = {
  // Used by the dock's options menu
  isAutostart() {
    return autostartEnabled();
  },
  setAutostart(on) {
    setAutostart(on);
    pushMenu(); // the tray menu shows the new tick at once
  },
  quit() {
    quitBrowser();
  },

  // Called for every browser window once its dock is up. api.openApp(app)
  // opens a dock app in that window.
  registerWindow(win, api) {
    const hideable = isHideable(win);
    windows.set(win, { api, hideable }); // before startNative: the icon is drawn on this window's canvas
    startNative();
    win.addEventListener(
      "unload",
      () => {
        windows.delete(win);
        hiddenWindows.delete(win);
      },
      { once: true }
    );
    if (!hideable || !native) {
      return;
    }
    guardClose(win);
    if (Date.now() < autostartUntil) {
      // Started by Windows: stay in the tray. Firefox shows its window a
      // moment after start-up, so hide again if it popped back up.
      const hwnd = hwndOf(win);
      hideWindow(win);
      for (const delay of [300, 1000, 2500]) {
        setTimeout(() => {
          if (hiddenWindows.has(win) && hwnd && native?.isVisible(hwnd)) {
            native.hideWindow(hwnd);
          }
        }, delay);
      }
    }
  },

  // Called by the command-line handler when Windows starts us at login.
  expectHiddenStart() {
    autostartUntil = Date.now() + 45000;
  },

  // Called when Dockdragon is started a second time while it is already
  // running (for example from the Start menu).
  restoreAll() {
    restoreAll();
  },
};
