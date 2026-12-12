// Runs at startup (registered in components.conf) and attaches the dock
// to every browser window once it has finished starting up.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Dock: "resource:///modules/dockdragon/Dock.sys.mjs",
});

export class DockdragonStartup {
  QueryInterface = ChromeUtils.generateQI(["nsIObserver"]);

  observe(subject, topic) {
    switch (topic) {
      case "profile-after-change":
        console.log("[Dockdragon] startup component loaded");
        Services.obs.addObserver(this, "browser-delayed-startup-finished");
        break;
      case "browser-delayed-startup-finished":
        lazy.Dock.attach(subject);
        break;
    }
  }
}
