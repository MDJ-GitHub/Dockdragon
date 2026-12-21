// A thin JavaScript wrapper around adblock_engine.wasm (Brave's adblock-rust,
// built from packages/adblock/). Pure JavaScript with no Firefox-only API, so it
// can also be run and tested outside Firefox (see packages/adblock/test.mjs).
//
// Every call can throw (a wasm trap, bad input): callers catch and treat the
// engine as broken, they never rely on it.

const SCRATCH_BYTES = 16 * 1024;
const ALLOW = Object.freeze({ action: "allow", value: "" });
const BLOCK = Object.freeze({ action: "block", value: "" });

export class AdBlockEngine {
  // `wasmApi` is the WebAssembly object to use (Firefox system modules may
  // have to borrow it from a window).
  static async create(wasmBytes, wasmApi = globalThis.WebAssembly) {
    const { instance } = await wasmApi.instantiate(wasmBytes, {});
    return new AdBlockEngine(instance.exports);
  }

  #x;
  #enc = new TextEncoder();
  #dec = new TextDecoder();
  #scratch;

  constructor(exports) {
    this.#x = exports;
    this.#scratch = exports.alloc(SCRATCH_BYTES);
  }

  // Copies a string into wasm memory. Returns [pointer, byteLength, mustFree].
  #put(text, at) {
    const bytes = this.#enc.encode(text);
    const x = this.#x;
    if (at !== undefined && at + bytes.length <= this.#scratch + SCRATCH_BYTES) {
      new Uint8Array(x.memory.buffer, at, bytes.length).set(bytes);
      return [at, bytes.length, false];
    }
    const ptr = x.alloc(bytes.length); // may grow (and so replace) the memory
    new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length, true];
  }

  #out(length) {
    const x = this.#x;
    return new Uint8Array(x.memory.buffer, x.out_ptr(), length).slice();
  }

  // Builds the engine from filter list texts (EasyList format).
  load(lists) {
    const x = this.#x;
    x.set_begin();
    for (const list of lists) {
      const [ptr, len] = this.#put(list);
      try {
        if (x.set_add(ptr, len) !== 0) {
          throw new Error("filter list rejected");
        }
      } finally {
        x.dealloc(ptr, len);
      }
    }
    if (x.set_finish() !== 0) {
      throw new Error("engine build failed");
    }
  }

  serialize() {
    const length = this.#x.serialize();
    if (length < 0) {
      throw new Error("nothing to serialize");
    }
    return this.#out(length);
  }

  deserialize(bytes) {
    const x = this.#x;
    const ptr = x.alloc(bytes.length);
    new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
    try {
      if (x.deserialize(ptr, bytes.length) !== 0) {
        throw new Error("engine data rejected");
      }
    } finally {
      x.dealloc(ptr, bytes.length);
    }
  }

  // Loads the redirect stubs and scriptlets (the JSON text of
  // adblock_resources.json). Needed again after every deserialize().
  useResources(jsonText) {
    const x = this.#x;
    const [ptr, len] = this.#put(jsonText);
    try {
      if (x.use_resources(ptr, len) !== 0) {
        throw new Error("resources rejected");
      }
    } finally {
      x.dealloc(ptr, len);
    }
  }

  // What to do with a request: { action, value } where action is
  //   "allow"   let it load
  //   "block"   cancel it
  //   "stub"    load the data: URL in `value` instead (a harmless stand-in)
  //   "rewrite" load the address in `value` instead (tracking parameters removed)
  decide(url, sourceUrl, type) {
    const x = this.#x;
    let at = this.#scratch;
    const parts = [url, sourceUrl, type].map(text => {
      const part = this.#put(text, at);
      if (!part[2]) {
        at += part[1];
      }
      return part;
    });
    try {
      const code = x.check_ex(
        parts[0][0], parts[0][1],
        parts[1][0], parts[1][1],
        parts[2][0], parts[2][1]
      );
      if (code === 0) {
        return ALLOW;
      }
      if (code === 1) {
        return BLOCK;
      }
      const value = this.#dec.decode(this.#out(x.out_len()));
      return { action: code === 2 ? "stub" : "rewrite", value };
    } finally {
      for (const [ptr, len, free] of parts) {
        if (free) {
          x.dealloc(ptr, len);
        }
      }
    }
  }

  // true = block this request. `type` is an adblock type: "script", "image",
  // "stylesheet", "xmlhttprequest", "subdocument", "document", "other"...
  check(url, sourceUrl, type) {
    const x = this.#x;
    let at = this.#scratch;
    const parts = [url, sourceUrl, type].map(text => {
      const part = this.#put(text, at);
      if (!part[2]) {
        at += part[1];
      }
      return part;
    });
    try {
      return (
        x.check(
          parts[0][0], parts[0][1],
          parts[1][0], parts[1][1],
          parts[2][0], parts[2][1]
        ) === 1
      );
    } finally {
      for (const [ptr, len, free] of parts) {
        if (free) {
          x.dealloc(ptr, len);
        }
      }
    }
  }

  // true when the .wasm has `csp` (it was built after $csp support was added).
  get hasCsp() {
    return typeof this.#x.csp === "function";
  }

  // Extra Content-Security-Policy text for a page or frame ($csp rules), or
  // null. `type` is "document" or "subdocument".
  csp(url, sourceUrl, type) {
    const x = this.#x;
    let at = this.#scratch;
    const parts = [url, sourceUrl, type].map(text => {
      const part = this.#put(text, at);
      if (!part[2]) {
        at += part[1];
      }
      return part;
    });
    try {
      const length = x.csp(
        parts[0][0], parts[0][1],
        parts[1][0], parts[1][1],
        parts[2][0], parts[2][1]
      );
      return length > 0 ? this.#dec.decode(this.#out(length)) : null;
    } finally {
      for (const [ptr, len, free] of parts) {
        if (free) {
          x.dealloc(ptr, len);
        }
      }
    }
  }

  // Generic hiding rules for the class names and ids found on a page (without
  // "." and "#"). `exceptions` comes from cosmetic(). Returns CSS selectors.
  hiddenSelectors(classes, ids, exceptions) {
    const x = this.#x;
    let at = this.#scratch;
    const parts = [classes, ids, exceptions].map(list => {
      const part = this.#put(list.join("\n"), at);
      if (!part[2]) {
        at += part[1];
      }
      return part;
    });
    try {
      const length = x.hidden_selectors(
        parts[0][0], parts[0][1],
        parts[1][0], parts[1][1],
        parts[2][0], parts[2][1]
      );
      if (length < 0) {
        throw new Error("generic cosmetic lookup failed");
      }
      return JSON.parse(this.#dec.decode(this.#out(length)));
    } finally {
      for (const [ptr, len, free] of parts) {
        if (free) {
          x.dealloc(ptr, len);
        }
      }
    }
  }

  // Cosmetic (element hiding) rules for a page: { hide_selectors, ... }.
  cosmetic(url) {
    const [ptr, len, free] = this.#put(url, this.#scratch);
    try {
      const length = this.#x.cosmetic(ptr, len);
      if (length < 0) {
        throw new Error("cosmetic lookup failed");
      }
      return JSON.parse(this.#dec.decode(this.#out(length)));
    } finally {
      if (free) {
        this.#x.dealloc(ptr, len);
      }
    }
  }
}
