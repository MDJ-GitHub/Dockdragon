// Dockdragon's welcome page (files in welcome/), opened in a tab the first time
// Dockdragon starts. To see it again, set the pref dockdragon.welcome.shown to
// false and restart, or open resource://dockdragon-welcome/index.html.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const CONTENT = "chrome://browser/content/dockdragon-welcome/";
const PAGE_URL = "resource://dockdragon-welcome/index.html";
const PREF = "dockdragon.welcome.shown";

let initDone = false;

export const Welcome = {
  init() {
    if (initDone) {
      return;
    }
    initDone = true;
    const file = Cc["@mozilla.org/chrome/chrome-registry;1"]
      .getService(Ci.nsIChromeRegistry)
      .convertChromeURL(Services.io.newURI(CONTENT + "index.html"));
    Services.io
      .getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler)
      .setSubstitution("dockdragon-welcome", Services.io.newURI(".", null, file));
    ChromeUtils.registerWindowActor("DockdragonWelcome", {
      parent: { esModuleURI: "resource:///modules/dockdragon/DockdragonWelcomeParent.sys.mjs" },
      child: {
        esModuleURI: "resource:///modules/dockdragon/DockdragonWelcomeChild.sys.mjs",
        events: { DOMDocElementInserted: {} },
      },
      matches: ["resource://dockdragon-welcome/*"],
    });

    // Firefox's own first-run pages would open next to this one.
    const defaults = Services.prefs.getDefaultBranch("");
    defaults.setBoolPref("browser.aboutwelcome.enabled", false);
    defaults.setStringPref("startup.homepage_welcome_url", "");
    defaults.setStringPref("startup.homepage_welcome_url.additional", "");

    // Lets the music start without a click. If this is refused, the page
    // starts it on the first click or key press.
    try {
      const principal = Services.scriptSecurityManager.createContentPrincipal(
        Services.io.newURI(PAGE_URL),
        {}
      );
      Services.perms.addFromPrincipal(principal, "autoplay-media", Services.perms.ALLOW_ACTION);
    } catch (e) {
      console.warn("[Dockdragon] welcome music needs a click to start", e);
    }
  },

  // Called for each new browser window; only the first suitable one, once.
  show(win) {
    if (
      Services.prefs.getBoolPref(PREF, false) ||
      !win.toolbar.visible ||
      lazy.PrivateBrowsingUtils.isWindowPrivate(win)
    ) {
      return;
    }
    win.gBrowser.selectedTab = win.gBrowser.addTab(PAGE_URL, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    Services.prefs.setBoolPref(PREF, true);
  },
};
