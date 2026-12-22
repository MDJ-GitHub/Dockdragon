// The list of Dockdragon's optional, self-contained features. Dock.sys.mjs
// has exactly two hooks into this file (attach, addMenus); everything a
// feature needs lives in its own module. Each feature is loaded on its own
// inside try/catch, so a feature that is missing or broken disappears (with a
// message in the browser console) and never affects the dock or the other
// features.
//
// To add a feature: write its module, then add a line to FEATURES.
//
//   name   the exported object of the module
//   file   module file name, without ".sys.mjs"
//   attach (optional) true if the module has attach(win), called for the dock
//          window when the dock is set up
//   menu   (optional) true if the module has createMenu(win, popup) returning
//          a submenu for the dock options menu

const FEATURES = [
  { name: "DockdragonHub", file: "DockdragonHub", menu: true },
  { name: "PowerSleep", file: "PowerSleep", menu: true },
  { name: "AdBlock", file: "AdBlock", menu: true },
  { name: "Vpn", file: "Vpn", menu: true },
  { name: "DockStatus", file: "DockStatus", attach: true },
];

function load(feature) {
  try {
    return ChromeUtils.importESModule(
      `resource:///modules/dockdragon/${feature.file}.sys.mjs`
    )[feature.name];
  } catch (e) {
    console.error(`[Dockdragon] feature ${feature.name} unavailable`, e);
    return null;
  }
}

export const Features = {
  attach(win) {
    for (const feature of FEATURES.filter(f => f.attach)) {
      try {
        load(feature)?.attach(win);
      } catch (e) {
        console.error(`[Dockdragon] feature ${feature.name} failed to attach`, e);
      }
    }
  },

  // Adds one new section (a separator and a submenu per feature) to the dock
  // options menu, in front of `before` (or at the end when it is null).
  addMenus(win, popup, before = null) {
    const separator = win.document.createXULElement("menuseparator");
    popup.insertBefore(separator, before);
    let added = 0;
    for (const feature of FEATURES.filter(f => f.menu)) {
      try {
        const submenu = load(feature)?.createMenu(win, popup);
        if (submenu) {
          popup.insertBefore(submenu, before);
          added++;
        }
      } catch (e) {
        console.error(`[Dockdragon] feature ${feature.name} menu failed`, e);
      }
    }
    if (!added) {
      separator.remove();
    }
  },
};
