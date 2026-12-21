// Runs in the page's process (loaded by AdBlockChild, inside try/catch).
//
// 1. ProceduralRunner: the cosmetic rules that plain CSS cannot express, which
//    adblock-rust hands over as JSON in `procedural_actions`:
//      selectors  :has-text  :matches-attr  :matches-css(-before/-after)
//                 :matches-path  :min-text-length  :upward  :xpath
//      actions    :remove  :style  :remove-attr  :remove-class
//    Each rule is { selector: [{type, arg}...], action?: {type, arg?} }. The
//    operators run left to right, each one narrowing or moving the set of
//    elements. Hiding is done with an attribute that a user style sheet
//    turns into display:none!important, so the page cannot undo it.
// 2. collapseEmptyWrappers: after a blocked ad element is hidden, hide the
//    boxes around it that have nothing else in them (no empty gap left).
//
// Nothing here uses eval. Every entry point is wrapped so that a broken rule
// or a page that went away just does nothing.

const HIDE_ATTR = "data-dd-hide";
const COLLAPSE_ATTR = "data-dd-collapsed";
const MAX_SET = 5000; // elements kept per step
const MAX_SCAN = 3000; // elements looked at by the costly operators
const MAX_RULES = 3000;
const RUN_BUDGET_MS = 250;

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A pattern as the filter lists write it: /regex/flags, a glob with *, or
// plain text. mode "contains" = plain text matches anywhere (:has-text),
// "equals" = the whole value (attributes, CSS values).
function matcher(pattern, mode) {
  const text = String(pattern ?? "");
  const re = /^\/(.+)\/([a-z]*)$/s.exec(text);
  if (re) {
    try {
      const rx = new RegExp(re[1], re[2].replace(/[gy]/g, ""));
      return value => rx.test(value);
    } catch (e) {
      return () => false;
    }
  }
  if (text.includes("*")) {
    const rx = new RegExp("^" + text.split("*").map(escapeRe).join(".*") + "$", "s");
    return value => rx.test(value);
  }
  return mode === "contains" ? value => value.includes(text) : value => value === text;
}

// :matches-attr("name-pattern"="value-pattern")  or  :matches-attr(name)
function parseAttr(arg) {
  const m = /^"([^"]*)"(?:="([^"]*)")?$/.exec(arg) || /^([^=]+?)(?:=(.*))?$/.exec(arg);
  if (!m) {
    return null;
  }
  return {
    name: matcher(m[1].trim(), "equals"),
    value: m[2] !== undefined ? matcher(m[2].trim(), "equals") : null,
  };
}

// :matches-css(property: pattern)
function parseCss(arg) {
  const at = arg.indexOf(":");
  if (at < 1) {
    return null;
  }
  const test = matcher(arg.slice(at + 1).trim(), "equals");
  return {
    property: arg.slice(0, at).trim().toLowerCase(),
    // `content` comes back quoted from getComputedStyle
    test: value => test(value) || test(value.replace(/^"(.*)"$/s, "$1")),
  };
}

const KNOWN_OPERATORS = new Set([
  "css-selector", "has-text", "matches-attr", "matches-css",
  "matches-css-before", "matches-css-after", "matches-path",
  "min-text-length", "upward", "xpath",
]);
const KNOWN_ACTIONS = new Set(["remove", "style", "remove-attr", "remove-class"]);

function parseRule(json) {
  const rule = JSON.parse(json);
  if (!Array.isArray(rule.selector) || !rule.selector.length) {
    return null;
  }
  const ops = [];
  for (const op of rule.selector) {
    if (!KNOWN_OPERATORS.has(op?.type)) {
      return null; // an operator this code does not know: skip the whole rule
    }
    const arg = String(op.arg ?? "");
    const parsed = { type: op.type, arg };
    if (op.type === "has-text") {
      parsed.test = matcher(arg, "contains");
    } else if (op.type === "matches-attr") {
      parsed.attr = parseAttr(arg);
      if (!parsed.attr) {
        return null;
      }
    } else if (op.type.startsWith("matches-css")) {
      parsed.css = parseCss(arg);
      parsed.pseudo = op.type === "matches-css-before" ? "::before"
        : op.type === "matches-css-after" ? "::after" : null;
      if (!parsed.css) {
        return null;
      }
    } else if (op.type === "matches-path") {
      parsed.test = matcher(arg, "contains");
    } else if (op.type === "min-text-length") {
      parsed.min = parseInt(arg, 10);
      if (!(parsed.min >= 0)) {
        return null;
      }
    }
    ops.push(parsed);
  }
  let action = null;
  if (rule.action) {
    if (!KNOWN_ACTIONS.has(rule.action.type)) {
      return null;
    }
    action = { type: rule.action.type, arg: String(rule.action.arg ?? "") };
  }
  return { ops, action };
}

export class ProceduralRunner {
  #win;
  #doc;
  #addCss;
  #rules = [];
  #observer = null;
  #timer = 0;
  #busy = false;
  #cost = 0;
  #needsAttributes = false;
  #styled = new WeakMap(); // element -> Set of rule indexes already applied

  // rules: array of JSON strings from the engine. addCss(css): adds a user
  // style sheet to the page.
  constructor(win, rules, { addCss }) {
    this.#win = win;
    this.#doc = win.document;
    this.#addCss = addCss;
    for (const json of (rules || []).slice(0, MAX_RULES)) {
      try {
        const rule = parseRule(json);
        if (rule) {
          this.#rules.push(rule);
          if (rule.ops.some(op => op.type === "matches-attr" || op.type.startsWith("matches-css"))) {
            this.#needsAttributes = true;
          }
        }
      } catch (e) {
        // a rule that does not parse is skipped
      }
    }
  }

  get ruleCount() {
    return this.#rules.length;
  }

  start() {
    if (!this.#rules.length || !this.#win) {
      return;
    }
    try {
      this.#addCss(`[${HIDE_ATTR}]{display:none!important}`);
      if (this.#doc.readyState !== "loading") {
        this.run();
      }
      this.#watch();
    } catch (e) {
      // the page went away
    }
  }

  stop() {
    try {
      this.#observer?.disconnect();
      this.#win?.clearTimeout?.(this.#timer);
    } catch (e) {
      // nothing to undo
    }
    this.#observer = null;
    this.#timer = 0;
    this.#win = null;
    this.#doc = null;
  }

  #watch() {
    if (this.#observer || !this.#win || !this.#doc.documentElement) {
      return;
    }
    this.#observer = new this.#win.MutationObserver(() => this.#schedule());
    const options = { subtree: true, childList: true, characterData: true };
    if (this.#needsAttributes) {
      options.attributes = true;
      options.attributeFilter = ["class", "id", "style", "hidden"];
    }
    this.#observer.observe(this.#doc.documentElement, options);
  }

  // Busy pages are looked at less often (8 times the time a pass takes).
  #schedule() {
    if (this.#timer || !this.#win) {
      return;
    }
    this.#timer = this.#win.setTimeout(() => {
      this.#timer = 0;
      this.run();
    }, Math.max(150, this.#cost * 8));
  }

  run() {
    if (this.#busy || !this.#win) {
      return;
    }
    this.#busy = true;
    const started = Date.now();
    try {
      for (let i = 0; i < this.#rules.length; i++) {
        if (Date.now() - started > RUN_BUDGET_MS) {
          break; // the rest waits for the next pass
        }
        try {
          const elements = this.#evaluate(this.#rules[i]);
          if (elements.length) {
            this.#apply(i, this.#rules[i], elements);
          }
        } catch (e) {
          // this rule does not work on this page
        }
      }
    } finally {
      this.#busy = false;
      this.#cost = Date.now() - started;
    }
  }

  // ---- selecting ----

  #evaluate(rule) {
    const doc = this.#doc;
    let set = null; // null = nothing selected yet (the whole document)
    for (const op of rule.ops) {
      switch (op.type) {
        case "css-selector":
          set = set === null
            ? Array.from(doc.querySelectorAll(op.arg)).slice(0, MAX_SET)
            : this.#within(set, op.arg);
          break;
        case "xpath":
          set = this.#xpath(set, op.arg);
          break;
        case "upward":
          set = this.#upward(set, op.arg);
          break;
        case "matches-path": {
          const loc = this.#win.location;
          if (!op.test(loc.pathname + loc.search + loc.hash)) {
            return [];
          }
          break;
        }
        default: {
          if (set === null) {
            set = Array.from(doc.querySelectorAll("*")).slice(0, MAX_SCAN);
          }
          set = this.#filter(set, op);
        }
      }
      if (set !== null && !set.length) {
        return [];
      }
    }
    return set ?? [];
  }

  // A selector that continues from the elements found so far, as in
  // `div:has-text(x) > a`: " > a" is looked up inside each of them.
  #within(set, selector) {
    const out = new Set();
    const sibling = /^\s*[+~]/.test(selector);
    for (const element of set.slice(0, 500)) {
      try {
        if (sibling) {
          // :scope cannot reach siblings: mark the element for a moment
          element.setAttribute("data-dd-p", "");
          try {
            for (const found of this.#doc.querySelectorAll(`[data-dd-p] ${selector}`)) {
              out.add(found);
            }
          } finally {
            element.removeAttribute("data-dd-p");
          }
        } else {
          for (const found of element.querySelectorAll(`:scope ${selector}`)) {
            out.add(found);
          }
        }
      } catch (e) {
        // selector this browser does not understand
      }
    }
    return Array.from(out).slice(0, MAX_SET);
  }

  #xpath(set, expression) {
    const out = [];
    const roots = set === null ? [this.#doc] : set.slice(0, 500);
    for (const root of roots) {
      try {
        // 7 = ORDERED_NODE_SNAPSHOT_TYPE
        const result = this.#doc.evaluate(expression, root, null, 7, null);
        for (let i = 0; i < result.snapshotLength && out.length < MAX_SET; i++) {
          const node = result.snapshotItem(i);
          const element = node?.nodeType === 1 ? node : node?.parentElement ?? node?.ownerElement;
          if (element) {
            out.push(element);
          }
        }
      } catch (e) {
        // bad expression
      }
    }
    return out;
  }

  #upward(set, arg) {
    const out = new Set();
    const doc = this.#doc;
    const keep = element =>
      element && element !== doc.documentElement && element !== doc.body && out.add(element);
    for (const element of set ?? []) {
      if (/^\d+$/.test(arg)) {
        let node = element;
        for (let i = 0; i < Number(arg) && node; i++) {
          node = node.parentElement;
        }
        keep(node);
      } else {
        try {
          keep(element.parentElement?.closest(arg));
        } catch (e) {
          // bad selector
        }
      }
    }
    return Array.from(out);
  }

  #filter(set, op) {
    const win = this.#win;
    switch (op.type) {
      case "has-text":
        return set.filter(el => op.test(el.textContent || ""));
      case "min-text-length":
        return set.filter(el => (el.textContent || "").length >= op.min);
      case "matches-attr":
        return set.filter(el => {
          for (const attr of el.attributes) {
            if (op.attr.name(attr.name) && (!op.attr.value || op.attr.value(attr.value))) {
              return true;
            }
          }
          return false;
        });
      default: // matches-css, -before, -after
        return set.filter(el => {
          const style = win.getComputedStyle(el, op.pseudo);
          return op.css.test(style.getPropertyValue(op.css.property));
        });
    }
  }

  // ---- acting ----

  #apply(index, rule, elements) {
    const action = rule.action;
    for (const element of elements) {
      switch (action?.type) {
        case undefined:
        case null:
          if (!element.hasAttribute(HIDE_ATTR)) {
            element.setAttribute(HIDE_ATTR, "");
          }
          break;
        case "remove":
          element.remove();
          break;
        case "style": {
          let done = this.#styled.get(element);
          if (!done) {
            done = new Set();
            this.#styled.set(element, done);
          }
          if (done.has(index)) {
            break;
          }
          done.add(index);
          for (const declaration of action.arg.split(";")) {
            const at = declaration.indexOf(":");
            if (at < 1) {
              continue;
            }
            const value = declaration.slice(at + 1).trim();
            const important = /!\s*important$/i.test(value);
            element.style.setProperty(
              declaration.slice(0, at).trim(),
              value.replace(/!\s*important$/i, "").trim(),
              important ? "important" : ""
            );
          }
          break;
        }
        case "remove-attr":
          for (const name of action.arg.split(/[\s,]+/).filter(Boolean)) {
            if (element.hasAttribute(name)) {
              element.removeAttribute(name);
            }
          }
          break;
        case "remove-class":
          for (const name of action.arg.split(/[\s,]+/).filter(Boolean)) {
            element.classList.remove(name);
          }
          break;
      }
    }
  }
}

// A blocked ad (image, frame, object...) is hidden by the page actor; this
// also hides the boxes around it that hold nothing else, up to `levels` deep,
// so no empty gap, border or padding is left. A box with any text, or with
// any other element in it, is left alone.
const IGNORABLE = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "LINK", "META", "TEMPLATE"]);

export function collapseEmptyWrappers(element, levels = 3) {
  try {
    const doc = element.ownerDocument;
    let node = element;
    for (let i = 0; i < levels; i++) {
      const parent = node.parentElement;
      if (!parent || parent === doc.body || parent === doc.documentElement) {
        return;
      }
      for (const child of parent.childNodes) {
        if (child.nodeType === 3 && child.nodeValue.trim()) {
          return; // visible text
        }
        if (
          child.nodeType === 1 &&
          !IGNORABLE.has(child.tagName) &&
          !child.hasAttribute(COLLAPSE_ATTR) &&
          !child.hasAttribute(HIDE_ATTR)
        ) {
          return; // something else lives here
        }
      }
      parent.setAttribute(COLLAPSE_ATTR, "");
      node = parent;
    }
  } catch (e) {
    // the page went away
  }
}
