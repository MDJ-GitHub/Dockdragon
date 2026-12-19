// Everything that depends on Firefox internals that may change between
// versions lives here, so an ESR update means fixing this one file.

const HTML_NS = "http://www.w3.org/1999/xhtml";
const MAX_ICON_BYTES = 1024 * 1024;
const MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  bmp: "image/bmp",
};

let initDone = false;

function identityService() {
  return ChromeUtils.importESModule(
    "resource://gre/modules/ContextualIdentityService.sys.mjs"
  ).ContextualIdentityService;
}

export const Compat = {
  HTML_NS,

  // Called once per Firefox process.
  initOnce() {
    if (initDone) {
      return;
    }
    initDone = true;
    try {
      // Containers must be enabled for isolated sessions to work.
      Services.prefs
        .getDefaultBranch("")
        .setBoolPref("privacy.userContext.enabled", true);
    } catch (e) {
      console.warn("[Dockdragon] could not enable containers pref", e);
    }
  },

  // Tiny DOM builder for HTML elements inside chrome windows.
  el(doc, tag, props = {}, children = []) {
    const node = doc.createElementNS(HTML_NS, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") {
        node.className = value;
      } else if (key === "text") {
        node.textContent = value;
      } else {
        node.setAttribute(key, value);
      }
    }
    for (const child of children) {
      node.append(child);
    }
    return node;
  },

  addStyle(doc, id, css) {
    if (doc.getElementById(id)) {
      return;
    }
    const style = doc.createElementNS(HTML_NS, "style");
    style.id = id;
    style.textContent = css;
    doc.documentElement.appendChild(style);
  },

  // Returns a file path or null.
  async pickImage(win) {
    const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    try {
      fp.init(win.browsingContext, "Choose icon", Ci.nsIFilePicker.modeOpen);
    } catch (e) {
      fp.init(win, "Choose icon", Ci.nsIFilePicker.modeOpen);
    }
    fp.appendFilters(Ci.nsIFilePicker.filterImages);
    const result = await new Promise(resolve => fp.open(resolve));
    return result === Ci.nsIFilePicker.returnOK ? fp.file.path : null;
  },

  // Reads an image file and returns it as a data: URL (the browser window
  // is allowed to show data: images, but not file: ones).
  async fileToDataUri(path) {
    const bytes = await IOUtils.read(path);
    if (bytes.length > MAX_ICON_BYTES) {
      throw new Error("icon too large");
    }
    const ext = path.split(".").pop().toLowerCase();
    const mime = MIME[ext] || "image/png";
    return Compat.toDataUri(bytes, mime);
  },

  toDataUri(bytes, mime) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return `data:${mime};base64,${btoa(binary)}`;
  },

  isPrivate(win) {
    try {
      const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
      );
      return PrivateBrowsingUtils.isWindowPrivate(win);
    } catch (e) {
      return false;
    }
  },

  // Resolves when Firefox has finished restoring the previous session (or
  // after timeoutMs, whichever comes first).
  async whenSessionRestored(timeoutMs) {
    try {
      const { SessionStore } = ChromeUtils.importESModule(
        "resource:///modules/sessionstore/SessionStore.sys.mjs"
      );
      const { setTimeout } = ChromeUtils.importESModule(
        "resource://gre/modules/Timer.sys.mjs"
      );
      await Promise.race([
        SessionStore.promiseAllWindowsRestored,
        new Promise(resolve => setTimeout(resolve, timeoutMs)),
      ]);
    } catch (e) {
      console.warn("[Dockdragon] could not wait for session restore", e);
    }
  },

  // "example.com" -> "https://example.com/"; returns null when invalid.
  normalizeUrl(input) {
    let text = (input || "").trim();
    if (!text) {
      return null;
    }
    if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
      text = "https://" + text;
    }
    try {
      const uri = Services.io.newURI(text);
      if (uri.schemeIs("http") || uri.schemeIs("https")) {
        return uri.spec;
      }
    } catch (e) {
      // fall through
    }
    return null;
  },

  // Wipes everything stored for one isolated session (cookies, storage,
  // cache). Sessions are plain numbers in the "container" slot of a page's
  // origin; they are not registered as Firefox containers, so they never
  // show up in the container settings and cannot be deleted from there.
  removeContainer(userContextId) {
    if (!userContextId) {
      return;
    }
    try {
      Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId });
    } catch (e) {
      console.warn("[Dockdragon] could not clear session data", e);
    }
    try {
      // Apps made by an earlier version may have a registered container.
      identityService().remove(userContextId);
    } catch (e) {
      // not registered: nothing to do
    }
  },

  // Deletes cookies, local storage and caches of one site (all sessions, since
  // an app that uses the normal session shares them with regular tabs).
  async clearSiteData(url) {
    const uri = Services.io.newURI(url);
    let domain = uri.host;
    try {
      domain = Services.eTLD.getBaseDomain(uri);
    } catch (e) {
      // an IP address or "localhost": use the host as it is
    }
    const flags =
      Ci.nsIClearDataService.CLEAR_COOKIES |
      Ci.nsIClearDataService.CLEAR_DOM_STORAGE |
      Ci.nsIClearDataService.CLEAR_ALL_CACHES;
    await new Promise(resolve =>
      Services.clearData.deleteDataFromBaseDomain(domain, true, flags, {
        onDataDeleted: resolve,
      })
    );
  },

  // Opens (or closes) Firefox's main menu next to any element.
  async toggleAppMenu(win, anchor, position, triggerEvent) {
    const { PanelUI } = win;
    await PanelUI.ensureReady();
    if (PanelUI.panel.state === "open") {
      PanelUI.hide();
      return;
    }
    const PanelMultiView =
      win.PanelMultiView ??
      ChromeUtils.importESModule(
        "moz-src:///browser/components/customizableui/PanelMultiView.sys.mjs"
      ).PanelMultiView;
    await PanelMultiView.openPopup(PanelUI.panel, anchor, {
      position,
      triggerEvent,
    });
  },

  hasVerticalTabs() {
    return Services.prefs.getBoolPref("sidebar.verticalTabs", false);
  },

  // Calls fn when the tab layout changes; returns a function that stops it.
  onVerticalTabsChange(fn) {
    const observer = { observe: () => fn() };
    Services.prefs.addObserver("sidebar.verticalTabs", observer);
    return () => Services.prefs.removeObserver("sidebar.verticalTabs", observer);
  },

  // The element in the window's main row that holds the page. Found by
  // walking up from the page area instead of relying on an id, because
  // Firefox renames these containers between versions.
  findPageContainer(win) {
    const doc = win.document;
    const row = doc.getElementById("browser");
    let node = win.gBrowser?.tabpanels;
    while (node && node.parentNode !== row) {
      node = node.parentNode;
    }
    return (
      node ||
      doc.getElementById("tabbrowser-tabbox") ||
      doc.getElementById("appcontent")
    );
  },

  // Logs a clear warning if an assumption about Firefox no longer holds.
  selfCheck(win) {
    const problems = [];
    const gb = win.gBrowser;
    if (!gb) {
      problems.push("gBrowser missing");
    } else {
      for (const fn of ["addTab", "hideTab", "showTab", "removeTab"]) {
        if (typeof gb[fn] !== "function") {
          problems.push("gBrowser." + fn + " missing");
        }
      }
    }
    if (!win.document.getElementById("browser")) {
      problems.push("#browser missing");
    }
    if (!Compat.findPageContainer(win)) {
      problems.push("page container not found");
    }
    for (const name of ["IOUtils", "PathUtils"]) {
      if (typeof globalThis[name] === "undefined") {
        problems.push(name + " missing");
      }
    }
    if (typeof Services.io?.newURI !== "function") {
      problems.push("Services.io.newURI missing");
    }
    if (problems.length) {
      console.warn("[Dockdragon] compatibility problems: " + problems.join(", "));
    } else {
      console.log("[Dockdragon] self-check OK");
    }
  },
};
