// "Start Dockdragon" on the welcome page: the page itself is unprivileged and
// cannot open the new tab page, so it is loaded from here.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AboutNewTab: "resource:///modules/AboutNewTab.sys.mjs",
});

export class DockdragonWelcomeParent extends JSWindowActorParent {
  receiveMessage({ name }) {
    // Only the welcome page itself, at the top level.
    const page = this.manager.documentURI?.spec || "";
    if (!page.startsWith("resource://dockdragon-welcome/") || this.browsingContext.parent) {
      return;
    }
    if (name === "Start") {
      this.browsingContext.embedderElement?.loadURI(Services.io.newURI(lazy.AboutNewTab.newTabURL), {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        // Back must not return to the faded-out welcome page.
        loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
      });
    }
  }
}
