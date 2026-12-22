// Tests the VPN's pure logic without Firefox: node packages/vpn/test.mjs
import assert from "node:assert/strict";

globalThis.ChromeUtils = {
  importESModule: () => ({ setTimeout, clearTimeout, setInterval, clearInterval }),
  generateQI: () => ({}),
};
const { inScope, isLocalHost, normalizeServer, normalizeSite, siteInList } = await import(
  "../../src/Vpn.sys.mjs"
);

const base = { tabsMode: "off", dockApps: false, useExceptions: false, specific: [], exceptions: [] };
const cfg = over => ({ ...base, ...over });

// Everything off: nothing is routed.
assert.equal(inScope(cfg({}), false, "example.com"), false);
assert.equal(inScope(cfg({}), true, ""), false);
assert.equal(inScope(cfg({}), null, "example.com"), false);

// Dock apps follow only "dock apps", never the tab settings or lists.
assert.equal(inScope(cfg({ dockApps: true }), true, ""), true);
assert.equal(inScope(cfg({ tabsMode: "all" }), true, ""), false);
assert.equal(inScope(cfg({ tabsMode: "list", dockApps: true, specific: ["a.com"] }), true, ""), true);

// All tabs, with and without the exception list.
assert.equal(inScope(cfg({ tabsMode: "all" }), false, "example.com"), true);
const ex = cfg({ tabsMode: "all", useExceptions: true, exceptions: ["bank.com"] });
assert.equal(inScope(ex, false, "www.bank.com"), false);
assert.equal(inScope(ex, false, "login.bank.com"), false);
assert.equal(inScope(ex, false, "notbank.com"), true);
assert.equal(inScope(cfg({ tabsMode: "all", exceptions: ["bank.com"] }), false, "bank.com"), true);

// Specific list only.
const list = cfg({ tabsMode: "list", specific: ["news.org"] });
assert.equal(inScope(list, false, "news.org"), true);
assert.equal(inScope(list, false, "m.news.org"), true);
assert.equal(inScope(list, false, "other.org"), false);

// Workers no tab was found for: tab rules by owner page, dock rule when tabs are off.
assert.equal(inScope(cfg({ dockApps: true }), null, "example.com"), true);
assert.equal(inScope(list, null, "news.org"), true);
assert.equal(inScope(list, null, "other.org"), false);

// Local addresses never go through Tor.
for (const h of ["localhost", "a.localhost", "printer.local", "intranet", "127.0.0.1", "10.1.2.3",
  "192.168.0.9", "172.16.0.1", "172.31.255.1", "169.254.1.1", "::1", "fd12::1", "fe80::1", ""]) {
  assert.equal(isLocalHost(h), true, h);
}
for (const h of ["example.com", "8.8.8.8", "172.32.0.1", "172.15.0.1", "2001:db8::1", "abc.onion"]) {
  assert.equal(isLocalHost(h), false, h);
}

// Servers and sites.
assert.equal(normalizeServer("127.0.0.1:1080"), "127.0.0.1:1080");
assert.equal(normalizeServer("socks5://Proxy.Example.com:9050/"), "proxy.example.com:9050");
assert.equal(normalizeServer("[::1]:9050"), "[::1]:9050");
for (const bad of ["", "host", "host:0", "host:70000", "host:port", "a b:1080", "http://x:1"]) {
  assert.equal(normalizeServer(bad), "", bad);
}
assert.equal(normalizeSite("https://www.Example.com/a?b"), "example.com");
assert.equal(siteInList("a.b.com", ["b.com"]), true);

console.log("vpn tests passed");
