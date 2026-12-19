// Handles the command line for Dockdragon's tray:
//   firefox.exe -dockdragon-tray   started by "Start with Windows": the window
//                                  stays hidden in the tray.
//   firefox.exe (while running)    a second launch, e.g. from the Start menu:
//                                  brings the hidden window back.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Tray: "resource:///modules/dockdragon/Tray.sys.mjs",
});

export class DockdragonCommandLine {
  QueryInterface = ChromeUtils.generateQI(["nsICommandLineHandler"]);

  handle(cmdLine) {
    try {
      const flagged = cmdLine.handleFlag("dockdragon-tray", false);
      const firstLaunch =
        cmdLine.state === Ci.nsICommandLine.STATE_INITIAL_LAUNCH;
      if (flagged) {
        if (firstLaunch) {
          lazy.Tray.expectHiddenStart();
        }
      } else if (!firstLaunch) {
        lazy.Tray.restoreAll();
      }
    } catch (e) {
      console.error("[Dockdragon] command line handler failed", e);
    }
  }

  get helpInfo() {
    return "  -dockdragon-tray   Start hidden in the system tray\n";
  }
}
