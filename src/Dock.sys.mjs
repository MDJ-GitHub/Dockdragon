import { AppTabs } from "resource:///modules/dockdragon/AppTabs.sys.mjs";
import { Badges } from "resource:///modules/dockdragon/Badges.sys.mjs";
import { Compat } from "resource:///modules/dockdragon/Compat.sys.mjs";
import { IconFinder } from "resource:///modules/dockdragon/IconFinder.sys.mjs";
import { CSS } from "resource:///modules/dockdragon/Style.sys.mjs";
import { PinDialog } from "resource:///modules/dockdragon/PinDialog.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";
import { DockShortcuts } from "resource:///modules/dockdragon/DockShortcuts.sys.mjs";
import { DockGroups } from "resource:///modules/dockdragon/DockGroups.sys.mjs";
import { Mute } from "resource:///modules/dockdragon/Mute.sys.mjs";
import { UnreadReminder } from "resource:///modules/dockdragon/UnreadReminder.sys.mjs";
import { Tray } from "resource:///modules/dockdragon/Tray.sys.mjs";

const LETTER_COLORS = [
  "#e5484d", "#f76b15", "#d29a00", "#30a46c", "#0090ff", "#8e4ec6", "#d6409f",
];

const DOCK_PX = { tiny: 47, small: 52, medium: 60, large: 72, xlarge: 84, huge: 96 };
const ICON_PX = { tiny: 20, small: 24, medium: 30, large: 38, xlarge: 46, huge: 56 };
const SIZE_CHOICES = [
  ["tiny", "Tiny"],
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
  ["xlarge", "Extra Large"],
  ["huge", "Huge"],
];

// Simple glyphs for the buttons at the end of the dock (drawn as masks, so
// they take the theme's text colour).
const GLYPHS = {
  apps:
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8s-2.3 4.5-6.5 4.5S1.5 8 1.5 8z' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round' fill='none'/><circle cx='8' cy='8' r='1.8' stroke='black' stroke-width='1.5' fill='none'/></svg>",
  options:
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M2 4h5M10 4h4M2 8h2M7 8h7M2 12h6M11 12h3' stroke='black' stroke-width='1.5' stroke-linecap='round' fill='none'/><circle cx='8.5' cy='4' r='1.6'/><circle cx='5.5' cy='8' r='1.6'/><circle cx='9.5' cy='12' r='1.6'/></svg>",
  firefox:
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle cx='8' cy='8' r='3' fill='none' stroke='black' stroke-width='1.6'/><path d='M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4' stroke='black' stroke-width='1.6' stroke-linecap='round'/></svg>",
};
const MASK_STROKE = "fill='none' stroke='black' stroke-width='1.1' stroke-linecap='round' stroke-linejoin='round'";
const mask16 = body =>
  `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'>${body}</svg>`;
// Window buttons (drawn as masks)
GLYPHS.close = mask16(`<path d='M3.5 3.5l9 9M12.5 3.5l-9 9' ${MASK_STROKE}/>`);
GLYPHS.maximize = mask16(`<rect x='3' y='3' width='10' height='10' rx='1.2' ${MASK_STROKE}/>`);
GLYPHS.restore = mask16(`<rect x='2.8' y='5.8' width='7.4' height='7.4' rx='1.2' ${MASK_STROKE}/><path d='M5.8 5.8V4.2c0-.7.5-1.2 1.2-1.2h5.2c.7 0 1.2.5 1.2 1.2v5.2c0 .7-.5 1.2-1.2 1.2h-1.8' ${MASK_STROKE}/>`);
GLYPHS.minimize = mask16(`<path d='M3 8.5h10' ${MASK_STROKE}/>`);
const glyphUrl = svg => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

// Menu icons: white on dark menus, black on light ones. The colour is written
// into each icon when its menu opens (see paintIcons).
const STROKE = "fill='none' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'";
const MENU_GLYPHS = {
  // circular arrow
  reload: `<path d='M13 3v4H9' ${STROKE}/><path d='M12.6 7A5 5 0 1 0 11 11.6' ${STROKE}/>`,
  // window with its toolbar filled in / empty
  toolbarShow: `<rect x='2' y='2.5' width='12' height='11' rx='1.8' ${STROKE}/><rect x='3' y='3.5' width='10' height='3' fill='currentColor'/>`,
  toolbarHide: `<rect x='2' y='2.5' width='12' height='11' rx='1.8' ${STROKE}/><path d='M5.5 11L8 8.5l2.5 2.5' ${STROKE}/>`,
  // the dock bar being stretched sideways
  dockSize: `<rect x='1.5' y='2' width='4' height='12' rx='1.2' ${STROKE}/><path d='M8 8h6.5M10 6L8 8l2 2M12.5 6l2 2-2 2' ${STROKE}/>`,
  // window with the dock on one side
  positionLeft: `<rect x='2' y='3' width='12' height='10' rx='1.8' ${STROKE}/><rect x='2.5' y='3.5' width='3.5' height='9' fill='currentColor'/>`,
  positionRight: `<rect x='2' y='3' width='12' height='10' rx='1.8' ${STROKE}/><rect x='10' y='3.5' width='3.5' height='9' fill='currentColor'/>`,
  // small and big square
  iconSize: `<rect x='2' y='7' width='7' height='7' rx='1.5' ${STROKE}/><rect x='9' y='2' width='5' height='5' rx='1.2' fill='currentColor'/>`,
  options: `<path d='M2 4h5M11 4h3M2 8h1.5M8 8h6M2 12h6M12 12h2' ${STROKE}/><circle cx='9' cy='4' r='1.7' ${STROKE}/><circle cx='5.7' cy='8' r='1.7' ${STROKE}/><circle cx='10' cy='12' r='1.7' ${STROKE}/>`,
  back: `<path d='M10 3L5 8l5 5' ${STROKE}/>`,
  forward: `<path d='M6 3l5 5-5 5' ${STROKE}/>`,
  edit: `<path d='M3 13l.7-3L10.5 3.2a1.4 1.4 0 0 1 2 0l.3.3a1.4 1.4 0 0 1 0 2L6 12.3z' ${STROKE}/>`,
  // eye with a slash / power button / arrow going back to the start
  hide: `<path d='M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8s-2.3 4.5-6.5 4.5S1.5 8 1.5 8z' ${STROKE}/><circle cx='8' cy='8' r='1.8' ${STROKE}/><path d='M3 13L13 3' ${STROKE}/>`,
  // the same eye without the slash (Hide/Show Dock Apps)
  eye: `<path d='M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8s-2.3 4.5-6.5 4.5S1.5 8 1.5 8z' ${STROKE}/><circle cx='8' cy='8' r='1.8' ${STROKE}/>`,
  power: `<path d='M8 2v5.5' ${STROKE}/><path d='M4.6 4.4a5.5 5.5 0 1 0 6.8 0' ${STROKE}/>`,
  reset: `<path d='M3 3v4h4' ${STROKE}/><path d='M3.4 7A5 5 0 1 1 5 11.6' ${STROKE}/>`,
  // rocket (Start with Windows)
  rocket: `<path d='M8 1.5c2 1.5 3 3.6 3 6V10H5V7.5c0-2.4 1-4.5 3-6z' ${STROKE}/><circle cx='8' cy='6.4' r='1.1' ${STROKE}/><path d='M5 8.5L3 11h2M11 8.5l2 2.5h-2M8 11.6V14' ${STROKE}/>`,
  // house (back to the origin page) / gear
  home: `<path d='M2.5 8L8 3l5.5 5M4 7v6h8V7' ${STROKE}/>`,
  settings: `<circle cx='8' cy='8' r='2.2' ${STROKE}/><path d='M8 1.8v1.8M8 12.4v1.8M1.8 8h1.8M12.4 8h1.8M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M12.4 3.6l-1.3 1.3M4.9 11.1l-1.3 1.3' ${STROKE}/>`,
  remove: `<path d='M3 4.5h10M6.2 4.5V3h3.6v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5' ${STROKE}/>`,
  // window with the dock folding away to the left
  autoHide: `<rect x='2' y='2.5' width='12' height='11' rx='1.8' ${STROKE}/><path d='M6 2.5v11' ${STROKE}/><path d='M11 6L9 8l2 2' ${STROKE}/>`,
  // app tile with an unread dot
  badge: `<rect x='2' y='4.5' width='9' height='9' rx='2' ${STROKE}/><circle cx='12' cy='4' r='2.5' fill='currentColor'/>`,
  // stack of disks (Manage Dock Data)
  manageData: `<ellipse cx='8' cy='4' rx='5.5' ry='2' ${STROKE}/><path d='M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2' ${STROKE}/>`,
  // tray with an arrow out of it / into it (Export / Import Data)
  exportSettings: `<path d='M2.5 9.5v3.2c0 .5.4.8.8.8h9.4c.4 0 .8-.3.8-.8V9.5' ${STROKE}/><path d='M8 10V2.5M5.2 5.2L8 2.5l2.8 2.7' ${STROKE}/>`,
  // tray with a plus over it (Add Data)
  addData: `<path d='M2.5 9.5v3.2c0 .5.4.8.8.8h9.4c.4 0 .8-.3.8-.8V9.5' ${STROKE}/><path d='M8 2.5v7.5M4.3 6.2h7.4' ${STROKE}/>`,
  importSettings: `<path d='M2.5 9.5v3.2c0 .5.4.8.8.8h9.4c.4 0 .8-.3.8-.8V9.5' ${STROKE}/><path d='M8 2.5V10M5.2 7.3L8 10l2.8-2.7' ${STROKE}/>`,
  // window with a bar chart (Task Manager)
  taskManager: `<rect x='2' y='2.5' width='12' height='11' rx='1.8' ${STROKE}/><path d='M5.2 11V8.5M8 11V5.5M10.8 11V7.2' ${STROKE}/>`,
  // stacked tiles (Dock Groups)
  groups: `<rect x='5' y='5' width='9' height='9' rx='2.5' ${STROKE}/><path d='M11 2.5H4.8A2.3 2.3 0 0 0 2.5 4.8V11' ${STROKE}/>`,
  // nuclear sign (Destroy a Dock Group)
  nuke: `<circle cx='8' cy='8' r='1.4' fill='currentColor'/><path d='M6.7 5.7L4.500 1.9a7 7 0 0 1 7 0L9.300 5.700a2.6 2.6 0 0 0-2.6 0zM10.6 8H15a7 7 0 0 1-3.5 6.100L9.3 10.300A2.6 2.6 0 0 0 10.6 8zM6.7 10.3l-2.2 3.800A7 7 0 0 1 1 8h4.400a2.6 2.6 0 0 0 1.300 2.300z' fill='currentColor'/>`,
  // alarm clock (Unread Reminder)
  reminder: `<circle cx='8' cy='9' r='5' ${STROKE}/><path d='M8 6.5V9l1.8 1.2M2.2 4.2l2.3-2M13.8 4.2l-2.3-2' ${STROKE}/>`,
  // bell with a slash (Do Not Disturb, Mute)
  dnd: `<path d='M4.5 11V7.2a3.5 3.5 0 0 1 7 0V11l1 1.2h-9z' ${STROKE}/><path d='M6.8 13.8h2.4' ${STROKE}/><path d='M2.5 2.5l11 11' ${STROKE}/>`,
  // on/off switch (Enable / Disable apps; the power symbol stays for Quit)
  toggle: `<rect x='1.5' y='4.5' width='13' height='7' rx='3.5' ${STROKE}/><circle cx='11' cy='8' r='1.8' fill='currentColor'/>`,
};
const iconAttrs = (name, cls) => ({ class: cls, "data-dd-glyph": name });

// Shows a dock app's own icon on its menu entry. Apps without one get the same
// coloured letter as on the dock.
function setAppIcon(item, app) {
  const letter = (app.name[0] || "?").toUpperCase().replace(/[<>&]/g, "?");
  const url =
    app.icon ||
    "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'>` +
          `<rect width='16' height='16' rx='4' fill='${colorFor(app.name)}'/>` +
          `<text x='8' y='12' font-size='11' font-family='sans-serif' text-anchor='middle' fill='white'>${letter}</text></svg>`
      );
  item.classList.add("menuitem-iconic");
  item.setAttribute("image", url);
  item.style.setProperty("--menuitem-icon", `url("${url.replace(/"/g, "%22")}")`);
}

// Colour helpers. Computed colours come back as rgb(), rgba() or color(srgb).
function parseColor(color) {
  const n = String(color || "").match(/[\d.]+/g)?.map(Number);
  if (!n || n.length < 3) {
    return null;
  }
  const k = /^color\(/.test(color) ? 255 : 1;
  return { r: n[0] * k, g: n[1] * k, b: n[2] * k, a: n.length > 3 ? n[3] : 1 };
}
const luma = c => 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
const blend = (top, under) => ({
  r: top.r * top.a + under.r * (1 - top.a),
  g: top.g * top.a + under.g * (1 - top.a),
  b: top.b * top.a + under.b * (1 - top.a),
  a: 1,
});
const cssColor = c =>
  `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;

// Whether the browser theme is dark. Set by the dock whenever it re-reads the
// theme (see applyTheme); used to guess before a menu has been drawn.
let themeIsDark = true;

// True when the menu's text is light, meaning the menu itself is dark. This
// reads the colour the menu really draws its labels in, so the icons always
// match the text, whatever the theme or the system setting is.
function isDarkMenu(win, popup) {
  const sample = popup.querySelector("menuitem:not([disabled]), menu:not([disabled])");
  for (const node of [sample, popup]) {
    if (!node) {
      continue;
    }
    const c = parseColor(win.getComputedStyle(node).color);
    if (c && c.a > 0.5) {
      return luma(c) > 128;
    }
  }
  return themeIsDark;
}

function paintIcons(win, popup) {
  const color = isDarkMenu(win, popup) ? "#ffffff" : "#000000";
  for (const node of popup.querySelectorAll("[data-dd-glyph]")) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' color='${color}'>${MENU_GLYPHS[node.getAttribute("data-dd-glyph")]}</svg>`;
    const uri = "data:image/svg+xml," + encodeURIComponent(svg);
    if (node.getAttribute("image") !== uri) {
      node.setAttribute("image", uri);
    }
  }
}

// Menus call paintIcons twice: from "popupshowing" (a first guess, because the
// menu is not drawn yet and may still hold the previous colours) and from
// "popupshown" (the real colours).

// Start the apps once per Firefox run, from the first normal window.
let startupDone = false;

// The dock lives in one window only. Later windows (New Window, popups,
// private windows) are plain Firefox windows.
let dockWindow = null;

// Apps that have no icon yet (and are not manual) get their best site icon.
async function fillMissingIcons(win) {
  for (const app of Store.apps.slice()) {
    if (win.closed) {
      return;
    }
    if (app.icon || app.iconMode === "manual" || app.iconTried) {
      continue;
    }
    const data = await IconFinder.findBest(win, app.url).catch(() => "");
    await Store.setAppIcon(app.id, data, { iconTried: true });
  }
}

function colorFor(name) {
  let hash = 0;
  for (const ch of name) {
    hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  }
  return LETTER_COLORS[hash % LETTER_COLORS.length];
}

export const Dock = {
  async attach(win) {
    const doc = win.document;
    if (doc.documentElement.getAttribute("windowtype") !== "navigator:browser") {
      return;
    }
    if (doc.getElementById("dockdragon-dock")) {
      return;
    }
    if (
      Compat.isPrivate(win) ||
      win.toolbar?.visible === false ||
      (dockWindow && !dockWindow.closed)
    ) {
      return;
    }
    Compat.initOnce();
    Compat.selfCheck(win);

    const container = doc.getElementById("browser");
    if (!container) {
      console.error("[Dockdragon] #browser container not found");
      return;
    }

    // Claim the dock before any await, so two windows opening together
    // cannot both get one.
    dockWindow = win;
    win.addEventListener(
      "unload",
      () => {
        if (dockWindow !== win) {
          return;
        }
        dockWindow = null;
        if (Services.startup.shuttingDown) {
          return;
        }
        // Firefox sometimes closes a transient window at start-up and keeps
        // another one: hand the dock to the next normal window.
        Services.tm.dispatchToMainThread(() => {
          for (const other of Services.wm.getEnumerator("navigator:browser")) {
            if (other !== win && !other.closed && !Compat.isPrivate(other)) {
              Dock.attach(other).catch(e =>
                console.error("[Dockdragon] dock hand-over failed", e)
              );
              break;
            }
          }
        });
      },
      { once: true }
    );

    await Store.init();
    await Badges.init();
    Mute.init();
    if (win.closed || doc.getElementById("dockdragon-dock")) {
      return;
    }

    Compat.addStyle(doc, "dockdragon-style", CSS);
    const el = (tag, props, kids) => Compat.el(doc, tag, props, kids);
    const xul = (tag, attrs = {}) => {
      const node = doc.createXULElement(tag);
      for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute(key, value);
      }
      return node;
    };

    const apps = new AppTabs(win);
    apps.init();

    const dock = doc.createXULElement("vbox");
    dock.id = "dockdragon-dock";
    const controls = el("div", { id: "dd-controls" });
    const list = el("div", { id: "dd-list" });
    const footer = el("div", { id: "dd-footer" });
    const main = el("div", { id: "dd-main" }, [list, footer]);
    dock.append(controls, main);
    // Scroll buttons, drag to reorder, hold a file over an app (DockList.sys.mjs).
    try {
      ChromeUtils.importESModule(
        "resource:///modules/dockdragon/DockList.sys.mjs"
      ).DockList.attach(win, {
        main,
        list,
        reorder: ids => Store.reorder(ids),
        openApp: id => {
          const app = Store.apps.find(a => a.id === id);
          if (app && !app.disabled && apps.activeAppId() !== id) {
            apps.open(app).catch(e => console.error("[Dockdragon] open failed", e));
          }
        },
      });
    } catch (e) {
      console.error("[Dockdragon] dock list extras unavailable", e);
    }

    // ---- Right-click menu for dock apps ----
    let menuApp = null;
    const menu = xul("menupopup");
    const editItem = xul("menuitem", {
      label: "Edit",
      ...iconAttrs("edit", "menuitem-iconic"),
    });
    const removeItem = xul("menuitem", {
      label: "Remove",
      ...iconAttrs("remove", "menuitem-iconic"),
    });
    const settingsItem = xul("menuitem", {
      label: "Settings",
      ...iconAttrs("settings", "menuitem-iconic"),
    });
    const hideItem = xul("menuitem", {
      label: "Hide",
      ...iconAttrs("hide", "menuitem-iconic"),
    });
    // Label and glyph follow the app: "Disable" or "Enable"
    const disableItem = xul("menuitem", {
      label: "Disable",
      ...iconAttrs("toggle", "menuitem-iconic"),
    });
    const resetItem = xul("menuitem", {
      label: "Reset",
      ...iconAttrs("reset", "menuitem-iconic"),
    });
    // Mute / Unmute: no notifications from this app (Mute.sys.mjs)
    const muteItem = xul("menuitem", {
      label: "Mute",
      ...iconAttrs("dnd", "menuitem-iconic"),
    });
    muteItem.addEventListener("command", () => {
      if (menuApp) {
        Mute.set(menuApp.id, !Mute.isMuted(menuApp.id));
      }
    });
    // Back / Forward / Reload sit in one row of icon buttons (CSS: dd-nav)
    const navRow = xul("menugroup", { class: "dd-nav" });
    const navButton = (label, glyph) =>
      xul("menuitem", {
        label,
        tooltiptext: label,
        "aria-label": label,
        ...iconAttrs(glyph, "menuitem-iconic"),
      });
    const backItem = navButton("Back", "back");
    const forwardItem = navButton("Forward", "forward");
    const appReloadItem = navButton("Reload", "reload");
    // Reloads, but goes back to the app's origin page (its saved address)
    const originReloadItem = navButton("Reload to Origin Page", "home");
    navRow.append(backItem, forwardItem, appReloadItem, originReloadItem);
    menu.append(
      navRow,
      xul("menuseparator"),
      editItem,
      settingsItem,
      muteItem,
      hideItem,
      disableItem,
      resetItem,
      removeItem
    );
    dock.appendChild(menu);
    const setDisabled = (item, off) => {
      if (off) {
        item.setAttribute("disabled", "true");
      } else {
        item.removeAttribute("disabled");
      }
    };
    menu.addEventListener("popupshowing", e => {
      if (e.target !== menu) {
        return;
      }
      paintIcons(win, menu);
      const browser = menuApp ? apps.browserFor(menuApp.id) : null;
      setDisabled(backItem, !browser?.canGoBack);
      setDisabled(forwardItem, !browser?.canGoForward);
      setDisabled(appReloadItem, !browser);
      setDisabled(originReloadItem, !browser);
      setDisabled(settingsItem, !browser);
      muteItem.setAttribute("label", menuApp && Mute.isMuted(menuApp.id) ? "Unmute" : "Mute");
      const off = !!menuApp?.disabled;
      disableItem.setAttribute("label", off ? "Enable" : "Disable");
    });
    menu.addEventListener("popupshown", e => {
      if (e.target === menu) {
        paintIcons(win, menu);
      }
    });
    const menuBrowser = () => (menuApp ? apps.browserFor(menuApp.id) : null);
    backItem.addEventListener("command", () => menuBrowser()?.goBack());
    forwardItem.addEventListener("command", () => menuBrowser()?.goForward());
    appReloadItem.addEventListener("command", () => menuBrowser()?.reload());
    originReloadItem.addEventListener("command", () => {
      const browser = menuBrowser();
      if (browser && menuApp) {
        browser.fixupAndLoadURIString(menuApp.url, {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        });
      }
    });
    // Settings: Firefox's own site settings (Page Info, Permissions tab) for
    // the page the app shows, using the app's own session.
    settingsItem.addEventListener("command", () => {
      const browser = menuBrowser();
      if (!browser) {
        return;
      }
      try {
        win.BrowserCommands.pageInfo(
          browser.currentURI.spec,
          "permTab",
          null,
          browser.browsingContext,
          browser
        );
      } catch (e) {
        console.error("[Dockdragon] Page Info failed, opening privacy settings", e);
        win.openTrustedLinkIn("about:preferences#privacy", "tab");
      }
    });

    const addApp = async () => {
      const fields = await PinDialog.open(win, null);
      if (!fields) {
        return;
      }
      fields.userContextId = fields.useDefaultSession
        ? 0
        : await Store.allocateContainerId();
      const app = await Store.add(fields);
      // Let the slide and the pop finish first: opening the app moves the dock.
      // A new app only zooms in, so that move is not animated either.
      noSlideUntil = Date.now() + 3000;
      win.setTimeout(
        () => apps.launch(app).catch(e => console.error("[Dockdragon] launch failed", e)),
        400
      );
    };
    // The page the app shows now, if it is a normal web page.
    const currentPageOf = app => {
      try {
        const uri = apps.browserFor(app.id)?.currentURI;
        return uri && (uri.schemeIs("http") || uri.schemeIs("https")) ? uri.spec : "";
      } catch (e) {
        return "";
      }
    };
    const editApp = async app => {
      const fields = await PinDialog.open(win, app, {
        currentUrl: currentPageOf(app),
      });
      if (!fields) {
        return;
      }
      const wasRunning = !!apps.browserFor(app.id);
      const wasActive = apps.activeAppId() === app.id;
      fields.userContextId = app.userContextId || 0;
      if (!fields.useDefaultSession && !fields.userContextId) {
        fields.userContextId = await Store.allocateContainerId();
      }
      await Store.update(app.id, fields);
      // A changed address or session restarts the app: bring it back up.
      if (wasRunning && !app.disabled) {
        await apps
          .launch(app)
          .catch(e => console.error("[Dockdragon] launch failed", e));
        if (wasActive) {
          await apps.open(app).catch(() => {});
        }
      }
    };
    const removeApp = async app => {
      if (
        Services.prompt.confirm(
          win,
          "Remove app",
          `Remove "${app.name}" from the dock? Its saved logins and data will be deleted.`
        )
      ) {
        await DockGroups.vanish(win, list.querySelector(`[data-app-id="${app.id}"]`));
        const removed = await Store.remove(app.id);
        if (removed) {
          Compat.removeContainer(removed.userContextId);
        }
      }
    };
    // OK / Cancel question; Cancel is the default button. true = confirmed.
    const confirmAction = (title, text, actionLabel) => {
      const prompt = Services.prompt;
      const flags =
        prompt.BUTTON_POS_0 * prompt.BUTTON_TITLE_IS_STRING +
        prompt.BUTTON_POS_1 * prompt.BUTTON_TITLE_CANCEL +
        prompt.BUTTON_POS_1_DEFAULT;
      return (
        prompt.confirmEx(win, title, text, flags, actionLabel, null, null, null, {}) === 0
      );
    };
    // Hide: off the dock, but the app keeps running. Show it again from the
    // "Show/Hide Dock Items" button or the Hide/Show submenu of the dock menu.
    const setAppShown = async (app, shown) => {
      if (!shown && apps.activeAppId() === app.id) {
        apps.leave();
      }
      await Store.setAppHidden(app.id, !shown);
    };
    // Disable: the app is unloaded (no tab, no memory, no CPU) but stays in
    // the dock, greyed out. Its logins and data are kept.
    const setAppEnabled = async (app, enabled) => {
      if (!enabled && apps.activeAppId() === app.id) {
        apps.leave();
      }
      await Store.setAppDisabled(app.id, !enabled);
      if (enabled) {
        await apps
          .launch(app)
          .catch(e => console.error("[Dockdragon] launch failed", e));
      }
    };
    // After an import: stop the apps that are gone (their sessions are wiped)
    // and start the others again from the new list.
    const applyImportedApps = async dropped => {
      if (apps.activeAppId()) {
        apps.leave();
      }
      for (const app of dropped) {
        apps.close(app.id);
        Compat.removeContainer(app.userContextId);
      }
      for (const app of Store.apps.slice()) {
        apps.close(app.id);
        if (!app.disabled) {
          await apps
            .launch(app)
            .catch(e => console.error("[Dockdragon] launch failed", e));
          await new Promise(resolve => win.setTimeout(resolve, 300));
        }
      }
    };
    // After "Add data": start the new apps only.
    const launchAddedApps = async added => {
      for (const app of added) {
        if (!app.disabled) {
          await apps
            .launch(app)
            .catch(e => console.error("[Dockdragon] launch failed", e));
          await new Promise(resolve => win.setTimeout(resolve, 300));
        }
      }
    };
    // Reset: as if the app was removed and added again (new empty session).
    const resetApp = async app => {
      const shared = app.useDefaultSession;
      const host = (() => {
        try {
          return Services.io.newURI(app.url).host;
        } catch (e) {
          return app.url;
        }
      })();
      const text = shared
        ? `Reset "${app.name}"?\n\nThis app uses your normal browser session, so ` +
          `all cookies, local storage and cache of ${host} will be deleted - ` +
          `also for your regular tabs. You will be signed out.\n\nThis cannot be undone.`
        : `Reset "${app.name}"?\n\nIts cookies, local storage, cache and saved ` +
          `logins will be deleted and it starts again from scratch, as if it ` +
          `was removed and added again. It stays in the dock.\n\nThis cannot be undone.`;
      if (!confirmAction("Reset app", text, "Reset")) {
        return;
      }
      const wasActive = apps.activeAppId() === app.id;
      if (wasActive) {
        apps.leave();
      }
      apps.close(app.id);
      try {
        if (shared) {
          await Compat.clearSiteData(app.url);
        } else if (app.userContextId) {
          // A brand new session id; the old one is wiped.
          const oldId = app.userContextId;
          await Store.setContainer(app.id, await Store.allocateContainerId());
          Compat.removeContainer(oldId);
        }
      } catch (e) {
        console.error("[Dockdragon] reset failed", e);
        Services.prompt.alert(win, "Reset app", `Could not reset "${app.name}".`);
      }
      if (!app.disabled) {
        await apps
          .launch(app)
          .catch(e => console.error("[Dockdragon] launch failed", e));
        if (wasActive) {
          await apps.open(app).catch(() => {});
        }
      }
    };
    editItem.addEventListener("command", () => menuApp && editApp(menuApp));
    hideItem.addEventListener("command", () => menuApp && setAppShown(menuApp, false));
    DockShortcuts.attach(win, list);
    DockGroups.attach(win, list, {
      setAppEnabled,
      resetApp,
      paint: popup => paintIcons(win, popup),
      item(label, glyph, run) {
        const m = xul("menuitem", { label, ...(glyph && iconAttrs(glyph, "menuitem-iconic")) });
        m.addEventListener("command", run);
        return m;
      },
      submenu(label, glyph, fill) {
        const menu_ = xul("menu", { label, ...(glyph && iconAttrs(glyph, "menu-iconic")) });
        const popup = xul("menupopup");
        popup.addEventListener("popupshowing", e => {
          e.stopPropagation();
          popup.replaceChildren();
          fill(popup);
        });
        menu_.append(popup);
        return menu_;
      },
    });
    disableItem.addEventListener(
      "command",
      () => menuApp && setAppEnabled(menuApp, !!menuApp.disabled)
    );
    resetItem.addEventListener("command", () => menuApp && resetApp(menuApp));
    removeItem.addEventListener("command", () => menuApp && removeApp(menuApp));

    // ---- Dock apps ----
    const makeLetter = app => {
      const letter = el("span", {
        class: "dd-letter",
        text: (app.name[0] || "?").toUpperCase(),
      });
      letter.style.background = colorFor(app.name);
      return letter;
    };

    // Top-right corner of the icon: a spinning ring while the app is loading
    // or navigating, otherwise the red badge with the unread count.
    const applyBadge = (button, appId) => {
      const isLoading = Badges.isLoading(appId);
      const count = Badges.get(appId);
      let badge = button.querySelector(".dd-badge");
      if (!isLoading && !count) {
        badge?.remove();
        return;
      }
      if (!badge) {
        badge = el("span", { class: "dd-badge" });
        button.append(badge);
      }
      badge.classList.toggle("dd-loading", isLoading);
      badge.textContent = isLoading ? "" : count > 99 ? "99+" : String(count);
    };

    const makeAppButton = app => {
      let face;
      if (app.icon) {
        face = el("img", { src: app.icon, alt: "" });
        face.addEventListener("error", () => face.replaceWith(makeLetter(app)));
      } else {
        face = makeLetter(app);
      }
      const button = el(
        "button",
        {
          class: app.disabled ? "dd-app dd-disabled" : "dd-app",
          title: app.disabled ? `${app.name} (disabled)` : app.name,
          "data-app-id": app.id,
        },
        [face]
      );
      applyBadge(button, app.id);
      button.addEventListener("click", () => {
        if (app.disabled) {
          return; // enable it from its right-click menu
        }
        if (apps.activeAppId() === app.id) {
          apps.leave(); // clicking the open app again returns to your tabs
          return;
        }
        apps.open(app).catch(e => console.error("[Dockdragon] open failed", e));
      });
      button.addEventListener("contextmenu", e => {
        e.preventDefault();
        e.stopPropagation();
        menuApp = app;
        menu.openPopupAtScreen(e.screenX, e.screenY, true);
      });
      return button;
    };

    const updateActive = () => {
      const active = apps.activeAppId();
      for (const button of list.querySelectorAll(".dd-app")) {
        button.classList.toggle("dd-active", button.dataset.appId === active);
      }
      updateChrome();
    };
    apps.onActiveChange = updateActive;
    const stopBadges = Badges.onChange(() => {
      for (const button of list.querySelectorAll(".dd-app")) {
        applyBadge(button, button.dataset.appId);
      }
    });
    win.addEventListener("unload", stopBadges, { once: true });

    const render = () => {
      list.replaceChildren();
      for (const app of Store.apps) {
        if (!app.hidden) {
          list.append(makeAppButton(app));
        }
      }
      const add = el("button", {
        class: "dd-add",
        title: "Add Site",
        "aria-label": "Add Site",
      });
      add.addEventListener("click", addApp);
      list.append(add);
      updateActive();
    };

    // ---- Buttons at the end of the dock ----
    const footButton = (title, glyph) => {
      const icon = el("span", { class: "dd-glyph" });
      icon.style.maskImage = glyphUrl(glyph);
      return el(
        "button",
        { class: "dd-foot", title, "aria-label": title },
        [icon]
      );
    };
    const appsButton = footButton("Show/Hide Dock Items", GLYPHS.apps);
    const optionsButton = footButton("Dockdragon Options", GLYPHS.options);
    const firefoxButton = footButton("Firefox Menu", GLYPHS.firefox);
    footer.append(appsButton, optionsButton, firefoxButton);

    // ---- Window buttons (shown while a dock app hides the toolbar) ----
    const closeButton = footButton("Close", GLYPHS.close);
    const maximizeButton = footButton("Maximize", GLYPHS.maximize);
    const minimizeButton = footButton("Minimize", GLYPHS.minimize);
    for (const button of [closeButton, maximizeButton, minimizeButton]) {
      button.classList.add("dd-win");
    }
    closeButton.classList.add("dd-close");
    controls.append(closeButton, maximizeButton, minimizeButton);
    closeButton.addEventListener("click", () => win.close());
    minimizeButton.addEventListener("click", () => win.minimize());
    maximizeButton.addEventListener("click", () => {
      if (win.windowState === win.STATE_MAXIMIZED) {
        win.restore();
      } else {
        win.maximize();
      }
    });
    const updateMaximize = () => {
      const maximized = win.windowState === win.STATE_MAXIMIZED;
      maximizeButton.firstElementChild.style.maskImage = glyphUrl(
        maximized ? GLYPHS.restore : GLYPHS.maximize
      );
      const label = maximized ? "Restore" : "Maximize";
      maximizeButton.title = label;
      maximizeButton.setAttribute("aria-label", label);
    };
    win.addEventListener("sizemodechange", updateMaximize);
    updateMaximize();

    // Hides Firefox's toolbar while a dock app is showing (unless "Show
    // Toolbar in Dock Apps" is on). The tabs always stay:
    // - vertical tabs: the whole top toolbar goes, and with the custom title
    //   bar the window buttons move into the dock.
    // - horizontal tabs: only the address and bookmarks bars go, so the tab
    //   strip keeps its own window buttons.
    // The window buttons slide in from the screen edge while the dock apps
    // slide down to make room, and the other way round on a regular tab.
    let noSlideUntil = 0;
    const slideControls = change => {
      if (Date.now() < noSlideUntil) {
        change();
        return;
      }
      const controls = doc.getElementById("dd-controls");
      const main = doc.getElementById("dd-scrollwrap");
      const before = main?.getBoundingClientRect().top;
      const height = controls?.getBoundingClientRect().height;
      const root = doc.documentElement;
      const had = root.hasAttribute("dockdragon-window-controls");
      change();
      if (!main || win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        return;
      }
      const dy = before - main.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) {
        return;
      }
      const timing = { duration: 220, easing: "ease-out" };
      const away = `translateX(${Store.settings.dockPosition === "right" ? "" : "-"}100%)`;
      main.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], timing);
      // the apps always slide; the window buttons only when they come or go
      if (!controls || had === root.hasAttribute("dockdragon-window-controls")) {
        return;
      }
      if (dy < 0) {
        controls.animate([{ transform: away }, { transform: "none" }], timing);
      } else {
        // already hidden by now: keep it on screen, out of the flow, to leave
        Object.assign(controls.style, { display: "flex", position: "absolute", top: "0", left: "0", right: "0", height: `${height}px` });
        const done = () => controls.removeAttribute("style");
        controls.animate([{ transform: "none" }, { transform: away }], timing).finished.then(done, done);
      }
    };
    let chromeQueued = false;
    const updateChrome = () => {
      if (!chromeQueued) {
        chromeQueued = true;
        win.requestAnimationFrame(() => {
          chromeQueued = false;
          slideControls(applyChrome);
        });
      }
    };
    const applyChrome = () => {
      const root = doc.documentElement;
      const inApp = !!apps.activeAppId() && !Store.settings.showToolbarInApps;
      const vertical = Compat.hasVerticalTabs();
      root.toggleAttribute("dockdragon-hide-toolbar", inApp && vertical);
      root.toggleAttribute("dockdragon-hide-navbar", inApp && !vertical);
      root.toggleAttribute(
        "dockdragon-window-controls",
        inApp && vertical && root.hasAttribute("customtitlebar")
      );
    };

    const popupSide = () =>
      Store.settings.dockPosition === "right" ? "start_before" : "end_before";

    // 1) Dock apps: tick to show, untick to hide
    const appsMenu = xul("menupopup");
    appsMenu.addEventListener("popupshowing", () => {
      appsMenu.replaceChildren();
      if (!Store.apps.length) {
        appsMenu.append(xul("menuitem", { label: "No Apps Added", disabled: "true" }));
        return;
      }
      for (const app of Store.apps) {
        // no type="checkbox": its tick would take the place of the app's icon
        const label = app.name + DockGroups.note(app, "show");
        // the tick sits at the far right, like in the main options menu
        const item = xul("menuitem", { label, acceltext: app.hidden ? "" : "\u2713" });
        setAppIcon(item, app);
        item.addEventListener("command", () => Store.setAppHidden(app.id, !app.hidden));
        appsMenu.append(item);
      }
    });
    dock.appendChild(appsMenu);
    appsMenu.addEventListener("popupshowing", e => {
      if (e.target === appsMenu) {
        DockGroups.addTicks(win, appsMenu);
      }
    });
    appsButton.addEventListener("click", () =>
      appsMenu.openPopup(appsButton, popupSide())
    );

    // 2) Dockdragon options (a native command list)
    const radioSubmenu = (label, key, choices, glyph) => {
      const submenu = xul("menu", { label, ...iconAttrs(glyph, "menu-iconic") });
      const popup = xul("menupopup");
      submenu.appendChild(popup);
      const items = [];
      for (const [value, text] of choices) {
        const item = xul("menuitem", { type: "radio", name: key, label: text });
        item.addEventListener("command", () => Store.setSetting(key, value));
        popup.appendChild(item);
        items.push([value, item]);
      }
      const refresh = () => {
        for (const [value, item] of items) {
          if (Store.settings[key] === value) {
            item.setAttribute("checked", "true");
          } else {
            item.removeAttribute("checked");
          }
        }
      };
      return { submenu, refresh };
    };

    // A submenu with one checkbox per dock app (rebuilt each time it opens).
    const appChecklist = (label, glyph, isOn, toggle, note) => {
      const submenu = xul("menu", { label, ...iconAttrs(glyph, "menu-iconic") });
      const popup = xul("menupopup");
      submenu.appendChild(popup);
      popup.addEventListener("popupshowing", e => {
        if (e.target !== popup) {
          return;
        }
        popup.replaceChildren();
        if (!Store.apps.length) {
          popup.append(xul("menuitem", { label: "No Apps Added", disabled: "true" }));
          return;
        }
        for (const app of Store.apps) {
          const item = xul("menuitem", {
            label: app.name + (note?.(app) || ""),
            acceltext: isOn(app) ? "\u2713" : "",
          });
          setAppIcon(item, app);
          item.addEventListener("command", () => toggle(app, !isOn(app)));
          popup.append(item);
        }
      });
      return submenu;
    };

    // Fills a popup with the Dockdragon options. Used by the options button,
    // right-click on the dock, and the submenu in an app's right-click menu.
    const fillOptions = popup => {
      const reloadItem = xul("menuitem", {
        label: "Reload all Dock Apps",
        ...iconAttrs("reload", "menuitem-iconic"),
      });
      reloadItem.addEventListener("command", () => apps.reloadAll());
      const toolbarItem = xul("menuitem", iconAttrs("toolbarShow", "menuitem-iconic"));
      toolbarItem.addEventListener("command", () =>
        Store.setSetting("showToolbarInApps", !Store.settings.showToolbarInApps)
      );
      // An on/off entry: an icon on the left and a tick at the far right
      // (the "acceltext" slot) while it is on, like "Start with Windows".
      const tickItem = (label, glyph, onCommand) => {
        const item = xul("menuitem", {
          label,
          ...iconAttrs(glyph, "menuitem-iconic"),
        });
        item.addEventListener("command", onCommand);
        return item;
      };
      const autoHideItem = tickItem("Auto Hide Dock", "autoHide", () =>
        Store.setSetting("autoHide", !Store.settings.autoHide)
      );
      const badgesItem = tickItem("Show Unread Badges", "badge", () =>
        Store.setSetting("showBadges", !Store.settings.showBadges)
      );
      // Do Not Disturb lives in its own module (DoNotDisturb.sys.mjs); this item
      // and its two lines in the popupshowing handler are the only hooks.
      const dnd = () =>
        ChromeUtils.importESModule(
          "resource:///modules/dockdragon/DoNotDisturb.sys.mjs"
        ).DoNotDisturb;
      try {
        dnd().init(); // brings a saved Do Not Disturb back after a restart
      } catch (e) {
        console.error("[Dockdragon] Do Not Disturb unavailable", e);
      }
      const dndItem = tickItem("Do not Disturb", "dnd", () => {
        try {
          dnd().toggle(win);
        } catch (e) {
          console.error("[Dockdragon] Do Not Disturb failed", e);
        }
      });
      // Unread Reminder (UnreadReminder.sys.mjs), under Do not Disturb.
      UnreadReminder.init();
      const reminderItem = xul("menu", {
        label: "Unread Reminder",
        ...iconAttrs("reminder", "menu-iconic"),
      });
      const reminderPopup = xul("menupopup");
      const reminderChoices = UnreadReminder.choices.map(([value, label]) => {
        const item = xul("menuitem", { label, type: "radio" });
        item.addEventListener("command", e => {
          e.stopPropagation();
          UnreadReminder.set(value);
        });
        reminderPopup.append(item);
        return [value, item];
      });
      reminderItem.append(reminderPopup);
      // Opens Firefox's own task manager (about:processes), or goes to it if it
      // is already open.
      const taskManagerItem = xul("menuitem", {
        label: "Task Manager",
        ...iconAttrs("taskManager", "menuitem-iconic"),
      });
      taskManagerItem.addEventListener("command", () => {
        try {
          const url = "about:processes";
          const open = Array.from(win.gBrowser.tabs).find(
            tab => tab.linkedBrowser?.currentURI?.spec === url
          );
          if (open) {
            win.gBrowser.selectedTab = open;
          } else {
            win.openTrustedLinkIn(url, "tab");
          }
        } catch (e) {
          console.error("[Dockdragon] Task Manager failed", e);
        }
      });
      // Rocket icon like the other menu icons; the tick (acceltext) is at the far right.
      const autostartItem = xul("menuitem", {
        label: "Start with Windows",
        ...iconAttrs("rocket", "menuitem-iconic"),
      });
      autostartItem.addEventListener("command", () => {
        const on = Tray.isAutostart();
        const ok = confirmAction(
          "Start with Windows",
          on
            ? "Stop Dockdragon from starting when you sign in to Windows?"
            : "Start Dockdragon automatically when you sign in to Windows?\n\nIt starts hidden in the system tray.",
          on ? "Turn Off" : "Turn On"
        );
        if (ok) {
          Tray.setAutostart(!on);
        }
      });
      // Everything Dockdragon keeps goes to / comes from one file
      // (SettingsTransfer.sys.mjs).
      const transfer = () =>
        ChromeUtils.importESModule(
          "resource:///modules/dockdragon/SettingsTransfer.sys.mjs"
        ).SettingsTransfer;
      const dataItem = (label, glyph, action) => {
        const item = xul("menuitem", { label, ...iconAttrs(glyph, "menuitem-iconic") });
        item.addEventListener("command", () => {
          try {
            action();
          } catch (e) {
            console.error(`[Dockdragon] ${label} unavailable`, e);
          }
        });
        return item;
      };
      const manageDataMenu = xul("menu", {
        label: "Manage Dock Data",
        ...iconAttrs("manageData", "menu-iconic"),
      });
      const manageDataPopup = xul("menupopup");
      manageDataPopup.append(
        dataItem("Add data", "addData", () =>
          transfer().addData(win, { launchApps: launchAddedApps })
        ),
        dataItem("Import data", "importSettings", () =>
          transfer().importSettings(win, { applyApps: applyImportedApps })
        ),
        dataItem("Export data", "exportSettings", () => transfer().exportSettings(win)),
        dataItem("Reset dock settings", "reset", () => transfer().resetSettings(win))
      );
      manageDataMenu.append(manageDataPopup);
      const quitItem = xul("menuitem", {
        label: "Quit Dockdragon",
        ...iconAttrs("power", "menuitem-iconic"),
      });
      quitItem.addEventListener("command", () => {
        if (
          confirmAction(
            "Quit Dockdragon",
            "Quit Dockdragon?\n\nAll browser windows close and the dock apps stop running (no more notifications).",
            "Quit"
          )
        ) {
          Tray.quit();
        }
      });
      const sizeMenu = radioSubmenu("Dock Size", "dockSize", SIZE_CHOICES, "dockSize");
      const positionMenu = radioSubmenu(
        "Dock Position",
        "dockPosition",
        [
          ["left", "Left"],
          ["right", "Right"],
        ],
        "positionLeft"
      );
      const iconMenu = radioSubmenu("Icon Size", "iconSize", SIZE_CHOICES, "iconSize");
      // The separator that closes the optional features' section (Power Sleep,
      // ad blocker, VPN); they are inserted in front of it, each section being
      // opened by one separator of its own.
      const lastSeparator = xul("menuseparator");
      popup.append(
        dndItem,
        toolbarItem,
        autoHideItem,
        badgesItem,
        reminderItem,
        xul("menuseparator"),
        DockGroups.menu(win),
        appChecklist(
          "Show/Hide Dock Items",
          "eye",
          app => !app.hidden,
          setAppShown,
          app => DockGroups.note(app, "show")
        ),
        appChecklist(
          "Enable/Disable Dock Apps",
          "toggle",
          app => !app.disabled,
          setAppEnabled,
          app => DockGroups.note(app, "enable")
        ),
        xul("menuseparator"),
        sizeMenu.submenu,
        positionMenu.submenu,
        iconMenu.submenu,
        lastSeparator,
        manageDataMenu,
        autostartItem,
        reloadItem,
        taskManagerItem,
        quitItem
      );
      // Optional features (Power Sleep, ad blocker...) add their own menu
      // section here. Their code lives in Features.sys.mjs and the modules it
      // lists; this is the only menu hook.
      try {
        ChromeUtils.importESModule(
          "resource:///modules/dockdragon/Features.sys.mjs"
        ).Features.addMenus(win, popup, lastSeparator);
      } catch (e) {
        console.error("[Dockdragon] optional features menu unavailable", e);
      }
      // Built-in Dock Apps sits just under Icon Size, not with the other features.
      const builtIn = [...popup.children].find(n => n.getAttribute("label") === "Built-in Dock Apps");
      if (builtIn) {
        iconMenu.submenu.after(builtIn);
      }
      popup.addEventListener("popupshowing", e => {
        if (e.target !== popup) {
          return;
        }
        const shown = Store.settings.showToolbarInApps;
        toolbarItem.setAttribute(
          "label",
          shown ? "Hide Toolbar in Dock Apps" : "Show Toolbar in Dock Apps"
        );
        toolbarItem.setAttribute("data-dd-glyph", shown ? "toolbarHide" : "toolbarShow");
        positionMenu.submenu.setAttribute(
          "data-dd-glyph",
          Store.settings.dockPosition === "right" ? "positionRight" : "positionLeft"
        );
        const setTick = (item, on) => item.setAttribute("acceltext", on ? "\u2713" : "");
        setTick(autoHideItem, Store.settings.autoHide);
        setTick(badgesItem, Store.settings.showBadges);
        try {
          setTick(dndItem, dnd().isOn());
          dndItem.setAttribute("label", dnd().label());
        } catch (e) {
          console.error("[Dockdragon] Do Not Disturb state unavailable", e);
        }
        for (const [value, item] of reminderChoices) {
          item.toggleAttribute("checked", value === UnreadReminder.minutes());
        }
        reminderItem.setAttribute("label", UnreadReminder.label());
        // read fresh each time, so a change made in the tray shows here too
        setTick(autostartItem, Tray.isAutostart());
        sizeMenu.refresh();
        positionMenu.refresh();
        iconMenu.refresh();
        paintIcons(win, popup);
      });
      popup.addEventListener("popupshown", e => {
        if (e.target === popup) {
          paintIcons(win, popup);
        }
      });
    };

    const optionsMenu = xul("menupopup");
    fillOptions(optionsMenu);
    dock.appendChild(optionsMenu);

    const appOptions = xul("menu", {
      label: "Dockdragon Options",
      ...iconAttrs("options", "menu-iconic"),
    });
    const appOptionsPopup = xul("menupopup");
    fillOptions(appOptionsPopup);
    appOptions.appendChild(appOptionsPopup);
    menu.append(xul("menuseparator"), appOptions);

    // The same submenu for the dock group menu (DockGroups.sys.mjs).
    const groupOptions = xul("menu", {
      label: "Dockdragon Options",
      ...iconAttrs("options", "menu-iconic"),
    });
    const groupOptionsPopup = xul("menupopup");
    fillOptions(groupOptionsPopup);
    groupOptions.appendChild(groupOptionsPopup);
    win.dockdragonGroupOptions = groupOptions;

    // Esc on one of our cards closes only the card. The key is used up here, so
    // nothing behind the card (the window itself) gets to act on it.
    win.addEventListener(
      "keydown",
      e => {
        if (e.key !== "Escape") {
          return;
        }
        const dlg = [...doc.querySelectorAll('dialog[id^="dd-"]')].findLast(d => d.open);
        if (!dlg) {
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.repeat) {
          return;
        }
        const popup = dlg.querySelector(":popover-open");
        if (popup) {
          popup.hidePopover(); // the emoji picker first
          return;
        }
        // the cards animate their own closing when they handle "cancel"
        if (dlg.dispatchEvent(new win.Event("cancel", { cancelable: true }))) {
          dlg.close();
        }
      },
      true
    );

    // Windows shows its own Restore / Move / Close menu for a right-click on
    // draggable space unless the page claims the click. So claim every
    // right-click in the dock first, before any other handling.
    dock.addEventListener("contextmenu", e => e.preventDefault(), true);
    // Then show our options (app buttons stop the event and show their own).
    dock.addEventListener("contextmenu", e => {
      if (!e.target.closest("menupopup")) {
        optionsMenu.openPopupAtScreen(e.screenX, e.screenY, true);
      }
    });

    optionsButton.addEventListener("click", () =>
      optionsMenu.openPopup(optionsButton, popupSide())
    );

    // 3) Firefox's own menu (the same list as the toolbar's menu button),
    // opened beside our button because the toolbar may be hidden.
    firefoxButton.addEventListener("click", e => {
      const position =
        Store.settings.dockPosition === "right" ? "start_after" : "end_after";
      Compat.toggleAppMenu(win, firefoxButton, position, e).catch(err =>
        console.error("[Dockdragon] could not open the Firefox menu", err)
      );
    });

    // ---- Permission prompts ----
    // Firefox anchors them to the address bar. While a dock app hides the
    // toolbar there is no usable anchor, so the prompt never shows up where
    // you can see it. Anchor it to the app's dock button instead.
    try {
      const notifications = win.PopupNotifications;
      const original = notifications?._getVisibleAnchorElement;
      if (notifications && !notifications._ddAnchorHooked) {
        notifications._ddAnchorHooked = true;
        notifications._getVisibleAnchorElement = function (anchor) {
          const root = doc.documentElement;
          if (
            root.hasAttribute("dockdragon-hide-toolbar") ||
            root.hasAttribute("dockdragon-hide-navbar")
          ) {
            const target = list.querySelector(".dd-app.dd-active") || dock;
            if (target.checkVisibility()) {
              return target;
            }
          }
          return original ? original.call(this, anchor) : anchor;
        };
      }
    } catch (e) {
      console.error("[Dockdragon] permission prompt anchor not set", e);
    }

    // ---- Placement and settings ----
    // The dock sits right next to the page, after the built-in sidebar and
    // vertical tabs. Firefox orders these with CSS, so copy the page's order.
    const place = () => {
      const page = Compat.findPageContainer(win);
      if (!(page && page.parentNode)) {
        console.warn("[Dockdragon] page container not found, appending dock");
        container.appendChild(dock);
        return;
      }
      if (Store.settings.dockPosition === "right") {
        page.after(dock);
      } else {
        page.before(dock);
      }
      const pageStyle = win.getComputedStyle(page);
      dock.style.order = pageStyle.order;
      const pageZ = parseInt(pageStyle.zIndex, 10) || 0;
      dock.style.zIndex = String(Math.max(5, pageZ + 1));
    };
    // ---- Auto Hide ----
    const AUTO_HIDE_MS = 3000;
    let hideTimer = 0;
    const showDock = () => {
      win.clearTimeout(hideTimer);
      dock.removeAttribute("autohidden");
    };
    const hideSoon = () => {
      win.clearTimeout(hideTimer);
      if (!dock.hasAttribute("autohide")) {
        return;
      }
      hideTimer = win.setTimeout(() => {
        // Not while the mouse is on it or a menu / dialog is open.
        if (
          dock.matches(":hover") ||
          dock.querySelector('menupopup[state="open"], panel[state="open"]') ||
          doc.querySelector("#dd-pin[open]")
        ) {
          hideSoon();
          return;
        }
        dock.setAttribute("autohidden", "");
      }, AUTO_HIDE_MS);
    };
    dock.addEventListener("mouseenter", () => dock.hasAttribute("autohide") && showDock());
    dock.addEventListener("mouseleave", hideSoon);
    dock.addEventListener("popupshowing", () => dock.hasAttribute("autohide") && showDock());
    dock.addEventListener("popuphidden", hideSoon);

    const applySettings = () => {
      const s = Store.settings;
      doc.documentElement.toggleAttribute("dockdragon-hide-badges", !s.showBadges);
      if (!!s.autoHide !== dock.hasAttribute("autohide")) {
        dock.toggleAttribute("autohide", !!s.autoHide);
        if (s.autoHide) {
          hideSoon();
        } else {
          showDock();
        }
      }
      const side = s.dockPosition === "right" ? "right" : "left";
      dock.style.setProperty("--dd-dock-pref", (DOCK_PX[s.dockSize] ?? 60) + "px");
      dock.style.setProperty("--dd-icon", (ICON_PX[s.iconSize] ?? 30) + "px");
      // Tiny docks also get less space around the icons.
      dock.style.setProperty("--dd-gutter", s.dockSize === "tiny" ? "9px" : "14px");
      if (!dock.isConnected || dock.getAttribute("position") !== side) {
        dock.setAttribute("position", side);
        place();
      }
      updateChrome();
    };

    render();
    applySettings();

    if (!startupDone && !Compat.isPrivate(win)) {
      startupDone = true;
      Compat.whenSessionRestored(10000).then(async () => {
        apps.discardRestored();
        for (const app of Store.apps.slice()) {
          if (win.closed) {
            return;
          }
          if (!app.disabled) {
            await apps
              .launch(app)
              .catch(e => console.error("[Dockdragon] launch failed", e));
            await new Promise(resolve => win.setTimeout(resolve, 300));
          }
        }
        await fillMissingIcons(win);
      });
    }

    const stopListening = Store.onChange(() => {
      apps.reconcile();
      render();
      applySettings();
    });
    win.addEventListener("unload", stopListening, { once: true });

    // ---- Match the dock to the browser frame colour (the theme) ----
    // Dock colour = the frame colour behind the toolbars; dock text = the
    // toolbar's text colour. Both are always set (never left to a fixed dark
    // fallback), so a light theme gives a light dock.
    const root = doc.documentElement;
    const bgOf = node => {
      if (!node) {
        return null;
      }
      const c = parseColor(win.getComputedStyle(node).backgroundColor);
      return c && c.a > 0 ? c : null;
    };
    // Best guess when the theme gives no usable colour at all.
    const guessDark = () => {
      const text = root.getAttribute("lwthemetextcolor");
      if (text === "bright") {
        return true;
      }
      if (text === "dark") {
        return false;
      }
      return win.matchMedia("(prefers-color-scheme: dark)").matches;
    };
    // Reads the colour the window really paints just above the dock (the
    // toolbar / tab bar edge), so translucent theme colours, overlays and
    // images are included exactly as drawn. Returns null when it cannot be
    // read (the caller then uses the computed styles below).
    const samplePaintedColor = () => {
      try {
        const r = dock.getBoundingClientRect();
        let x = Math.floor(r.left + r.width / 2);
        const y = Math.floor(r.top) - 3;
        if (r.width < 2 || y < 0) {
          return null;
        }
        // Never read from the window buttons: their hover colour (red on
        // close) would paint the whole dock. Sample just beside them.
        for (const box of doc.querySelectorAll(".titlebar-buttonbox-container")) {
          const b = box.getBoundingClientRect();
          if (b.width && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) {
            x = Math.floor(
              Store.settings.dockPosition === "right" ? b.left - 3 : b.right + 3
            );
          }
        }
        const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext("2d");
        ctx.drawWindow(win, x, y, 1, 1, "rgba(0, 0, 0, 0)");
        const d = ctx.getImageData(0, 0, 1, 1).data;
        // Only a fully painted pixel counts.
        return d[3] === 255 ? { r: d[0], g: d[1], b: d[2], a: 1 } : null;
      } catch (e) {
        return null;
      }
    };
    const sampleFrameColor = () => {
      const painted = samplePaintedColor();
      if (painted) {
        return painted;
      }
      const fallback = guessDark()
        ? { r: 28, g: 27, b: 34, a: 1 }
        : { r: 249, g: 249, b: 251, a: 1 };
      // The frame first (as before), then whatever sits behind it.
      const candidates = [
        doc.getElementById("navigator-toolbox"),
        doc.getElementById("TabsToolbar"),
        root,
        doc.getElementById("nav-bar"),
      ];
      for (const node of candidates) {
        const c = bgOf(node);
        if (c) {
          // A see-through colour is blended over the window's own colour.
          return c.a < 1 ? blend(c, bgOf(root)?.a === 1 ? bgOf(root) : fallback) : c;
        }
      }
      return fallback;
    };
    const sampleTextColor = bg => {
      const dark = luma(bg) < 128;
      for (const id of ["nav-bar", "TabsToolbar", "navigator-toolbox"]) {
        const node = doc.getElementById(id);
        const c = node && parseColor(win.getComputedStyle(node).color);
        // Use the theme's text colour only when it can actually be read on
        // this background.
        if (c && c.a > 0.5 && Math.abs(luma(c) - luma(bg)) > 100) {
          return c;
        }
      }
      return dark ? { r: 251, g: 251, b: 254, a: 1 } : { r: 21, g: 20, b: 26, a: 1 };
    };
    let lastColor = null;
    let dialogRetry = 0;
    let pendingColor = "";
    let pendingSince = 0;
    let confirmTimer = 0;
    const applyTheme = () => {
      // Keep the colour we already have while the toolbox is collapsed.
      if (root.hasAttribute("dockdragon-hide-toolbar")) {
        return;
      }
      // A modal dialog (Add / Edit app, Power Sleep lists) dims the window
      // behind it, and the frame colour is read from what is painted. Keep
      // the current colour and look again once the dialog is gone.
      if (doc.querySelector("dialog[open]")) {
        win.clearTimeout(dialogRetry);
        dialogRetry = win.setTimeout(applyTheme, 500);
        return;
      }
      const bg = sampleFrameColor();
      const fg = sampleTextColor(bg);
      // While the toolbar is being redrawn the sampled pixel can be anything for
      // a moment (white, a highlight, a button). Wait until a change holds.
      const next = cssColor(bg) + "|" + cssColor(fg);
      if (lastColor && next !== lastColor) {
        if (next !== pendingColor) {
          pendingColor = next;
          pendingSince = Date.now();
        }
        if (Date.now() - pendingSince < 350) {
          win.clearTimeout(confirmTimer);
          confirmTimer = win.setTimeout(applyTheme, 400);
          return;
        }
      }
      pendingColor = "";
      const dark = luma(bg) < 128;
      themeIsDark = dark;
      dock.style.setProperty("--dd-bg", cssColor(bg));
      dock.style.setProperty("--dd-fg", cssColor(fg));
      // Menus opened from the dock follow the dock's colour scheme too.
      dock.style.colorScheme = dark ? "dark" : "light";
      dock.toggleAttribute("dd-light", !dark);
      const key = cssColor(bg) + "|" + cssColor(fg);
      if (key !== lastColor) {
        lastColor = key;
        console.log(`[Dockdragon] frame colour: ${cssColor(bg)}, text: ${cssColor(fg)}`);
      }
    };
    let themeTimer = 0;
    let themeTimer2 = 0;
    // A theme switch is applied in steps (and Firefox fades colours), so read
    // it again a little later as well.
    const scheduleTheme = () => {
      win.clearTimeout(themeTimer);
      win.clearTimeout(themeTimer2);
      themeTimer = win.setTimeout(applyTheme, 150);
      themeTimer2 = win.setTimeout(applyTheme, 900);
    };
    const themeObserver = { observe: scheduleTheme };
    Services.obs.addObserver(themeObserver, "lightweight-theme-styling-update");
    const colorScheme = win.matchMedia("(prefers-color-scheme: dark)");
    colorScheme.addEventListener("change", scheduleTheme);
    // Firefox writes the theme's colours as attributes / variables on the
    // window element, so watching it also catches theme changes that send no
    // notification (for example switching between the built-in light / dark).
    const rootWatcher = new win.MutationObserver(scheduleTheme);
    rootWatcher.observe(root, {
      attributes: true,
      attributeFilter: [
        "lwtheme",
        "lwthemetextcolor",
        "style",
        "brighttext",
        "lwt-default-theme-in-dark-mode",
      ],
    });
    // Switching between horizontal and vertical tabs applies right away.
    const stopWatchingTabs = Compat.onVerticalTabsChange(() => {
      updateChrome();
      scheduleTheme();
    });
    win.addEventListener("unload", stopWatchingTabs, { once: true });
    win.addEventListener("focus", scheduleTheme);
    // Entering or leaving a dock app shows / hides the toolbar, which changes
    // the colour above the dock: read it again as soon as it has been drawn.
    const chromeWatcher = new win.MutationObserver(() => {
      win.requestAnimationFrame(() => win.requestAnimationFrame(applyTheme));
      scheduleTheme();
    });
    chromeWatcher.observe(root, {
      attributeFilter: ["dockdragon-hide-toolbar", "dockdragon-hide-navbar"],
    });
    win.addEventListener(
      "unload",
      () => {
        Services.obs.removeObserver(
          themeObserver,
          "lightweight-theme-styling-update"
        );
        colorScheme.removeEventListener("change", scheduleTheme);
        win.removeEventListener("focus", scheduleTheme);
        rootWatcher.disconnect();
        chromeWatcher.disconnect();
      },
      { once: true }
    );
    applyTheme();

    // System tray: close-to-tray for this window, and tray menu access to apps.
    Tray.registerWindow(win, { openApp: app => apps.open(app) });

    // Optional features that work on the dock window (status badges...).
    // Separate modules, listed in Features.sys.mjs; this is the only hook.
    try {
      ChromeUtils.importESModule(
        "resource:///modules/dockdragon/Features.sys.mjs"
      ).Features.attach(win);
    } catch (e) {
      console.error("[Dockdragon] optional features unavailable", e);
    }

    console.log("[Dockdragon] dock attached");
  },
};
