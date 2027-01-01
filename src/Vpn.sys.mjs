// VPN through Tor.
//
// Sends the traffic of chosen tabs and dock apps through a Tor SOCKS5 proxy
// (the bundled tor, a tor you already run, Tor Browser, or any SOCKS5 server
// you add), the same way the ad blocker filters chosen tabs and dock apps.
//
// Standalone, like AdBlock.sys.mjs and PowerSleep.sys.mjs, so it survives
// rebases and cannot take anything else down:
//
//  - Hooks in the rest of Dockdragon: Features.sys.mjs calls createMenu() for
//    the dock options menu (inside try/catch), and DockdragonStartup calls
//    init() so routing is in place before the first page loads.
//  - It imports nothing from Dockdragon. A dock app's tab is recognised by the
//    `dockdragon-app` attribute AppTabs puts on it.
//  - Settings are prefs under `dockdragon.vpn.`; tor's data lives in
//    <profile>/dockdragon-vpn/. No Mozilla file is touched and no proxy pref is
//    changed: routing is done by a proxy filter that only handles the requests
//    that are in scope and leaves every other request exactly as it was.
//
// Fail closed: a request that is in scope is never sent directly. If Tor is not
// ready the request fails. A second observer (http-on-before-connect) cancels
// any in-scope request whose final proxy is not the VPN's, whatever the reason.
//
// Firefox pieces used: nsIProtocolProxyService.registerChannelFilter,
// the `http-on-before-connect` notification, loadInfo.browsingContext,
// gBrowser.getTabForBrowser, Subprocess, nsISocketTransportService (probing
// and tor's control port), PathUtils / IOUtils.

const { clearInterval, clearTimeout, setInterval, setTimeout } =
  ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

const PREF_BRANCH = "dockdragon.vpn.";
const DOCK_ATTR = "dockdragon-app";
const DIR_NAME = "dockdragon-vpn";
const LOOPBACK = "127.0.0.1";
const DEAD = { host: LOOPBACK, port: 1 }; // nothing listens there: used to fail closed
const LOCAL_TOR_PORT = 9050;
const LOCAL_TOR_CONTROL = 9051;
const BROWSER_TOR_PORT = 9150;
const BROWSER_TOR_CONTROL = 9151;
const MAX_RESTARTS = 3;
const MAX_LOG_LINES = 30;
const FILTER_POSITION = 1000; // after other filters, so the VPN has the last word

const DEFAULTS = {
  tabsMode: "list", // regular tabs: "all" | "list" (specific list only) | "off"
  dockApps: false, // route dock apps
  useExceptions: false, // skip tabs on sites in the exception list
  specificList: "[]", // JSON array of sites
  exceptionList: "[]", // JSON array of sites
  source: "builtin", // "builtin" | "local" | "browser" | "custom:host:port"
  servers: "[]", // JSON array of "host:port" (custom SOCKS5 servers)
  exitCountry: "", // two-letter code, "" = automatic
  torPath: "", // full path of tor(.exe); empty = look in the usual places
  disableWebRTC: false, // turn WebRTC off while the VPN is on (it can reveal your address)
  debug: false,
};

// Tor exit countries offered in the menu.
const COUNTRIES = [
  ["at", "Austria"], ["au", "Australia"], ["be", "Belgium"], ["bg", "Bulgaria"],
  ["br", "Brazil"], ["ca", "Canada"], ["ch", "Switzerland"], ["cl", "Chile"],
  ["cz", "Czechia"], ["de", "Germany"], ["dk", "Denmark"], ["ee", "Estonia"],
  ["es", "Spain"], ["fi", "Finland"], ["fr", "France"], ["gb", "United Kingdom"],
  ["gr", "Greece"], ["hk", "Hong Kong"], ["hr", "Croatia"], ["hu", "Hungary"],
  ["ie", "Ireland"], ["in", "India"], ["is", "Iceland"],
  ["it", "Italy"], ["jp", "Japan"], ["kr", "South Korea"], ["lt", "Lithuania"],
  ["lu", "Luxembourg"], ["lv", "Latvia"], ["md", "Moldova"], ["mx", "Mexico"],
  ["nl", "Netherlands"], ["no", "Norway"], ["nz", "New Zealand"], ["pl", "Poland"],
  ["pt", "Portugal"], ["ro", "Romania"], ["rs", "Serbia"], ["se", "Sweden"],
  ["sg", "Singapore"], ["sk", "Slovakia"], ["ua", "Ukraine"], ["us", "United States"],
  ["za", "South Africa"],
];

// ---- Settings ---------------------------------------------------------------

const prefs = {
  get(key) {
    const fallback = DEFAULTS[key];
    const name = PREF_BRANCH + key;
    try {
      if (typeof fallback === "boolean") {
        return Services.prefs.getBoolPref(name, fallback);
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

  setList(key, items) {
    this.set(key, JSON.stringify(items));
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

// "socks5://Proxy.example.com:1080" -> "proxy.example.com:1080"; "" when it is
// not host:port with a port from 1 to 65535.
export function normalizeServer(text) {
  let s = String(text || "").trim().toLowerCase();
  s = s.replace(/^socks5h?:\/\//, "").replace(/\/+$/, "");
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]*[a-z0-9])?):(\d{1,5})$/.exec(s);
  if (!m) {
    return "";
  }
  const port = Number(m[3]);
  return port >= 1 && port <= 65535 ? `${m[1]}:${port}` : "";
}

// Addresses that never go through Tor (Tor refuses them anyway): this
// computer, the home network, single-word intranet names.
export function isLocalHost(host) {
  const h = String(host || "").toLowerCase();
  if (!h || (!h.includes(".") && !h.includes(":"))) {
    return true;
  }
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) {
    return true;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 127 || a === 10 || a === 0 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254)
    );
  }
  if (h.includes(":")) {
    return h === "::1" || h === "::" || /^(fc|fd|fe[89ab])/.test(h);
  }
  return false;
}

// Should this request go through the VPN? isDock: true / false for a request
// of a dock app tab / regular tab, null for a worker no tab could be found for
// (the tab rules then apply by the address of the page that owns the worker).
export function inScope(cfg, isDock, host) {
  if (isDock === true) {
    return cfg.dockApps;
  }
  if (cfg.tabsMode === "off") {
    return isDock === null && cfg.dockApps;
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

let cfg = null;

function readConfig() {
  cfg = {
    tabsMode: prefs.get("tabsMode"),
    dockApps: prefs.get("dockApps"),
    useExceptions: prefs.get("useExceptions"),
    specific: prefs.list("specificList"),
    exceptions: prefs.list("exceptionList"),
    source: prefs.get("source"),
    exitCountry: prefs.get("exitCountry"),
  };
}

const wanted = () => !!cfg && (cfg.tabsMode !== "off" || cfg.dockApps);

// ---- State ------------------------------------------------------------------

let active = false; // the filter is registered
let started = false;
const diag = { seen: 0, routed: 0, errors: 0, guarded: 0 };
let lastError = "";

function noteError(where, e) {
  diag.errors++;
  lastError = `${where}: ${e?.message ?? e}`;
  console.error(`[Dockdragon] VPN: ${where}`, e);
}

const tor = {
  proc: null,
  gen: 0, // changes whenever a tor process is started or stopped on purpose
  state: "stopped", // "stopped" | "starting" | "connecting" | "connected" | "error"
  progress: 0,
  message: "",
  socksPort: 0,
  controlPort: 0,
  cookiePath: "",
  restarts: 0,
  log: [],
};

const probeState = { ok: false, at: 0 }; // for the local / custom sources

// Where traffic in scope goes right now. Nothing listening = fail closed.
function endpoint() {
  const source = cfg?.source ?? "builtin";
  if (source === "builtin") {
    return tor.socksPort ? { host: LOOPBACK, port: tor.socksPort } : DEAD;
  }
  if (source === "local") {
    return { host: LOOPBACK, port: LOCAL_TOR_PORT };
  }
  if (source === "browser") {
    return { host: LOOPBACK, port: BROWSER_TOR_PORT };
  }
  if (source.startsWith("custom:")) {
    const server = normalizeServer(source.slice(7));
    const i = server.lastIndexOf(":");
    if (i > 0) {
      return { host: server.slice(0, i).replace(/^\[|\]$/g, ""), port: Number(server.slice(i + 1)) };
    }
  }
  return DEAD;
}

// ---- Which tab does a request belong to? -------------------------------------

function browserOf(channel, loadInfo) {
  let top = null;
  try {
    top = loadInfo.browsingContext?.top ?? null;
    const browser = top?.embedderElement;
    if (browser) {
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
        return { browser, top: browser.browsingContext ?? top };
      }
    }
  } catch (e) {
    // no load context
  }
  return null;
}

function tabOf(browser) {
  const gBrowser = (browser.ownerGlobal ?? browser.ownerDocument?.defaultView)?.gBrowser;
  let tab = gBrowser?.getTabForBrowser?.(browser) ?? null;
  if (!tab && gBrowser?.tabs) {
    tab = Array.from(gBrowser.tabs).find(t => t.linkedBrowser === browser) ?? null;
  }
  return tab;
}

const isWebScheme = uri =>
  uri.schemeIs("http") || uri.schemeIs("https") || uri.schemeIs("ws") || uri.schemeIs("wss");

// True when this request must go through the VPN. Requests that do not come
// from a web page in a tab (the browser's own, extensions) are never touched.
function shouldRoute(channel) {
  if (!active || !cfg) {
    return false;
  }
  const uri = channel.URI;
  if (!uri || !isWebScheme(uri) || isLocalHost(uri.host)) {
    return false;
  }
  const loadInfo = channel.loadInfo;
  if (!loadInfo) {
    return false;
  }
  // Downloads made for the new tab page (DockdragonNewTabParent) come from no
  // tab: they follow the tab rules.
  if (channel instanceof Ci.nsIPropertyBag2 && channel.hasKey("dockdragon-newtab")) {
    return inScope(cfg, false, "dockdragon-newtab");
  }
  const found = browserOf(channel, loadInfo);
  if (found) {
    const tab = tabOf(found.browser);
    if (!tab) {
      return false;
    }
    if (tab.hasAttribute(DOCK_ATTR)) {
      return inScope(cfg, true, "");
    }
    // The page the request belongs to: the address being loaded for a page
    // navigation, otherwise the page on screen in that tab.
    let host = "";
    const isTopNavigation =
      loadInfo.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT &&
      !loadInfo.browsingContext?.parent;
    try {
      host = isTopNavigation
        ? uri.host
        : (found.top?.currentWindowGlobal?.documentURI ?? found.browser.currentURI)?.host ?? "";
    } catch (e) {
      host = "";
    }
    return inScope(cfg, false, host);
  }
  // A worker no tab could be found for: the page that owns it is known by its
  // principal. The browser's own requests and extensions' have other
  // principals and are left alone.
  if (loadInfo.browsingContext) {
    return false;
  }
  const principal = loadInfo.triggeringPrincipal;
  if (!principal?.isContentPrincipal) {
    return false;
  }
  const owner = principal.URI ?? Services.io.newURI(principal.originNoSuffix);
  if (!owner || !(owner.schemeIs("http") || owner.schemeIs("https"))) {
    return false;
  }
  return inScope(cfg, null, owner.host);
}

// ---- The proxy filter and the safety net --------------------------------------

const ppsService = () =>
  Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(Ci.nsIProtocolProxyService);

const proxyInfos = new Map();
function proxyInfoFor(ep) {
  const key = `${ep.host}:${ep.port}`;
  let info = proxyInfos.get(key);
  if (!info) {
    // "socks" = SOCKS5. The flag makes Firefox hand the host name to the proxy
    // instead of looking it up itself (no DNS leak, and .onion works).
    info = ppsService().newProxyInfo(
      "socks",
      ep.host,
      ep.port,
      "",
      "",
      Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
      30,
      null
    );
    proxyInfos.set(key, info);
  }
  return info;
}

const proxyFilter = {
  QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),

  applyFilter(channel, defaultProxyInfo, callback) {
    let result = defaultProxyInfo;
    try {
      diag.seen++;
      if (shouldRoute(channel)) {
        diag.routed++;
        result = proxyInfoFor(endpoint());
      }
    } catch (e) {
      // Cannot tell: for a VPN the safe answer is "do not go out directly".
      noteError("proxy filter", e);
      try {
        result = proxyInfoFor(DEAD);
      } catch (e2) {
        // keep the default
      }
    }
    callback.onProxyFilterResult(result);
  },
};

// Nothing in scope may leave through any other route than the VPN's proxy,
// whatever Firefox's proxy failover does.
const guard = {
  observe(subject) {
    try {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      if (!shouldRoute(channel)) {
        return;
      }
      const ep = endpoint();
      const info = channel.QueryInterface(Ci.nsIProxiedChannel).proxyInfo;
      if (info && info.type === "socks" && info.host === ep.host && info.port === ep.port) {
        return;
      }
      diag.guarded++;
      channel.cancel(Cr.NS_ERROR_PROXY_CONNECTION_REFUSED);
    } catch (e) {
      noteError("safety net", e);
    }
  },
};

// Prefs changed only while the VPN is on, and put back when it goes off.
const changed = []; // { name, wasSet, value }
function setDefaultBool(name, value) {
  try {
    const branch = Services.prefs.getDefaultBranch("");
    const before = branch.getBoolPref(name, null);
    changed.push({ name, before });
    branch.setBoolPref(name, value);
  } catch (e) {
    noteError(`pref ${name}`, e);
  }
}

function restoreDefaults() {
  const branch = Services.prefs.getDefaultBranch("");
  while (changed.length) {
    const { name, before } = changed.pop();
    try {
      if (before === null) {
        branch.deleteBranch(name);
      } else {
        branch.setBoolPref(name, before);
      }
    } catch (e) {
      // leave it
    }
  }
}

function activate() {
  if (active) {
    return;
  }
  active = true;
  ppsService().registerChannelFilter(proxyFilter, FILTER_POSITION);
  Services.obs.addObserver(guard, "http-on-before-connect");
  // Do not fall back to a direct connection when the proxy is unreachable.
  setDefaultBool("network.proxy.failover_direct", false);
  if (prefs.get("disableWebRTC")) {
    setDefaultBool("media.peerconnection.enabled", false);
  }
  console.log("[Dockdragon] VPN on");
}

function deactivate() {
  if (!active) {
    return;
  }
  active = false;
  try {
    ppsService().unregisterChannelFilter(proxyFilter);
  } catch (e) {
    noteError("unregistering the proxy filter", e);
  }
  try {
    Services.obs.removeObserver(guard, "http-on-before-connect");
  } catch (e) {
    // not registered
  }
  restoreDefaults();
  console.log("[Dockdragon] VPN off");
}

// ---- Small socket helpers -------------------------------------------------------

function socketService() {
  return Cc["@mozilla.org/network/socket-transport-service;1"].getService(
    Ci.nsISocketTransportService
  );
}

function freePort() {
  const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  server.init(-1, true, -1);
  const port = server.port;
  server.close();
  return port;
}

// Can a connection be made to host:port?
function probe(host, port, timeoutMs = 2000) {
  return new Promise(resolve => {
    let done = false;
    let transport = null;
    const finish = ok => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      try {
        transport?.close(0);
      } catch (e) {
        // already closed
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      transport = socketService().createTransport([], host, port, null, null);
      transport.setEventSink(
        {
          onTransportStatus(t, status) {
            if (status === Ci.nsISocketTransport.STATUS_CONNECTED_TO) {
              finish(true);
            }
          },
        },
        Services.tm.mainThread
      );
      const out = transport.openOutputStream(0, 0, 0); // starts the connection
      out.asyncWait(
        {
          onOutputStreamReady(stream) {
            try {
              stream.write("", 0);
            } catch (e) {
              finish(false);
            }
          },
        },
        0,
        0,
        Services.tm.mainThread
      );
    } catch (e) {
      finish(false);
    }
  });
}

// Sends `payload` to a tor control port and returns everything it answered
// until it closed the connection (the payload must end with QUIT).
function controlExchange(port, payload, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let done = false;
    let text = "";
    let transport = null;
    let input = null;
    let output = null;
    const finish = err => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      for (const closeable of [input, output]) {
        try {
          closeable?.close();
        } catch (e) {
          // already closed
        }
      }
      try {
        transport?.close(0);
      } catch (e) {
        // already closed
      }
      if (err) {
        reject(err);
      } else {
        resolve(text);
      }
    };
    const timer = setTimeout(() => finish(new Error("control port did not answer")), timeoutMs);
    try {
      transport = socketService().createTransport([], LOOPBACK, port, null, null);
      output = transport.openOutputStream(0, 0, 0);
      input = transport.openInputStream(0, 0, 0);
      const reader = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
        Ci.nsIScriptableInputStream
      );
      reader.init(input);
      const wait = () =>
        input.asyncWait(
          {
            onInputStreamReady() {
              try {
                const n = reader.available();
                if (n > 0) {
                  text += reader.read(n);
                }
              } catch (e) {
                finish(e.result === Cr.NS_BASE_STREAM_CLOSED ? null : e);
                return;
              }
              wait();
            },
          },
          0,
          0,
          Services.tm.mainThread
        );
      wait();
      output.asyncWait(
        {
          onOutputStreamReady(stream) {
            try {
              stream.write(payload, payload.length);
            } catch (e) {
              finish(e);
            }
          },
        },
        0,
        0,
        Services.tm.mainThread
      );
    } catch (e) {
      finish(e);
    }
  });
}

const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

// Runs control commands (after authenticating) and throws if tor refuses one.
async function control(port, commands, cookiePath) {
  let auth = "";
  if (cookiePath) {
    auth = toHex(await IOUtils.read(cookiePath));
  }
  const payload = [auth ? "AUTHENTICATE " + auth : "AUTHENTICATE", ...commands, "QUIT"].join("\r\n") + "\r\n";
  const answer = await controlExchange(port, payload);
  const bad = answer
    .split(/\r?\n/)
    .filter(line => /^[45]\d\d/.test(line))
    .at(0);
  if (bad) {
    throw new Error(bad.trim());
  }
  if (!/^250/m.test(answer)) {
    throw new Error("no answer from the control port");
  }
  return answer;
}

// ---- The bundled tor --------------------------------------------------------------

const dataDir = () => PathUtils.join(PathUtils.profileDir, DIR_NAME);
const torExeName = () => (Services.appinfo.OS === "WINNT" ? "tor.exe" : "tor");

// Where to look for tor: the pref, next to firefox.exe (tools\build-vpn.ps1
// puts it there), then in the profile.
function torCandidates() {
  const list = [];
  const custom = prefs.get("torPath").trim();
  if (custom) {
    list.push(custom);
  }
  try {
    const binDir = Services.dirsvc.get("GreBinD", Ci.nsIFile).path;
    list.push(PathUtils.join(binDir, DIR_NAME, "tor", torExeName()));
  } catch (e) {
    // no such directory
  }
  list.push(PathUtils.join(dataDir(), "tor", torExeName()));
  return list;
}

async function findTor() {
  for (const path of torCandidates()) {
    if (await IOUtils.exists(path)) {
      return path;
    }
  }
  return null;
}

function setTor(state, message = "", progress = tor.progress) {
  tor.state = state;
  tor.message = message;
  tor.progress = progress;
}

function onTorLine(line) {
  if (!line) {
    return;
  }
  tor.log.push(line);
  if (tor.log.length > MAX_LOG_LINES) {
    tor.log.shift();
  }
  const m = /Bootstrapped (\d+)%/.exec(line);
  if (m) {
    const percent = Number(m[1]);
    tor.progress = percent;
    if (percent >= 100) {
      tor.restarts = 0;
      setTor("connected", "", 100);
    } else if (tor.state !== "error") {
      setTor("connecting", "", percent);
    }
  }
}

async function pumpOutput(proc, gen) {
  let buffer = "";
  try {
    for (;;) {
      const chunk = await proc.stdout.readString();
      if (!chunk || gen !== tor.gen) {
        break;
      }
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        onTorLine(buffer.slice(0, i).trim());
        buffer = buffer.slice(i + 1);
      }
    }
  } catch (e) {
    // the process ended
  }
}

async function startTor() {
  const gen = ++tor.gen;
  await killTor();
  tor.log = [];
  tor.socksPort = 0;
  setTor("starting", "", 0);
  try {
    const exe = await findTor();
    if (gen !== tor.gen) {
      return;
    }
    if (!exe) {
      setTor(
        "error",
        `tor was not found. Run tools\\build-vpn.ps1, or set the pref ${PREF_BRANCH}torPath`
      );
      return;
    }
    const exeDir = PathUtils.parent(exe);
    const dir = PathUtils.join(dataDir(), "tor-data");
    await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
    const torrc = PathUtils.join(dir, "torrc"); // empty: never read the system's torrc
    await IOUtils.writeUTF8(torrc, "");
    const socks = freePort();
    let controlPort = freePort();
    if (controlPort === socks) {
      controlPort = freePort();
    }
    const cookie = PathUtils.join(dir, "control_auth_cookie");
    await IOUtils.remove(cookie, { ignoreAbsent: true });
    const args = [
      "-f", torrc,
      "--DataDirectory", dir,
      "--SocksPort", `${LOOPBACK}:${socks}`,
      "--ControlPort", `${LOOPBACK}:${controlPort}`,
      "--CookieAuthentication", "1",
      "--CookieAuthFile", cookie,
      "--ClientOnly", "1",
      "--SafeSocks", "1",
      "--Log", "notice stdout",
      "--__OwningControllerProcess", String(Services.appinfo.processID),
    ];
    for (const base of [PathUtils.join(PathUtils.parent(exeDir), "data"), PathUtils.join(exeDir, "data")]) {
      if (await IOUtils.exists(PathUtils.join(base, "geoip"))) {
        args.push("--GeoIPFile", PathUtils.join(base, "geoip"));
        if (await IOUtils.exists(PathUtils.join(base, "geoip6"))) {
          args.push("--GeoIPv6File", PathUtils.join(base, "geoip6"));
        }
        break;
      }
    }
    if (/^[a-z]{2}$/.test(cfg.exitCountry)) {
      args.push("--ExitNodes", `{${cfg.exitCountry}}`, "--StrictNodes", "1");
    }
    if (gen !== tor.gen) {
      return;
    }
    const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    const proc = await Subprocess.call({
      command: exe,
      arguments: args,
      workdir: exeDir,
      stdout: "pipe",
      stderr: "stdout",
    });
    if (gen !== tor.gen) {
      proc.kill(0);
      return;
    }
    tor.proc = proc;
    tor.socksPort = socks;
    tor.controlPort = controlPort;
    tor.cookiePath = cookie;
    setTor("connecting", "", 0);
    pumpOutput(proc, gen);
    proc.wait().then(({ exitCode }) => onTorExit(gen, exitCode));
  } catch (e) {
    noteError("starting tor", e);
    setTor("error", e?.message ?? String(e));
  }
}

function onTorExit(gen, exitCode) {
  if (gen !== tor.gen) {
    return; // stopped on purpose
  }
  tor.proc = null;
  tor.socksPort = 0;
  const last = tor.log.filter(l => /\[(err|warn)\]/.test(l)).at(-1) ?? "";
  setTor("error", `tor exited (code ${exitCode})${last ? ": " + last : ""}`);
  if (active && cfg.source === "builtin" && tor.restarts < MAX_RESTARTS) {
    tor.restarts++;
    setTimeout(() => {
      if (gen === tor.gen && active && cfg.source === "builtin") {
        startTor();
      }
    }, 2000 * tor.restarts);
  }
}

async function killTor() {
  const proc = tor.proc;
  tor.proc = null;
  tor.socksPort = 0;
  if (proc) {
    try {
      await proc.kill(1500);
    } catch (e) {
      // already gone
    }
  }
}

async function stopTor() {
  tor.gen++;
  setTor("stopped", "", 0);
  await killTor();
}

// The control port of what is running now, or null.
function controlTarget() {
  switch (cfg?.source) {
    case "builtin":
      return tor.controlPort ? { port: tor.controlPort, cookie: tor.cookiePath } : null;
    case "local":
      return { port: LOCAL_TOR_CONTROL, cookie: "" };
    case "browser":
      return { port: BROWSER_TOR_CONTROL, cookie: "" };
    default:
      return null;
  }
}

// ---- Keeping everything in line with the settings ---------------------------------

let probeTimer = 0;

async function runProbe() {
  const ep = endpoint();
  if (ep === DEAD) {
    probeState.ok = false;
    return;
  }
  probeState.ok = await probe(ep.host, ep.port);
  probeState.at = Date.now();
}

// Called whenever a setting changes (and once at start-up).
function reconcile(changedPref = "") {
  readConfig();
  const on = wanted();
  if (on) {
    activate();
  } else {
    deactivate();
  }
  const builtin = on && cfg.source === "builtin";
  const retry = changedPref === PREF_BRANCH + "torPath"; // a new tor location gets a new try
  if (builtin && !tor.proc && tor.state !== "starting" && (tor.state !== "error" || retry)) {
    tor.restarts = 0;
    startTor();
  } else if (!builtin && (tor.proc || tor.state !== "stopped")) {
    stopTor();
  }
  clearInterval(probeTimer);
  probeTimer = 0;
  if (on && !builtin) {
    runProbe();
    probeTimer = setInterval(runProbe, 10 * 1000);
  }
}

const prefObserver = {
  observe(subject, topic, data) {
    try {
      reconcile(data);
    } catch (e) {
      noteError("applying settings", e);
    }
  },
};

function statusLine() {
  if (!active) {
    return "VPN: off";
  }
  const source = cfg.source;
  if (source === "builtin") {
    switch (tor.state) {
      case "connected":
        return "Tor: connected";
      case "connecting":
        return `Tor: connecting… ${tor.progress}%`;
      case "starting":
        return "Tor: starting…";
      case "error":
        return `Tor: ${tor.message || "error"}`;
      default:
        return "Tor: stopped";
    }
  }
  const ep = endpoint();
  const name = source.startsWith("custom:") ? `Server ${ep.host}:${ep.port}` : "Tor";
  return probeState.ok
    ? `${name}: ${source.startsWith("custom:") ? "reachable" : "connected"}`
    : `${name}: not reachable (${ep.host}:${ep.port})`;
}

async function statusReport() {
  const lines = [];
  lines.push(`VPN: ${active ? "on" : "off"}. ${statusLine()}`);
  lines.push(
    `Settings: tabs=${cfg?.tabsMode} dockApps=${cfg?.dockApps} exceptions=${cfg?.useExceptions} source=${cfg?.source} exitCountry=${cfg?.exitCountry || "automatic"}`
  );
  const ep = endpoint();
  lines.push(`Proxy: ${ep === DEAD ? "none (requests in scope fail)" : `socks5 ${ep.host}:${ep.port}`}`);
  if (cfg?.source === "builtin") {
    lines.push(`tor: ${(await findTor()) ?? "NOT FOUND"}`);
    if (tor.log.length) {
      lines.push("Last tor messages:", ...tor.log.slice(-6).map(l => "  " + l));
    }
  }
  lines.push(
    `Requests: seen ${diag.seen}, sent through the VPN ${diag.routed}, cancelled by the safety net ${diag.guarded}, errors ${diag.errors}`
  );
  if (lastError) {
    lines.push(`Last error: ${lastError}`);
  }
  return lines.join("\n");
}

// ---- Menu ---------------------------------------------------------------------------

const ICON =
  "<circle cx='8' cy='8' r='6' fill='none' stroke='currentColor' stroke-width='1.4'/><ellipse cx='8' cy='8' rx='2.6' ry='6' fill='none' stroke='currentColor' stroke-width='1.2'/><path d='M2 8h12' fill='none' stroke='currentColor' stroke-width='1.2'/>";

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

function paintIcon(win, node, popup) {
  const color = menuTextIsLight(win, popup) ? "#ffffff" : "#000000";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' color='${color}'>${ICON}</svg>`;
  const uri = "data:image/svg+xml," + encodeURIComponent(svg);
  if (node.getAttribute("image") !== uri) {
    node.setAttribute("image", uri);
  }
}

// The site on screen, for the "add to list" items. A dock app is not a regular
// tab, so it has none.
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

const editList = (...args) =>
  ChromeUtils.importESModule("resource:///modules/dockdragon/SiteListDialog.sys.mjs").editSites(
    ...args
  );

async function newCircuit(win) {
  const target = controlTarget();
  try {
    if (!target) {
      throw new Error("no control port for this server");
    }
    await control(target.port, ["SIGNAL NEWNYM"], target.cookie);
  } catch (e) {
    if (cfg.source === "builtin") {
      tor.restarts = 0;
      await startTor(); // could not ask tor: start it again
    } else {
      Services.prompt.alert(
        win,
        "VPN",
        `Could not ask Tor for a new circuit: ${e.message}.\n\nThe control port of a Tor you run yourself needs no password for this to work.`
      );
    }
  }
}

async function chooseExitCountry(win, code) {
  prefs.set("exitCountry", code);
  const target = controlTarget();
  if (!target) {
    return;
  }
  try {
    await control(
      target.port,
      [code ? `SETCONF ExitNodes={${code}} StrictNodes=1` : "SETCONF ExitNodes StrictNodes", "SIGNAL NEWNYM"],
      target.cookie
    );
  } catch (e) {
    if (cfg.source === "builtin") {
      tor.restarts = 0;
      await startTor(); // starts with the new country on the command line
    } else {
      Services.prompt.alert(
        win,
        "VPN",
        `Could not change the exit country: ${e.message}.\n\nSet ExitNodes in the torrc of your own Tor instead.`
      );
    }
  }
}

export const Vpn = {
  // Starts everything (once). Called at start-up by DockdragonStartup, and
  // again (harmlessly) when the menu is built.
  init() {
    if (started) {
      return;
    }
    started = true;
    try {
      readConfig();
      Services.prefs.addObserver(PREF_BRANCH, prefObserver);
      const quit = {
        observe() {
          Services.obs.removeObserver(quit, "quit-application-granted");
          tor.gen++;
          clearInterval(probeTimer);
          try {
            tor.proc?.kill(0);
          } catch (e) {
            // already gone
          }
        },
      };
      Services.obs.addObserver(quit, "quit-application-granted");
      reconcile();
    } catch (e) {
      noteError("could not start", e);
      // Never leave a half-started VPN that lets in-scope traffic out.
    }
  },

  statusReport,

  // Builds the "VPN" submenu for the dock options menu `popup`.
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
    const submenu = xul("menu", { label: "VPN", class: "menu-iconic" });
    const sub = xul("menupopup");
    submenu.append(sub);

    const status = xul("menuitem", { label: "", disabled: "true" });
    sub.append(status, xul("menuseparator"));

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

    tick("Use VPN for all tabs", () => prefs.get("tabsMode") === "all", setMode("all"));
    tick(
      "Use VPN for tabs in specific list only",
      () => prefs.get("tabsMode") === "list",
      setMode("list")
    );
    tick(
      "Use VPN for dock apps",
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
      const list = await editList(win, title, help, prefs.list(listKey));
      if (list) {
        prefs.setList(listKey, list);
      }
    };

    const specificToggle = plain("", siteToggle("specificList"));
    plain(
      "Edit specific list",
      edit(
        "VPN Specific List",
        "These sites use the VPN when \"tabs in specific list only\" is on. Subdomains are included.",
        "specificList"
      )
    );
    sub.append(xul("menuseparator"));
    const exceptionToggle = plain("", siteToggle("exceptionList"));
    plain(
      "Edit exception list",
      edit(
        "VPN Exception List",
        "These sites never use the VPN while \"Ignore tabs in exception list\" is on. Subdomains are included.",
        "exceptionList"
      )
    );
    sub.append(xul("menuseparator"));

    // ---- Server / Region ----
    const region = xul("menu", { label: "Server / Region" });
    const regionPopup = xul("menupopup");
    region.append(regionPopup);
    sub.append(region);

    const sourceItems = [];
    const addSource = (label, value) => {
      const item = xul("menuitem", { type: "radio", name: "dd-vpn-source", autocheck: "false", label });
      item.setAttribute("data-value", value);
      item.addEventListener("command", () => prefs.set("source", value));
      regionPopup.append(item);
      sourceItems.push(item);
      return item;
    };
    addSource("Tor (built-in)", "builtin");
    addSource("Tor (local)", "local");
    addSource("Tor Browser (local)", "browser");
    const customAnchor = xul("menuseparator");
    regionPopup.append(customAnchor);

    const countryMenu = xul("menu", { label: "Tor exit country" });
    const countryPopup = xul("menupopup");
    countryMenu.append(countryPopup);
    const countryItems = [];
    for (const [code, name] of [["", "Automatic"], ...COUNTRIES]) {
      const item = xul("menuitem", { type: "radio", name: "dd-vpn-country", autocheck: "false", label: name });
      item.setAttribute("data-value", code);
      item.addEventListener("command", () => chooseExitCountry(win, code));
      countryPopup.append(item);
      countryItems.push(item);
      if (!code) {
        countryPopup.append(xul("menuseparator"));
      }
    }
    regionPopup.append(countryMenu);

    const relaunch = xul("menuitem", { label: "Relaunch Tor" });
    relaunch.addEventListener("command", () => {
      tor.restarts = 0;
      startTor();
    });
    const reconnect = xul("menuitem", { label: "Reconnect to Tor" });
    reconnect.addEventListener("command", () => newCircuit(win));
    regionPopup.append(relaunch, reconnect, xul("menuseparator"));
    const editServers = xul("menuitem", { label: "Edit servers" });
    editServers.addEventListener("command", async () => {
      const list = await editList(
        win,
        "VPN Servers",
        "SOCKS5 servers as host:port (for example 127.0.0.1:1080). Pick one under Server / Region.",
        prefs.list("servers"),
        { normalize: normalizeServer, placeholder: "host:port", empty: "No servers yet", noun: "a server (host:port)" }
      );
      if (list) {
        prefs.setList("servers", list);
        const source = prefs.get("source");
        if (source.startsWith("custom:") && !list.includes(source.slice(7))) {
          prefs.set("source", "builtin");
        }
      }
    });
    regionPopup.append(editServers);

    regionPopup.addEventListener("popupshowing", e => {
      if (e.target !== regionPopup) {
        return;
      }
      // Custom servers come and go with "Edit servers".
      for (const old of regionPopup.querySelectorAll("menuitem[data-custom]")) {
        sourceItems.splice(sourceItems.indexOf(old), 1);
        old.remove();
      }
      for (const server of prefs.list("servers")) {
        const item = xul("menuitem", {
          type: "radio",
          name: "dd-vpn-source",
          autocheck: "false",
          label: `SOCKS5 ${server}`,
          "data-custom": "true",
        });
        item.setAttribute("data-value", "custom:" + server);
        item.addEventListener("command", () => prefs.set("source", "custom:" + server));
        regionPopup.insertBefore(item, customAnchor);
        sourceItems.push(item);
      }
      const source = prefs.get("source");
      const isTor = !source.startsWith("custom:");
      for (const item of sourceItems) {
        item.toggleAttribute("checked", item.getAttribute("data-value") === source);
      }
      const country = prefs.get("exitCountry");
      for (const item of countryItems) {
        item.toggleAttribute("checked", item.getAttribute("data-value") === country);
      }
      countryMenu.toggleAttribute("disabled", !isTor);
      relaunch.toggleAttribute("disabled", source !== "builtin");
      reconnect.toggleAttribute("disabled", !isTor);
    });

    sub.append(xul("menuseparator"));
    plain("VPN status", async () => {
      Services.prompt.alert(win, "VPN status", await statusReport());
    });

    sub.addEventListener("popupshowing", e => {
      if (e.target !== sub) {
        return;
      }
      for (const refresh of refreshers) {
        refresh();
      }
      status.setAttribute("label", statusLine());
      const site = currentSite(win);
      for (const [item, key, name] of [
        [specificToggle, "specificList", "specific list"],
        [exceptionToggle, "exceptionList", "exception list"],
      ]) {
        const label = site || "current site";
        const inList = !!site && prefs.list(key).includes(site);
        item.setAttribute("label", inList ? `Remove ${label} from ${name}` : `Add ${label} to ${name}`);
        item.toggleAttribute("disabled", !site);
      }
    });

    const paint = e => {
      if (e.target === popup) {
        paintIcon(win, submenu, popup);
      }
    };
    popup.addEventListener("popupshowing", paint);
    popup.addEventListener("popupshown", paint);

    return submenu;
  },
};
