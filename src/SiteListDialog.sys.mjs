// The "edit a list of sites" window used by the specific / exception lists of
// Power Sleep and the ad blocker. Same look as the Add / Edit app window
// (rotating rainbow border, same shell) but written here with its own class
// names, animation names and style element, so it does not depend on
// Style.sys.mjs. Standalone: no Dockdragon imports.

const HTML_NS = "http://www.w3.org/1999/xhtml";

// "https://www.Example.com/a?b" -> "example.com". Empty string when it is not
// a site name.
export function normalizeSite(text) {
  let s = String(text || "").trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // scheme
  s = s.replace(/[/?#].*$/, ""); // path, query
  s = s.replace(/^[^@]*@/, ""); // user:password@
  s = s.replace(/:\d+$/, ""); // port
  s = s.replace(/^(\*\.|www\.)/, "");
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s) ? s : "";
}

const DIALOG_CSS = `
@property --dd-sl-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
@keyframes dd-sl-spin { to { --dd-sl-angle: 360deg; } }
@keyframes dd-sl-zoom-in { from { transform: scale(0.85); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes dd-sl-zoom-out { from { transform: scale(1); opacity: 1; } to { transform: scale(0.85); opacity: 0; } }
@keyframes dd-sl-fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes dd-sl-fade-out { from { opacity: 1; } to { opacity: 0; } }
#dd-sitelist-dialog {
  --dd-sl-panel: var(--arrowpanel-background, #2b2a33);
  width: 400px; max-width: 94vw; max-height: 90vh;
  overflow: hidden; padding: 0;
  border: 3px solid transparent; border-radius: 16px;
  background:
    linear-gradient(var(--dd-sl-panel), var(--dd-sl-panel)) padding-box,
    conic-gradient(from var(--dd-sl-angle), #ff3b3b, #ff9f1c, #ffe81f, #2ee66b,
      #19d3ff, #3d6bff, #a83dff, #ff3db8, #ff3b3b) border-box;
  color: var(--arrowpanel-color, #fbfbfe);
  font: 13px system-ui, sans-serif;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  animation: dd-sl-spin 4s linear infinite;
  inset-inline: 0; margin-inline: auto;
}
#dd-sitelist-dialog[open] {
  display: flex; flex-direction: column;
  animation: dd-sl-spin 4s linear infinite, dd-sl-zoom-in 180ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
}
#dd-sitelist-dialog[open]::backdrop { animation: dd-sl-fade-in 180ms ease-out; }
#dd-sitelist-dialog.dd-closing {
  animation: dd-sl-spin 4s linear infinite, dd-sl-zoom-out 150ms ease-in forwards;
}
#dd-sitelist-dialog.dd-closing::backdrop { animation: dd-sl-fade-out 150ms ease-in forwards; }
#dd-sitelist-dialog::backdrop { background: rgba(0, 0, 0, 0.55); }
@media (prefers-reduced-motion: reduce) {
  #dd-sitelist-dialog[open], #dd-sitelist-dialog.dd-closing { animation: dd-sl-spin 4s linear infinite; }
  #dd-sitelist-dialog[open]::backdrop, #dd-sitelist-dialog.dd-closing::backdrop { animation: none; }
}
#dd-sitelist-dialog .dd-head { padding: 20px 22px 8px; }
#dd-sitelist-dialog h2 { margin: 0; font-size: 18px; font-weight: 600; }
#dd-sitelist-dialog .dd-sub { margin: 4px 0 0; opacity: 0.65; }
#dd-sitelist-dialog .dd-body { padding: 8px 22px 4px; display: flex; flex-direction: column; gap: 10px; min-height: 0; }
#dd-sitelist-dialog .dd-list {
  max-height: 240px; min-height: 40px; overflow-y: auto;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 7%, transparent);
  padding: 4px;
}
#dd-sitelist-dialog .dd-row { display: flex; align-items: center; gap: 8px; padding: 2px 4px; border-radius: 6px; }
#dd-sitelist-dialog .dd-row:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
#dd-sitelist-dialog .dd-site { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#dd-sitelist-dialog .dd-empty { opacity: 0.6; padding: 10px 8px; text-align: center; }
#dd-sitelist-dialog .dd-add-row { display: flex; gap: 8px; }
#dd-sitelist-dialog input[type="text"] {
  flex: 1; min-width: 0; box-sizing: border-box; padding: 9px 11px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit; font: inherit;
}
#dd-sitelist-dialog input[type="text"]:focus {
  outline: 2px solid var(--focus-outline-color, #0061e0); outline-offset: -1px;
}
#dd-sitelist-dialog .dd-error { color: var(--text-color-error, #ff7b7b); min-height: 16px; padding: 4px 22px 0; }
#dd-sitelist-dialog .dd-buttons { display: flex; justify-content: flex-end; gap: 10px; padding: 10px 22px 20px; }
#dd-sitelist-dialog button {
  padding: 8px 16px; border: 0; border-radius: 8px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  color: inherit; font: inherit; cursor: pointer;
}
#dd-sitelist-dialog button:hover { background: color-mix(in srgb, currentColor 22%, transparent); }
#dd-sitelist-dialog button.dd-x {
  flex: none; width: 22px; height: 22px; padding: 0; border-radius: 50%;
  line-height: 1; font-size: 15px; opacity: 0.75;
}
#dd-sitelist-dialog button.dd-x:hover { opacity: 1; background: color-mix(in srgb, #ff4d4f 55%, transparent); }
#dd-sitelist-dialog button.dd-primary {
  background: var(--button-primary-bgcolor, #0061e0);
  color: var(--button-primary-color, #fff); font-weight: 600;
}
`;

// Resolves with the new list of sites (Confirm), or null (Cancel / Escape).
// `options` (all optional) lets another feature reuse the window for a list of
// something else: { normalize(text) -> entry or "", placeholder, empty, noun }.
export function editSites(win, title, help, current, options = {}) {
  const normalize = options.normalize ?? normalizeSite;
  const doc = win.document;
  const h = (tag, props = {}, kids = []) => {
    const node = doc.createElementNS(HTML_NS, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") {
        node.textContent = value;
      } else {
        node.setAttribute(key, value);
      }
    }
    node.append(...kids);
    return node;
  };
  if (!doc.getElementById("dockdragon-sitelist-style")) {
    const style = h("style", { id: "dockdragon-sitelist-style" });
    style.textContent = DIALOG_CSS;
    doc.documentElement.appendChild(style);
  }
  return new Promise(resolve => {
    const sites = [...current];
    const list = h("div", { class: "dd-list" });
    const input = h("input", {
      type: "text",
      placeholder: options.placeholder ?? "example.com",
      spellcheck: "false",
    });
    const addBtn = h("button", { type: "button", text: "Add" });
    const error = h("div", { class: "dd-error" });
    const cancelBtn = h("button", { type: "button", text: "Cancel" });
    const confirmBtn = h("button", {
      type: "button",
      class: "dd-primary",
      text: "Confirm",
    });

    const render = () => {
      list.replaceChildren();
      if (!sites.length) {
        list.append(h("div", { class: "dd-empty", text: options.empty ?? "No sites yet" }));
        return;
      }
      for (const site of sites) {
        const x = h("button", {
          type: "button",
          class: "dd-x",
          title: "Remove " + site,
          text: "×",
        });
        x.addEventListener("click", () => {
          sites.splice(sites.indexOf(site), 1);
          render();
        });
        list.append(
          h("div", { class: "dd-row" }, [x, h("span", { class: "dd-site", text: site })])
        );
      }
    };

    // Adds what is typed (several sites separated by spaces or commas are
    // fine). Returns false and shows a message when something is not a site.
    const addTyped = () => {
      error.textContent = "";
      const tokens = input.value.split(/[\s,;]+/).filter(Boolean);
      const bad = tokens.filter(t => !normalize(t));
      if (bad.length) {
        error.textContent = `Not ${options.noun ?? "a site name"}: ` + bad.slice(0, 3).join(", ");
        return false;
      }
      for (const token of tokens) {
        const site = normalize(token);
        if (!sites.includes(site)) {
          sites.push(site);
        }
      }
      input.value = "";
      render();
      list.scrollTop = list.scrollHeight;
      return true;
    };

    const dlg = h("dialog", { id: "dd-sitelist-dialog" }, [
      h("div", { class: "dd-head" }, [
        h("h2", { text: title }),
        h("p", { class: "dd-sub", text: help }),
      ]),
      h("div", { class: "dd-body" }, [
        list,
        h("div", { class: "dd-add-row" }, [input, addBtn]),
      ]),
      error,
      h("div", { class: "dd-buttons" }, [cancelBtn, confirmBtn]),
    ]);

    let result = null;
    let closing = false;
    const closeAnimated = () => {
      if (closing || !dlg.open) {
        return;
      }
      closing = true;
      dlg.classList.add("dd-closing");
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          dlg.close();
        }
      };
      dlg.addEventListener("animationend", e => {
        if (e.animationName === "dd-sl-zoom-out") {
          finish();
        }
      });
      win.setTimeout(finish, 260); // in case animations are off
    };

    addBtn.addEventListener("click", () => {
      addTyped();
      input.focus();
    });
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        addTyped();
      }
    });
    cancelBtn.addEventListener("click", closeAnimated);
    confirmBtn.addEventListener("click", () => {
      if (input.value.trim() && !addTyped()) {
        return; // something typed that is not a site: let the user fix it
      }
      result = sites;
      closeAnimated();
    });
    dlg.addEventListener("cancel", e => {
      e.preventDefault(); // Escape: zoom out instead of vanishing
      closeAnimated();
    });
    dlg.addEventListener("close", () => {
      dlg.remove();
      resolve(result);
    });

    render();
    doc.documentElement.appendChild(dlg);
    dlg.showModal();
    input.focus();
  });
}
