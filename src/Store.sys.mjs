// Persistent list of dock apps, stored as JSON in the profile folder.

import { Compat } from "resource:///modules/dockdragon/Compat.sys.mjs";

const FILE_NAME = "dockdragon.json";
// Session ids for dock apps start far above the ids Firefox hands out to
// its own containers.
const FIRST_SESSION_ID = 1000000;
const SETTINGS_VERSION = 3; // bump to apply new defaults once (v2: sizes, v3: tiny dock on the right)
const DEFAULT_SETTINGS = {
  dockSize: "tiny", // tiny | small | medium | large | xlarge | huge
  dockPosition: "right", // left | right
  iconSize: "small", // tiny | small | medium | large | xlarge | huge
  showToolbarInApps: false, // keep Firefox's toolbar visible inside dock apps
  autoHide: false, // slide the dock away a few seconds after the mouse leaves
  showBadges: true, // red unread counts on the dock icons
};
const state = {
  version: 1,
  apps: [],
  nextContainerId: FIRST_SESSION_ID,
  settingsVersion: SETTINGS_VERSION,
  settings: { ...DEFAULT_SETTINGS },
};
const listeners = new Set();
let ready = null;
let writeChain = Promise.resolve();

const dataPath = () => PathUtils.join(PathUtils.profileDir, FILE_NAME);

// Older versions stored icons as file: URLs, which the browser window cannot
// display. Convert them to data: URLs.
async function legacyIconToData(fileUrl) {
  try {
    const file = Services.io.newURI(fileUrl).QueryInterface(Ci.nsIFileURL).file;
    const data = await Compat.fileToDataUri(file.path);
    await IOUtils.remove(file.path, { ignoreAbsent: true });
    return data;
  } catch (e) {
    return "";
  }
}

async function load() {
  let needsSave = false;
  try {
    const saved = await IOUtils.readJSON(dataPath());
    if (Array.isArray(saved?.apps)) {
      state.apps = saved.apps;
    }
    if (saved?.settings && typeof saved.settings === "object") {
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (["string", "boolean"].includes(typeof saved.settings[key])) {
          state.settings[key] = saved.settings[key];
        }
      }
    }
    const savedVersion = saved?.settingsVersion || 1;
    if (savedVersion < 2) {
      // New default for the icon size (applied once).
      state.settings.iconSize = DEFAULT_SETTINGS.iconSize;
      needsSave = true;
    }
    if (savedVersion < 3) {
      // New defaults for the dock size and position (applied once).
      state.settings.dockSize = DEFAULT_SETTINGS.dockSize;
      state.settings.dockPosition = DEFAULT_SETTINGS.dockPosition;
      needsSave = true;
    }
    if (Number.isInteger(saved?.nextContainerId)) {
      state.nextContainerId = Math.max(saved.nextContainerId, FIRST_SESSION_ID);
    }
  } catch (e) {
    if (e.name !== "NotFoundError") {
      console.error("[Dockdragon] could not read " + FILE_NAME, e);
    }
  }
  let migrated = false;
  for (const app of state.apps) {
    if (app.icon?.startsWith("file:")) {
      app.icon = await legacyIconToData(app.icon);
      migrated = true;
    }
    if (!app.iconMode) {
      app.iconMode = app.icon ? "manual" : "current";
      migrated = true;
    }
  }
  if (migrated || needsSave) {
    await save();
  }
}

function save() {
  writeChain = writeChain
    .then(() =>
      IOUtils.writeJSON(dataPath(), state, { tmpPath: dataPath() + ".tmp" })
    )
    .catch(e => console.error("[Dockdragon] could not save " + FILE_NAME, e));
  return writeChain;
}

function notify() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error(e);
    }
  }
}

export const Store = {
  init() {
    ready ??= load();
    return ready;
  },

  get apps() {
    return state.apps;
  },

  get settings() {
    return state.settings;
  },

  async setSetting(key, value) {
    await this.init();
    if (!(key in DEFAULT_SETTINGS)) {
      return;
    }
    state.settings[key] = value;
    await save();
    notify();
  },

  // Back to the defaults. Pinned apps are not touched.
  async resetSettings() {
    await this.init();
    Object.assign(state.settings, DEFAULT_SETTINGS);
    await save();
    notify();
  },

  async setAppHidden(id, hidden) {
    await this.init();
    const app = state.apps.find(a => a.id === id);
    if (!app) {
      return;
    }
    app.hidden = !!hidden;
    await save();
    notify();
  },

  // A disabled app stays in the dock but is not loaded: no tab, no resources.
  async setAppDisabled(id, disabled) {
    await this.init();
    const app = state.apps.find(a => a.id === id);
    if (!app) {
      return;
    }
    app.disabled = !!disabled;
    await save();
    notify();
  },

  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  // fields: { name, url, sleepMinutes, useDefaultSession, userContextId,
  //           iconData? }
  async add(fields) {
    await this.init();
    const app = {
      id: Services.uuid.generateUUID().toString().slice(1, -1),
      name: fields.name,
      url: fields.url,
      sleepMinutes: fields.sleepMinutes,
      useDefaultSession: !!fields.useDefaultSession,
      userContextId: fields.userContextId || 0,
      icon: fields.iconData || "",
      iconMode: fields.iconMode || "current",
      css: fields.css || "",
      js: fields.js || "",
      unreadJs: fields.unreadJs || "",
      hidden: false,
      disabled: false,
    };
    state.apps.push(app);
    await save();
    notify();
    return app;
  },

  // An app shipped with Dockdragon: fixed id, default session, fixed icon.
  async addBuiltin({ id, name, url, sleepMinutes, icon }) {
    await this.init();
    if (state.apps.some(a => a.id === id)) {
      return;
    }
    state.apps.push({
      id, name, url, sleepMinutes, icon,
      iconMode: "manual", useDefaultSession: true, userContextId: 0,
      css: "", js: "", unreadJs: "", hidden: false, disabled: false,
    });
    await save();
    notify();
  },

  // fields: same as add(); iconMode / iconData are applied when present.
  async update(id, fields) {
    await this.init();
    const app = state.apps.find(a => a.id === id);
    if (!app) {
      return;
    }
    app.name = fields.name;
    app.url = fields.url;
    app.sleepMinutes = fields.sleepMinutes;
    app.useDefaultSession = !!fields.useDefaultSession;
    if ("userContextId" in fields) {
      app.userContextId = fields.userContextId || 0;
    }
    if (fields.iconMode) {
      app.iconMode = fields.iconMode;
    }
    if (typeof fields.iconData === "string") {
      app.icon = fields.iconData;
    }
    for (const key of ["css", "js", "unreadJs"]) {
      if (typeof fields[key] === "string") {
        app[key] = fields[key];
      }
    }
    await save();
    notify();
  },

  // extra: other fields to set at the same time, e.g. { iconTried: true }
  async setAppIcon(id, icon, extra = {}) {
    await this.init();
    const app = state.apps.find(a => a.id === id);
    if (!app) {
      return;
    }
    if (app.icon === icon && !Object.keys(extra).length) {
      return;
    }
    app.icon = icon;
    Object.assign(app, extra);
    await save();
    notify();
  },

  // Hands out a new, never reused isolated-session id.
  async allocateContainerId() {
    await this.init();
    const id = state.nextContainerId++;
    await save();
    return id;
  },

  async setContainer(id, userContextId) {
    await this.init();
    const app = state.apps.find(a => a.id === id);
    if (!app) {
      return;
    }
    app.userContextId = userContextId;
    await save();
    notify();
  },

  // Puts the apps that are shown in the given order. Hidden apps keep their
  // own places in the list.
  async reorder(visibleIds) {
    await this.init();
    const byId = new Map(state.apps.map(a => [a.id, a]));
    const ids = visibleIds.filter(id => byId.has(id));
    const slots = [];
    state.apps.forEach((app, index) => {
      if (ids.includes(app.id)) {
        slots.push(index);
      }
    });
    if (ids.length !== slots.length) {
      return;
    }
    const before = state.apps.map(a => a.id).join();
    ids.forEach((id, k) => {
      state.apps[slots[k]] = byId.get(id);
    });
    if (state.apps.map(a => a.id).join() === before) {
      return;
    }
    await save();
    notify();
  },

  // Import: replaces the settings and the whole list of apps (already checked
  // by SettingsTransfer). An app that is also in the old list keeps its
  // isolated session (logins); the others get a new one when they start.
  // Returns the apps that are no longer in the list.
  async replaceAll({ settings, apps }) {
    await this.init();
    const old = new Map(state.apps.map(a => [a.id, a]));
    const next = apps.map(app => ({
      ...app,
      userContextId: app.useDefaultSession ? 0 : old.get(app.id)?.userContextId || 0,
    }));
    const dropped = state.apps.filter(a => !next.some(n => n.id === a.id));
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (typeof settings?.[key] === typeof DEFAULT_SETTINGS[key]) {
        state.settings[key] = settings[key];
      }
    }
    state.apps = next;
    await save();
    notify();
    return dropped;
  },

  // Add data: puts apps (already checked by SettingsTransfer) at the end of
  // the list. They get their isolated session when they start.
  async addApps(apps) {
    await this.init();
    const added = apps.map(app => ({ ...app, userContextId: 0 }));
    if (added.length) {
      state.apps.push(...added);
      await save();
      notify();
    }
    return added;
  },

  async remove(id) {
    await this.init();
    const index = state.apps.findIndex(a => a.id === id);
    if (index < 0) {
      return null;
    }
    const [app] = state.apps.splice(index, 1);
    await save();
    notify();
    return app;
  },
};
