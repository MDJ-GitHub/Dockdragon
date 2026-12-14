// Runs in the page's process. Applies the app's CSS / JS Injection, and
// evaluates unread scripts. Scripts run in a sandbox
// that sees the page's DOM through Xray wrappers, so the page's own scripts
// cannot change what the script sees (like an extension content script).
export class DockdragonBadgeChild extends JSWindowActorChild {
  #injections = null; // what the parent says this page should get
  #sandbox = null; // kept so the injected script's listeners stay alive

  async handleEvent(event) {
    if (event.target !== this.document) {
      return;
    }
    try {
      this.#injections ??= this.sendQuery("Injections");
      const injections = await this.#injections;
      if (event.type === "DOMDocElementInserted") {
        this.#addStyle(injections?.css);
      } else if (event.type === "DOMContentLoaded") {
        this.#runInjected(injections?.js);
      }
    } catch (e) {
      // the page went away while we were waiting
    }
  }

  // Loaded by the browser itself, so the page's security policy cannot block
  // it and the page cannot see it.
  #addStyle(css) {
    if (!css?.trim()) {
      return;
    }
    const utils = this.contentWindow.windowUtils;
    utils.loadSheetUsingURIString(
      "data:text/css;charset=utf-8," + encodeURIComponent(css),
      utils.AUTHOR_SHEET
    );
  }

  #runInjected(js) {
    const win = this.contentWindow;
    if (!win || !js?.trim()) {
      return;
    }
    this.#sandbox = this.#makeSandbox(win);
    try {
      Cu.evalInSandbox(js, this.#sandbox, "latest", "dockdragon-inject", 1);
    } catch (e) {
      console.error("[Dockdragon] JS Injection failed: " + e);
    }
  }

  #makeSandbox(win) {
    return Cu.Sandbox(win, {
      sandboxPrototype: win,
      wantXrays: true,
      wantComponents: false,
      sameZoneAs: win,
    });
  }

  receiveMessage(message) {
    if (message.name === "Count") {
      return this.#count(message.data?.script);
    }
    return undefined;
  }

  // Returns a whole number, or null when the script fails.
  #count(script) {
    const win = this.contentWindow;
    if (!win || typeof script !== "string") {
      return null;
    }
    try {
      const sandbox = this.#makeSandbox(win);
      const value = Cu.evalInSandbox(script, sandbox, "latest", "dockdragon-badge", 1);
      const n = Math.floor(Number(value));
      return Number.isFinite(n) && n >= 0 ? n : null;
    } catch (e) {
      return null;
    }
  }
}
