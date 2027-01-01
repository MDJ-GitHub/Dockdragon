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
        try {
          // Its own file: Firefox's default privacy settings for Dockdragon.
          ChromeUtils.importESModule(
            "resource:///modules/dockdragon/PrivacyDefaults.sys.mjs"
          ).PrivacyDefaults.apply();
        } catch (e) {
          console.warn("[Dockdragon] privacy defaults unavailable", e);
        }
        try {
          // Its own files: canvas and audio readouts are altered in pages.
          ChromeUtils.importESModule(
            "resource:///modules/dockdragon/FingerprintShield.sys.mjs"
          ).FingerprintShield.register();
        } catch (e) {
          console.warn("[Dockdragon] fingerprint shield unavailable", e);
        }
        try {
          // Its own file: the VPN must be in place before the first page loads.
          ChromeUtils.importESModule(
            "resource:///modules/dockdragon/Vpn.sys.mjs"
          ).Vpn.init();
        } catch (e) {
          console.warn("[Dockdragon] VPN unavailable", e);
        }
        try {
          // Its own files: the new tab page, set before the first window opens.
          ChromeUtils.importESModule(
            "resource:///modules/dockdragon/NewTab.sys.mjs"
          ).NewTab.init();
        } catch (e) {
          console.warn("[Dockdragon] new tab page unavailable", e);
        }
        try {
          // Its own files: the first-run welcome page.
          ChromeUtils.importESModule(
            "resource:///modules/dockdragon/Welcome.sys.mjs"
          ).Welcome.init();
        } catch (e) {
          console.warn("[Dockdragon] welcome page unavailable", e);
        }
        Services.obs.addObserver(this, "browser-delayed-startup-finished");
        break;
      case "browser-delayed-startup-finished":
        lazy.Dock.attach(subject);
        try {
          ChromeUtils.importESModule(
            "resource:///modules/dockdragon/DockdragonHub.sys.mjs"
          ).DockdragonHub.init();
        } catch (e) {
          console.warn("[Dockdragon] Hub unavailable", e);
        }
        try {
          ChromeUtils.importESModule(
            "resource:///modules/dockdragon/Welcome.sys.mjs"
          ).Welcome.show(subject);
        } catch (e) {
          console.warn("[Dockdragon] welcome page not shown", e);
        }
        break;
    }
  }
}
