import { AppTabs } from "resource:///modules/dockdragon/AppTabs.sys.mjs";
import { Badges } from "resource:///modules/dockdragon/Badges.sys.mjs";
import { Compat } from "resource:///modules/dockdragon/Compat.sys.mjs";
import { IconFinder } from "resource:///modules/dockdragon/IconFinder.sys.mjs";
import { CSS } from "resource:///modules/dockdragon/Style.sys.mjs";
import { PinDialog } from "resource:///modules/dockdragon/PinDialog.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";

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
  apps: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><rect x='2' y='2' width='5' height='5' rx='1.2'/><rect x='9' y='2' width='5' height='5' rx='1.2'/><rect x='2' y='9' width='5' height='5' rx='1.2'/><rect x='9' y='9' width='5' height='5' rx='1.2'/></svg>",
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
  remove: `<path d='M3 4.5h10M6.2 4.5V3h3.6v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5' ${STROKE}/>`,
};
const iconAttrs = (name, cls) => ({ class: cls, "data-dd-glyph": name });

// True when the menu's text is light, meaning the menu itself is dark.
function isDarkMenu(win, popup) {
  const color = win.getComputedStyle(popup).color;
  const parts = color.match(/[\d.]+/g)?.map(Number);
  if (!parts || parts.length < 3 || !/^(rgb|color\(srgb)/.test(color)) {
    return win.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  const scale = color.startsWith("color(") ? 255 : 1;
  const [r, g, b] = parts.map(v => v * scale);
  return 0.299 * r + 0.587 * g + 0.114 * b > 128;
}

function paintIcons(win, popup) {
  const color = isDarkMenu(win, popup) ? "#ffffff" : "#000000";
  for (const node of popup.querySelectorAll("[data-dd-glyph]")) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' color='${color}'>${MENU_GLYPHS[node.getAttribute("data-dd-glyph")]}</svg>`;
    node.setAttribute("image", "data:image/svg+xml," + encodeURIComponent(svg));
  }
}

// Start the apps once per Firefox run, from the first normal window.
let startupDone = false;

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
    Compat.initOnce();
    Compat.selfCheck(win);

    const container = doc.getElementById("browser");
    if (!container) {
      console.error("[Dockdragon] #browser container not found");
      return;
    }

    await Store.init();
    await Badges.init();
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

    // ---- Right-click menu for dock apps ----
    let menuApp = null;
    const menu = xul("menupopup");
    const editItem = xul("menuitem", {
      label: "Edit…",
      ...iconAttrs("edit", "menuitem-iconic"),
    });
    const removeItem = xul("menuitem", {
      label: "Remove",
      ...iconAttrs("remove", "menuitem-iconic"),
    });
    const backItem = xul("menuitem", {
      label: "Back",
      ...iconAttrs("back", "menuitem-iconic"),
    });
    const forwardItem = xul("menuitem", {
      label: "Forward",
      ...iconAttrs("forward", "menuitem-iconic"),
    });
    const appReloadItem = xul("menuitem", {
      label: "Reload",
      ...iconAttrs("reload", "menuitem-iconic"),
    });
    menu.append(
      backItem,
      forwardItem,
      appReloadItem,
      xul("menuseparator"),
      editItem,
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
    });
    const menuBrowser = () => (menuApp ? apps.browserFor(menuApp.id) : null);
    backItem.addEventListener("command", () => menuBrowser()?.goBack());
    forwardItem.addEventListener("command", () => menuBrowser()?.goForward());
    appReloadItem.addEventListener("command", () => menuBrowser()?.reload());

    const addApp = async () => {
      const fields = await PinDialog.open(win, null);
      if (!fields) {
        return;
      }
      fields.userContextId = fields.useDefaultSession
        ? 0
        : await Store.allocateContainerId();
      const app = await Store.add(fields);
      apps.launch(app).catch(e => console.error("[Dockdragon] launch failed", e));
    };
    const editApp = async app => {
      const fields = await PinDialog.open(win, app);
      if (!fields) {
        return;
      }
      fields.userContextId = app.userContextId || 0;
      if (!fields.useDefaultSession && !fields.userContextId) {
        fields.userContextId = await Store.allocateContainerId();
      }
      await Store.update(app.id, fields);
    };
    const removeApp = async app => {
      if (
        Services.prompt.confirm(
          win,
          "Remove app",
          `Remove "${app.name}" from the dock? Its saved logins and data will be deleted.`
        )
      ) {
        const removed = await Store.remove(app.id);
        if (removed) {
          Compat.removeContainer(removed.userContextId);
        }
      }
    };
    editItem.addEventListener("command", () => menuApp && editApp(menuApp));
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
        { class: "dd-app", title: app.name, "data-app-id": app.id },
        [face]
      );
      applyBadge(button, app.id);
      button.addEventListener("click", () => {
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
        title: "Pin Site",
        "aria-label": "Pin Site",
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
    const appsButton = footButton("Dock Apps", GLYPHS.apps);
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
    const updateChrome = () => {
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
        appsMenu.append(xul("menuitem", { label: "No Apps Pinned", disabled: "true" }));
        return;
      }
      for (const app of Store.apps) {
        const item = xul("menuitem", { type: "checkbox", label: app.name });
        if (!app.hidden) {
          item.setAttribute("checked", "true");
        }
        item.addEventListener("command", () => Store.setAppHidden(app.id, !app.hidden));
        appsMenu.append(item);
      }
    });
    dock.appendChild(appsMenu);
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

    // Fills a popup with the Dockdragon options. Used by the options button,
    // right-click on the dock, and the submenu in an app's right-click menu.
    const fillOptions = popup => {
      const reloadItem = xul("menuitem", {
        label: "Reload All Dock Apps",
        ...iconAttrs("reload", "menuitem-iconic"),
      });
      reloadItem.addEventListener("command", () => apps.reloadAll());
      const toolbarItem = xul("menuitem", iconAttrs("toolbarShow", "menuitem-iconic"));
      toolbarItem.addEventListener("command", () =>
        Store.setSetting("showToolbarInApps", !Store.settings.showToolbarInApps)
      );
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
      popup.append(
        reloadItem,
        toolbarItem,
        xul("menuseparator"),
        sizeMenu.submenu,
        positionMenu.submenu,
        iconMenu.submenu
      );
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
        sizeMenu.refresh();
        positionMenu.refresh();
        iconMenu.refresh();
        paintIcons(win, popup);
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
    const applySettings = () => {
      const s = Store.settings;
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
    const sampleFrameColor = () => {
      for (const id of ["navigator-toolbox", "TabsToolbar"]) {
        const node = doc.getElementById(id);
        if (!node) {
          continue;
        }
        const color = win.getComputedStyle(node).backgroundColor;
        if (color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") {
          return color;
        }
      }
      return "";
    };
    let lastColor = null;
    const applyTheme = () => {
      // Keep the colour we already have while the toolbox is collapsed.
      if (doc.documentElement.hasAttribute("dockdragon-hide-toolbar")) {
        return;
      }
      const color = sampleFrameColor();
      if (color) {
        dock.style.setProperty("--dd-bg", color);
      } else {
        dock.style.removeProperty("--dd-bg");
      }
      if (color !== lastColor) {
        lastColor = color;
        console.log("[Dockdragon] frame colour: " + (color || "(theme variables)"));
      }
    };
    let themeTimer = 0;
    const scheduleTheme = () => {
      win.clearTimeout(themeTimer);
      themeTimer = win.setTimeout(applyTheme, 150);
    };
    const themeObserver = { observe: scheduleTheme };
    Services.obs.addObserver(themeObserver, "lightweight-theme-styling-update");
    const colorScheme = win.matchMedia("(prefers-color-scheme: dark)");
    colorScheme.addEventListener("change", scheduleTheme);
    // Switching between horizontal and vertical tabs applies right away.
    const stopWatchingTabs = Compat.onVerticalTabsChange(() => {
      updateChrome();
      scheduleTheme();
    });
    win.addEventListener("unload", stopWatchingTabs, { once: true });
    win.addEventListener("focus", scheduleTheme);
    win.addEventListener(
      "unload",
      () => {
        Services.obs.removeObserver(
          themeObserver,
          "lightweight-theme-styling-update"
        );
        colorScheme.removeEventListener("change", scheduleTheme);
        win.removeEventListener("focus", scheduleTheme);
      },
      { once: true }
    );
    applyTheme();

    console.log("[Dockdragon] dock attached");
  },
};
