// Parent side of the actor that works with dock app pages: it reads unread
// counts (see Badges) and hands a page its app's CSS / JS Injection.

import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";

// Injections only run on the app's own address (and its subdomains), never on
// other sites the app visits, such as a third-party login page.
function onAppSite(pageUri, appUrl) {
  try {
    const appHost = Services.io.newURI(appUrl).host.replace(/^www\./, "");
    const host = pageUri.host;
    return host === appHost || host.endsWith("." + appHost);
  } catch (e) {
    return false;
  }
}

export class DockdragonBadgeParent extends JSWindowActorParent {
  receiveMessage(message) {
    if (message.name !== "Injections") {
      return null;
    }
    const browser = this.browsingContext.top.embedderElement;
    const gBrowser = browser?.ownerDocument.defaultView.gBrowser;
    const id = gBrowser?.getTabForBrowser(browser)?.getAttribute("dockdragon-app");
    const app = id && Store.apps.find(a => a.id === id);
    if (!app || !onAppSite(this.manager.documentURI, app.url)) {
      return null;
    }
    return { css: app.css || "", js: app.js || "" };
  }
}
