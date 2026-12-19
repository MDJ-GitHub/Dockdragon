// Power Sleep: unloads tabs that have not been used for a while.
//
// A sleeping tab stays in the tab strip (greyed out, like any discarded tab)
// but its page, process memory and everything else are released. Selecting it
// loads it again by itself. This is Firefox's own tab discarding
// (gBrowser.discardBrowser), so history, scroll position and form data come
// back with the page.
//
// This file is deliberately standalone so it survives rebases:
//
//  - The only hook in the rest of Dockdragon is one call in Dock.sys.mjs,
//    PowerSleep.addMenu(...), wrapped in try/catch. Delete that call and the
//    feature is gone without side effects.
//  - It does not touch AppTabs, Store, PinDialog or Badges. A dock app's tab
//    is recognised by the `dockdragon-app` attribute AppTabs puts on it, and
//    the per-app timer is the `sleepMinutes` field the Add/Edit window already
//    saves (read only, through Store.apps).
//  - Its settings are plain prefs under `dockdragon.powersleep.` (defaults
//    live in DEFAULTS below, there is no prefs file to merge).
//  - There are no event listeners on browser windows. One interval looks at
//    every tab in every window using Firefox's own tab.lastAccessed.
//
// Firefox APIs used: gBrowser.discardBrowser / prepareDiscardBrowser, and the
// tab properties lastAccessed, selected, pinned, linkedPanel.

import {
  clearInterval,
  setInterval,
} from "resource://gre/modules/Timer.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Store: "resource:///modules/dockdragon/Store.sys.mjs",
});

const PREF_BRANCH = "dockdragon.powersleep.";
const DOCK_ATTR = "dockdragon-app"; // set by AppTabs on every dock app tab
const SWEEP_MS = 30 * 1000;
const HTML_NS = "http://www.w3.org/1999/xhtml";

const DEFAULTS = {
  tabsMode: "all", // regular tabs: "all" inactive tabs | "list" only | "off"
  tabsMinutes: 10, // inactivity time for regular tabs
  dockEnabled: true, // let dock apps sleep at all
  dockGlobal: false, // true: every dock app uses dockMinutes
  dockMinutes: 20, // the global timer for dock apps
  ignorePinned: false, // never sleep pinned (regular) tabs
  useExceptions: false, // never sleep sites in the exception list
  specificList: "[]", // JSON array of sites ("list" mode)
  exceptionList: "[]", // JSON array of sites
};

// ---- Settings ---------------------------------------------------------------

const prefs = {
  get(key) {
    const fallback = DEFAULTS[key];
    const name = PREF_BRANCH + key;
    try {
      if (typeof fallback === "boolean") {
        return Services.prefs.getBoolPref(name, fallback);
      }
      if (typeof fallback === "number") {
        return Services.prefs.getIntPref(name, fallback);
      }
      return Services.prefs.getStringPref(name, fallback);
    } catch (e) {
      return fallback;
    }
  },

  set(key, value) {
    const name = PREF_BRANCH + key;
    if (typeof DEFAULTS[key] === "boolean") {
      Services.prefs.setBoolPref(name, !!value);
    } else if (typeof DEFAULTS[key] === "number") {
      Services.prefs.setIntPref(name, value);
    } else {
      Services.prefs.setStringPref(name, String(value));
    }
  },

  list(key) {
    try {
      const value = JSON.parse(this.get(key));
      return Array.isArray(value) ? value.filter(s => typeof s === "string") : [];
    } catch (e) {
      return [];
    }
  },

  setList(key, sites) {
    this.set(key, JSON.stringify(sites));
  },
};

// "https://www.Example.com/a?b" -> "example.com". Empty string when it is not
// a site name.
export function normalizeSite(text) {
  let s = String(text || "").trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // scheme
  s = s.replace(/[/?#].*$/, ""); // path, query
  s = s.replace(/^[^@]*@/, ""); // user:password@
  s = s.replace(/:\d+$/, ""); // port
  s = s.replace(/^(\*\.|www\.)/, "");
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s) ? s : "";
}

// A list entry covers the site itself and all of its subdomains.
export function siteInList(host, list) {
  return !!host && list.some(site => host === site || host.endsWith("." + site));
}

// ---- Tabs -------------------------------------------------------------------

function browserWindows() {
  const out = [];
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!win.closed && win.gBrowser?.tabs) {
      out.push(win);
    }
  }
  return out;
}

const isDockTab = tab => tab.hasAttribute(DOCK_ATTR);

// A discarded tab has no panel any more (Firefox removes "linkedpanel").
const isAsleep = tab => tab.hasAttribute("pending") || !tab.linkedPanel;

// The site on screen, for the "add to list" items. A dock app is not a
// regular tab, so it has none.
const currentSite = win => {
  const tab = win.gBrowser.selectedTab;
  return isDockTab(tab) ? "" : siteOfTab(tab);
};

function siteOfTab(tab) {
  try {
    const uri = tab.linkedBrowser.currentURI;
    if (uri.schemeIs("http") || uri.schemeIs("https")) {
      return normalizeSite(uri.host);
    }
  } catch (e) {
    // no usable address
  }
  return "";
}

// Tabs that must not be put to sleep whatever the settings say.
function cannotSleep(tab) {
  return (
    !tab.isConnected ||
    tab.closing ||
    tab.selected || // the tab being looked at (also in other windows)
    isAsleep(tab) ||
    tab.hasAttribute("soundplaying") ||
    tab.hasAttribute("pictureinpicture") ||
    !!tab._sharingState || // camera, microphone or screen in use
    !siteOfTab(tab) // about: pages, new tab page, files...
  );
}

// The Power Sleep minutes saved with a dock app (Add/Edit window). 0 means
// "never sleep": the timers and "Power sleep all dock apps now" respect that.
// Only "Power sleep all tabs now" can force such an app to sleep.
function appMinutes(tab) {
  try {
    const app = lazy.Store.apps.find(a => a.id === tab.getAttribute(DOCK_ATTR));
    return app && !app.disabled ? Math.max(0, Number(app.sleepMinutes) || 0) : 0;
  } catch (e) {
    return 0;
  }
}

// Minutes this tab may stay unused before it sleeps, or 0 for never.
// Dock apps and regular tabs are separate: the tab settings (modes, lists,
// pinned, exceptions) never apply to a dock app, and the dock app settings
// never apply to a regular tab.
function minutesFor(tab, cfg) {
  if (isDockTab(tab)) {
    const own = appMinutes(tab);
    if (!cfg.dockEnabled || own <= 0) {
      return 0;
    }
    return cfg.dockGlobal ? cfg.dockMinutes : own;
  }
  if (cfg.tabsMode === "off" || (cfg.ignorePinned && tab.pinned)) {
    return 0;
  }
  const site = siteOfTab(tab);
  if (cfg.tabsMode === "list" && !siteInList(site, cfg.specificList)) {
    return 0;
  }
  if (cfg.useExceptions && siteInList(site, cfg.exceptionList)) {
    return 0;
  }
  return cfg.tabsMinutes;
}

function readConfig() {
  return {
    tabsMode: prefs.get("tabsMode"),
    tabsMinutes: prefs.get("tabsMinutes"),
    dockEnabled: prefs.get("dockEnabled"),
    dockGlobal: prefs.get("dockGlobal"),
    dockMinutes: prefs.get("dockMinutes"),
    ignorePinned: prefs.get("ignorePinned"),
    useExceptions: prefs.get("useExceptions"),
    specificList: prefs.list("specificList"),
    exceptionList: prefs.list("exceptionList"),
  };
}

// Firefox has its own unloading (low memory). It skips tabs marked
// "undiscardable", and dock apps are always marked: only Power Sleep may put
// a dock app to sleep (Power Sleep itself calls discardBrowser directly, which
// ignores the mark).
function protectDockTabs(win) {
  try {
    for (const tab of win.gBrowser.tabs) {
      if (isDockTab(tab)) {
        tab.undiscardable = true;
      }
    }
  } catch (e) {
    console.error("[Dockdragon] Power Sleep: could not protect dock apps", e);
  }
}

// Firefox only dims unloaded tabs when hidden prefs are on. This always
// dims the favicon of a sleeping tab in the tab strip (horizontal or vertical).
const TAB_CSS =
  ".tabbrowser-tab[pending] .tab-icon-image { filter: grayscale(100%); opacity: 0.5; }";

function ensureTabStyle(win) {
  try {
    const doc = win.document;
    if (!doc?.documentElement || doc.getElementById("dockdragon-powersleep-tabs")) {
      return;
    }
    const style = doc.createElementNS(HTML_NS, "style");
    style.id = "dockdragon-powersleep-tabs";
    style.textContent = TAB_CSS;
    doc.documentElement.appendChild(style);
  } catch (e) {
    // window not ready yet; the next pass tries again
  }
}

const watched = new WeakSet(); // windows we listen to
const slept = new WeakSet(); // tabs this module put to sleep
const wokeAt = new WeakMap(); // tab -> when we noticed it was loaded again

async function sleepTab(win, tab) {
  const gBrowser = win.gBrowser;
  ensureTabStyle(win);
  try {
    // Lets session restore have the latest page state, like Firefox's own
    // tab unloader does.
    await gBrowser.prepareDiscardBrowser?.(tab);
  } catch (e) {
    console.warn("[Dockdragon] Power Sleep: could not flush tab state", e);
  }
  if (cannotSleep(tab)) {
    return false;
  }
  try {
    // Not forced: a page that warns about unsaved changes stays awake.
    if (gBrowser.discardBrowser(tab, false)) {
      slept.add(tab);
      return true;
    }
  } catch (e) {
    console.error("[Dockdragon] Power Sleep: discard failed", e);
  }
  return false;
}

let sweeping = false;

// The timer pass: sleeps every tab that has been unused for longer than its
// timer. Dock apps count as unused while they are not the tab on screen.
async function sweep() {
  if (sweeping || Services.startup.shuttingDown) {
    return;
  }
  sweeping = true;
  try {
    const now = Date.now();
    const cfg = readConfig();
    for (const win of browserWindows()) {
      ensureTabStyle(win);
      protectDockTabs(win);
      for (const tab of Array.from(win.gBrowser.tabs)) {
        // A sleeping tab that loaded again (selected, or reloaded by the
        // dock) starts a new idle period.
        if (slept.has(tab) && !isAsleep(tab)) {
          slept.delete(tab);
          wokeAt.set(tab, now);
        }
        if (cannotSleep(tab)) {
          continue;
        }
        const minutes = minutesFor(tab, cfg);
        if (minutes <= 0) {
          continue;
        }
        const idleSince = Math.max(tab.lastAccessed || 0, wokeAt.get(tab) || 0);
        if (now - idleSince >= minutes * 60 * 1000) {
          await sleepTab(win, tab);
        }
      }
    }
  } catch (e) {
    console.error("[Dockdragon] Power Sleep sweep failed", e);
  } finally {
    sweeping = false;
  }
}

// "Power sleep ... now". Ignores the timers, lists and the pinned setting;
// still never touches the tab on screen or tabs that are playing sound.
//   "all"  every tab, dock apps included, even dock apps set to 0 (a forced
//          sleep)
//   "dock" dock apps only, and only while "Allow power sleeping for dock
//          apps" is on and the app's own timer is above 0
async function sleepNow(kind) {
  let count = 0;
  for (const win of browserWindows()) {
    for (const tab of Array.from(win.gBrowser.tabs)) {
      if (cannotSleep(tab)) {
        continue;
      }
      if (kind === "dock") {
        if (!isDockTab(tab) || !prefs.get("dockEnabled") || appMinutes(tab) <= 0) {
          continue;
        }
      }
      if (await sleepTab(win, tab)) {
        count++;
      }
    }
  }
  return count;
}

// ---- Keeping dock apps out of Firefox's own unloading --------------------

// New dock tabs get the mark as soon as they open (the timer pass also
// re-applies it to every window).
function watchProtection(win) {
  if (watched.has(win)) {
    return;
  }
  watched.add(win);
  const update = () => protectDockTabs(win);
  const container = win.gBrowser.tabContainer;
  container.addEventListener("TabOpen", update);
  win.addEventListener(
    "unload",
    () => container.removeEventListener("TabOpen", update),
    { once: true }
  );
  update();
}

// ---- Dialogs ----------------------------------------------------------------

function askMinutes(win, text, current) {
  const input = { value: String(current) };
  let message = text;
  for (;;) {
    const ok = Services.prompt.prompt(
      win,
      "Power Sleep",
      message,
      input,
      null,
      { value: false }
    );
    if (!ok) {
      return null;
    }
    const value = input.value.trim();
    if (/^\d{1,5}$/.test(value) && Number(value) >= 1) {
      return Number(value);
    }
    message = text + "\n\nEnter a whole number of minutes, 1 or more.";
  }
}

// The list editor. Same look as the Add / Edit app window (rotating rainbow
// border, same shell) but written here with its own class names, animation
// names and style element, so it does not depend on Style.sys.mjs.
const DIALOG_CSS = `
@property --dd-ps-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
@keyframes dd-ps-spin { to { --dd-ps-angle: 360deg; } }
@keyframes dd-ps-zoom-in { from { transform: scale(0.85); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes dd-ps-zoom-out { from { transform: scale(1); opacity: 1; } to { transform: scale(0.85); opacity: 0; } }
@keyframes dd-ps-fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes dd-ps-fade-out { from { opacity: 1; } to { opacity: 0; } }
#dd-powersleep-dialog {
  --dd-ps-panel: var(--arrowpanel-background, #2b2a33);
  width: 400px; max-width: 94vw; max-height: 90vh;
  overflow: hidden; padding: 0;
  border: 3px solid transparent; border-radius: 16px;
  background:
    linear-gradient(var(--dd-ps-panel), var(--dd-ps-panel)) padding-box,
    conic-gradient(from var(--dd-ps-angle), #ff3b3b, #ff9f1c, #ffe81f, #2ee66b,
      #19d3ff, #3d6bff, #a83dff, #ff3db8, #ff3b3b) border-box;
  color: var(--arrowpanel-color, #fbfbfe);
  font: 13px system-ui, sans-serif;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  animation: dd-ps-spin 4s linear infinite;
  inset-inline: 0; margin-inline: auto;
}
#dd-powersleep-dialog[open] {
  display: flex; flex-direction: column;
  animation: dd-ps-spin 4s linear infinite, dd-ps-zoom-in 180ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
}
#dd-powersleep-dialog[open]::backdrop { animation: dd-ps-fade-in 180ms ease-out; }
#dd-powersleep-dialog.dd-closing {
  animation: dd-ps-spin 4s linear infinite, dd-ps-zoom-out 150ms ease-in forwards;
}
#dd-powersleep-dialog.dd-closing::backdrop { animation: dd-ps-fade-out 150ms ease-in forwards; }
#dd-powersleep-dialog::backdrop { background: rgba(0, 0, 0, 0.55); }
@media (prefers-reduced-motion: reduce) {
  #dd-powersleep-dialog[open], #dd-powersleep-dialog.dd-closing { animation: dd-ps-spin 4s linear infinite; }
  #dd-powersleep-dialog[open]::backdrop, #dd-powersleep-dialog.dd-closing::backdrop { animation: none; }
}
#dd-powersleep-dialog .dd-head { padding: 20px 22px 8px; }
#dd-powersleep-dialog h2 { margin: 0; font-size: 18px; font-weight: 600; }
#dd-powersleep-dialog .dd-sub { margin: 4px 0 0; opacity: 0.65; }
#dd-powersleep-dialog .dd-body { padding: 8px 22px 4px; display: flex; flex-direction: column; gap: 10px; min-height: 0; }
#dd-powersleep-dialog .dd-list {
  max-height: 240px; min-height: 40px; overflow-y: auto;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 7%, transparent);
  padding: 4px;
}
#dd-powersleep-dialog .dd-row { display: flex; align-items: center; gap: 8px; padding: 2px 4px; border-radius: 6px; }
#dd-powersleep-dialog .dd-row:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
#dd-powersleep-dialog .dd-site { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#dd-powersleep-dialog .dd-empty { opacity: 0.6; padding: 10px 8px; text-align: center; }
#dd-powersleep-dialog .dd-add-row { display: flex; gap: 8px; }
#dd-powersleep-dialog input[type="text"] {
  flex: 1; min-width: 0; box-sizing: border-box; padding: 9px 11px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit; font: inherit;
}
#dd-powersleep-dialog input[type="text"]:focus {
  outline: 2px solid var(--focus-outline-color, #0061e0); outline-offset: -1px;
}
#dd-powersleep-dialog .dd-error { color: var(--text-color-error, #ff7b7b); min-height: 16px; padding: 4px 22px 0; }
#dd-powersleep-dialog .dd-buttons { display: flex; justify-content: flex-end; gap: 10px; padding: 10px 22px 20px; }
#dd-powersleep-dialog button {
  padding: 8px 16px; border: 0; border-radius: 8px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  color: inherit; font: inherit; cursor: pointer;
}
#dd-powersleep-dialog button:hover { background: color-mix(in srgb, currentColor 22%, transparent); }
#dd-powersleep-dialog button.dd-x {
  flex: none; width: 22px; height: 22px; padding: 0; border-radius: 50%;
  line-height: 1; font-size: 15px; opacity: 0.75;
}
#dd-powersleep-dialog button.dd-x:hover { opacity: 1; background: color-mix(in srgb, #ff4d4f 55%, transparent); }
#dd-powersleep-dialog button.dd-primary {
  background: var(--button-primary-bgcolor, #0061e0);
  color: var(--button-primary-color, #fff); font-weight: 600;
}
`;

// Resolves with the new list of sites (Confirm), or null (Cancel / Escape).
function editSites(win, title, help, current) {
  const doc = win.document;
  const h = (tag, props = {}, kids = []) => {
    const node = doc.createElementNS(HTML_NS, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") {
        node.textContent = value;
      } else {
        node.setAttribute(key, value);
      }
    }
    node.append(...kids);
    return node;
  };
  if (!doc.getElementById("dockdragon-powersleep-dialog-style")) {
    const style = h("style", { id: "dockdragon-powersleep-dialog-style" });
    style.textContent = DIALOG_CSS;
    doc.documentElement.appendChild(style);
  }
  return new Promise(resolve => {
    const sites = [...current];
    const list = h("div", { class: "dd-list" });
    const input = h("input", {
      type: "text",
      placeholder: "example.com",
      spellcheck: "false",
    });
    const addBtn = h("button", { type: "button", text: "Add" });
    const error = h("div", { class: "dd-error" });
    const cancelBtn = h("button", { type: "button", text: "Cancel" });
    const confirmBtn = h("button", {
      type: "button",
      class: "dd-primary",
      text: "Confirm",
    });

    const render = () => {
      list.replaceChildren();
      if (!sites.length) {
        list.append(h("div", { class: "dd-empty", text: "No sites yet" }));
        return;
      }
      for (const site of sites) {
        const x = h("button", {
          type: "button",
          class: "dd-x",
          title: "Remove " + site,
          text: "×",
        });
        x.addEventListener("click", () => {
          sites.splice(sites.indexOf(site), 1);
          render();
        });
        list.append(
          h("div", { class: "dd-row" }, [x, h("span", { class: "dd-site", text: site })])
        );
      }
    };

    // Adds what is typed (several sites separated by spaces or commas are
    // fine). Returns false and shows a message when something is not a site.
    const addTyped = () => {
      error.textContent = "";
      const tokens = input.value.split(/[\s,;]+/).filter(Boolean);
      const bad = tokens.filter(t => !normalizeSite(t));
      if (bad.length) {
        error.textContent = "Not a site name: " + bad.slice(0, 3).join(", ");
        return false;
      }
      for (const token of tokens) {
        const site = normalizeSite(token);
        if (!sites.includes(site)) {
          sites.push(site);
        }
      }
      input.value = "";
      render();
      list.scrollTop = list.scrollHeight;
      return true;
    };

    const dlg = h("dialog", { id: "dd-powersleep-dialog" }, [
      h("div", { class: "dd-head" }, [
        h("h2", { text: title }),
        h("p", { class: "dd-sub", text: help }),
      ]),
      h("div", { class: "dd-body" }, [
        list,
        h("div", { class: "dd-add-row" }, [input, addBtn]),
      ]),
      error,
      h("div", { class: "dd-buttons" }, [cancelBtn, confirmBtn]),
    ]);

    let result = null;
    let closing = false;
    const closeAnimated = () => {
      if (closing || !dlg.open) {
        return;
      }
      closing = true;
      dlg.classList.add("dd-closing");
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          dlg.close();
        }
      };
      dlg.addEventListener("animationend", e => {
        if (e.animationName === "dd-ps-zoom-out") {
          finish();
        }
      });
      win.setTimeout(finish, 260); // in case animations are off
    };

    addBtn.addEventListener("click", () => {
      addTyped();
      input.focus();
    });
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        addTyped();
      }
    });
    cancelBtn.addEventListener("click", closeAnimated);
    confirmBtn.addEventListener("click", () => {
      if (input.value.trim() && !addTyped()) {
        return; // something typed that is not a site: let the user fix it
      }
      result = sites;
      closeAnimated();
    });
    dlg.addEventListener("cancel", e => {
      e.preventDefault(); // Escape: zoom out instead of vanishing
      closeAnimated();
    });
    dlg.addEventListener("close", () => {
      dlg.remove();
      resolve(result);
    });

    render();
    doc.documentElement.appendChild(dlg);
    dlg.showModal();
    input.focus();
  });
}

// ---- Menu -------------------------------------------------------------------

// A crescent moon, drawn the same way as the dock's other menu icons.
const MOON =
  "<path d='M12.8 9.6A5.6 5.6 0 1 1 6.4 3.2a4.6 4.6 0 0 0 6.4 6.4z' fill='none' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/>";

function paintMoon(win, node, popup) {
  // Dark menus have light text: use that colour for the icon.
  let color = "#000000";
  const rgb = win
    .getComputedStyle(popup)
    .color.match(/[\d.]+/g)
    ?.map(Number);
  if (rgb && 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] > 128) {
    color = "#ffffff";
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' color='${color}'>${MOON}</svg>`;
  const uri = "data:image/svg+xml," + encodeURIComponent(svg);
  if (node.getAttribute("image") !== uri) {
    node.setAttribute("image", uri);
  }
}

let started = false;
let timer = 0;

export const PowerSleep = {
  // Starts the timer pass (once). Called by addMenu; safe to call again.
  init() {
    if (started) {
      return;
    }
    started = true;
    timer = setInterval(sweep, SWEEP_MS);
    const observer = {
      observe(subject, topic) {
        if (topic === "browser-delayed-startup-finished") {
          ensureTabStyle(subject);
          return;
        }
        clearInterval(timer);
        Services.obs.removeObserver(observer, "quit-application-granted");
        Services.obs.removeObserver(observer, "browser-delayed-startup-finished");
      },
    };
    Services.obs.addObserver(observer, "quit-application-granted");
    Services.obs.addObserver(observer, "browser-delayed-startup-finished");
    for (const win of browserWindows()) {
      ensureTabStyle(win);
    }
    console.log("[Dockdragon] Power Sleep started");
  },

  // Adds a "Power Sleep" submenu, in a section of its own, to `popup`, in
  // front of `before` (or at the end when `before` is null).
  addMenu(win, popup, before = null) {
    this.init();
    watchProtection(win);
    const doc = win.document;
    const xul = (tag, attrs = {}) => {
      const node = doc.createXULElement(tag);
      for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute(key, value);
      }
      return node;
    };
    const submenu = xul("menu", { label: "Power Sleep", class: "menu-iconic" });
    const sub = xul("menupopup");
    submenu.append(sub);

    // A tick item driven by `isOn`, refreshed each time the menu opens.
    const refreshers = [];
    const tick = (label, isOn, onCommand) => {
      const item = xul("menuitem", { type: "checkbox", autocheck: "false", label });
      item.addEventListener("command", onCommand);
      refreshers.push(() => item.toggleAttribute("checked", isOn()));
      sub.append(item);
      return item;
    };
    const plain = (label, onCommand) => {
      const item = xul("menuitem", { label });
      item.addEventListener("command", onCommand);
      sub.append(item);
      return item;
    };
    const toggleMode = mode => () =>
      prefs.set("tabsMode", prefs.get("tabsMode") === mode ? "off" : mode);
    const toggle = key => () => prefs.set(key, !prefs.get(key));

    tick(
      "Allow power sleeping for all inactive tabs",
      () => prefs.get("tabsMode") === "all",
      toggleMode("all")
    );
    tick(
      "Allow power sleeping for tabs in specific list only",
      () => prefs.get("tabsMode") === "list",
      toggleMode("list")
    );
    tick(
      "Allow power sleeping for dock apps",
      () => prefs.get("dockEnabled"),
      toggle("dockEnabled")
    );
    tick(
      "Use global timer for dock apps",
      () => prefs.get("dockGlobal"),
      toggle("dockGlobal")
    );
    tick("Ignore pinned tabs", () => prefs.get("ignorePinned"), toggle("ignorePinned"));
    tick(
      "Ignore sites in the exception list",
      () => prefs.get("useExceptions"),
      toggle("useExceptions")
    );
    sub.append(xul("menuseparator"));

    const tabsTimeout = plain("", () => {
      const minutes = askMinutes(
        win,
        "Minutes a tab can stay unused before it goes to sleep:",
        prefs.get("tabsMinutes")
      );
      if (minutes) {
        prefs.set("tabsMinutes", minutes);
      }
    });
    const dockTimeout = plain("", () => {
      const minutes = askMinutes(
        win,
        "Minutes a dock app can stay unused before it goes to sleep (used when \"Use global timer for dock apps\" is on):",
        prefs.get("dockMinutes")
      );
      if (minutes) {
        prefs.set("dockMinutes", minutes);
      }
    });
    sub.append(xul("menuseparator"));

    // "Add example.com to specific list" turns into "Remove ..." when it is
    // already there. The site is the one on screen.
    const siteToggle = listKey => () => {
      const site = currentSite(win);
      if (!site) {
        return;
      }
      const list = prefs.list(listKey);
      const index = list.indexOf(site);
      if (index >= 0) {
        list.splice(index, 1);
      } else {
        list.push(site);
      }
      prefs.setList(listKey, list);
    };
    const specificToggle = plain("", siteToggle("specificList"));
    plain("Edit specific list…", async () => {
      const list = await editSites(
        win,
        "Power Sleep Specific List",
        "Tabs on these sites may sleep when \"tabs in specific list only\" is on. Subdomains are included.",
        prefs.list("specificList")
      );
      if (list) {
        prefs.setList("specificList", list);
      }
    });
    sub.append(xul("menuseparator"));

    const exceptionToggle = plain("", siteToggle("exceptionList"));
    plain("Edit exception list…", async () => {
      const list = await editSites(
        win,
        "Power Sleep Exception List",
        "Tabs on these sites never sleep while \"Ignore sites in the exception list\" is on. Subdomains are included.",
        prefs.list("exceptionList")
      );
      if (list) {
        prefs.setList("exceptionList", list);
      }
    });
    sub.append(xul("menuseparator"));

    const sleepDockNow = plain("Power sleep all dock apps now", () => sleepNow("dock"));
    plain("Power sleep all tabs now", () => sleepNow("all"));

    // Labels that depend on the settings or on the page on screen.
    sub.addEventListener("popupshowing", e => {
      if (e.target !== sub) {
        return;
      }
      for (const refresh of refreshers) {
        refresh();
      }
      sleepDockNow.toggleAttribute("disabled", !prefs.get("dockEnabled"));
      tabsTimeout.setAttribute(
        "label",
        `Change tabs inactivity timeout (${prefs.get("tabsMinutes")} min)…`
      );
      dockTimeout.setAttribute(
        "label",
        `Change global dock apps timeout (${prefs.get("dockMinutes")} min)…`
      );
      const site = currentSite(win);
      for (const [item, key, name] of [
        [specificToggle, "specificList", "specific list"],
        [exceptionToggle, "exceptionList", "exception list"],
      ]) {
        const label = site || "current site";
        const inList = !!site && prefs.list(key).includes(site);
        item.setAttribute(
          "label",
          inList ? `Remove ${label} from ${name}` : `Add ${label} to ${name}`
        );
        item.toggleAttribute("disabled", !site);
      }
    });

    // The submenu's own icon follows the menu's text colour.
    const paint = e => {
      if (e.target === popup) {
        paintMoon(win, submenu, popup);
      }
    };
    popup.addEventListener("popupshowing", paint);
    popup.addEventListener("popupshown", paint);

    popup.insertBefore(xul("menuseparator"), before);
    popup.insertBefore(submenu, before);
  },
};
