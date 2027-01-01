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
  tabsMinutes: 20, // inactivity time for regular tabs
  dockEnabled: true, // let dock apps sleep at all
  dockGlobal: false, // true: every dock app (with its own timer above 0) uses dockMinutes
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

// The built-in Hub is a resource: page, not a web site, but it may sleep too:
// its mail engine and notifications run outside the page.
const isHubPage = tab => {
  try {
    return (
      tab.getAttribute(DOCK_ATTR) === "dockdragon-hub" &&
      tab.linkedBrowser.currentURI.spec.startsWith("resource://dockdragon-hub/")
    );
  } catch (e) {
    return false;
  }
};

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
    (!siteOfTab(tab) && !isHubPage(tab)) // about: pages, new tab page, files...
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
    if (!cfg.dockEnabled) {
      return 0;
    }
    // A Dock Group with "Overrule" ticked wins over the app's own timer.
    const group = JSON.parse(Services.prefs.getStringPref("dockdragon.groups", "[]")).find(
      g => g.overrule && g.apps.includes(tab.getAttribute(DOCK_ATTR))
    );
    if (group) {
      return group.sleep;
    }
    if (own <= 0) {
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

// Dockdragon's minutes card (the one Do not Disturb uses), loaded on first use.
// Resolves with the number, or null when cancelled.
async function askMinutes(win, title, sub, current) {
  const { DoNotDisturb } = ChromeUtils.importESModule(
    "resource:///modules/dockdragon/DoNotDisturb.sys.mjs"
  );
  const choice = await DoNotDisturb.askDuration(win, {
    title,
    sub,
    forever: false,
    initial: current,
  });
  return choice?.minutes ?? null;
}

// The list editor lives in SiteListDialog.sys.mjs (shared with the ad blocker).
// Loaded on first use, so if it ever breaks only the two "Edit ... list" items
// are affected.
const editSites = (...args) =>
  ChromeUtils.importESModule(
    "resource:///modules/dockdragon/SiteListDialog.sys.mjs"
  ).editSites(...args);

// ---- Menu -------------------------------------------------------------------

// A crescent moon, drawn the same way as the dock's other menu icons.
const MOON =
  "<path d='M12.8 9.6A5.6 5.6 0 1 1 6.4 3.2a4.6 4.6 0 0 0 6.4 6.4z' fill='none' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/>";

// True when the menu's text is light (a dark menu). Reads the colour of a real
// menu item, the same way the dock's own icons do: the popup element itself
// can have a different colour than its labels in some themes, which used to
// paint these icons black on a white-text menu.
function menuTextIsLight(win, popup) {
  const sample = popup.querySelector("menuitem:not([disabled]), menu:not([disabled])");
  for (const node of [sample, popup]) {
    if (!node) {
      continue;
    }
    const css = win.getComputedStyle(node).color;
    const n = String(css).match(/[\d.]+/g)?.map(Number);
    if (!n || n.length < 3) {
      continue;
    }
    const k = /^color\(/.test(css) ? 255 : 1; // color(srgb 1 1 1) is 0 to 1
    if (n.length > 3 && n[3] < 0.5) {
      continue; // transparent: not the text colour
    }
    return 0.299 * n[0] * k + 0.587 * n[1] * k + 0.114 * n[2] * k > 128;
  }
  return true;
}

function paintMoon(win, node, popup) {
  const color = menuTextIsLight(win, popup) ? "#ffffff" : "#000000";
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

  // Builds the "Power Sleep" submenu for the dock options menu `popup`.
  // Features.sys.mjs puts it in place.
  createMenu(win, popup) {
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

    const tabsTimeout = plain("", async () => {
      const minutes = await askMinutes(
        win,
        "Tab sleep timer",
        "Minutes a tab can stay unused before it goes to sleep.",
        prefs.get("tabsMinutes")
      );
      if (minutes) {
        prefs.set("tabsMinutes", minutes);
      }
    });
    const dockTimeout = plain("", async () => {
      const minutes = await askMinutes(
        win,
        "Dock app sleep timer",
        "Minutes a dock app can stay unused before it sleeps (with the global timer on).",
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
    plain("Edit specific list", async () => {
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
    plain("Edit exception list", async () => {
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
        `Change tabs inactivity timeout (${prefs.get("tabsMinutes")} min)`
      );
      dockTimeout.setAttribute(
        "label",
        `Change global dock apps timeout (${prefs.get("dockMinutes")} min)`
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

    return submenu;
  },
};
