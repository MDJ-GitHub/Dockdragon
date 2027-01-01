// Dockdragon's own new tab page (files in newtab/), used for new tabs and,
// unless you set a homepage yourself, for new windows.
// The page is an ordinary unprivileged page. What it cannot do itself (reading
// other sites' feeds and pictures) is done by DockdragonNewTabParent.
// Switch it off with the pref dockdragon.newtab.enabled.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AboutNewTab: "resource:///modules/AboutNewTab.sys.mjs",
});

const CONTENT = "chrome://browser/content/dockdragon-newtab/";
const PAGE_URL = "resource://dockdragon-newtab/index.html";
const PREF = "dockdragon.newtab.enabled";
const HOME_PREF = "browser.startup.homepage";

let initDone = false;
let firefoxHome = "about:home";

function apply() {
  const on = Services.prefs.getBoolPref(PREF, true);
  // Only the DEFAULT homepage is changed: a homepage you chose always wins.
  Services.prefs.getDefaultBranch("").setStringPref(HOME_PREF, on ? PAGE_URL : firefoxHome);
  if (on) {
    lazy.AboutNewTab.newTabURL = PAGE_URL;
  } else if (lazy.AboutNewTab.newTabURL === PAGE_URL) {
    lazy.AboutNewTab.resetNewTabURL();
  }
}

export const NewTab = {
  init() {
    if (initDone) {
      return;
    }
    initDone = true;
    // loads the news refresher at startup, so its timer runs before any new tab is opened
    try {
      ChromeUtils.importESModule("resource:///modules/dockdragon/DockdragonNewTabParent.sys.mjs");
    } catch (e) {
      console.error("[Dockdragon] news refresher unavailable", e);
    }
    const file = Cc["@mozilla.org/chrome/chrome-registry;1"]
      .getService(Ci.nsIChromeRegistry)
      .convertChromeURL(Services.io.newURI(CONTENT + "index.html"));
    Services.io
      .getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler)
      .setSubstitution("dockdragon-newtab", Services.io.newURI(".", null, file));
    ChromeUtils.registerWindowActor("DockdragonNewTab", {
      parent: { esModuleURI: "resource:///modules/dockdragon/DockdragonNewTabParent.sys.mjs" },
      child: {
        esModuleURI: "resource:///modules/dockdragon/DockdragonNewTabChild.sys.mjs",
        events: { DOMDocElementInserted: {} },
      },
      matches: ["resource://dockdragon-newtab/*"],
    });
    firefoxHome = Services.prefs.getDefaultBranch("").getStringPref(HOME_PREF, firefoxHome);
    Services.prefs.addObserver(PREF, apply);
    apply();
  },
};
