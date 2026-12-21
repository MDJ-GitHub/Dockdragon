// Parent side of the ad blocker's page actor: tells a page which elements to
// hide (cosmetic filtering). The decisions and the filter engine live in
// AdBlock.sys.mjs; if that module is broken the page just gets nothing.
//
//   "Cosmetic"  { url }                            -> { css, generic, exceptions } | null
//   "Generic"   { url, classes, ids, exceptions }  -> css

export class DockdragonAdBlockParent extends JSWindowActorParent {
  receiveMessage(message) {
    try {
      const { AdBlock } = ChromeUtils.importESModule(
        "resource:///modules/dockdragon/AdBlock.sys.mjs"
      );
      const data = message.data || {};
      switch (message.name) {
        case "Cosmetic":
          return AdBlock.cosmeticFor(this.browsingContext, data.url);
        case "Generic":
          return AdBlock.genericCss(
            this.browsingContext,
            data.url,
            data.classes,
            data.ids,
            data.exceptions
          );
      }
    } catch (e) {
      // the blocker is unavailable: leave the page alone
      console.error("[Dockdragon] ad blocker: page actor (main process) error:", e);
    }
    return null;
  }
}
