// Status badge on a dock app's icon (bottom left corner, opposite the unread
// badge in the top right):
//
//   half moon  - the app is asleep (Power Sleep)
//   no wifi    - there is no internet and the app cannot load
//   exclamation - the app's page did not load properly (Firefox error page)
//
// Standalone, like PowerSleep.sys.mjs. Its only hook is one try/catch call in
// Dock.sys.mjs (DockStatus.attach). It does not import anything from
// Dockdragon: dock apps are found through the `dockdragon-app` tab attribute,
// and the dock's buttons through #dd-list > .dd-app[data-app-id]. It adds its
// own <span class="dd-status"> to a button and its own style rule.

const DOCK_ATTR = "dockdragon-app";
const HTML_NS = "http://www.w3.org/1999/xhtml";

const mask = body =>
  "url(\"data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'>${body}</svg>`
  ) +
  "\")";

const STATES = {
  muted: {
    color: "#16a34a",
    text: " (muted)",
    glyph: mask(
      "<path d='M8 2a4 4 0 0 0-4 4v3L2.8 11.5h10.4L12 9V6a4 4 0 0 0-4-4zM6.6 12.8a1.5 1.5 0 0 0 2.8 0z' fill='black'/><path d='M2 2l12 12' stroke='black' stroke-width='1.8' stroke-linecap='round'/>"
    ),
  },
  sleeping: {
    color: "#2563eb",
    text: " (sleeping)",
    glyph: mask(
      "<path d='M12.8 9.6A5.6 5.6 0 1 1 6.4 3.2a4.6 4.6 0 0 0 6.4 6.4z' fill='black'/>"
    ),
  },
  offline: {
    color: "#6b7280",
    text: " (no internet)",
    glyph: mask(
      "<path d='M1.5 6a9.5 9.5 0 0 1 13 0M4 8.7a6 6 0 0 1 8 0M6.5 11.3a2.5 2.5 0 0 1 3 0' stroke='black' fill='none' stroke-width='1.6' stroke-linecap='round'/><circle cx='8' cy='13.4' r='1.1' fill='black'/><path d='M2.5 2.5l11 11' stroke='black' stroke-width='1.8' stroke-linecap='round'/>"
    ),
  },
  error: {
    color: "#dc2626",
    text: " (page did not load)",
    glyph: mask(
      "<path d='M8 2.8v6.2' stroke='black' stroke-width='2.2' stroke-linecap='round'/><circle cx='8' cy='12.6' r='1.3' fill='black'/>"
    ),
  },
};

const CSS =
  `.dd-status { position: absolute; bottom: -2px; left: -2px; width: 16px; height: 16px;
     box-sizing: border-box; border-radius: 50%; box-shadow: 0 0 0 2px var(--dd-fill, transparent);
     pointer-events: none; }
   .dd-status::before { content: ""; position: absolute; inset: 3px; background: #fff;
     mask: var(--dd-glyph) center / contain no-repeat; }` +
  Object.entries(STATES)
    .map(
      ([name, st]) =>
        `.dd-status[data-state="${name}"] { background: ${st.color}; --dd-glyph: ${st.glyph}; }`
    )
    .join("\n");

// Firefox's own error pages (no connection, bad certificate, blocked...).
const ERROR_PAGE = /^about:(neterror|certerror|blocked|httpsonlyerror)/;

const isAsleep = tab => tab.hasAttribute("pending") || !tab.linkedPanel;

function isOffline(win) {
  try {
    return (
      win.navigator.onLine === false ||
      Services.io.offline ||
      Services.io.connectivity === false
    );
  } catch (e) {
    return false;
  }
}

// "sleeping", "offline", "error" or "" (nothing to show) for a dock app tab.
export function stateOf(win, tab) {
  if (!tab) {
    return "";
  }
  if (isAsleep(tab)) {
    return "sleeping";
  }
  const offline = isOffline(win);
  if (offline && tab.hasAttribute("busy")) {
    return "offline"; // trying to load without internet
  }
  let spec = "";
  try {
    spec = tab.linkedBrowser.documentURI?.spec || "";
  } catch (e) {
    return "";
  }
  if (!ERROR_PAGE.test(spec)) {
    return "";
  }
  return offline || /[?&]e=netOffline\b/.test(spec) ? "offline" : "error";
}

function paint(doc, button, state) {
  let badge = button.querySelector(":scope > .dd-status");
  // Keep the tooltip in step: "Mail" -> "Mail (sleeping)".
  let title = button.getAttribute("title") || "";
  for (const st of Object.values(STATES)) {
    if (st.text && title.endsWith(st.text)) {
      title = title.slice(0, -st.text.length);
    }
  }
  const wanted = title + (STATES[state]?.text || "");
  if (button.getAttribute("title") !== wanted) {
    button.setAttribute("title", wanted);
  }
  if (!state) {
    badge?.remove();
    return;
  }
  if (!badge) {
    badge = doc.createElementNS(HTML_NS, "span");
    badge.className = "dd-status";
    button.append(badge);
  }
  if (badge.dataset.state !== state) {
    badge.dataset.state = state;
  }
}

const attached = new WeakSet();

export const DockStatus = {
  attach(win) {
    if (attached.has(win)) {
      return;
    }
    attached.add(win);
    const doc = win.document;
    const style = doc.createElementNS(HTML_NS, "style");
    style.id = "dockdragon-status-style";
    style.textContent = CSS;
    doc.documentElement.appendChild(style);

    const update = () => {
      try {
        const list = doc.getElementById("dd-list");
        if (!list) {
          return;
        }
        const tabs = new Map();
        for (const tab of win.gBrowser.tabs) {
          const id = tab.getAttribute(DOCK_ATTR);
          if (id) {
            tabs.set(id, tab);
          }
        }
        for (const button of list.querySelectorAll(".dd-app")) {
          let state = stateOf(win, tabs.get(button.dataset.appId));
          // Mute.sys.mjs's list; a load problem still shows first.
          const muted = Services.prefs.getStringPref("dockdragon.mute.apps", "");
          if ((!state || state === "sleeping") && muted.includes(JSON.stringify(button.dataset.appId))) {
            state = "muted";
          }
          // The Hub sleeps without a badge: mail keeps arriving meanwhile.
          if (state === "sleeping" && button.dataset.appId === "dockdragon-hub") {
            state = "";
          }
          paint(doc, button, state);
        }
      } catch (e) {
        console.error("[Dockdragon] status badges failed", e);
      }
    };
    // Many events can arrive together (a page load changes several tab
    // attributes): update once.
    let pending = 0;
    const schedule = e => {
      if (e?.type === "TabAttrModified" && !e.target.hasAttribute?.(DOCK_ATTR)) {
        return;
      }
      if (!pending) {
        pending = win.setTimeout(() => {
          pending = 0;
          update();
        }, 100);
      }
    };

    const events = [
      "TabOpen",
      "TabSelect",
      "TabAttrModified", // title and loading changes (error pages included)
      "TabBrowserDiscarded", // went to sleep
      "SSTabRestoring", // waking up
      "SSTabRestored",
    ];
    const container = win.gBrowser.tabContainer;
    Services.prefs.addObserver("dockdragon.mute.apps", schedule);
    for (const type of events) {
      container.addEventListener(type, schedule);
    }
    win.addEventListener("online", schedule);
    win.addEventListener("offline", schedule);
    const poll = win.setInterval(schedule, 15000); // safety net
    let observer = null;
    win.addEventListener(
      "unload",
      () => {
        for (const type of events) {
          container.removeEventListener(type, schedule);
        }
        win.removeEventListener("online", schedule);
        win.removeEventListener("offline", schedule);
        win.clearInterval(poll);
        Services.prefs.removeObserver("dockdragon.mute.apps", schedule);
        observer?.disconnect();
      },
      { once: true }
    );

    // The dock list is built after this runs and rebuilt whenever the apps
    // change: paint again after each rebuild.
    let tries = 0;
    const hookList = () => {
      const list = doc.getElementById("dd-list");
      if (list) {
        observer = new win.MutationObserver(schedule);
        observer.observe(list, { childList: true });
        update();
      } else if (++tries < 40 && !win.closed) {
        win.setTimeout(hookList, 500);
      }
    };
    hookList();
  }
};
