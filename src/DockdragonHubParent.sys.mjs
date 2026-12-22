import { DockdragonHub } from "resource:///modules/dockdragon/DockdragonHub.sys.mjs";

export class DockdragonHubParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    // Only the hub's own top-level page may talk to the engine.
    const uri = this.manager.documentURI?.spec || "";
    if (!uri.startsWith("resource://dockdragon-hub/") || this.browsingContext.parent) {
      return null;
    }
    if (name === "Rpc") {
      return DockdragonHub.rpc(String(data.method), String(data.params));
    }
    if (name === "Open" && /^https?:\/\//i.test(data.url)) {
      const win = this.browsingContext.topChromeWindow;
      win.gBrowser.selectedTab = win.gBrowser.addTab(data.url, {
        triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
      });
    }
    return null;
  }
}
