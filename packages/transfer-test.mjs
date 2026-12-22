// Tests Import/Export checks and the Store's reorder / replaceAll without Firefox:
//   node packages/transfer-test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dd-"));
const load = async name => {
  const src = fs
    .readFileSync(path.join(root, "src", name), "utf8")
    .replace(/^import .*$/gm, "");
  const file = path.join(tmp, name);
  fs.writeFileSync(file, src);
  return import(pathToFileURL(file).href);
};

// ---- SettingsTransfer: the pure checks ----
globalThis.Store = {}; globalThis.Tray = {};
const T = await load("SettingsTransfer.sys.mjs");
const isWeb = u => /^https?:\/\//.test(u);
let n = 0;
const newId = () => "generated-id-" + ++n;

assert.deepEqual(
  T.cleanSettings({ dockSize: "tiny", dockPosition: "right", iconSize: "bogus", autoHide: true, evil: 1, showBadges: "yes" }),
  { dockSize: "tiny", dockPosition: "right", autoHide: true }
);

const used = new Set();
const app = T.cleanApp(
  { id: "abcdef123456", name: " Mail ", url: "https://mail.example.com", sleepMinutes: "15", icon: "data:image/png;base64,AAAA",
    iconMode: "manual", css: "a{}", js: "1", unreadJs: "const unreadCount=1;", hidden: true, disabled: false, userContextId: 7, extra: "x" },
  used, isWeb, newId
);
assert.equal(app.id, "abcdef123456");
assert.equal(app.name, "Mail");
assert.equal(app.sleepMinutes, 15);
assert.equal(app.userContextId, 0); // sessions are never imported
assert.equal(app.hidden, true);
assert.equal("extra" in app, false);

// bad addresses and icons
assert.equal(T.cleanApp({ url: "file:///etc/passwd" }, used, isWeb, newId), null);
assert.equal(T.cleanApp({ url: "javascript:alert(1)" }, used, isWeb, newId), null);
assert.equal(T.cleanApp(null, used, isWeb, newId), null);
const odd = T.cleanApp({ id: "abcdef123456", url: "https://x.com", icon: "file:///c:/x.png", sleepMinutes: 99999999, iconMode: "weird" }, used, isWeb, newId);
assert.equal(odd.icon, "");
assert.equal(odd.sleepMinutes, 10080);
assert.equal(odd.iconMode, "current");
assert.notEqual(odd.id, "abcdef123456"); // duplicate id gets a new one
assert.equal(odd.name, "https://x.com");
assert.equal(T.cleanApp({ url: "https://x.com", sleepMinutes: "abc" }, used, isWeb, newId).sleepMinutes, 0);

// prefs: only dockdragon.*, plain values, never the temporary DND time
assert.deepEqual(
  T.cleanPrefs({
    "dockdragon.powersleep.tabsMinutes": 20,
    "dockdragon.adblock.listUrls": "[]",
    "dockdragon.vpn.dockApps": true,
    "dockdragon.dnd.until": "-1",
    "browser.startup.homepage": "evil",
    "dockdragon.bad": { a: 1 },
    "dockdragon.float": 1.5,
  }),
  { "dockdragon.powersleep.tabsMinutes": 20, "dockdragon.adblock.listUrls": "[]", "dockdragon.vpn.dockApps": true }
);

// Reset: settings go back to defaults, lists and bookkeeping stay
assert.deepEqual(
  T.prefsToReset([
    "dockdragon.powersleep.tabsMode", "dockdragon.powersleep.tabsMinutes", "dockdragon.powersleep.specificList",
    "dockdragon.powersleep.exceptionList", "dockdragon.adblock.tabsMode", "dockdragon.adblock.specificList",
    "dockdragon.adblock.listUrls", "dockdragon.adblock.blockedTotal", "dockdragon.adblock.listsUpdated",
    "dockdragon.adblock.extraSig", "dockdragon.adblock.cosmetic", "dockdragon.vpn.tabsMode", "dockdragon.vpn.source",
    "dockdragon.vpn.servers", "dockdragon.vpn.specificList", "dockdragon.vpn.exitCountry",
    "dockdragon.tray.darkMenus", "dockdragon.dnd.until", "dockdragon.privacy.shield",
  ]),
  [
    "dockdragon.powersleep.tabsMode", "dockdragon.powersleep.tabsMinutes", "dockdragon.adblock.tabsMode",
    "dockdragon.adblock.cosmetic", "dockdragon.vpn.tabsMode", "dockdragon.vpn.source", "dockdragon.vpn.exitCountry",
  ]
);

// ---- Store: reorder / replaceAll ----
let saved = 0;
globalThis.IOUtils = { writeJSON: async () => saved++, readJSON: async () => { throw Object.assign(new Error("x"), { name: "NotFoundError" }); } };
globalThis.PathUtils = { join: (...p) => p.join("/"), profileDir: "/p" };
globalThis.Compat = {};
const { Store: S } = await load("Store.sys.mjs");
await S.init();
const add = (id, extra = {}) => S.apps.push({ id, name: id, url: "https://" + id + ".com", useDefaultSession: false, userContextId: 5, ...extra });
add("a"); add("b", { hidden: true }); add("c"); add("d");
let changes = 0;
S.onChange(() => changes++);
await S.reorder(["d", "a", "c"]); // b is hidden: it keeps its place (index 1)
assert.deepEqual(S.apps.map(a => a.id), ["d", "b", "a", "c"]);
assert.equal(changes, 1);
await S.reorder(["d", "a", "c"]); // nothing changed: no save, no redraw
assert.equal(changes, 1);
await S.reorder(["zzz", "d"]); // unknown ids are ignored
assert.deepEqual(S.apps.map(a => a.id), ["d", "b", "a", "c"]);

const dropped = await S.replaceAll({
  settings: { dockSize: "large", dockPosition: "left", evil: true },
  apps: [
    { id: "a", name: "a", url: "https://a.com", useDefaultSession: false, userContextId: 0 },
    { id: "new", name: "new", url: "https://n.com", useDefaultSession: false, userContextId: 0 },
    { id: "shared", name: "s", url: "https://s.com", useDefaultSession: true, userContextId: 9 },
  ],
});
assert.deepEqual(dropped.map(a => a.id).sort(), ["b", "c", "d"]);
assert.equal(S.apps.find(a => a.id === "a").userContextId, 5); // same app keeps its logins
assert.equal(S.apps.find(a => a.id === "new").userContextId, 0); // new session made at start
assert.equal(S.apps.find(a => a.id === "shared").userContextId, 0);
assert.equal(S.settings.dockSize, "large");
assert.equal(S.settings.dockPosition, "left");
assert.equal("evil" in S.settings, false);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("transfer tests passed");
