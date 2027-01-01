// Dock Groups: a coloured tile in the dock that shows or hides its apps inside
// an oval. Drag an app onto the tile or oval to add it, out of them to remove
// it. Groups are kept in the pref dockdragon.groups.
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";
import { Mute } from "resource:///modules/dockdragon/Mute.sys.mjs";
import { Badges } from "resource:///modules/dockdragon/Badges.sys.mjs";

const PREF = "dockdragon.groups";
const load = () => {
  try {
    return JSON.parse(Services.prefs.getStringPref(PREF, "[]"));
  } catch (e) {
    return [];
  }
};
const save = groups => Services.prefs.setStringPref(PREF, JSON.stringify(groups));
const change = (id, fn) => {
  const groups = load();
  const g = groups.find(x => x.id === id);
  if (g) {
    fn(g);
    save(groups);
  }
};

const CSS = `
.ddg{display:flex;flex-direction:column;align-items:center;gap:4px;align-self:center}
.ddg[hidden]{display:none}
.ddg-tile{width:var(--dd-btn);height:var(--dd-btn);border:1.5px solid;border-radius:50%;background:transparent;color:inherit;font-size:16px;font-weight:600;padding:0;flex:none}
.ddg-tile img{width:var(--dd-icon);height:var(--dd-icon);border-radius:50%;pointer-events:none}
.ddg-off{opacity:.4}
.ddg-tile{appearance:none;transition:background-color .15s}
.ddg-tile:hover{background:color-mix(in srgb,currentColor 14%,transparent)}
.ddg:has(.dd-active)>.ddg-tile{background:color-mix(in srgb,currentColor 22%,transparent)}
.ddg-oval{display:flex;flex-direction:column;align-items:center;gap:4px;padding:5px 0;border:1px solid;border-radius:999px}
.ddg-oval:empty{min-height:var(--dd-btn)}
.ddg-tile,.ddg-oval{box-sizing:border-box;width:var(--dd-btn);min-width:0;margin:0}
.ddg-tile{position:relative}
.ddg-oval{border-width:1.5px}
.ddg-oval>.dd-app{width:calc(var(--dd-btn) - 3px);height:calc(var(--dd-btn) - 3px);min-width:0;margin:0;padding:0;flex:none}
.ddg-ghost{display:flex;align-items:center;justify-content:center}
`;
const PICKER_CSS = `
#dd-pin .ddg-color{width:100%;height:38px;box-sizing:border-box;padding:4px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:8px;background:color-mix(in srgb,currentColor 7%,transparent)}
#dd-pin .ddg-grid{position:fixed;inset:auto;margin:0;width:320px;box-sizing:border-box;background:Canvas;color:CanvasText;box-shadow:0 8px 24px #0006;grid-template-columns:repeat(auto-fill,minmax(32px,1fr));overflow-y:auto;padding:4px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:8px}
#dd-pin .ddg-grid:popover-open{display:grid}
#dd-pin .ddg-grid button{min-width:0;margin:0;padding:3px 0;border:0;background:transparent;font-size:20px}
#dd-pin .ddg-big{font-size:28px}
`;
// Every emoji of the main picture blocks, as the system font draws them.
const EMOJIS = [[0x1f600, 0x1f64f], [0x1f300, 0x1f5ff], [0x1f900, 0x1f9ff], [0x1f680, 0x1f6ff], [0x2600, 0x27bf], [0x1fa70, 0x1faff]]
  .flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCodePoint(a + i)))
  .filter(c => /\p{Emoji_Presentation}/u.test(c));
const hooks = new WeakMap(); // window -> the dock's app actions

function h(doc, tag, props = {}, kids = []) {
  const n = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
  Object.assign(n, props);
  n.append(...kids);
  return n;
}

// The same window as Add / Edit of a dock app (its styles, #dd-pin in Style).
function edit(win, group) {
  const doc = win.document;
  const el = (tag, cls, props = {}, kids = []) => h(doc, tag, { className: cls, ...props }, kids);
  const name = el("input", "", { value: group?.name || "", maxLength: 30 });
  let image = group?.icon?.startsWith("data:") ? group.icon : "";
  let emoji = image ? "" : group?.icon || "";
  let custom = !!image;
  const preview = el("img", "dd-preview");
  const glyph = el("span", "ddg-big");
  const status = el("span", "dd-hint");
  const choose = el("button", "", { type: "button" });
  const grid = el("div", "ddg-grid", { popover: "auto" });
  const file = el("input", "", { type: "file", accept: "image/*", hidden: true });
  const paint = () => {
    preview.hidden = !(custom && image);
    if (image) {
      preview.src = image;
    }
    glyph.textContent = custom ? "" : emoji;
    choose.textContent = custom ? "Choose Image" : "Choose Emoji";
    status.textContent = custom ? "Use your own image (max 1 MB)." : "Pick an emoji.";
    choose.popoverTargetElement = custom ? null : grid; // opens and closes it
  };
  const seg = (value, text) => {
    const radio = el("input", "", { type: "radio", name: "ddg-kind", checked: (value === "custom") === custom });
    radio.onchange = () => {
      custom = value === "custom";
      paint();
    };
    return el("label", "", {}, [radio, el("span", "", { textContent: text })]);
  };
  choose.onclick = () => {
    if (custom) {
      file.click();
    }
  };
  // Floats just under the button, over the window.
  grid.addEventListener("beforetoggle", e => {
    if (e.newState !== "open") {
      return;
    }
    if (!grid.childElementCount) {
      grid.append(...EMOJIS.map(c => el("button", "", { type: "button", textContent: c })));
    }
    const at = choose.getBoundingClientRect();
    grid.style.top = `${at.bottom + 6}px`;
    grid.style.left = `${Math.max(8, at.right - 320)}px`;
    grid.style.maxHeight = `${Math.max(140, Math.min(260, win.innerHeight - at.bottom - 14))}px`;
  });
  grid.onclick = e => {
    const picked = e.target.closest("button");
    if (picked) {
      emoji = picked.textContent;
      grid.hidePopover();
      paint();
    }
  };
  file.onchange = () => {
    const picked = file.files[0];
    if (picked && picked.size <= 1048576) {
      const reader = new win.FileReader();
      reader.onload = () => {
        image = reader.result;
        paint();
      };
      reader.readAsDataURL(picked);
    }
  };
  const iconBox = el("div", "dd-field", {}, [
    el("span", "dd-label", { textContent: "Icon" }),
    el("div", "dd-icon-card", {}, [
      el("div", "dd-tile", {}, [preview, glyph]),
      el("div", "dd-icon-text", {}, [el("div", "dd-seg", {}, [seg("emoji", "Emoji"), seg("custom", "Custom")]), status]),
      choose,
    ]),
    grid,
    file,
  ]);
  paint();
  const color = el("input", "ddg-color", { type: "color", value: group?.color || "#1e40af" });
  const sleep = el("input", "", { type: "number", min: 0, value: group?.sleep || 0 });
  const over = el("input", "", { type: "checkbox", checked: !!group?.overrule });
  const field = (label, input) =>
    el("label", "dd-field", {}, [el("span", "dd-label", { textContent: label }), input]);
  const save_ = el("button", "dd-primary", { textContent: group ? "Save" : "Add to Dock", type: "button" });
  const error = el("div", "dd-error");
  const cancel = el("button", "", { textContent: "Cancel", type: "button" });
  const dlg = el("dialog", "", { id: "dd-pin" }, [
    el("div", "dd-form", {}, [
      el("div", "dd-head", {}, [el("h2", "", { textContent: group ? "Edit Dock Group" : "Add Dock Group" })]),
      el("div", "dd-body", {}, [
        el("div", "dd-section", {}, [
          field("Name", name),
          iconBox,
          field("Color", color),
        ]),
        el("div", "dd-section", {}, [
          el("label", "dd-field", {}, [
            el("span", "dd-label", { textContent: "Power Sleep" }),
            el("div", "dd-inline", {}, [sleep, el("span", "", { textContent: "minutes" })]),
            el("span", "dd-hint", { textContent: "Sleeping apps are unloaded to save resources. Keep it 0 to never sleep." }),
          ]),
          el("label", "dd-switch", {}, [
            over,
            el("span", "dd-switch-text", {}, [
              el("span", "dd-switch-title", { textContent: "Overrule" }),
              el("span", "dd-hint", { textContent: "Use this time instead of each app's own." }),
            ]),
          ]),
        ]),
      ]),
      error,
      el("div", "dd-buttons", {}, [cancel, save_]),
    ]),
  ]);
  name.addEventListener("input", () => (error.textContent = ""));
  cancel.onclick = () => dlg.close();
  save_.onclick = () => {
    if (!name.value.trim()) {
      error.textContent = "Enter a name.";
      name.focus();
      return;
    }
    const fields = {
      name: name.value.trim(),
      icon: custom ? image : emoji,
      color: color.value,
      sleep: Math.max(0, Number(sleep.value) || 0),
      overrule: over.checked,
    };
    if (group) {
      change(group.id, g => Object.assign(g, fields));
    } else {
      save([...load(), { id: `g${Date.now()}`, apps: [], open: true, ...fields }]);
    }
    dlg.close();
  };
  dlg.addEventListener("close", () => dlg.remove());
  doc.documentElement.appendChild(dlg);
  dlg.showModal();
}

const members = group => Store.apps.filter(a => group.apps.includes(a.id));

async function enable(win, group, on) {
  change(group.id, g => (g.disabled = !on));
  for (const app of members(group)) {
    await hooks.get(win).setAppEnabled(app, on);
  }
}

const still = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

// A short "pop" for something that was just made or added.
function pop(win, node) {
  if (node && !still(win)) {
    node.animate(
      [{ transform: "scale(.3)", opacity: 0 }, { transform: "scale(1.18)", opacity: 1, offset: 0.7 }, { transform: "scale(1)" }],
      { duration: 380, easing: "ease-out" }
    );
  }
}

// Shrinks away something that is about to be removed.
async function vanish(win, node) {
  if (node && !still(win)) {
    const away = node.animate(
      [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(.2)", opacity: 0 }],
      { duration: 220, easing: "ease-in", fill: "forwards" }
    );
    await away.finished.catch(() => {});
    win.setTimeout(() => away.cancel(), 500); // if it was not removed after all
  }
}

// The oval slides open (or, reversed, shut).
function slide(win, oval, open) {
  if (still(win)) {
    return Promise.resolve();
  }
  const shut = { maxHeight: "0px", opacity: 0, overflow: "hidden", paddingBlock: "0px", borderBlockWidth: "0px", marginTop: "-4px" };
  const full = { maxHeight: `${oval.scrollHeight + 2}px`, opacity: 1, overflow: "hidden" };
  return oval.animate(open ? [shut, full] : [full, shut], {
    duration: 220,
    easing: "ease",
    fill: open ? "none" : "forwards",
  }).finished;
}

function groupMenu(win, group, popup) {
  const { item } = hooks.get(win);
  const allMuted = group.apps.length && group.apps.every(id => Mute.isMuted(id));
  const box = () => win.document.querySelector(`.ddg[data-group="${group.id}"]`);
  const drop = () => save(load().filter(g => g.id !== group.id));
  popup.replaceChildren(
    item("Edit", "edit", () => edit(win, group)),
    item(allMuted ? "Unmute" : "Mute", "dnd", () => group.apps.forEach(id => Mute.set(id, !allMuted))),
    item("Hide", "hide", () => change(group.id, g => (g.hidden = true))),
    item(group.disabled ? "Enable" : "Disable", "toggle", () => enable(win, group, !!group.disabled)),
    item("Reload", "reload", () => {
      for (const tab of win.gBrowser.tabs) {
        // only tabs that are loaded: a sleeping app stays asleep
        if (group.apps.includes(tab.getAttribute("dockdragon-app")) && tab.linkedPanel) {
          win.gBrowser.reloadTab(tab);
        }
      }
    }),
    item("Reset", "reset", async () => {
      for (const app of members(group)) {
        await hooks.get(win).resetApp(app);
      }
    }),
    item("Remove", "remove", () => vanish(win, box()?.querySelector(".ddg-tile")).then(drop, drop)),
    item("Destroy", "nuke", async () => {
      if (Services.prompt.confirm(win, "Destroy group", `Remove "${group.name}" and its apps?`)) {
        await vanish(win, box());
        drop();
        for (const app of members(group)) {
          await Store.remove(app.id);
        }
      }
    })
  );
}

// A group's icon on its menu entry: its picture, its emoji or its first letter.
function setGroupIcon(item, group) {
  let url = group.icon?.startsWith("data:") ? group.icon : "";
  if (!url) {
    const text = (group.icon || group.name[0] || "?").toUpperCase().replace(/&/g, "&amp;").replace(/</g, "&lt;");
    url =
      "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'>` +
          (group.icon ? "" : `<circle cx='8' cy='8' r='8' fill='#5b6270'/>`) +
          `<text x='8' y='12.5' font-size='${group.icon ? 13 : 11}' font-family='sans-serif' text-anchor='middle' fill='white'>${text}</text></svg>`
      );
  }
  item.classList.add("menuitem-iconic");
  item.setAttribute("image", url);
  item.style.setProperty("--menuitem-icon", `url("${url.replace(/"/g, "%22")}")`);
}

// Tick list of all groups, filled into `popup` (after what it already holds).
function ticks(win, popup, isOn, set, note) {
  for (const group of load()) {
    const m = win.document.createXULElement("menuitem");
    m.setAttribute("label", `${group.name}${note(group)}`);
    m.setAttribute("acceltext", isOn(group) ? "\u2713" : "");
    setGroupIcon(m, group);
    m.addEventListener("command", e => {
      e.stopPropagation();
      set(group, !isOn(group));
    });
    popup.append(m);
  }
}
const shownTicks = (win, popup) =>
  ticks(
    win,
    popup,
    g => !g.hidden,
    (g, on) => change(g.id, x => (x.hidden = !on)),
    g => (g.disabled ? " (disabled)" : "")
  );

// Moving a group: each one remembers what it sits in front of (an app id,
// "g:<group id>", or null for the end). Read from the dock as it looks now.
function remember(list) {
  const groups = load();
  for (const box of list.querySelectorAll(".ddg")) {
    const g = groups.find(x => x.id === box.dataset.group);
    let next = box.nextElementSibling;
    while (next && !next.matches(".ddg, [data-app-id]")) {
      next = next.nextElementSibling;
    }
    if (g) {
      g.before = next?.dataset.group ? `g:${next.dataset.group}` : next?.dataset.appId || null;
    }
  }
  const order = [...list.querySelectorAll(".ddg")].map(b => b.dataset.group);
  groups.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  save(groups);
}

function dragGroup(win, list, box, tile, start, done) {
  let moved = false;
  let ghost = null;
  let offset = 0;
  const dock = list.closest("#dockdragon-dock");
  const move = e => {
    if (!moved && Math.abs(e.clientY - start.clientY) < 6) {
      return;
    }
    moved = true;
    if (!ghost) {
      const r = tile.getBoundingClientRect();
      offset = start.clientY - r.top;
      ghost = h(win.document, "div", { className: "dd-ghost ddg-ghost" }, [tile.cloneNode(true)]);
      Object.assign(ghost.style, { width: `${r.width}px`, height: `${r.height}px`, left: `${r.left}px` });
      (dock ?? list).append(ghost);
      dock?.setAttribute("dd-reordering", "");
      box.style.opacity = "0.3";
    }
    ghost.style.top = `${e.clientY - offset}px`;
    const others = [...list.children].filter(n => n !== box && n.matches(".ddg, [data-app-id]") && n.offsetHeight);
    // One step at a time, and only in the direction the pointer has passed. Picking the
    // nearest spot afresh on every move made a tall group swap back and forth.
    const at = others.filter(n => box.compareDocumentPosition(n) & win.Node.DOCUMENT_POSITION_PRECEDING).length;
    const middle = n => {
      const r = n.getBoundingClientRect();
      return r.top + r.height / 2;
    };
    const prev = others[at - 1];
    const next = others[at];
    if (prev && e.clientY < middle(prev)) {
      prev.before(box);
    } else if (next && e.clientY > middle(next)) {
      next.after(box);
    }
  };
  const up = () => {
    win.removeEventListener("pointermove", move, true);
    win.removeEventListener("pointerup", up, true);
    win.removeEventListener("pointercancel", up, true);
    box.style.opacity = "";
    if (ghost) {
      ghost.remove();
      dock?.removeAttribute("dd-reordering");
    }
    done(moved);
  };
  win.addEventListener("pointermove", move, true);
  win.addEventListener("pointerup", up, true);
  win.addEventListener("pointercancel", up, true);
}

export const DockGroups = {
  vanish,

  // "Dock Groups" in the options list.
  menu(win) {
    const { item, submenu } = hooks.get(win);
    return submenu("Dock Groups", "groups", popup =>
      popup.append(
        item("Add new Dock Group", null, () => edit(win)),
        submenu("Show/Hide Dock Group", null, sub => shownTicks(win, sub)),
        submenu("Enable/Disable Dock Group", null, sub =>
          ticks(win, sub, g => !g.disabled, (g, on) => enable(win, g, on), g => (g.hidden ? " (hidden)" : ""))
        )
      )
    );
  },

  // What an app's tick in "show" or "enable" lists says after its name.
  note(app, list) {
    const group = load().find(g => g.apps.includes(app.id));
    if (list === "show") {
      return group?.disabled ? " (group disabled)" : app.disabled ? " (disabled)" : "";
    }
    return group?.hidden ? " (group hidden)" : app.hidden ? " (hidden)" : "";
  },

  // Adds the groups to the dock's Show/Hide button menu.
  addTicks(win, popup) {
    if (load().length) {
      popup.append(win.document.createXULElement("menuseparator"));
      shownTicks(win, popup);
    }
  },

  attach(win, list, actions) {
    const doc = win.document;
    hooks.set(win, actions);
    doc.documentElement.appendChild(h(doc, "style", { textContent: CSS + PICKER_CSS }));
    const popup = doc.createXULElement("menupopup");
    popup.addEventListener("popupshown", () => actions.paint(popup));
    doc.getElementById("mainPopupSet").appendChild(popup);

    const observer = new win.MutationObserver(() => arrange());
    let seenApps = null; // ids already in the dock, to tell what is new
    let seenGroups = new Set(load().map(g => g.id));
    let opening = "";
    const animateNew = () => {
      const apps = Store.apps.map(a => a.id);
      for (const id of seenApps ? apps.filter(a => !seenApps.has(a)) : []) {
        pop(win, list.querySelector(`[data-app-id="${id}"]`));
      }
      seenApps = apps.length || seenApps ? new Set(apps) : null;
      const groups = load();
      for (const g of groups.filter(x => !seenGroups.has(x.id))) {
        pop(win, list.querySelector(`.ddg[data-group="${g.id}"] > .ddg-tile`));
      }
      seenGroups = new Set(groups.map(g => g.id));
    };
    const paintBadges = () => {
      const groups = load();
      for (const box of list.querySelectorAll(".ddg")) {
        const tile = box.querySelector(":scope > .ddg-tile");
        const apps = groups.find(g => g.id === box.dataset.group)?.apps ?? [];
        const count = apps.reduce((sum, id) => sum + (Number(Badges.get(id)) || 0), 0);
        let badge = tile.querySelector(".dd-badge");
        if (!count) {
          badge?.remove();
          continue;
        }
        if (!badge) {
          badge = h(doc, "span", { className: "dd-badge" });
          tile.append(badge);
        }
        badge.textContent = count > 99 ? "99+" : String(count);
      }
    };
    const stopBadges = Badges.onChange(paintBadges);
    win.addEventListener("unload", stopBadges, { once: true });

    const arrange = () => {
      // never redraw while an app is being dragged
      if (list.closest("#dockdragon-dock")?.hasAttribute("dd-reordering")) {
        return;
      }
      observer.disconnect();
      for (const box of list.querySelectorAll(".ddg")) {
        box.before(...box.querySelectorAll("[data-app-id]"));
        box.remove();
      }
      const buttons = [...list.querySelectorAll("[data-app-id]")];
      for (const group of load().reverse()) {
        const tile = h(doc, "button", { className: "ddg-tile", title: group.name });
        if (group.icon?.startsWith("data:")) {
          tile.append(h(doc, "img", { src: group.icon }));
        } else {
          tile.textContent = group.icon || group.name[0].toUpperCase();
        }
        tile.style.borderColor = group.color;
        tile.classList.toggle("ddg-off", !!group.disabled);
        const inside = buttons.filter(b => group.apps.includes(b.dataset.appId));
        const box = h(doc, "div", { className: "ddg", hidden: !!group.hidden }, [tile]);
        box.dataset.group = group.id;
        const anchor = group.before?.startsWith("g:")
          ? list.querySelector(`.ddg[data-group="${group.before.slice(2)}"]`)
          : buttons.find(b => b.dataset.appId === group.before && b.parentNode === list);
        if (anchor) {
          anchor.before(box);
        } else if (group.before !== null && inside[0]?.parentNode === list) {
          inside[0].before(box); // never moved: it sits at its first app
        } else {
          const last = [...list.querySelectorAll(":scope > .ddg, :scope > [data-app-id]")].at(-1);
          last ? last.after(box) : list.prepend(box);
        }
        const oval = h(doc, "div", { className: "ddg-oval" }, inside);
        oval.style.borderColor = `${group.color}a6`;
        oval.style.background = `${group.color}26`;
        oval.style.display = group.open ? "" : "none";
        box.append(oval);
        let dragged = false;
        tile.onclick = () => {
          if (!dragged) {
            const flip = () => change(group.id, g => (g.open = !g.open));
            if (group.open) {
              const done = () => {
                list.dispatchEvent(new win.CustomEvent("dd-settled", { bubbles: true }));
                flip();
              };
              slide(win, oval, false).then(done, done);
            } else {
              opening = group.id;
              flip();
            }
          }
          dragged = false;
        };
        tile.onpointerdown = e => {
          if (e.button !== 0) {
            return;
          }
          dragged = false;
          observer.disconnect();
          dragGroup(win, list, box, tile, e, moved => {
            dragged = moved;
            observer.observe(list, { childList: true });
            if (moved) {
              remember(list);
              arrange();
            }
          });
        };
        tile.oncontextmenu = e => {
          e.preventDefault();
          e.stopPropagation();
          groupMenu(win, group, popup);
          if (win.dockdragonGroupOptions) {
            popup.append(win.document.createXULElement("menuseparator"), win.dockdragonGroupOptions);
          }
          popup.openPopupAtScreen(e.screenX, e.screenY, true);
        };
      }
      if (opening) {
        const oval = list.querySelector(`.ddg[data-group="${opening}"] > .ddg-oval`);
        opening = "";
        if (oval) {
          slide(win, oval, true);
        }
      }
      animateNew();
      paintBadges();
      observer.observe(list, { childList: true });
    };

    // DockList.sys.mjs sends this when a dragged app is let go.
    list.addEventListener("dd-drop", e => {
      const { id, group } = e.detail;
      const groups = load();
      const joined = group && !groups.find(g => g.id === group)?.apps.includes(id);
      // a newcomer takes on the group's state: read it before adding the app
      const target = groups.find(g => g.id === group);
      const wasMuted = !!target?.apps.length && target.apps.every(a => Mute.isMuted(a));
      for (const g of groups) {
        g.apps = g.apps.filter(a => a !== id || g.id === group);
        if (g.id === group && !g.apps.includes(id)) {
          g.apps.push(id);
        }
      }
      save(groups);
      remember(list);
      arrange(); // also tidies up when nothing changed
      if (joined && wasMuted) {
        Mute.set(id, true);
      }
      if (joined && target?.disabled) {
        const app = Store.apps.find(a => a.id === id);
        if (app) {
          actions.setAppEnabled(app, false);
        }
      }
      if (joined) {
        pop(win, list.querySelector(`.ddg[data-group="${group}"] > .ddg-tile`));
        pop(win, list.querySelector(`[data-app-id="${id}"]`));
      }
    });

    const redraw = () => arrange();
    Services.prefs.addObserver(PREF, redraw);
    win.addEventListener("unload", () => Services.prefs.removeObserver(PREF, redraw), { once: true });
    arrange();
  },
};
