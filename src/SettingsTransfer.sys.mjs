// Export / Import of everything Dockdragon keeps, in one JSON file:
//
//  - the dock: size, position, icon size, auto hide, badges, toolbar option
//  - every dock app: name, address, icon, Power Sleep minutes, styles and
//    scripts (CSS / JS / unread injection), session option, shown / hidden,
//    enabled / disabled, and their order
//  - every Dockdragon pref (`dockdragon.*`): Power Sleep, ad blocker, VPN and
//    the others, with their lists, timers and ticked boxes
//  - "Start with Windows"
//  - the ad blocker's custom rules file and the site rules file, if present
//
// Not in the file, on purpose: logins, cookies and other site data of the dock
// apps (imported apps start signed out), the ad blocker's downloaded lists
// (they are fetched again), and the temporary Do Not Disturb time.
//
// "Add data" reads the same file but only adds: sites missing from the ad
// blocker's and the VPN's specific and exception lists, and dock apps that are
// not in the dock yet. Nothing is changed or removed.
//
// Import replaces what is there, after a question. Both check every value in
// the file: addresses must be web addresses, icons must be images, prefs must
// be Dockdragon's own.
//
// It also holds "Reset dock settings". The only hooks in Dock.sys.mjs are the
// items of the "Manage Dock Data" submenu (Add Data, Import Data, Export
// Data, Reset Dock Settings).

import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";
import { Tray } from "resource:///modules/dockdragon/Tray.sys.mjs";
import { normalizeSite } from "resource:///modules/dockdragon/SiteListDialog.sys.mjs";

const FORMAT = "dockdragon-settings";
const VERSION = 1;
const PREF_ROOT = "dockdragon.";
const SKIP_PREFS = new Set(["dockdragon.dnd.until"]);
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TEXT = 512 * 1024; // CSS / JS of one app, a custom rules file
const MAX_ICON = 4 * 1024 * 1024;
// The lists "Add data" merges.
const ADD_LISTS = [
  ["dockdragon.adblock.specificList", "Ad blocker specific list"],
  ["dockdragon.adblock.exceptionList", "Ad blocker exception list"],
  ["dockdragon.vpn.specificList", "VPN specific list"],
  ["dockdragon.vpn.exceptionList", "VPN exception list"],
];
// Apps built into Dockdragon, with the one address each may have. They are
// switched by their own option, so "Add data" leaves them out.
const BUILTIN_APPS = new Map([["dockdragon-hub", "resource://dockdragon-hub/index.html"]]);
const SIZES = ["tiny", "small", "medium", "large", "xlarge", "huge"];

// Files kept next to the profile that are the user's own work.
const FILES = {
  adblockCustom: () =>
    PathUtils.join(PathUtils.profileDir, "dockdragon-adblock", "custom.txt"),
  siteRules: () => PathUtils.join(PathUtils.profileDir, "dockdragon-rules.json"),
};

// ---- Pure checks (tested without Firefox) ------------------------------------

export function cleanSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") {
    return out;
  }
  for (const key of ["dockSize", "iconSize"]) {
    if (SIZES.includes(raw[key])) {
      out[key] = raw[key];
    }
  }
  if (["left", "right"].includes(raw.dockPosition)) {
    out.dockPosition = raw.dockPosition;
  }
  for (const key of ["showToolbarInApps", "autoHide", "showBadges"]) {
    if (typeof raw[key] === "boolean") {
      out[key] = raw[key];
    }
  }
  return out;
}

const text = (value, max = MAX_TEXT) =>
  typeof value === "string" && value.length <= max ? value : "";

// Returns a clean copy of one app, or null when it cannot be used. `isWeb`
// says whether an address is a web address (Firefox's parser in the browser).
export function cleanApp(raw, usedIds, isWeb, newId) {
  if (!raw || typeof raw !== "object" || typeof raw.url !== "string" || !isWeb(raw.url)) {
    return null;
  }
  let id = typeof raw.id === "string" && /^[\w-]{8,64}$/.test(raw.id) ? raw.id : "";
  if (!id || usedIds.has(id)) {
    id = newId();
  }
  usedIds.add(id);
  const minutes = Math.trunc(Number(raw.sleepMinutes));
  const icon =
    typeof raw.icon === "string" && /^data:image\//.test(raw.icon) && raw.icon.length <= MAX_ICON
      ? raw.icon
      : "";
  const app = {
    id,
    name: text(raw.name, 200).trim() || raw.url,
    url: raw.url,
    sleepMinutes: Number.isFinite(minutes) ? Math.min(Math.max(minutes, 0), 10080) : 0,
    useDefaultSession: raw.useDefaultSession === true,
    userContextId: 0,
    icon,
    iconMode: ["current", "dynamic", "manual"].includes(raw.iconMode)
      ? raw.iconMode
      : icon
        ? "manual"
        : "current",
    css: text(raw.css),
    js: text(raw.js),
    unreadJs: text(raw.unreadJs),
    hidden: raw.hidden === true,
    disabled: raw.disabled === true,
  };
  if (raw.iconTried === true) {
    app.iconTried = true;
  }
  return app;
}

// Only Dockdragon's own prefs, only plain values.
export function cleanPrefs(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") {
    return out;
  }
  for (const [name, value] of Object.entries(raw)) {
    if (!name.startsWith(PREF_ROOT) || SKIP_PREFS.has(name) || name.length > 200) {
      continue;
    }
    if (
      typeof value === "boolean" ||
      (typeof value === "string" && value.length <= MAX_TEXT) ||
      (Number.isInteger(value) && Math.abs(value) < 2 ** 31)
    ) {
      out[name] = value;
    }
  }
  return out;
}

// A list pref (JSON array of sites) as an array; anything else is empty.
function parseList(value) {
  try {
    const list = JSON.parse(value);
    return Array.isArray(list) ? list.filter(s => typeof s === "string") : [];
  } catch (e) {
    return [];
  }
}

// The sites of `incoming` that `current` does not have yet.
export function newSites(current, incoming) {
  const have = new Set(current.map(normalizeSite));
  const out = [];
  for (const entry of incoming) {
    const site = normalizeSite(entry);
    if (site && !have.has(site)) {
      have.add(site);
      out.push(site);
    }
  }
  return out;
}

// The apps of `incoming` that are not in `current`. The same id is the same
// app. Otherwise apps are matched by address, one for one, so a second account
// of a site (same address twice in the file, once in the dock) is still added.
export function missingApps(current, incoming, address = url => url) {
  const unmatched = new Set(current);
  const left = [];
  for (const app of incoming) {
    const same = current.find(c => c.id === app.id && unmatched.has(c));
    if (same) {
      unmatched.delete(same);
    } else {
      left.push(app);
    }
  }
  // same name and address first, then the address alone
  for (const sameName of [true, false]) {
    for (let i = 0; i < left.length; i++) {
      const app = left[i];
      const match = [...unmatched].find(
        c => address(c.url) === address(app.url) && (!sameName || c.name === app.name)
      );
      if (match) {
        unmatched.delete(match);
        left.splice(i--, 1);
      }
    }
  }
  return left;
}

// Reset Dock Settings puts the options of these features back to their
// defaults, except what is a list or bookkeeping and not a setting.
const RESET_BRANCHES = [
  { branch: "dockdragon.powersleep.", keep: ["specificList", "exceptionList"] },
  {
    branch: "dockdragon.adblock.",
    keep: ["specificList", "exceptionList", "listUrls", "blockedTotal", "listsUpdated", "extraSig"],
  },
  { branch: "dockdragon.vpn.", keep: ["specificList", "exceptionList", "servers"] },
];

// The names (out of `names`) whose saved value Reset removes.
export function prefsToReset(names) {
  return names.filter(name =>
    RESET_BRANCHES.some(
      ({ branch, keep }) => name.startsWith(branch) && !keep.includes(name.slice(branch.length))
    )
  );
}

// ---- Reading and writing the real things ----------------------------------------

const isWebAddress = url => {
  try {
    const uri = Services.io.newURI(url);
    return uri.schemeIs("http") || uri.schemeIs("https");
  } catch (e) {
    return false;
  }
};
// One spelling per address, for comparing.
const comparable = url => {
  try {
    return Services.io.newURI(url).spec.replace(/\/+$/, "");
  } catch (e) {
    return url;
  }
};
const newId = () => Services.uuid.generateUUID().toString().slice(1, -1);

function readPrefs() {
  const out = {};
  const prefs = Services.prefs;
  for (const name of prefs.getChildList(PREF_ROOT)) {
    if (SKIP_PREFS.has(name) || !prefs.prefHasUserValue(name)) {
      continue;
    }
    switch (prefs.getPrefType(name)) {
      case prefs.PREF_BOOL:
        out[name] = prefs.getBoolPref(name);
        break;
      case prefs.PREF_INT:
        out[name] = prefs.getIntPref(name);
        break;
      case prefs.PREF_STRING:
        out[name] = prefs.getStringPref(name);
        break;
    }
  }
  return out;
}

// Sets the saved prefs and puts every other Dockdragon pref back to its default.
function writePrefs(saved) {
  const prefs = Services.prefs;
  for (const name of prefs.getChildList(PREF_ROOT)) {
    if (!SKIP_PREFS.has(name) && !(name in saved) && prefs.prefHasUserValue(name)) {
      prefs.clearUserPref(name);
    }
  }
  for (const [name, value] of Object.entries(saved)) {
    if (typeof value === "boolean") {
      prefs.setBoolPref(name, value);
    } else if (typeof value === "number") {
      prefs.setIntPref(name, value);
    } else {
      prefs.setStringPref(name, value);
    }
  }
}

async function readOptionalFile(path) {
  try {
    return (await IOUtils.exists(path)) ? await IOUtils.readUTF8(path) : null;
  } catch (e) {
    return null;
  }
}

async function snapshot() {
  await Store.init();
  const files = {};
  for (const [key, path] of Object.entries(FILES)) {
    const content = await readOptionalFile(path());
    if (content !== null) {
      files[key] = content;
    }
  }
  return {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    settings: { ...Store.settings },
    apps: Store.apps.map(app => {
      const copy = { ...app };
      delete copy.userContextId; // a session belongs to this profile
      return copy;
    }),
    autostart: !!Tray.isAutostart(),
    prefs: readPrefs(),
    files,
  };
}

function pickFile(win, mode, title, defaultName = "") {
  return new Promise(resolve => {
    const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    picker.init(win.browsingContext, title, mode);
    picker.appendFilter("Dockdragon settings (*.json)", "*.json");
    picker.appendFilters(Ci.nsIFilePicker.filterAll);
    if (defaultName) {
      picker.defaultString = defaultName;
      picker.defaultExtension = "json";
    }
    picker.open(result =>
      resolve(result === Ci.nsIFilePicker.returnCancel ? null : picker.file)
    );
  });
}

// Asks for a file and reads it. null when the person cancels.
async function openDataFile(win, title) {
  const file = await pickFile(win, Ci.nsIFilePicker.modeOpen, title);
  if (!file) {
    return null;
  }
  if (file.fileSize > MAX_FILE_BYTES) {
    throw new Error("the file is too big to be a Dockdragon settings file");
  }
  let data;
  try {
    data = JSON.parse(await IOUtils.readUTF8(file.path));
  } catch (e) {
    throw new Error("this is not a Dockdragon settings file");
  }
  if (data?.format !== FORMAT || !Array.isArray(data.apps)) {
    throw new Error("this is not a Dockdragon settings file");
  }
  if (!Number.isInteger(data.version) || data.version > VERSION) {
    throw new Error("this file comes from a newer Dockdragon");
  }
  return { file, data };
}

// OK / Cancel question; Cancel is the default button. true = confirmed.
function confirm(win, title, text, actionLabel) {
  const prompt = Services.prompt;
  const flags =
    prompt.BUTTON_POS_0 * prompt.BUTTON_TITLE_IS_STRING +
    prompt.BUTTON_POS_1 * prompt.BUTTON_TITLE_CANCEL +
    prompt.BUTTON_POS_1_DEFAULT;
  return (
    prompt.confirmEx(win, title, text, flags, actionLabel, null, null, null, {}) === 0
  );
}

const confirmImport = (win, name, summary) =>
  confirm(
    win,
    "Import data",
    `Import "${name}"?\n\n${summary}\n\n` +
      "This replaces ALL your current Dockdragon settings, dock apps and lists. " +
      "Dock apps that are not in the file are removed, with their saved logins.\n\n" +
      "Logins and cookies are not in the file: imported apps start signed out. " +
      "The file can contain scripts that run inside your dock apps, so only import a file you trust.",
    "Import"
  );

const two = n => String(n).padStart(2, "0");

export const SettingsTransfer = {
  // Dock settings and the options of Power Sleep, the ad blocker and the VPN
  // back to their defaults, after a question. Lists, timers' lists and the
  // dock apps are not touched.
  async resetSettings(win) {
    try {
      if (
        !confirm(
          win,
          "Reset dock settings",
          "Reset these to their defaults?\n\n" +
            "- the dock: position, size, icon size, auto hide, unread badges and toolbar in dock apps\n" +
            "- the Power Sleep, ad blocker and VPN settings (modes, timers and other options)\n\n" +
            "Not touched: your dock apps and their data, and all lists (specific and exception lists, VPN servers, filter lists).",
          "Reset"
        )
      ) {
        return;
      }
      await Store.resetSettings();
      for (const name of prefsToReset(Services.prefs.getChildList(PREF_ROOT))) {
        if (Services.prefs.prefHasUserValue(name)) {
          Services.prefs.clearUserPref(name);
        }
      }
    } catch (e) {
      console.error("[Dockdragon] reset failed", e);
      Services.prompt.alert(win, "Reset dock settings", `Could not reset: ${e.message ?? e}`);
    }
  },

  async exportSettings(win) {
    try {
      const d = new Date();
      const file = await pickFile(
        win,
        Ci.nsIFilePicker.modeSave,
        "Export data",
        `dockdragon-settings-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.json`
      );
      if (!file) {
        return;
      }
      const data = await snapshot();
      await IOUtils.writeUTF8(file.path, JSON.stringify(data, null, 2));
      Services.prompt.alert(
        win,
        "Export data",
        `Exported ${data.apps.length} dock app${data.apps.length === 1 ? "" : "s"} and all settings to:\n${file.path}\n\n` +
          "Logins and cookies are not included."
      );
    } catch (e) {
      console.error("[Dockdragon] export failed", e);
      Services.prompt.alert(win, "Export data", `Could not export: ${e.message ?? e}`);
    }
  },

  // hooks.launchApps(addedApps) starts the new apps; running ones are left
  // alone.
  async addData(win, hooks) {
    try {
      const opened = await openDataFile(win, "Add data");
      if (!opened) {
        return;
      }
      const { file, data } = opened;
      await Store.init();

      const candidates = data.apps.filter(a => !BUILTIN_APPS.has(a?.id));
      const usedIds = new Set();
      const apps = candidates.map(a => cleanApp(a, usedIds, isWebAddress, newId)).filter(Boolean);
      const skipped = candidates.length - apps.length;
      const filePrefs = cleanPrefs(data.prefs);
      const current = name => parseList(Services.prefs.getStringPref(name, "[]"));
      // Worked out twice: for the question, and again after it, so that a
      // change made while it was open is not lost.
      const plan = () => ({
        apps: missingApps(Store.apps, apps, comparable),
        lists: ADD_LISTS.map(([name, label]) => ({
          name,
          label,
          sites: newSites(current(name), parseList(filePrefs[name])),
        })).filter(list => list.sites.length),
      });

      const preview = plan();
      const skippedNote = skipped
        ? `\n\n${skipped} dock app${skipped === 1 ? "" : "s"} in the file skipped: no web address.`
        : "";
      if (!preview.apps.length && !preview.lists.length) {
        Services.prompt.alert(
          win,
          "Add data",
          `Nothing to add: you already have everything in "${file.leafName}".${skippedNote}`
        );
        return;
      }
      const names = preview.apps.slice(0, 8).map(a => `   ${a.name.slice(0, 60)}`);
      if (preview.apps.length > names.length) {
        names.push(`   and ${preview.apps.length - names.length} more`);
      }
      const lines = [
        ...(preview.apps.length ? [`Dock apps: ${preview.apps.length}`, ...names] : []),
        ...preview.lists.map(list => `${list.label}: ${list.sites.length} site${list.sites.length === 1 ? "" : "s"}`),
      ];
      if (
        !confirm(
          win,
          "Add data",
          `Add from "${file.leafName}"?\n\n${lines.join("\n")}${skippedNote}\n\n` +
            "Nothing you have is changed or removed. New apps start signed out, and can contain " +
            "scripts that run inside them, so only add from a file you trust.",
          "Add"
        )
      ) {
        return;
      }

      const todo = plan();
      for (const { name, sites } of todo.lists) {
        Services.prefs.setStringPref(name, JSON.stringify([...current(name), ...sites]));
      }
      const added = await Store.addApps(todo.apps);
      await hooks?.launchApps?.(added);
    } catch (e) {
      console.error("[Dockdragon] add data failed", e);
      Services.prompt.alert(win, "Add data", `Could not add: ${e.message ?? e}`);
    }
  },

  // hooks.applyApps(droppedApps) makes the dock follow the new list of apps
  // (stops the removed ones, starts the others again).
  async importSettings(win, hooks) {
    try {
      const opened = await openDataFile(win, "Import data");
      if (!opened) {
        return;
      }
      const { file, data } = opened;

      const usedIds = new Set();
      const apps = data.apps
        .map(a => {
          const own = BUILTIN_APPS.get(a?.id);
          return cleanApp(a, usedIds, own ? url => url === own : isWebAddress, newId);
        })
        .filter(Boolean);
      const settings = cleanSettings(data.settings);
      const prefs = cleanPrefs(data.prefs);
      const skipped = data.apps.length - apps.length;

      const summary =
        `${apps.length} dock app${apps.length === 1 ? "" : "s"}` +
        (skipped ? ` (${skipped} skipped: no web address)` : "") +
        `, ${Object.keys(settings).length} dock settings, ${Object.keys(prefs).length} Power Sleep / ad blocker / VPN and other options.`;
      if (!confirmImport(win, file.leafName, summary)) {
        return;
      }

      const dropped = await Store.replaceAll({ settings, apps });
      writePrefs(prefs);
      for (const [key, path] of Object.entries(FILES)) {
        const content = data.files?.[key];
        if (typeof content === "string" && content.length <= MAX_TEXT) {
          await IOUtils.makeDirectory(PathUtils.parent(path()), {
            createAncestors: true,
            ignoreExisting: true,
          });
          await IOUtils.writeUTF8(path(), content);
        }
      }
      if (typeof data.autostart === "boolean" && data.autostart !== !!Tray.isAutostart()) {
        Tray.setAutostart(data.autostart);
      }
      await hooks?.applyApps?.(dropped);
      Services.prompt.alert(
        win,
        "Import data",
        `Imported ${apps.length} dock app${apps.length === 1 ? "" : "s"} and the settings.\n\n` +
          "Custom ad blocker rules are picked up the next time the ad blocker rebuilds (at its next list refresh, or after a restart)."
      );
    } catch (e) {
      console.error("[Dockdragon] import failed", e);
      Services.prompt.alert(win, "Import data", `Could not import: ${e.message ?? e}`);
    }
  },
};
