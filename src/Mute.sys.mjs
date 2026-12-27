// Mute: no desktop notifications from one dock app. The muted app ids are kept
// in the pref dockdragon.mute.apps (DockStatus reads it for the badge). Web
// apps are muted by denying their site's notification permission; what was
// there before is saved and put back on unmute. An app that shares the tabs'
// session is therefore also quiet in normal tabs.
import { setInterval } from "resource://gre/modules/Timer.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";

const APPS = "dockdragon.mute.apps";
const SAVED = "dockdragon.mute.saved"; // { origin: permission before muting }
const TYPE = "desktop-notification";

const read = (pref, empty) => {
  try {
    return JSON.parse(Services.prefs.getStringPref(pref, "")) || empty;
  } catch (e) {
    return empty;
  }
};

// The principals of an app: its saved address and the page it shows now
// (some sites move to another domain after loading).
function principalsOf(app) {
  const urls = [app.url];
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const tab of win.gBrowser.tabs) {
      if (tab.getAttribute("dockdragon-app") === app.id) {
        urls.push(tab.linkedBrowser.currentURI?.spec);
      }
    }
  }
  const userContextId = app.useDefaultSession ? 0 : app.userContextId || 0;
  return urls
    .filter(url => /^https?:/.test(url))
    .map(url =>
      Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(url), {
        userContextId,
      })
    );
}

function sync() {
  try {
    const muted = read(APPS, []);
    const saved = read(SAVED, {});
    const wanted = new Map();
    for (const app of Store.apps) {
      if (muted.includes(app.id)) {
        for (const p of principalsOf(app)) {
          wanted.set(p.origin, p);
        }
      }
    }
    const perms = Services.perms;
    for (const [origin, principal] of wanted) {
      saved[origin] ??= perms.testExactPermissionFromPrincipal(principal, TYPE);
      perms.addFromPrincipal(principal, TYPE, perms.DENY_ACTION);
    }
    // Give back what belongs to apps that are no longer muted.
    for (const [origin, before] of Object.entries(saved)) {
      // A muted app that is not running keeps its current-page origin muted.
      const stem = origin.split("^")[0];
      if (wanted.has(origin) || Store.apps.some(a => muted.includes(a.id) && a.url.startsWith(stem))) {
        continue;
      }
      const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
      if (before) {
        perms.addFromPrincipal(principal, TYPE, before);
      } else {
        perms.removeFromPrincipal(principal, TYPE);
      }
      delete saved[origin];
    }
    Services.prefs.setStringPref(SAVED, JSON.stringify(saved));
  } catch (e) {
    console.error("[Dockdragon] mute failed", e);
  }
}

let started = false;

export const Mute = {
  init() {
    if (!started) {
      started = true;
      Store.init().then(sync);
      Store.onChange(sync);
      setInterval(sync, 15000);
    }
  },

  isMuted(appId) {
    return read(APPS, []).includes(appId);
  },

  set(appId, muted) {
    const ids = read(APPS, []).filter(id => id !== appId);
    if (muted) {
      ids.push(appId);
    }
    Services.prefs.setStringPref(APPS, JSON.stringify(ids));
    sync();
  },
};
