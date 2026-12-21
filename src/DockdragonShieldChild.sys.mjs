// The page side of the fingerprint shield (see FingerprintShield.sys.mjs).
// Runs when a page's document is created, before any of the page's own
// scripts, and patches canvas and audio readouts in that page.
//
// The name of the class must be the actor's name plus "Child": Firefox looks
// the class up by that name.

import { shieldScript } from "resource:///modules/dockdragon/FingerprintShield.sys.mjs";

// New for every browser session and process, so noise cannot be matched
// between sessions.
const SESSION = Math.floor(Math.random() * 0xffffffff) >>> 0;

export class DockdragonShieldChild extends JSWindowActorChild {
  handleEvent(event) {
    try {
      if (event.type !== "DOMDocElementInserted" || event.target !== this.document) {
        return;
      }
      if (!Services.prefs.getBoolPref("dockdragon.privacy.shield", true)) {
        return;
      }
      const win = this.contentWindow;
      const host = win?.location?.hostname;
      if (!win || !host) {
        return;
      }
      // One number per site and session: the same site keeps the same noise
      // for the whole session, another site gets other noise.
      let seed = SESSION;
      for (let i = 0; i < host.length; i++) {
        seed = (Math.imul(seed ^ host.charCodeAt(i), 0x01000193) >>> 0);
      }
      const sandbox = Cu.Sandbox(win, {
        sandboxPrototype: win,
        sameZoneAs: win,
        wantXrays: false,
        wantComponents: false,
      });
      Cu.evalInSandbox(
        `(${shieldScript.toString()})(window, ${seed});`,
        sandbox,
        "latest",
        "dockdragon-shield",
        1
      );
    } catch (e) {
      console.error("[Dockdragon] fingerprint shield error:", e);
    }
  }
}
