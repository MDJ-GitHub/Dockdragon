// Unread counts for dock apps. By default the count is read from the page
// title ("(3) Inbox"); sites listed in SiteRules use a script instead.

import {
  clearInterval,
  clearTimeout,
  setInterval,
  setTimeout,
} from "resource://gre/modules/Timer.sys.mjs";
import { SiteRules } from "resource:///modules/dockdragon/SiteRules.sys.mjs";

const DEFAULT_POLL_SECONDS = 5;
// A page that stays "busy" longer than this stops showing the spinner.
const MAX_LOADING_MS = 30000;

const tracked = new Map(); // appId -> { app, tab, timer, seconds }
const counts = new Map(); // appId -> unread number (only when above 0)
const listeners = new Set();
const external = new Set(); // ids whose count comes from outside the page
const loading = new Map(); // appId -> timer that clears the spinner
let initPromise = null;

function notify() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error(e);
    }
  }
}

function setCount(appId, value) {
  const next = Math.max(0, Number(value) || 0);
  if ((counts.get(appId) || 0) === next) {
    return;
  }
  if (next) {
    counts.set(appId, next);
  } else {
    counts.delete(appId);
  }
  notify();
}

// "(3) Inbox", "[12] Chat", "Inbox (3) - Mail", "Mail (3)"
export function countFromTitle(title) {
  if (!title) {
    return 0;
  }
  let m = /^\s*[([]\s*(\d{1,5})\s*\+?\s*[)\]]/.exec(title);
  if (!m) {
    m = /\((\d{1,5})\)\s*(?:[-–—|·]|$)/.exec(title);
  }
  return m ? parseInt(m[1], 10) : 0;
}

function hostOf(rec) {
  try {
    return rec.tab.linkedBrowser.currentURI.host;
  } catch (e) {
    // fall through
  }
  try {
    return Services.io.newURI(rec.app.url).host;
  } catch (e) {
    return "";
  }
}

// Turns the user's Unread Injection into a script that returns unreadCount.
function unreadScript(code) {
  return `(function () {\n${code}\n;return typeof unreadCount === "undefined" ? undefined : unreadCount;\n})()`;
}

async function runScript(browser, script) {
  try {
    const windowGlobal = browser.browsingContext?.currentWindowGlobal;
    if (!windowGlobal) {
      return null;
    }
    const result = await windowGlobal
      .getActor("DockdragonBadge")
      .sendQuery("Count", { script });
    return Number.isFinite(result) ? result : null;
  } catch (e) {
    return null; // page still loading, discarded, or not allowed
  }
}

function stopPolling(rec) {
  if (rec.timer) {
    clearInterval(rec.timer);
    rec.timer = 0;
    rec.seconds = 0;
  }
}

function startPolling(appId, rec, seconds) {
  if (rec.timer && rec.seconds === seconds) {
    return;
  }
  stopPolling(rec);
  rec.seconds = seconds;
  rec.timer = setInterval(() => evaluate(appId), seconds * 1000);
}

async function evaluate(appId) {
  const rec = tracked.get(appId);
  if (!rec || !rec.tab.isConnected || external.has(appId)) {
    return;
  }
  // The app's own Unread Injection wins over the site rules.
  const own = rec.app.unreadJs?.trim();
  const rule = own
    ? { script: unreadScript(own) }
    : SiteRules.forHost(hostOf(rec));
  if (rule?.script) {
    startPolling(appId, rec, rule.pollSeconds || DEFAULT_POLL_SECONDS);
    const value = await runScript(rec.tab.linkedBrowser, rule.script);
    if (value !== null && tracked.get(appId) === rec) {
      setCount(appId, value);
    }
    return;
  }
  stopPolling(rec);
  if (rule?.title === false) {
    setCount(appId, 0);
    return;
  }
  const browser = rec.tab.linkedBrowser;
  setCount(appId, countFromTitle(browser.contentTitle || rec.tab.label));
}

function registerActor() {
  try {
    ChromeUtils.registerWindowActor("DockdragonBadge", {
      parent: {
        esModuleURI: "resource:///modules/dockdragon/DockdragonBadgeParent.sys.mjs",
      },
      child: {
        esModuleURI: "resource:///modules/dockdragon/DockdragonBadgeChild.sys.mjs",
        // For CSS and JS Injection.
        events: { DOMDocElementInserted: {}, DOMContentLoaded: {} },
      },
      allFrames: false,
      matches: ["http://*/*", "https://*/*"],
    });
  } catch (e) {
    if (!/already/i.test(String(e))) {
      console.error("[Dockdragon] could not register the badge actor", e);
    }
  }
}

export const Badges = {
  init() {
    initPromise ??= (async () => {
      registerActor();
      await SiteRules.load();
    })();
    return initPromise;
  },

  get(appId) {
    return counts.get(appId) || 0;
  },

  // True while the app's page is loading or navigating.
  isLoading(appId) {
    return loading.has(appId);
  },

  setLoading(appId, isLoading) {
    const had = loading.has(appId);
    if (had) {
      clearTimeout(loading.get(appId));
      loading.delete(appId);
    }
    if (isLoading) {
      loading.set(
        appId,
        setTimeout(() => this.setLoading(appId, false), MAX_LOADING_MS)
      );
    }
    if (had !== isLoading) {
      notify();
    }
  },

  // Total unread over all apps (for the tray icon later).
  total() {
    let sum = 0;
    for (const n of counts.values()) {
      sum += n;
    }
    return sum;
  },

  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  // A count that does not depend on the page (null hands it back).
  setExternal(appId, value) {
    if (value === null) {
      external.delete(appId);
    } else {
      external.add(appId);
    }
    setCount(appId, value);
  },

  // Called when an app's tab is created.
  track(app, tab) {
    this.untrack(app.id);
    tracked.set(app.id, { app, tab, timer: 0, seconds: 0 });
    this.setLoading(app.id, tab.hasAttribute("busy"));
    evaluate(app.id);
  },

  untrack(appId) {
    const rec = tracked.get(appId);
    if (!rec) {
      return;
    }
    stopPolling(rec);
    tracked.delete(appId);
    this.setLoading(appId, false);
    if (!external.has(appId)) {
      setCount(appId, 0);
    }
  },

  // Called when the page title (or the page itself) changed.
  titleChanged(appId) {
    evaluate(appId);
  },
};
