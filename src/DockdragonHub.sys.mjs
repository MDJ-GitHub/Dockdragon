// Dockdragon Hub, the built-in offline mail / RSS / calendar app.
// The UI is an ordinary dock app (so Power Sleep can unload it). mailcore.exe
// is started here, in the parent process, and polled here, so notifications
// and the unread badge keep working while the UI sleeps.
import { clearInterval, setInterval, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Badges: "resource:///modules/dockdragon/Badges.sys.mjs",
  Mute: "resource:///modules/dockdragon/Mute.sys.mjs",
  HubReminders: "resource:///modules/dockdragon/HubReminders.sys.mjs",
  Store: "resource:///modules/dockdragon/Store.sys.mjs",
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
});

export const HUB_ID = "dockdragon-hub";
const PREF = "dockdragon.hub.enabled"; // default true
const CONTENT = "chrome://browser/content/dockdragon-hub/";
const URL_UI = "resource://dockdragon-hub/index.html";
const POLL_MS = 5000;

let engine = null; // promise of { proc, port, secret }
let timer = 0;
let cursor = null;
let polling = false;
let added = false; // the dock entry has been seen this run
let syncing = Promise.resolve();

const enabled = () => Services.prefs.getBoolPref(PREF, true);

function freePort() {
  const socket = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  socket.init(-1, true, -1); // loopback only
  const { port } = socket;
  socket.close();
  return port;
}

async function post({ port, secret }, method, params) {
  const reply = await fetch(`http://127.0.0.1:${port}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Mail-Secret": secret },
    body: `{"method":${JSON.stringify(method)},"params":${params}}`,
  });
  return reply.text();
}

async function launch() {
  const exe = Services.dirsvc.get("GreD", Ci.nsIFile);
  exe.append("dockdragon-hub");
  exe.append(Services.appinfo.OS === "WINNT" ? "mailcore.exe" : "mailcore");
  const data = PathUtils.join(PathUtils.profileDir, "dockdragon-hub");
  await IOUtils.makeDirectory(data);
  const port = freePort();
  const secret = [0, 1].map(() => Services.uuid.generateUUID().toString().replace(/\W/g, "")).join("");
  const proc = await lazy.Subprocess.call({
    command: exe.path,
    arguments: [`--port=${port}`, `--secret=${secret}`, `--data=${data}`, `--parent=${Services.appinfo.processID}`],
  });
  const running = { proc, port, secret };
  proc.wait().then(() => (engine = null));
  for (let i = 0; i < 50; i++) {
    try {
      await post(running, "ping", "{}");
      return running;
    } catch (e) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  proc.kill();
  throw new Error("mailcore did not answer, see dockdragon-hub/engine.log in the profile");
}

function start() {
  engine ??= launch().catch(e => {
    engine = null;
    throw e;
  });
  return engine;
}

function openHub() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const button = win.document.querySelector(`.dd-app[data-app-id="${HUB_ID}"]`);
    if (button) {
      win.focus();
      if (!button.classList.contains("dd-active")) {
        button.click();
      }
      return;
    }
  }
}

function toast(name, title, text) {
  if (lazy.Mute.isMuted(HUB_ID)) {
    return;
  }
  try {
    const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
    alert.init(`dockdragon-hub-${name}`, CONTENT + "emailclienticon.png", title, text, true);
    Cc["@mozilla.org/alerts-service;1"]
      .getService(Ci.nsIAlertsService)
      .showAlert(alert, (subject, topic) => topic === "alertclickcallback" && openHub());
  } catch (e) {
    console.error("[Dockdragon] notification failed", e);
  }
}

async function poll() {
  if (polling) {
    return;
  }
  polling = true;
  try {
    // Browser start: ask for every reminder that is active now, not only the
    // ones whose half hour has just come.
    const startup =
      cursor === null ? JSON.parse(await post(await start(), "calendar_startup", "{}")).result || [] : [];
    const params = JSON.stringify(cursor === null ? {} : { since: cursor });
    const { ok, result } = JSON.parse(await post(await start(), "notify_poll", params));
    if (!ok || !timer) {
      return;
    }
    if (cursor === null && result.enabled && result.total) {
      toast("unread", "Dockdragon Hub", `You have ${result.total} unread emails`);
    }
    cursor = result.cursor;
    lazy.Badges.setExternal(HUB_ID, result.total);
    for (const mail of result.events) {
      toast(`mail-${mail.id}`, mail.from || mail.account, mail.subject);
    }
    lazy.HubReminders.update(
      lazy.Mute.isMuted(HUB_ID) ? [] : [...startup, ...(result.calendar || [])],
      async (method, args) => JSON.parse(await post(await start(), method, JSON.stringify(args))),
      openHub
    );
  } catch (e) {
    console.warn("[Dockdragon] Hub poll failed", e);
  } finally {
    polling = false;
  }
}

async function stop() {
  clearInterval(timer);
  timer = 0;
  cursor = null;
  lazy.Badges.setExternal(HUB_ID, null);
  lazy.HubReminders.reset();
  const running = await engine?.catch(() => null);
  engine = null;
  running?.proc.kill();
}

async function icon() {
  const bytes = new Uint8Array(await (await fetch(CONTENT + "emailclienticon.png")).arrayBuffer());
  let text = "";
  for (const b of bytes) {
    text += String.fromCharCode(b);
  }
  return "data:image/png;base64," + btoa(text);
}

// Makes the dock and the engine match the tick.
async function apply() {
  await lazy.Store.init();
  let app = lazy.Store.apps.find(a => a.id === HUB_ID);
  if (!app && added && enabled()) {
    // Removed from the dock by its right-click menu: untick it.
    added = false;
    Services.prefs.setBoolPref(PREF, false);
  }
  if (enabled() && !app) {
    added = true;
    await lazy.Store.addBuiltin({
      id: HUB_ID,
      name: "Dockdragon Hub",
      url: URL_UI,
      sleepMinutes: 5,
      icon: await icon(),
    });
    app = lazy.Store.apps.find(a => a.id === HUB_ID);
  } else if (!enabled() && app) {
    added = false;
    await lazy.Store.remove(HUB_ID);
    app = null;
  }
  added = !!app;
  if (app && !app.disabled) {
    if (!timer) {
      timer = setInterval(poll, POLL_MS);
      poll();
    }
  } else if (timer) {
    await stop();
  }
}

const sync = () => (syncing = syncing.then(apply).catch(e => console.error("[Dockdragon] Hub", e)));

let initDone = false;

const STROKE = "fill='none' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'";
// four apps in a grid, one of them filled
const GLYPH =
  `<rect x='2' y='2' width='5' height='5' rx='1.2' ${STROKE}/><rect x='9' y='2' width='5' height='5' rx='1.2' ${STROKE}/>` +
  `<rect x='2' y='9' width='5' height='5' rx='1.2' ${STROKE}/><rect x='9' y='9' width='5' height='5' rx='1.2' fill='currentColor'/>`;

// True when the menu's text is light (a dark menu), read from a real item.
function menuTextIsLight(win, popup) {
  const sample = popup.querySelector("menuitem:not([disabled]), menu:not([disabled])");
  for (const node of [sample, popup]) {
    const css = node ? String(win.getComputedStyle(node).color) : "";
    const n = css.match(/[\d.]+/g)?.map(Number);
    if (!n || n.length < 3 || (n.length > 3 && n[3] < 0.5)) {
      continue;
    }
    const k = /^color\(/.test(css) ? 255 : 1;
    return 0.299 * n[0] * k + 0.587 * n[1] * k + 0.114 * n[2] * k > 128;
  }
  return true;
}

function paintIcon(win, node, popup) {
  const color = menuTextIsLight(win, popup) ? "#ffffff" : "#000000";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' color='${color}'>${GLYPH}</svg>`;
  const uri = "data:image/svg+xml," + encodeURIComponent(svg);
  if (node.getAttribute("image") !== uri) {
    node.setAttribute("image", uri);
  }
}

export const DockdragonHub = {
  init() {
    if (initDone) {
      return;
    }
    initDone = true;
    const file = Cc["@mozilla.org/chrome/chrome-registry;1"]
      .getService(Ci.nsIChromeRegistry)
      .convertChromeURL(Services.io.newURI(CONTENT + "index.html"));
    Services.io
      .getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler)
      .setSubstitution("dockdragon-hub", Services.io.newURI(".", null, file));
    ChromeUtils.registerWindowActor("DockdragonHub", {
      parent: { esModuleURI: "resource:///modules/dockdragon/DockdragonHubParent.sys.mjs" },
      child: {
        esModuleURI: "resource:///modules/dockdragon/DockdragonHubChild.sys.mjs",
        events: { DOMDocElementInserted: {} },
      },
      matches: ["resource://dockdragon-hub/*"],
    });
    lazy.Store.onChange(sync);
    sync();
  },

  async rpc(method, params) {
    if (!enabled()) {
      return "";
    }
    return post(await start(), method, params);
  },

  // "Built-in Dock Apps" submenu of the dock options menu (Features.sys.mjs).
  createMenu(win, parent) {
    const doc = win.document;
    const menu = doc.createXULElement("menu");
    menu.setAttribute("label", "Built-in Dock Apps");
    menu.setAttribute("class", "menu-iconic");
    // The icon follows the menu's text colour: white on dark, black on light.
    const paint = e => e.target === parent && paintIcon(win, menu, parent);
    parent.addEventListener("popupshowing", paint);
    parent.addEventListener("popupshown", paint);
    const popup = doc.createXULElement("menupopup");
    const item = doc.createXULElement("menuitem");
    item.setAttribute("class", "menuitem-iconic");
    item.setAttribute("image", CONTENT + "emailclienticon.png");
    item.style.setProperty("--menuitem-icon", `url("${CONTENT}emailclienticon.png")`);
    item.setAttribute("label", "Dockdragon Hub");
    popup.addEventListener("popupshowing", () =>
      item.setAttribute("acceltext", enabled() ? "\u2713" : "")
    );
    item.addEventListener("command", () => {
      const next = !enabled();
      added = false;
      Services.prefs.setBoolPref(PREF, next);
      sync();
    });
    popup.append(item);
    menu.append(popup);
    return menu;
  },
};
