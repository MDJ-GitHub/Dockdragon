// Runs in the page's process. Asks the ad blocker which elements to hide on
// this page and adds them as style sheets (loaded by the browser itself, so
// the page cannot see or block them).
//
// Two steps, like other blockers: rules for this site are applied when the
// page starts; then the class names and ids that the page actually uses are
// sent (in small batches, as they appear) to get the generic rules that match
// them, so empty ad slots disappear too.

const MAX_ELEMENTS_PER_PASS = 20000;
const SEND_AFTER_MS = 40; // for changes after the first scan

// Cosmetic data of sites visited recently, per content process. A page that
// comes back is filtered from its very first moment, without waiting for the
// parent process; the parent's fresh answer then confirms or replaces it.
const EARLY = new Map(); // host -> { gen, css, script, procedural, at }
const EARLY_MAX_ENTRIES = 12;
const EARLY_MAX_CSS = 400000;
const EARLY_TTL_MS = 6 * 60 * 60 * 1000;

const PROCEDURAL_URL = "resource:///modules/dockdragon/AdBlockProcedural.sys.mjs";

// Browser Console (Ctrl+Shift+J). Errors are always reported (a few per page);
// the step-by-step log only when the pref dockdragon.adblock.debug is true.
const log = (...args) => {
  try {
    if (Services.prefs.getBoolPref("dockdragon.adblock.debug", false)) {
      console.log("[Dockdragon] page actor:", ...args);
    }
  } catch (e) {
    // no console
  }
};
let errorsReported = 0;
const fail = (where, e) => {
  try {
    if (errorsReported++ < 20) {
      console.error(`[Dockdragon] page actor: error in ${where}:`, e);
    }
  } catch (e2) {
    // no console
  }
};

export class DockdragonAdBlockChild extends JSWindowActorChild {
  #started = false;
  #generic = false;
  #exceptions = [];
  #classes = new Set();
  #ids = new Set();
  #queue = new Set(); // nodes whose classes / ids have not been read yet
  #timer = 0;
  #observer = null;
  #collapseSheet = false;
  #runner = null;

  async handleEvent(event) {
    try {
      if (event.target !== this.document) {
        return;
      }
      log("event", event.type, this.contentWindow?.location?.href);
      if (event.type === "DOMDocElementInserted") {
        await this.#begin();
      } else if (event.type === "DOMContentLoaded") {
        this.#runner?.run();
        if (this.#generic) {
          this.#scan(this.document.documentElement);
          this.#watch();
        }
      }
    } catch (e) {
      fail("handleEvent", e);
    }
  }

  // The parent blocked requests made by elements of this page: hide those
  // elements so no empty banner, frame or Flash box is left behind.
  receiveMessage(message) {
    if (message.name !== "Collapse") {
      return;
    }
    try {
      const doc = this.document;
      const urls = new Set((message.data?.urls || []).map(u => u.split("#")[0]));
      if (!doc || !urls.size) {
        return;
      }
      if (!this.#collapseSheet) {
        this.#collapseSheet = true;
        this.#addCss("[data-dd-collapsed]{display:none!important}");
      }
      for (const element of doc.querySelectorAll(
        "img,iframe,frame,object,embed,video,audio"
      )) {
        const src = element.currentSrc || element.src || element.data || "";
        if (src && urls.has(src.split("#")[0])) {
          element.setAttribute("data-dd-collapsed", "");
          // ...and the empty boxes around it
          try {
            ChromeUtils.importESModule(PROCEDURAL_URL).collapseEmptyWrappers(element);
          } catch (e) {
            // that part is optional
          }
        }
      }
    } catch (e) {
      fail("Collapse", e);
    }
  }

  didDestroy() {
    this.#runner?.stop();
    this.#observer?.disconnect();
    this.contentWindow?.clearTimeout?.(this.#timer);
  }

  // Returns the address of the sheet, for #removeCss.
  #addCss(css) {
    const utils = this.contentWindow.windowUtils;
    const uri = "data:text/css;charset=utf-8," + encodeURIComponent(css);
    try {
      utils.loadSheetUsingURIString(
        uri,
        // A user sheet: its !important rules beat the page's own !important
        // rules (an author sheet would lose to a page that says display:block!important).
        utils.USER_SHEET
      );
      log("style sheet added,", css.length, "characters");
    } catch (e) {
      fail("adding a style sheet", e);
      throw e;
    }
    return uri;
  }

  #removeCss(uri) {
    try {
      const utils = this.contentWindow.windowUtils;
      utils.removeSheetUsingURIString(uri, utils.USER_SHEET);
    } catch (e) {
      // the page went away
    }
  }

  // The rules that plain CSS cannot express (:has-text, :upward, :xpath...).
  // Their own module; if it cannot load, those rules are simply not applied.
  #startProcedural(rules) {
    try {
      this.#runner?.stop();
      this.#runner = null;
      if (!rules?.length || !this.contentWindow) {
        return;
      }
      const { ProceduralRunner } = ChromeUtils.importESModule(PROCEDURAL_URL);
      this.#runner = new ProceduralRunner(this.contentWindow, rules, {
        addCss: css => this.#addCss(css),
      });
      this.#runner.start();
    } catch (e) {
      this.#runner = null;
    }
  }

  // Scriptlets (uBlock-style "+js" rules) have to run inside the page, with
  // the page's own objects, before its scripts get far. They run in a sandbox
  // that has the page's window behind it, which a page's Content Security
  // Policy cannot block. A sandbox has its own built-ins (Object, Function,
  // JSON...), but scriptlets patch the page's, so those names are handed in
  // from the page's window. Best effort: any failure leaves the page alone.
  #runScript(script) {
    try {
      const win = this.contentWindow;
      const names = [
        "Object", "Function", "Array", "String", "Number", "Boolean", "RegExp",
        "Date", "Math", "JSON", "Reflect", "Proxy", "Symbol", "Error",
        "TypeError", "ReferenceError", "SyntaxError", "RangeError", "Map",
        "Set", "WeakMap", "WeakSet", "Promise", "parseInt", "parseFloat",
        "isNaN",
      ];
      const sandbox = Cu.Sandbox(win, {
        sandboxPrototype: win,
        sameZoneAs: win,
        wantXrays: false,
        wantComponents: false,
      });
      const code =
        `(function(${names.join(",")}){\n${script}\n}).call(window, ` +
        `${names.map(name => "window." + name).join(",")});`;
      Cu.evalInSandbox(code, sandbox, "latest", "dockdragon-scriptlet", 1);
    } catch (e) {
      // the page is left alone
    }
  }

  async #begin() {
    if (this.#started) {
      return;
    }
    this.#started = true;
    const url = this.contentWindow?.location?.href;
    if (!url || !/^https?:/.test(url)) {
      log("not a web page, skipped:", url);
      return;
    }
    // A site seen recently in this process: apply what it had last time at once.
    const host = this.contentWindow.location.hostname;
    const early = EARLY.get(host);
    let earlyUri = null;
    if (early && Date.now() - early.at < EARLY_TTL_MS) {
      if (early.css) {
        earlyUri = this.#addCss(early.css);
      }
      if (early.script) {
        this.#runScript(early.script);
      }
      if (early.procedural?.length) {
        this.#startProcedural(early.procedural);
      }
    }
    const res = await this.sendQuery("Cosmetic", { url });
    log(
      "answer from the main process:",
      res
        ? `css ${res.css?.length}, procedural ${res.procedural?.length}, script ${res.script?.length}, generic ${res.generic}`
        : "nothing (page not filtered)"
    );
    if (!res) {
      // not filtered any more (settings changed): take back what was applied early
      EARLY.delete(host);
      if (earlyUri) {
        this.#removeCss(earlyUri);
      }
      this.#runner?.stop();
      this.#runner = null;
      return;
    }
    const sameCss = early && earlyUri && early.gen === res.gen && early.css === res.css;
    if (!sameCss) {
      if (earlyUri) {
        this.#removeCss(earlyUri);
      }
      if (res.css) {
        this.#addCss(res.css);
      }
    }
    if (res.script && !(early && early.script === res.script)) {
      this.#runScript(res.script);
    }
    if (!early || JSON.stringify(early.procedural ?? []) !== JSON.stringify(res.procedural ?? [])) {
      this.#startProcedural(res.procedural);
    }
    if ((res.css?.length ?? 0) <= EARLY_MAX_CSS) {
      EARLY.delete(host);
      EARLY.set(host, {
        gen: res.gen,
        css: res.css,
        script: res.script,
        procedural: res.procedural,
        at: Date.now(),
      });
      while (EARLY.size > EARLY_MAX_ENTRIES) {
        EARLY.delete(EARLY.keys().next().value);
      }
    }
    this.#generic = !!res.generic;
    this.#exceptions = res.exceptions || [];
    // The document may have finished loading while we waited.
    if (this.#generic && this.document.readyState !== "loading") {
      this.#scan(this.document.documentElement);
      this.#watch();
    }
  }

  // Remember the nodes whose class / id still have to be read.
  #scan(root) {
    if (!root) {
      return;
    }
    this.#queue.add(root);
    this.#schedule(0); // the first scan goes out at once
  }

  #watch() {
    if (this.#observer || !this.contentWindow) {
      return;
    }
    const win = this.contentWindow;
    this.#observer = new win.MutationObserver(mutations => {
      for (const mutation of mutations) {
        if (mutation.type === "attributes") {
          this.#queue.add(mutation.target);
        } else {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === 1) {
              this.#queue.add(node);
            }
          }
        }
      }
      this.#schedule();
    });
    this.#observer.observe(this.document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "id"],
    });
  }

  #schedule(delay = SEND_AFTER_MS) {
    const win = this.contentWindow;
    if (!this.#timer && win) {
      this.#timer = win.setTimeout(() => {
        this.#timer = 0;
        this.#flush().catch(() => {});
      }, delay);
    }
  }

  async #flush() {
    const classes = [];
    const ids = [];
    let budget = MAX_ELEMENTS_PER_PASS;
    const take = element => {
      if (element.id && !this.#ids.has(element.id)) {
        this.#ids.add(element.id);
        ids.push(element.id);
      }
      for (const name of element.classList || []) {
        if (!this.#classes.has(name)) {
          this.#classes.add(name);
          classes.push(name);
        }
      }
    };
    const nodes = Array.from(this.#queue);
    this.#queue.clear();
    for (const node of nodes) {
      if (budget <= 0) {
        break;
      }
      take(node);
      for (const element of node.querySelectorAll?.("[class],[id]") ?? []) {
        if (--budget <= 0) {
          break;
        }
        take(element);
      }
    }
    if (!classes.length && !ids.length) {
      return;
    }
    const css = await this.sendQuery("Generic", {
      url: this.contentWindow?.location?.href,
      classes,
      ids,
      exceptions: this.#exceptions,
    });
    if (css && this.contentWindow) {
      this.#addCss(css);
    }
  }
}
