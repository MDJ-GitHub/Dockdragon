// Persistent list of dock apps, stored as JSON in the profile folder.

import { Compat } from "resource:///modules/dockdragon/Compat.sys.mjs";

const FILE_NAME = "dockdragon.json";
// Session ids for dock apps start far above the ids Firefox hands out to
// its own containers.
const FIRST_SESSION_ID = 1000000;
const SETTINGS_VERSION = 2; // bump to reset the size defaults once
const DEFAULT_SETTINGS = {
  dockSize: "small", // tiny | small | medium | large | xlarge | huge
  dockPosition: "left", // left | right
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
    if ((saved?.settingsVersion || 1) < SETTINGS_VERSION) {
      // New defaults for the sizes (applied once).
      state.settings.dockSize = DEFAULT_SETTINGS.dockSize;
      state.settings.iconSize = DEFAULT_SETTINGS.iconSize;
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
