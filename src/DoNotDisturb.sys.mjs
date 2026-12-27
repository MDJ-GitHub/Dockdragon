// Do Not Disturb: pauses desktop notifications for the whole browser (regular
// tabs and dock apps alike), for a number of minutes or until you turn it off.
//
// Standalone, like the other features:
//
//  - The only hook in the rest of Dockdragon is the "Do Not Disturb" item that
//    Dock.sys.mjs puts above "Show Unread Badges" (inside try/catch); it calls
//    init(), isOn(), label() and toggle(). Remove it and the feature is gone.
//  - It imports nothing from Dockdragon. The window is its own, drawn like the
//    list editor.
//  - The state is one pref, `dockdragon.dnd.until`: "0" off, "-1" until you
//    turn it off, otherwise the time it ends (ms since 1970). It survives a
//    restart.
//
// How notifications are held back: Firefox's alerts service has "do not
// disturb" switches (nsIAlertsDoNotDisturb: manualDoNotDisturb, and
// suppressForScreenSharing) that stop every notification from being shown,
// whichever page or service worker sent it. No site permission is changed, so
// push subscriptions are not lost and nothing needs reloading. If this Firefox
// has neither switch, Do Not Disturb says so and stays off rather than showing
// a tick that is not true.

const { clearInterval, setInterval } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs"
);

const PREF = "dockdragon.dnd.until";
const HTML_NS = "http://www.w3.org/1999/xhtml";
const MAX_MINUTES = 10080; // one week
const DEFAULT_MINUTES = 60;
const CHECK_EVERY_MS = 15 * 1000;

// ---- State ------------------------------------------------------------------

const readUntil = () => {
  const n = Number(Services.prefs.getStringPref(PREF, "0"));
  return Number.isFinite(n) ? n : 0;
};
const writeUntil = value => Services.prefs.setStringPref(PREF, String(value));

// Pure: is Do Not Disturb on at time `now` for the saved value `until`?
export function isActive(until, now = Date.now()) {
  return until === -1 || (until > 0 && until > now);
}

let started = false;
let timer = 0;

// Flips Firefox's switches. True when at least one of them took the value.
function setSuppressed(on) {
  let ok = false;
  try {
    const dnd = Cc["@mozilla.org/alerts-service;1"]
      .getService(Ci.nsIAlertsService)
      .QueryInterface(Ci.nsIAlertsDoNotDisturb);
    for (const name of ["manualDoNotDisturb", "suppressForScreenSharing"]) {
      try {
        if (!(name in dnd)) {
          continue;
        }
        dnd[name] = on;
        if (dnd[name] === on) {
          ok = true;
        }
      } catch (e) {
        // this switch is not available here
      }
    }
  } catch (e) {
    console.warn("[Dockdragon] Do Not Disturb: alerts service has no switch", e);
  }
  return ok;
}

function stop() {
  writeUntil(0);
  setSuppressed(false);
  clearInterval(timer);
  timer = 0;
}

function check() {
  try {
    if (readUntil() !== 0 && !isActive(readUntil())) {
      stop();
    }
  } catch (e) {
    console.error("[Dockdragon] Do Not Disturb check failed", e);
  }
}

function start(until) {
  if (!setSuppressed(true)) {
    return false;
  }
  writeUntil(until);
  clearInterval(timer);
  timer = setInterval(check, CHECK_EVERY_MS);
  return true;
}

// ---- The window ---------------------------------------------------------------

const DIALOG_CSS = `
@property --dd-dnd-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
@keyframes dd-dnd-spin { to { --dd-dnd-angle: 360deg; } }
@keyframes dd-dnd-zoom-in { from { transform: scale(0.85); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes dd-dnd-zoom-out { from { transform: scale(1); opacity: 1; } to { transform: scale(0.85); opacity: 0; } }
@keyframes dd-dnd-fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes dd-dnd-fade-out { from { opacity: 1; } to { opacity: 0; } }
#dd-dnd-dialog {
  --dd-dnd-panel: var(--arrowpanel-background, #2b2a33);
  width: 400px; max-width: 94vw; max-height: 90vh;
  overflow: hidden; padding: 0;
  border: 3px solid transparent; border-radius: 16px;
  background:
    linear-gradient(var(--dd-dnd-panel), var(--dd-dnd-panel)) padding-box,
    conic-gradient(from var(--dd-dnd-angle), #ff3b3b, #ff9f1c, #ffe81f, #2ee66b,
      #19d3ff, #3d6bff, #a83dff, #ff3db8, #ff3b3b) border-box;
  color: var(--arrowpanel-color, #fbfbfe);
  font: 13px system-ui, sans-serif;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  animation: dd-dnd-spin 4s linear infinite;
  inset-inline: 0; margin-inline: auto;
}
#dd-dnd-dialog[open] {
  display: flex; flex-direction: column;
  animation: dd-dnd-spin 4s linear infinite, dd-dnd-zoom-in 180ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
}
#dd-dnd-dialog[open]::backdrop { animation: dd-dnd-fade-in 180ms ease-out; }
#dd-dnd-dialog.dd-closing {
  animation: dd-dnd-spin 4s linear infinite, dd-dnd-zoom-out 150ms ease-in forwards;
}
#dd-dnd-dialog.dd-closing::backdrop { animation: dd-dnd-fade-out 150ms ease-in forwards; }
#dd-dnd-dialog::backdrop { background: rgba(0, 0, 0, 0.55); }
@media (prefers-reduced-motion: reduce) {
  #dd-dnd-dialog[open], #dd-dnd-dialog.dd-closing { animation: dd-dnd-spin 4s linear infinite; }
  #dd-dnd-dialog[open]::backdrop, #dd-dnd-dialog.dd-closing::backdrop { animation: none; }
}
#dd-dnd-dialog .dd-head { padding: 20px 22px 8px; }
#dd-dnd-dialog h2 { margin: 0; font-size: 18px; font-weight: 600; }
#dd-dnd-dialog .dd-sub { margin: 4px 0 0; opacity: 0.65; }
#dd-dnd-dialog .dd-body { padding: 8px 22px 4px; display: flex; flex-direction: column; gap: 10px; min-height: 0; }
#dd-dnd-dialog .dd-list {
  max-height: 240px; min-height: 40px; overflow-y: auto;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 7%, transparent);
  padding: 4px;
}
#dd-dnd-dialog .dd-row { display: flex; align-items: center; gap: 8px; padding: 2px 4px; border-radius: 6px; }
#dd-dnd-dialog .dd-row:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
#dd-dnd-dialog .dd-site { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#dd-dnd-dialog .dd-empty { opacity: 0.6; padding: 10px 8px; text-align: center; }
#dd-dnd-dialog .dd-add-row { display: flex; gap: 8px; }
#dd-dnd-dialog input[type="text"] {
  flex: 1; min-width: 0; box-sizing: border-box; padding: 9px 11px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit; font: inherit;
}
#dd-dnd-dialog input[type="text"]:focus {
  outline: 2px solid var(--focus-outline-color, #0061e0); outline-offset: -1px;
}
#dd-dnd-dialog .dd-error { color: var(--text-color-error, #ff7b7b); min-height: 16px; padding: 4px 22px 0; }
#dd-dnd-dialog .dd-buttons { display: flex; justify-content: flex-end; gap: 10px; padding: 10px 22px 20px; }
#dd-dnd-dialog button {
  padding: 8px 16px; border: 0; border-radius: 8px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  color: inherit; font: inherit; cursor: pointer;
}
#dd-dnd-dialog button:hover { background: color-mix(in srgb, currentColor 22%, transparent); }
#dd-dnd-dialog button.dd-x {
  flex: none; width: 22px; height: 22px; padding: 0; border-radius: 50%;
  line-height: 1; font-size: 15px; opacity: 0.75;
}
#dd-dnd-dialog button.dd-x:hover { opacity: 1; background: color-mix(in srgb, #ff4d4f 55%, transparent); }
#dd-dnd-dialog button.dd-primary {
  background: var(--button-primary-bgcolor, #0061e0);
  color: var(--button-primary-color, #fff); font-weight: 600;
}
#dd-dnd-dialog .dd-minutes { display: flex; align-items: center; gap: 10px; }
#dd-dnd-dialog input[type="number"] {
  flex: 1; min-width: 0; box-sizing: border-box; padding: 9px 11px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit; font: inherit;
}
#dd-dnd-dialog input[type="number"]:focus {
  outline: 2px solid var(--focus-outline-color, #0061e0); outline-offset: -1px;
}
`;

// Resolves with { minutes } (Apply), { forever: true } (Apply until I turn it
// off) or null (Cancel / Escape).
function askDuration(win, options = {}) {
  const {
    title = "Do not Disturb",
    sub = "No notifications from any tab or dock app while it is on.",
    forever = true,
    initial = DEFAULT_MINUTES,
  } = options;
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
  if (!doc.getElementById("dockdragon-dnd-style")) {
    const style = h("style", { id: "dockdragon-dnd-style" });
    style.textContent = DIALOG_CSS;
    doc.documentElement.appendChild(style);
  }
  return new Promise(resolve => {
    const input = h("input", {
      type: "number",
      min: "1",
      max: String(MAX_MINUTES),
      step: "1",
      inputmode: "numeric",
    });
    input.value = String(initial);
    input.addEventListener("keydown", e => {
      if (["e", "E", "+", "-", ".", ","].includes(e.key)) {
        e.preventDefault();
      }
    });
    const error = h("div", { class: "dd-error" });
    const cancelBtn = h("button", { type: "button", text: "Cancel" });
    const foreverBtn = h("button", { type: "button", class: "dd-primary", text: "Apply until I turn off" });
    const applyBtn = h("button", { type: "button", class: "dd-primary", text: "Apply" });

    const dlg = h("dialog", { id: "dd-dnd-dialog" }, [
      h("div", { class: "dd-head" }, [
        h("h2", { text: title }),
        h("p", {
          class: "dd-sub",
          text: sub,
        }),
      ]),
      h("div", { class: "dd-body" }, [
        h("div", { class: "dd-minutes" }, [input, h("span", { text: "minutes" })]),
      ]),
      error,
      h("div", { class: "dd-buttons" }, forever ? [cancelBtn, foreverBtn, applyBtn] : [cancelBtn, applyBtn]),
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
        if (e.animationName === "dd-dnd-zoom-out") {
          finish();
        }
      });
      win.setTimeout(finish, 260); // in case animations are off
    };

    const apply = () => {
      const text = input.value.trim();
      const minutes = Number(text);
      if (!/^\d{1,5}$/.test(text) || minutes < 1 || minutes > MAX_MINUTES) {
        error.textContent = `Enter a whole number of minutes from 1 to ${MAX_MINUTES}.`;
        input.focus();
        return;
      }
      result = { minutes };
      closeAnimated();
    };
    applyBtn.addEventListener("click", apply);
    foreverBtn.addEventListener("click", () => {
      result = { forever: true };
      closeAnimated();
    });
    cancelBtn.addEventListener("click", closeAnimated);
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        apply();
      }
    });
    dlg.addEventListener("cancel", e => {
      e.preventDefault(); // Escape: zoom out instead of vanishing
      closeAnimated();
    });
    dlg.addEventListener("close", () => {
      dlg.remove();
      resolve(result);
    });

    doc.documentElement.appendChild(dlg);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

// ---- Public -------------------------------------------------------------------

export const DoNotDisturb = {
  askDuration, // the minutes card, also used by Unread Reminder

  // Brings the state back after a restart (the switches are not remembered by
  // Firefox). Safe to call again.
  init() {
    if (started) {
      return;
    }
    started = true;
    const until = readUntil();
    if (isActive(until)) {
      if (start(until)) {
        return;
      }
    }
    if (until !== 0) {
      stop(); // it ended while Firefox was closed
    }
  },

  isOn() {
    return isActive(readUntil());
  },

  // The menu text: "Do Not Disturb (until 14:35)" while a time is set.
  label() {
    const until = readUntil();
    if (isActive(until) && until > 0) {
      const time = new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `Do not Disturb (until ${time})`;
    }
    return "Do not Disturb";
  },

  // Clicking the menu item: off -> ask for the duration; on -> turn it off.
  async toggle(win) {
    this.init();
    if (this.isOn()) {
      stop();
      return;
    }
    const choice = await askDuration(win);
    if (!choice) {
      return;
    }
    const until = choice.forever ? -1 : Date.now() + choice.minutes * 60 * 1000;
    if (!start(until)) {
      Services.prompt.alert(
        win,
        "Do not Disturb",
        "This version of Firefox has no way to switch notifications off, so Do Not Disturb could not be turned on."
      );
    }
  },
};
