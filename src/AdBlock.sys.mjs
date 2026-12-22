// Ad blocker, built on Brave's adblock-rust engine (compiled to WebAssembly,
// see packages/adblock/ and AdBlockEngine.sys.mjs).
//
// It blocks network requests (scripts, images, frames, trackers...) before
// they are sent, and hides ad elements on the page (cosmetic filtering,
// through the AdBlockParent / AdBlockChild actor).
//
// Standalone, like PowerSleep.sys.mjs, so it survives rebases and cannot take
// anything else down:
//
//  - The only hook in the rest of Dockdragon is Features.sys.mjs, which calls
//    AdBlock.createMenu() for the dock options menu inside try/catch.
//  - It imports nothing from Dockdragon. A dock app's tab is recognised by the
//    `dockdragon-app` attribute AppTabs puts on it.
//  - Settings are prefs under `dockdragon.adblock.`; filter lists and the
//    compiled engine live in <profile>/dockdragon-adblock/.
//  - Every entry point (the request observer, the actor, the menu, the update
//    timer) is wrapped in try/catch. If the engine misbehaves repeatedly it is
//    switched off for the session and pages simply load unfiltered.
//
// Firefox pieces used: the `http-on-modify-request` notification (nsIHttpChannel
// .cancel), loadInfo.browsingContext / .externalContentPolicyType,
// gBrowser.getTabForBrowser, JSWindowActors, PathUtils / IOUtils, WebAssembly.

import {
  clearInterval,
  clearTimeout,
  setInterval,
  setTimeout,
} from "resource://gre/modules/Timer.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AdBlockEngine: "resource:///modules/dockdragon/AdBlockEngine.sys.mjs",
});

const PREF_BRANCH = "dockdragon.adblock.";
const DOCK_ATTR = "dockdragon-app";
const WASM_URL = "resource:///modules/dockdragon/adblock_engine.wasm";
const RESOURCES_URL = "resource:///modules/dockdragon/adblock_resources.json";
const EXTRA_URL = "resource:///modules/dockdragon/adblock_extra.txt";
const DATA_DIR_NAME = "dockdragon-adblock";
const ACTOR = "DockdragonAdBlock";

const UPDATE_AFTER_MS = 4 * 24 * 60 * 60 * 1000; // refresh the lists every 4 days
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000; // ...checking a few times a day
const MAX_CONSECUTIVE_ERRORS = 25;

// The filter lists. EasyList and EasyPrivacy are the standard ones; the
// uBlock filters add what they miss. Each list has one or more addresses,
// tried in order (the later ones are mirrors, for when the first cannot be
// reached). Replace them with the pref `listUrls`: a JSON array of
// { "id": ..., "url": ... } or { "id": ..., "urls": [...] }.
const DEFAULT_LISTS = [
  {
    id: "easylist",
    urls: [
      "https://easylist.to/easylist/easylist.txt",
      "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist/easylist.txt",
    ],
  },
  {
    id: "easyprivacy",
    urls: [
      "https://easylist.to/easylist/easyprivacy.txt",
      "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist/easyprivacy.txt",
    ],
  },
  {
    id: "ublock",
    urls: [
      "https://ublockorigin.github.io/uAssets/filters/filters.min.txt",
      "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt",
      "https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssets@master/filters/filters.txt",
    ],
  },
];

const DEFAULTS = {
  tabsMode: "all", // regular tabs: "all" | "list" (specific list only) | "off"
  dockApps: true, // block ads in dock apps
  useExceptions: false, // skip tabs on sites in the exception list
  specificList: "[]", // JSON array of sites
  exceptionList: "[]", // JSON array of sites
  cosmetic: true, // also hide ad elements on the page
  blockedTotal: 0, // the counter in the menu
  listsUpdated: "0", // when the lists were last downloaded (ms)
  listUrls: "", // optional JSON array replacing DEFAULT_LISTS
  scriptlets: true, // run uBlock-style scriptlets (+js rules) in pages
  csp: true, // apply $csp filter rules (Content-Security-Policy added to pages and frames); needs a wasm built with csp()
  stubs: false, // answer blocked scripts/images that have a redirect rule with a harmless stand-in instead of blocking them (keeps more sites working, but a tester sees the script as "loaded")
  extraSig: "", // fingerprint of the built-in extra list and custom.txt the engine was built with
  allowWasm: true, // see allowWasmInBrowserCode()
  debug: false, // log a summary of what the blocker did every 30 seconds
};

// ---- Settings ---------------------------------------------------------------

const prefs = {
  get(key) {
    const fallback = DEFAULTS[key];
    const name = PREF_BRANCH + key;
    try {
      if (typeof fallback === "boolean") {
        return Services.prefs.getBoolPref(name, fallback);
      }
      if (typeof fallback === "number") {
        return Services.prefs.getIntPref(name, fallback);
      }
      return Services.prefs.getStringPref(name, fallback);
    } catch (e) {
      return fallback;
    }
  },

  set(key, value) {
    const name = PREF_BRANCH + key;
    if (typeof DEFAULTS[key] === "boolean") {
      Services.prefs.setBoolPref(name, !!value);
    } else if (typeof DEFAULTS[key] === "number") {
      Services.prefs.setIntPref(name, value);
    } else {
      Services.prefs.setStringPref(name, String(value));
    }
  },

  list(key) {
    try {
      const value = JSON.parse(this.get(key));
      return Array.isArray(value) ? value.filter(s => typeof s === "string") : [];
    } catch (e) {
      return [];
    }
  },

  setList(key, sites) {
    this.set(key, JSON.stringify(sites));
  },
};

// "https://www.Example.com/a?b" -> "example.com"; "" when not a site name.
export function normalizeSite(text) {
  let s = String(text || "").trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.replace(/[/?#].*$/, "");
  s = s.replace(/^[^@]*@/, "");
  s = s.replace(/:\d+$/, "");
  s = s.replace(/^(\*\.|www\.)/, "");
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s) ? s : "";
}

// A list entry covers the site itself and all of its subdomains.
export function siteInList(host, list) {
  return !!host && list.some(site => host === site || host.endsWith("." + site));
}

// Lists in "hosts" format (`0.0.0.0 ads.example.com`) become network rules
// (`||ads.example.com^`); every other line is left as it is, so a list can mix
// both formats.
export function hostsToFilters(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:0\.0\.0\.0|127\.0\.0\.1)\s+([^\s#]+)/.exec(raw);
    if (!m) {
      out.push(raw);
      continue;
    }
    const host = m[1].toLowerCase();
    if (/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(host) && host !== "localhost" && host.includes(".")) {
      out.push(`||${host}^`);
    }
  }
  return out.join("\n");
}

const hashText = text => {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
};

// The lists that ship with Dockdragon (adblock_extra.txt) and your own
// (<profile>/dockdragon-adblock/custom.txt, hosts or Adblock format), added to
// the downloaded ones. `sig` changes when either changes, so the engine gets
// rebuilt.
async function extraLists() {
  const texts = [];
  const parts = [];
  try {
    const builtIn = await (await fetchApi()(EXTRA_URL)).text();
    texts.push(hostsToFilters(builtIn));
    parts.push(`b${builtIn.length}:${hashText(builtIn)}`);
  } catch (e) {
    noteError("built-in extra list", e);
  }
  try {
    const path = PathUtils.join(dataDir(), "custom.txt");
    if (await IOUtils.exists(path)) {
      const custom = await IOUtils.readUTF8(path);
      texts.push(hostsToFilters(custom));
      parts.push(`c${custom.length}:${hashText(custom)}`);
    }
  } catch (e) {
    noteError("custom.txt", e);
  }
  return { texts, sig: parts.join("|") };
}

// The settings as the request observer needs them, kept in memory (the
// observer runs for every request). Refreshed whenever a pref changes.
let cfg = null;

function readConfig() {
  cfg = {
    tabsMode: prefs.get("tabsMode"),
    dockApps: prefs.get("dockApps"),
    useExceptions: prefs.get("useExceptions"),
    specific: prefs.list("specificList"),
    exceptions: prefs.list("exceptionList"),
    cosmetic: prefs.get("cosmetic"),
    scriptlets: prefs.get("scriptlets"),
    stubs: prefs.get("stubs"),
    csp: prefs.get("csp"),
  };
}

const prefObserver = {
  observe(subject, topic, data) {
    if (data !== PREF_BRANCH + "blockedTotal" && data !== PREF_BRANCH + "listsUpdated") {
      readConfig();
    }
  },
};

// Should this tab be filtered? Dock apps and regular tabs are separate: dock
// apps only follow "Block ads on dock apps", tabs only follow the tab
// settings and lists.
function inScope(tab, host) {
  // tab is null for a request from a worker that no tab could be found for:
  // the tab rules apply, by the address of the page that owns the worker.
  if (tab?.hasAttribute(DOCK_ATTR)) {
    return cfg.dockApps;
  }
  if (cfg.tabsMode === "off") {
    return !tab && cfg.dockApps;
  }
  const site = normalizeSite(host);
  if (cfg.tabsMode === "list" && !siteInList(site, cfg.specific)) {
    return false;
  }
  if (cfg.useExceptions && siteInList(site, cfg.exceptions)) {
    return false;
  }
  return true;
}

// ---- The engine and the filter lists ------------------------------------------

let engine = null; // AdBlockEngine, or null while there is none
let engineGen = 0; // changes whenever the engine is replaced (lets pages drop cached cosmetic data)
let status = "starting"; // "starting" | "ready" | "error"
let wasmBytes = null;
let resourcesJson = null; // redirect stubs and scriptlets, loaded once
let resourcesState = "not loaded";
let updating = false;
let blocked = 0; // the counter, saved to prefs now and then
let blockedSaved = 0;
let errors = 0; // consecutive failures of the request observer
let problem = ""; // what the menu shows when something is wrong
let lastError = ""; // the most recent error, for the status report
let wasmState = "not tried yet"; // for the status report
let selfTest = "not run yet"; // for the status report
let retryTimer = 0;
let retryStep = 0;

// What the request observer has been doing: if nothing is blocked, this says
// where requests stop (see the pref `debug`).
const diag = {
  viaWorker: 0, // requests of workers, found by their principal
  seen: 0,
  noType: 0,
  noPage: 0, // total of the four reasons below
  noBrowser: 0, // no <browser> found for the request (not a tab's page?)
  noTab: 0, // a <browser> that is not a tab
  notWeb: 0, // the page is not http(s)
  viaBc: 0, // tab found through loadInfo.browsingContext
  viaCtx: 0, // tab found through the channel's load context
  outOfScope: 0,
  checked: 0,
  blocked: 0,
  stubbed: 0, // blocked requests answered with a harmless stand-in (data: URL)
  rewritten: 0, // requests sent on without their tracking parameters
  errors: 0,
};

const dataDir = () => PathUtils.join(PathUtils.profileDir, DATA_DIR_NAME);
const listFile = id => PathUtils.join(dataDir(), `list-${id}.txt`);
const engineFile = () => PathUtils.join(dataDir(), "engine.dat");

function wasmApi() {
  return globalThis.WebAssembly ?? Services.appShell.hiddenDOMWindow.WebAssembly;
}

function fetchApi() {
  if (globalThis.fetch) {
    return globalThis.fetch.bind(globalThis);
  }
  const hidden = Services.appShell.hiddenDOMWindow;
  return hidden.fetch.bind(hidden);
}

function configuredLists() {
  try {
    const custom = JSON.parse(prefs.get("listUrls") || "null");
    if (Array.isArray(custom) && custom.length) {
      return custom
        .map(l => ({ id: l?.id, urls: [].concat(l?.urls ?? l?.url ?? []) }))
        .filter(l => /^[a-z0-9_-]+$/i.test(l.id) && l.urls.every(u => /^https:\/\//.test(u)))
        .filter(l => l.urls.length);
    }
  } catch (e) {
    // fall back to the built-in lists
  }
  return DEFAULT_LISTS;
}

// Firefox refuses eval() and WebAssembly in its own (system principal) code
// unless the file is on a short allowlist, as a protection against injected
// code (nsContentSecurityUtils::IsEvalAllowed). This turns that protection
// off by default value of one pref, for the current session only: the pref
// `security.allow_eval_with_system_principal` (never saved in the profile,
// and not touched at all when Firefox already allows our wasm).
//
// Stricter alternative: leave this pref alone (dockdragon.adblock.allowWasm =
// false) and instead add "resource:///modules/dockdragon/AdBlockEngine.sys.mjs"
// to `evalAllowlist` in dom/security/nsContentSecurityUtils.cpp.
function allowWasmInBrowserCode(persist) {
  if (!prefs.get("allowWasm")) {
    return false;
  }
  const name = "security.allow_eval_with_system_principal";
  if (persist) {
    Services.prefs.setBoolPref(name, true); // saved in the profile
  } else {
    Services.prefs.getDefaultBranch("").setBoolPref(name, true); // this session only
  }
  return true;
}

async function newEngine() {
  if (!wasmBytes) {
    const res = await fetchApi()(WASM_URL);
    wasmBytes = await res.arrayBuffer();
  }
  const create = () => lazy.AdBlockEngine.create(wasmBytes, wasmApi());
  try {
    const created = await create();
    wasmState = "ok";
    return created;
  } catch (e) {
    noteError("WebAssembly", e);
    wasmState = "blocked by Firefox: " + e;
    if (!/CSP/i.test(String(e))) {
      throw e;
    }
  }
  // "...blocked by CSP": allow it for this session and try again; if Firefox
  // still refuses, save the permission in the profile and try once more.
  for (const persist of [false, true]) {
    if (!allowWasmInBrowserCode(persist)) {
      break;
    }
    try {
      const created = await create();
      wasmState = persist ? "ok (permission saved in profile)" : "ok (permission set for this session)";
      return created;
    } catch (e) {
      noteError("WebAssembly after enabling", e);
    }
  }
  throw new Error(wasmState);
}

async function readJson(path) {
  try {
    return JSON.parse(await IOUtils.readUTF8(path));
  } catch (e) {
    return null;
  }
}

// The redirect stubs and scriptlets are not part of the saved engine: every
// engine that is used for matching gets them here.
async function withResources(loaded) {
  try {
    if (!resourcesJson) {
      resourcesJson = await (await fetchApi()(RESOURCES_URL)).text();
    }
    loaded.useResources(resourcesJson);
    resourcesState = "loaded";
  } catch (e) {
    resourcesState = "FAILED: " + e;
    noteError("resources", e);
  }
  return loaded;
}

// Loads the engine saved by the last rebuild (fast: tens of milliseconds).
async function loadSavedEngine() {
  if (!(await IOUtils.exists(engineFile()))) {
    return false;
  }
  const loaded = await newEngine();
  loaded.deserialize(await IOUtils.read(engineFile()));
  engine = await withResources(loaded);
  engineGen++;
  runSelfTest();
  return true;
}

// Builds the engine from the downloaded lists. The lists are parsed in a
// throwaway wasm instance (parsing needs a lot of memory) and the engine is
// reloaded into a fresh one, so the browser only keeps the compact result.
async function rebuild() {
  await IOUtils.makeDirectory(dataDir(), { ignoreExisting: true });
  const texts = [];
  for (const { id } of configuredLists()) {
    try {
      texts.push(await IOUtils.readUTF8(listFile(id)));
    } catch (e) {
      // list not downloaded (yet)
    }
  }
  const extras = await extraLists();
  texts.push(...extras.texts);
  if (!texts.length) {
    return false;
  }
  const builder = await newEngine();
  builder.load(texts);
  const data = builder.serialize();
  await IOUtils.write(engineFile(), data, { tmpPath: engineFile() + ".tmp" });
  const fresh = await newEngine();
  fresh.deserialize(data);
  engine = await withResources(fresh);
  engineGen++;
  prefs.set("extraSig", extras.sig);
  runSelfTest();
  return true;
}

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90 * 1000);
  try {
    const res = await fetchApi()(url, {
      signal: controller.signal,
      cache: "no-store",
      credentials: "omit",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Downloads the lists, then rebuilds the engine. A list that cannot be
// downloaded from any of its addresses keeps its previous copy.
async function updateLists() {
  if (updating) {
    return;
  }
  updating = true;
  try {
    await IOUtils.makeDirectory(dataDir(), { ignoreExisting: true });
    let fetched = 0;
    const failed = [];
    for (const { id, urls } of configuredLists()) {
      let done = false;
      for (const url of urls) {
        try {
          const text = await fetchText(url);
          if (text.length < 1000) {
            throw new Error("list looks empty");
          }
          await IOUtils.writeUTF8(listFile(id), text, {
            tmpPath: listFile(id) + ".tmp",
          });
          fetched++;
          done = true;
          break;
        } catch (e) {
          console.warn(`[Dockdragon] ad blocker: could not get list ${id} from ${url}`, e);
        }
      }
      if (!done) {
        failed.push(id);
      }
    }
    if (fetched || !engine) {
      if (await rebuild()) {
        status = "ready";
        errors = 0;
        problem = "";
        if (fetched) {
          prefs.set("listsUpdated", String(Date.now()));
        }
      } else {
        problem = "no filter lists could be downloaded";
      }
    }
    if (failed.length) {
      console.warn(`[Dockdragon] ad blocker: lists not updated: ${failed.join(", ")}`);
    }
    scheduleRetry(!engine || failed.length > 0);
  } catch (e) {
    console.error("[Dockdragon] ad blocker: list update failed", e);
    noteError("list update", e);
    problem = "filter lists could not be built";
    if (!engine) {
      status = "error";
    }
    scheduleRetry(true);
  } finally {
    updating = false;
  }
}

// After a failed update, try again soon (2, 10, then every 30 minutes).
function scheduleRetry(needed) {
  clearTimeout(retryTimer);
  if (!needed) {
    retryStep = 0;
    return;
  }
  const delay = [2, 10, 30][Math.min(retryStep++, 2)] * 60 * 1000;
  retryTimer = setTimeout(() => updateLists(), delay);
}

function updateDue() {
  return !engine || Date.now() - Number(prefs.get("listsUpdated")) > UPDATE_AFTER_MS;
}

async function start() {
  try {
    if (await loadSavedEngine()) {
      status = "ready";
      // The built-in extra list or custom.txt changed since the engine was built.
      if ((await extraLists()).sig !== prefs.get("extraSig")) {
        await rebuild();
      }
    } else if (await rebuild()) {
      status = "ready";
    }
  } catch (e) {
    console.warn("[Dockdragon] ad blocker: saved engine not usable, rebuilding", e);
    noteError("loading the saved engine", e);
    engine = null;
    try {
      if (await rebuild()) {
        status = "ready";
      }
    } catch (e2) {
      console.error("[Dockdragon] ad blocker: engine unavailable", e2);
      status = "error";
      problem = "the filter engine could not start";
    }
  }
  if (updateDue()) {
    await updateLists();
  }
}

function noteError(where, e) {
  lastError = `${where}: ${e}`;
}

// Checks that the loaded engine really blocks a well known ad address.
function runSelfTest() {
  try {
    const blockedAd = engine.check(
      "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
      "https://example.com/",
      "script"
    );
    selfTest = blockedAd
      ? "ok (blocks a test ad address)"
      : "FAILED: the engine did not block a well known ad address (filter lists empty?)";
  } catch (e) {
    selfTest = "FAILED: " + e;
    noteError("self-test", e);
  }
}

function switchOff(reason, error) {
  console.error(`[Dockdragon] ad blocker switched off: ${reason}`, error);
  engine = null;
  status = "error";
  problem = reason;
}

// ---- Blocking requests ------------------------------------------------------

const T = Ci.nsIContentPolicy;
const REQUEST_TYPES = new Map(
  [
    [T.TYPE_SCRIPT, "script"],
    [T.TYPE_IMAGE, "image"],
    [T.TYPE_IMAGESET, "image"],
    [T.TYPE_STYLESHEET, "stylesheet"],
    [T.TYPE_OBJECT, "object"],
    [T.TYPE_OBJECT_SUBREQUEST, "object"],
    [T.TYPE_SUBDOCUMENT, "subdocument"],
    [T.TYPE_PING, "ping"],
    [T.TYPE_BEACON, "ping"],
    [T.TYPE_XMLHTTPREQUEST, "xmlhttprequest"],
    [T.TYPE_FETCH, "xmlhttprequest"],
    [T.TYPE_FONT, "font"],
    [T.TYPE_MEDIA, "media"],
    [T.TYPE_WEBSOCKET, "websocket"],
    [T.TYPE_OTHER, "other"],
    [T.TYPE_DOCUMENT, "document"], // only ever used to clean tracking parameters
  ].filter(([code]) => code !== undefined)
);

// The <browser> a request belongs to. Two ways, the second being what
// Firefox's own webRequest code (ChannelWrapper::GetBrowserElement) does.
function browserOf(channel, loadInfo) {
  let top = null;
  try {
    top = loadInfo.browsingContext?.top ?? null;
    const browser = top?.embedderElement;
    if (browser) {
      diag.viaBc++;
      return { browser, top };
    }
  } catch (e) {
    // try the other way
  }
  try {
    const sources = [
      loadInfo.workerAssociatedBrowsingContext,
      channel.notificationCallbacks?.getInterface(Ci.nsILoadContext),
      channel.loadGroup?.notificationCallbacks?.getInterface(Ci.nsILoadContext),
    ];
    for (const ctx of sources) {
      const browser = ctx?.topFrameElement;
      if (browser) {
        diag.viaCtx++;
        return { browser, top: browser.browsingContext ?? top };
      }
    }
  } catch (e) {
    // no load context
  }
  return null;
}

// The tab a request belongs to, and the address of the page in it. Requests
// that do not come from a web page in a tab (the browser's own, extensions)
// give null and are never touched.
function pageOf(channel, loadInfo) {
  const found = browserOf(channel, loadInfo);
  if (!found) {
    diag.noBrowser++;
    return null;
  }
  const { browser, top } = found;
  const gBrowser = (browser.ownerGlobal ?? browser.ownerDocument?.defaultView)?.gBrowser;
  let tab = gBrowser?.getTabForBrowser?.(browser) ?? null;
  if (!tab && gBrowser?.tabs) {
    tab = Array.from(gBrowser.tabs).find(t => t.linkedBrowser === browser) ?? null;
  }
  if (!tab) {
    diag.noTab++;
    return null;
  }
  const uri = top?.currentWindowGlobal?.documentURI ?? browser.currentURI;
  if (!uri || !(uri.schemeIs("http") || uri.schemeIs("https"))) {
    diag.notWeb++;
    return null;
  }
  return { tab, uri };
}

// Requests made by a worker (a Worker, SharedWorker or service worker) are
// not always tied to a tab: Firefox only says which page started a dedicated
// worker. Without this they would go through unfiltered. The page that owns
// the worker is found from the request's principal (its web address); the
// browser's own requests and extensions' have other principals and are left
// alone, and so is anything that belongs to a page (that is pageOf's job).
function pageOfWorker(channel, loadInfo) {
  try {
    if (loadInfo.browsingContext) {
      return null;
    }
    const principal = loadInfo.triggeringPrincipal;
    if (!principal?.isContentPrincipal) {
      return null;
    }
    const uri = principal.URI ?? Services.io.newURI(principal.originNoSuffix);
    if (!uri || !(uri.schemeIs("http") || uri.schemeIs("https"))) {
      return null;
    }
    diag.viaWorker++;
    return { tab: null, uri };
  } catch (e) {
    return null;
  }
}

// For a page being loaded (a navigation): the tab it loads in, and the page
// itself as "the page", so first-party rules apply.
function pageOfNavigation(channel, loadInfo) {
  const found = browserOf(channel, loadInfo);
  if (!found) {
    diag.noBrowser++;
    return null;
  }
  const { browser } = found;
  const gBrowser = (browser.ownerGlobal ?? browser.ownerDocument?.defaultView)?.gBrowser;
  const tab = gBrowser?.getTabForBrowser?.(browser) ?? null;
  const uri = channel.URI;
  if (!tab || !(uri.schemeIs("http") || uri.schemeIs("https"))) {
    diag.noTab += tab ? 0 : 1;
    return null;
  }
  return { tab, uri };
}

// The same for a browsing context (the page actor has no channel).
function pageOfBrowsingContext(browsingContext) {
  const top = browsingContext?.top;
  const browser = top?.embedderElement;
  const gBrowser = (browser?.ownerGlobal ?? browser?.ownerDocument?.defaultView)?.gBrowser;
  const tab = browser && (gBrowser?.getTabForBrowser?.(browser) ?? null);
  const uri = top?.currentWindowGlobal?.documentURI ?? browser?.currentURI;
  if (!tab || !uri || !(uri.schemeIs("http") || uri.schemeIs("https"))) {
    return null;
  }
  return { tab, uri };
}

// When a request is blocked, the element that made it (a banner image, an
// ad frame, a Flash <object>/<embed>) would stay on the page as an empty box.
// The page actor hides those elements. Messages are batched per page.
const COLLAPSE_TYPES = new Set(["image", "subdocument", "object", "media"]);
const pendingCollapse = new Map(); // browsing context id -> { bc, urls, timer }

function queueCollapse(bc, url) {
  if (!bc) {
    return;
  }
  let entry = pendingCollapse.get(bc.id);
  if (!entry) {
    entry = { bc, urls: new Set(), timer: 0 };
    pendingCollapse.set(bc.id, entry);
  }
  entry.urls.add(url);
  if (!entry.timer) {
    entry.timer = setTimeout(() => {
      pendingCollapse.delete(bc.id);
      try {
        bc.currentWindowGlobal
          ?.getActor(ACTOR)
          ?.sendAsyncMessage("Collapse", { urls: Array.from(entry.urls) });
      } catch (e) {
        // the page is gone
      }
    }, 120);
  }
}

// Stand a blocked request in with something harmless, or send it on to a
// cleaned address. A redirect Firefox refuses just fails the request, which
// is what blocking would have done anyway.
function redirect(channel, address) {
  channel.redirectTo(Services.io.newURI(address));
}

function onRequest(subject) {
  const current = engine;
  if (!current) {
    return;
  }
  diag.seen++;
  try {
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    const loadInfo = channel.loadInfo;
    const type = loadInfo && REQUEST_TYPES.get(loadInfo.externalContentPolicyType);
    if (!type) {
      diag.noType++;
      return;
    }
    const isPage = type === "document";
    // A page itself is never blocked: its tab is found from the request and
    // the address being loaded decides the settings; only cleaning applies.
    let page = isPage ? pageOfNavigation(channel, loadInfo) : pageOf(channel, loadInfo);
    if (!page && !isPage) {
      page = pageOfWorker(channel, loadInfo);
    }
    if (!page) {
      diag.noPage++;
      return;
    }
    if (!inScope(page.tab, page.uri.host)) {
      diag.outOfScope++;
      return;
    }
    diag.checked++;
    const decision = current.decide(channel.URI.spec, page.uri.spec, type);
    switch (decision.action) {
      case "block":
        if (!isPage) {
          blocked++;
          diag.blocked++;
          channel.cancel(Cr.NS_ERROR_ABORT);
          if (cfg.cosmetic && COLLAPSE_TYPES.has(type)) {
            queueCollapse(loadInfo.browsingContext, channel.URI.spec);
          }
        }
        break;
      case "stub":
        if (!isPage) {
          blocked++;
          diag.blocked++;
          if (cfg.stubs) {
            diag.stubbed++;
            try {
              redirect(channel, decision.value);
            } catch (e) {
              channel.cancel(Cr.NS_ERROR_ABORT);
            }
          } else {
            channel.cancel(Cr.NS_ERROR_ABORT);
            if (cfg.cosmetic && COLLAPSE_TYPES.has(type)) {
              queueCollapse(loadInfo.browsingContext, channel.URI.spec);
            }
          }
        }
        break;
      case "rewrite":
        diag.rewritten++;
        redirect(channel, decision.value);
        break;
    }
    errors = 0;
  } catch (e) {
    noteError("checking a request", e);
    if (diag.errors++ === 0) {
      console.error("[Dockdragon] ad blocker: error while checking a request", e);
    }
    if (++errors >= MAX_CONSECUTIVE_ERRORS) {
      switchOff("too many errors while checking requests", e);
    }
  }
}

const requestObserver = {
  observe(subject, topic) {
    if (topic === "http-on-modify-request") {
      onRequest(subject);
    }
  },
};

// ---- Hiding elements --------------------------------------------------------

// Firefox no longer runs Flash, so it never even asks for a .swf: a Flash
// banner is just an empty box that no blocked request can collapse. Hide them
// on every page the blocker handles.
const FLASH_CSS =
  'object[type*="shockwave" i],embed[type*="shockwave" i],object[data*=".swf" i],' +
  'embed[src*=".swf" i],object[classid*="D27CDB6E" i]{display:none!important}';

const MAX_HIDDEN_SELECTORS = 6000;
const MAX_NAMES_PER_QUERY = 5000;

const toCss = selectors =>
  selectors
    .filter(selector => typeof selector === "string" && !/[{}]/.test(selector))
    .map(selector => `${selector}{display:none!important}`)
    .join("\n");

// What to hide on a page, as CSS (one rule per selector, so that a selector
// this browser does not understand cannot spoil the others), plus what the
// page needs to ask for the generic rules: `generic` (are they allowed) and
// `exceptions`. null when the page is not to be filtered.
function cosmeticFor(browsingContext, url) {
  const current = engine;
  if (!current || !cfg.cosmetic || !/^https?:/.test(url || "")) {
    return null;
  }
  try {
    const page = pageOfBrowsingContext(browsingContext);
    if (!page || !inScope(page.tab, page.uri.host)) {
      return null;
    }
    const res = current.cosmetic(url);
    const css = [FLASH_CSS, toCss((res.hide_selectors || []).slice(0, MAX_HIDDEN_SELECTORS))];
    // adblock-rust 0.13 reports `:style()` rules, and everything else that needs
    // more than a plain hide, in `procedural_actions` as JSON strings. Those
    // that are plain CSS become rules here; the others (:has-text, :upward,
    // :xpath, :remove...) go to the page, where AdBlockProcedural runs them.
    const procedural = [];
    for (const item of res.procedural_actions || []) {
      try {
        const rule = JSON.parse(item);
        const [first] = rule.selector || [];
        const plain = rule.selector?.length === 1 && first?.type === "css-selector";
        const style = !plain
          ? null
          : rule.action?.type === "style"
            ? String(rule.action.arg || "")
            : !rule.action
              ? "display:none!important"
              : null;
        if (style !== null) {
          if (!/[{}]/.test(first.arg + style)) {
            css.push(`${first.arg}{${style.replace(/;?\s*$/, "")}}`);
          }
        } else if (procedural.length < 3000) {
          procedural.push(item);
        }
      } catch (e) {
        // a rule this code does not understand is skipped
      }
    }
    return {
      css: css.filter(Boolean).join("\n"),
      generic: !res.generichide,
      exceptions: res.exceptions || [],
      script: cfg.scriptlets ? res.injected_script || "" : "",
      procedural,
      gen: engineGen,
    };
  } catch (e) {
    return null;
  }
}

const cosmeticCss = (browsingContext, url) => cosmeticFor(browsingContext, url)?.css ?? "";

// Hiding rules for class names and ids that appeared on a page.
function genericCss(browsingContext, url, classes, ids, exceptions) {
  const current = engine;
  if (!current || !cfg.cosmetic || !/^https?:/.test(url || "")) {
    return "";
  }
  try {
    const page = pageOfBrowsingContext(browsingContext);
    if (!page || !inScope(page.tab, page.uri.host)) {
      return "";
    }
    const clean = list =>
      (Array.isArray(list) ? list : [])
        .filter(item => typeof item === "string" && item && !/\s/.test(item))
        .slice(0, MAX_NAMES_PER_QUERY);
    return toCss(
      current.hiddenSelectors(clean(classes), clean(ids), clean(exceptions))
    );
  } catch (e) {
    return "";
  }
}

function registerActor() {
  try {
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: {
        esModuleURI: "resource:///modules/dockdragon/AdBlockParent.sys.mjs",
      },
      child: {
        esModuleURI: "resource:///modules/dockdragon/AdBlockChild.sys.mjs",
        events: { DOMDocElementInserted: {}, DOMContentLoaded: {} },
      },
      allFrames: true,
      matches: ["http://*/*", "https://*/*"],
    });
  } catch (e) {
    if (!/already/i.test(String(e))) {
      console.error("[Dockdragon] ad blocker: could not register the page actor", e);
    }
  }
}

// ---- Menu -------------------------------------------------------------------

const SHIELD =
  "<path d='M8 1.8l5 1.9v3.6c0 3.1-2.1 5.5-5 6.9-2.9-1.4-5-3.8-5-6.9V3.7z' fill='none' stroke='currentColor' stroke-width='1.4' stroke-linejoin='round'/><path d='M5.6 8l1.7 1.7L10.6 6.3' fill='none' stroke='currentColor' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/>";

// True when the menu's text is light (a dark menu). Reads the colour of a real
// menu item, the same way the dock's own icons do: the popup element itself
// can have a different colour than its labels in some themes, which used to
// paint these icons black on a white-text menu.
function menuTextIsLight(win, popup) {
  const sample = popup.querySelector("menuitem:not([disabled]), menu:not([disabled])");
  for (const node of [sample, popup]) {
    if (!node) {
      continue;
    }
    const css = win.getComputedStyle(node).color;
    const n = String(css).match(/[\d.]+/g)?.map(Number);
    if (!n || n.length < 3) {
      continue;
    }
    const k = /^color\(/.test(css) ? 255 : 1; // color(srgb 1 1 1) is 0 to 1
    if (n.length > 3 && n[3] < 0.5) {
      continue; // transparent: not the text colour
    }
    return 0.299 * n[0] * k + 0.587 * n[1] * k + 0.114 * n[2] * k > 128;
  }
  return true;
}

function paintShield(win, node, popup) {
  const color = menuTextIsLight(win, popup) ? "#ffffff" : "#000000";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' color='${color}'>${SHIELD}</svg>`;
  const uri = "data:image/svg+xml," + encodeURIComponent(svg);
  if (node.getAttribute("image") !== uri) {
    node.setAttribute("image", uri);
  }
}

// The site on screen, for the "add to list" items. A dock app is not a
// regular tab, so it has none.
function currentSite(win) {
  const tab = win.gBrowser.selectedTab;
  if (tab.hasAttribute(DOCK_ATTR)) {
    return "";
  }
  try {
    const uri = tab.linkedBrowser.currentURI;
    return uri.schemeIs("http") || uri.schemeIs("https") ? normalizeSite(uri.host) : "";
  } catch (e) {
    return "";
  }
}

const editSites = (...args) =>
  ChromeUtils.importESModule(
    "resource:///modules/dockdragon/SiteListDialog.sys.mjs"
  ).editSites(...args);

// Everything about the blocker's state in one piece of text.
async function statusReport() {
  const lines = [];
  lines.push(`Engine: ${engine ? "loaded" : "NOT loaded"} (${status}${problem ? ": " + problem : ""})`);
  lines.push(`WebAssembly: ${wasmState}`);
  try {
    lines.push(
      `Firefox permission pref (security.allow_eval_with_system_principal): ${Services.prefs.getBoolPref("security.allow_eval_with_system_principal")}`
    );
  } catch (e) {
    // pref missing
  }
  lines.push(`Self-test: ${selfTest}`);
  lines.push(`Redirect stubs and scriptlets: ${resourcesState}`);
  for (const { id } of configuredLists()) {
    try {
      const info = await IOUtils.stat(listFile(id));
      lines.push(`List ${id}: ${(info.size / 1048576).toFixed(1)} MB`);
    } catch (e) {
      lines.push(`List ${id}: not downloaded`);
    }
  }
  const updated = Number(prefs.get("listsUpdated"));
  lines.push(`Lists updated: ${updated ? new Date(updated).toLocaleString() : "never"}`);
  lines.push(
    `Settings: tabs=${cfg?.tabsMode} dockApps=${cfg?.dockApps} exceptions=${cfg?.useExceptions} hideElements=${cfg?.cosmetic}`
  );
  lines.push(
    `Requests: seen ${diag.seen}, skipped (not a sub-request) ${diag.noType}, not matched to a tab ${diag.noPage} (no browser ${diag.noBrowser}, not a tab ${diag.noTab}, not http(s) ${diag.notWeb}), outside your settings ${diag.outOfScope}, checked ${diag.checked}, blocked ${diag.blocked}, stubbed ${diag.stubbed}, cleaned ${diag.rewritten}, policies added ${diag.cspApplied ?? 0}, errors ${diag.errors}. Tab found via browsing context ${diag.viaBc}, via load context ${diag.viaCtx}, worker requests matched by page address ${diag.viaWorker}`
  );
  if (lastError) {
    lines.push(`Last error: ${lastError}`);
  }
  return lines.join("\n");
}

let started = false;
let timers = [];
let cspObserver = null;

// $csp rules (AdBlockCsp.sys.mjs). Its own file and its own try/catch: if it
// fails to load, the rest of the blocker is not affected.
function startCsp() {
  try {
    const { makeCspObserver } = ChromeUtils.importESModule(
      "resource:///modules/dockdragon/AdBlockCsp.sys.mjs"
    );
    cspObserver = makeCspObserver({
      getEngine: () => engine,
      enabled: () => !!cfg?.csp,
      scopeOf(channel, loadInfo, isPage) {
        const page = isPage ? pageOfNavigation(channel, loadInfo) : pageOf(channel, loadInfo);
        return page && inScope(page.tab, page.uri.host) ? page : null;
      },
      onApplied() {
        diag.cspApplied = (diag.cspApplied ?? 0) + 1;
      },
      onError(e) {
        noteError("adding a content security policy", e);
      },
    });
    Services.obs.addObserver(cspObserver, "http-on-examine-response");
  } catch (e) {
    cspObserver = null;
    console.error("[Dockdragon] ad blocker: $csp support unavailable", e);
  }
}

export const AdBlock = {
  // Starts everything (once). Called when the menu is built at start-up.
  init() {
    if (started) {
      return;
    }
    started = true;
    try {
      readConfig();
      blocked = blockedSaved = prefs.get("blockedTotal");
      Services.prefs.addObserver(PREF_BRANCH, prefObserver);
      Services.obs.addObserver(requestObserver, "http-on-modify-request");
      startCsp();
      registerActor();

      const save = () => {
        if (blocked !== blockedSaved) {
          blockedSaved = blocked;
          prefs.set("blockedTotal", blocked);
        }
      };
      const quit = {
        observe() {
          save();
          timers.forEach(clearInterval);
          Services.obs.removeObserver(requestObserver, "http-on-modify-request");
          if (cspObserver) {
            Services.obs.removeObserver(cspObserver, "http-on-examine-response");
          }
          Services.obs.removeObserver(quit, "quit-application-granted");
        },
      };
      Services.obs.addObserver(quit, "quit-application-granted");
      timers = [
        setInterval(save, 30 * 1000),
        setInterval(() => {
          if (prefs.get("debug")) {
            console.log(
              `[Dockdragon] ad blocker: status=${status} engine=${!!engine} ` +
                JSON.stringify(diag)
            );
          }
        }, 30 * 1000),
        setInterval(() => {
          if (status !== "error" && updateDue()) {
            updateLists();
          }
        }, CHECK_EVERY_MS),
      ];
      start().catch(e => switchOff("could not start", e));
      console.log("[Dockdragon] ad blocker started");
    } catch (e) {
      switchOff("could not start", e);
    }
  },

  // For AdBlockParent.
  cosmeticCss,
  cosmeticFor,
  genericCss,

  // The text of "Ad blocker status".
  statusReport,

  // Builds the "Ad blocker" submenu for the dock options menu `popup`.
  // Features.sys.mjs puts it in place.
  createMenu(win, popup) {
    this.init();
    const doc = win.document;
    const xul = (tag, attrs = {}) => {
      const node = doc.createXULElement(tag);
      for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute(key, value);
      }
      return node;
    };
    const submenu = xul("menu", { label: "Ad Blocker", class: "menu-iconic" });
    const sub = xul("menupopup");
    submenu.append(sub);

    const counter = xul("menuitem", { label: "", disabled: "true" });
    sub.append(counter, xul("menuseparator"));

    const refreshers = [];
    const tick = (label, isOn, onCommand) => {
      const item = xul("menuitem", { type: "checkbox", autocheck: "false", label });
      item.addEventListener("command", onCommand);
      refreshers.push(() => item.toggleAttribute("checked", isOn()));
      sub.append(item);
    };
    const plain = (label, onCommand) => {
      const item = xul("menuitem", { label });
      item.addEventListener("command", onCommand);
      sub.append(item);
      return item;
    };
    const setMode = mode => () =>
      prefs.set("tabsMode", prefs.get("tabsMode") === mode ? "off" : mode);

    tick("Block ads on all tabs", () => prefs.get("tabsMode") === "all", setMode("all"));
    tick(
      "Block ads on tabs in specific list only",
      () => prefs.get("tabsMode") === "list",
      setMode("list")
    );
    tick(
      "Block ads on dock apps",
      () => prefs.get("dockApps"),
      () => prefs.set("dockApps", !prefs.get("dockApps"))
    );
    tick(
      "Ignore tabs in exception list",
      () => prefs.get("useExceptions"),
      () => prefs.set("useExceptions", !prefs.get("useExceptions"))
    );
    sub.append(xul("menuseparator"));

    // "Add example.com to specific list" turns into "Remove ..." when it is
    // already there. The site is the one on screen.
    const siteToggle = listKey => () => {
      const site = currentSite(win);
      if (!site) {
        return;
      }
      const list = prefs.list(listKey);
      const index = list.indexOf(site);
      if (index >= 0) {
        list.splice(index, 1);
      } else {
        list.push(site);
      }
      prefs.setList(listKey, list);
    };
    const edit = (title, help, listKey) => async () => {
      const list = await editSites(win, title, help, prefs.list(listKey));
      if (list) {
        prefs.setList(listKey, list);
      }
    };

    const specificToggle = plain("", siteToggle("specificList"));
    plain(
      "Edit specific list",
      edit(
        "Ad Blocker Specific List",
        "Ads are blocked on these sites when \"tabs in specific list only\" is on. Subdomains are included.",
        "specificList"
      )
    );
    sub.append(xul("menuseparator"));
    const exceptionToggle = plain("", siteToggle("exceptionList"));
    plain(
      "Edit exception list",
      edit(
        "Ad Blocker Exception List",
        "Ads are never blocked on these sites while \"Ignore tabs in exception list\" is on. Subdomains are included.",
        "exceptionList"
      )
    );

    sub.append(xul("menuseparator"));
    plain("Ad blocker status", async () => {
      Services.prompt.alert(win, "Ad Blocker status", await statusReport());
    });

    sub.addEventListener("popupshowing", e => {
      if (e.target !== sub) {
        return;
      }
      for (const refresh of refreshers) {
        refresh();
      }
      counter.setAttribute(
        "label",
        status === "error"
          ? `Ad blocker unavailable${problem ? ": " + problem : ""}`
          : !engine
            ? updating
              ? "Ad blocker: downloading filter lists…"
              : `Ad blocker waiting for filter lists${problem ? " (" + problem + ")" : ""}`
            : `${blocked} ads blocked`
      );
      const site = currentSite(win);
      for (const [item, key, name] of [
        [specificToggle, "specificList", "specific list"],
        [exceptionToggle, "exceptionList", "exception list"],
      ]) {
        const label = site || "current site";
        const inList = !!site && prefs.list(key).includes(site);
        item.setAttribute(
          "label",
          inList ? `Remove ${label} from ${name}` : `Add ${label} to ${name}`
        );
        item.toggleAttribute("disabled", !site);
      }
    });

    const paint = e => {
      if (e.target === popup) {
        paintShield(win, submenu, popup);
      }
    };
    popup.addEventListener("popupshowing", paint);
    popup.addEventListener("popupshown", paint);

    return submenu;
  },
};
