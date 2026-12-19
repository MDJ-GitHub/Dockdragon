// Keeps one hidden, isolated tab per dock app inside a browser window.
// The tab belongs to the dock: it is invisible in the tab strip and skipped
// by tab switching.

import { Badges } from "resource:///modules/dockdragon/Badges.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";

const ATTR = "dockdragon-app";

function sessionStore() {
  return ChromeUtils.importESModule(
    "resource:///modules/sessionstore/SessionStore.sys.mjs"
  ).SessionStore;
}

// Changes when the app's CSS or JS Injection changes.
const pageCode = app => JSON.stringify([app.css || "", app.js || ""]);

export class AppTabs {
  constructor(win) {
    this.win = win;
    this.map = new Map(); // appId -> { tab, url, ucid }
    this.onActiveChange = () => {};
    this.lastNormal = null; // the last normal tab, to come back to
  }

  init() {
    const container = this.win.gBrowser.tabContainer;
    this.handlers = {
      TabSelect: e => this.#onSelect(e),
      TabClose: e => this.#onClose(e),
      TabAttrModified: e => this.#onAttr(e),
    };
    for (const [type, fn] of Object.entries(this.handlers)) {
      container.addEventListener(type, fn);
    }
    this.win.addEventListener("unload", () => this.destroy(), { once: true });
  }

  destroy() {
    const container = this.win.gBrowser?.tabContainer;
    if (container && this.handlers) {
      for (const [type, fn] of Object.entries(this.handlers)) {
        container.removeEventListener(type, fn);
      }
    }
    for (const id of this.map.keys()) {
      Badges.untrack(id);
    }
    this.map.clear();
  }

  #effectiveContext(app) {
    return app.useDefaultSession ? 0 : app.userContextId || 0;
  }

  activeAppId() {
    return this.win.gBrowser.selectedTab?.getAttribute(ATTR) || null;
  }

  // The app's browser if it is running, otherwise null.
  browserFor(appId) {
    const rec = this.map.get(appId);
    return rec && rec.tab.isConnected ? rec.tab.linkedBrowser : null;
  }

  // Leaves the app and goes back to the normal tab you came from.
  leave() {
    const gBrowser = this.win.gBrowser;
    const target =
      this.lastNormal?.isConnected && !this.lastNormal.hasAttribute(ATTR)
        ? this.lastNormal
        : gBrowser.visibleTabs.find(t => !t.hasAttribute(ATTR));
    if (target) {
      gBrowser.selectedTab = target;
    }
  }

  // Makes sure the app has a tab (created hidden, in the background).
  async #ensureTab(app) {
    const gBrowser = this.win.gBrowser;

    // Apps without an isolated session yet get one now.
    if (!app.useDefaultSession && !app.userContextId) {
      const id = await Store.allocateContainerId();
      await Store.setContainer(app.id, id);
    }

    let rec = this.map.get(app.id);
    if (!rec || !rec.tab.isConnected) {
      const ucid = this.#effectiveContext(app);
      const tab = gBrowser.addTab(app.url, {
        userContextId: ucid,
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        skipAnimation: true,
      });
      tab.setAttribute(ATTR, app.id);
      // Firefox only keeps a fixed list of tab attributes through session
      // restore, so the marker is also stored as a custom tab value.
      try {
        sessionStore().setCustomTabValue(tab, ATTR, app.id);
      } catch (e) {
        console.warn("[Dockdragon] could not store tab marker", e);
      }
      if (!tab.selected) {
        gBrowser.hideTab(tab);
      }
      rec = {
        tab,
        url: app.url,
        ucid,
        pageCode: pageCode(app),
        unreadJs: app.unreadJs || "",
      };
      this.map.set(app.id, rec);
      Badges.track(app, tab);
    }
    return rec;
  }

  // Starts the app in the background (no switching).
  async launch(app) {
    if (app.disabled) {
      return;
    }
    await this.#ensureTab(app);
  }

  // Shows the app in the content area.
  async open(app) {
    if (app.disabled) {
      return;
    }
    const gBrowser = this.win.gBrowser;
    const current = gBrowser.selectedTab;
    if (current && !current.hasAttribute(ATTR)) {
      this.lastNormal = current;
    }
    const rec = await this.#ensureTab(app);
    if (rec.tab.hidden) {
      gBrowser.showTab(rec.tab);
    }
    gBrowser.selectedTab = rec.tab;
    this.onActiveChange();
  }

  reloadAll() {
    for (const rec of this.map.values()) {
      if (rec.tab.isConnected) {
        this.win.gBrowser.reloadTab(rec.tab);
      }
    }
  }

  close(appId) {
    const rec = this.map.get(appId);
    if (!rec) {
      return;
    }
    this.map.delete(appId);
    Badges.untrack(appId);
    if (rec.tab.isConnected) {
      this.win.gBrowser.removeTab(rec.tab);
    }
  }

  // Closes tabs whose app was removed, disabled or whose settings changed.
  reconcile() {
    for (const [id, rec] of this.map) {
      const app = Store.apps.find(a => a.id === id);
      if (
        !app ||
        app.disabled || // unload it: the tab goes, the dock button stays
        app.url !== rec.url ||
        this.#effectiveContext(app) !== rec.ucid
      ) {
        this.close(id);
        continue;
      }
      // Edited injections apply right away.
      if (rec.pageCode !== pageCode(app)) {
        rec.pageCode = pageCode(app);
        // A sleeping app has nothing to reload; it gets them when it wakes.
        if (rec.tab.linkedPanel) {
          this.win.gBrowser.reloadTab(rec.tab);
        }
      }
      if (rec.unreadJs !== (app.unreadJs || "")) {
        rec.unreadJs = app.unreadJs || "";
        Badges.titleChanged(id);
      }
    }
    this.onActiveChange();
  }

  // After a session restore: drop dock tabs that Firefox brought back, so
  // the apps can be started fresh.
  discardRestored() {
    const known = new Set([...this.map.values()].map(rec => rec.tab));
    for (const tab of Array.from(this.win.gBrowser.tabs)) {
      // Restored tabs lost the attribute; get it back from the stored value.
      if (!tab.hasAttribute(ATTR)) {
        try {
          const id = sessionStore().getCustomTabValue(tab, ATTR);
          if (id) {
            tab.setAttribute(ATTR, id);
          }
        } catch (e) {
          // not a restored dock tab
        }
      }
      if (tab.hasAttribute(ATTR) && !known.has(tab)) {
        this.win.gBrowser.removeTab(tab);
      }
    }
  }

  #onSelect(e) {
    const prev = e.detail?.previousTab;
    if (prev && !prev.hasAttribute(ATTR) && prev.isConnected) {
      this.lastNormal = prev;
    }
    if (prev && prev.hasAttribute(ATTR) && !prev.hidden && prev.isConnected) {
      this.win.gBrowser.hideTab(prev);
    }
    this.onActiveChange();
  }

  #onClose(e) {
    const tab = e.target;
    for (const [id, rec] of this.map) {
      if (rec.tab === tab) {
        this.map.delete(id);
        Badges.untrack(id);
      }
    }
    this.onActiveChange();
  }

  // "Dynamic" icons follow the favicon the site is showing right now.
  #onAttr(e) {
    const changed = e.detail?.changed || [];
    if (changed.includes("label")) {
      const labelId = e.target.getAttribute(ATTR);
      if (labelId) {
        Badges.titleChanged(labelId);
      }
    }
    if (changed.includes("busy")) {
      const busyId = e.target.getAttribute(ATTR);
      if (busyId) {
        Badges.setLoading(busyId, e.target.hasAttribute("busy"));
      }
    }
    if (!changed.includes("image")) {
      return;
    }
    const tab = e.target;
    const id = tab.getAttribute(ATTR);
    if (!id) {
      return;
    }
    const app = Store.apps.find(a => a.id === id);
    if (!app || app.iconMode !== "dynamic") {
      return;
    }
    const icon = tab.getAttribute("image");
    if (!icon || icon === app.icon || !/^(data|https?|page-icon):/.test(icon)) {
      return;
    }
    Store.setAppIcon(id, icon);
  }
}
