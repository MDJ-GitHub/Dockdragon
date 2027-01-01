// The "add this site" / "edit app" dialog, built as an HTML <dialog>
// inside the browser window (no extra chrome files needed).

import { Compat } from "resource:///modules/dockdragon/Compat.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";
import { IconFinder } from "resource:///modules/dockdragon/IconFinder.sys.mjs";

const MODE_TEXT = {
  current: "Uses the best-quality icon the site offers. It stays as it is.",
  dynamic:
    "Starts with the best icon, then follows the site’s icon as it changes (for example unread badges).",
  manual: "Use your own image (PNG, JPG, SVG or ICO, up to 1 MB).",
};

// The three code boxes. "key" is the field saved with the app.
const INJECTIONS = [
  {
    key: "css",
    button: "CSS Injection",
    help: "Styles added to this app’s pages. Use !important if a rule does not take effect.",
    example: "header {\n  display: none !important;\n}",
  },
  {
    key: "js",
    button: "JS Injection",
    help: "Runs once when a page finishes loading. For content that appears later, use a MutationObserver. The page’s own variables are under window.wrappedJSObject.",
    example: 'document.querySelector(".banner")?.remove();',
  },
  {
    key: "unreadJs",
    button: "Unread Injection",
    help: "Count the unread items and put the final number in a variable named unreadCount, declared at the top level. It runs every 5 seconds and replaces the normal unread detection for this app.",
    example: 'const unreadCount = document.querySelectorAll(".unread").length;',
  },
];

// A name that is taken gets the next free number: "Name 2", "Name 3" ...
function freeName(name) {
  const taken = new Set(Store.apps.map(a => a.name.toLowerCase()));
  const base = name.trim();
  let free = base;
  for (let n = 2; free && taken.has(free.toLowerCase()); n++) {
    free = `${base} ${n}`;
  }
  return free;
}

export const PinDialog = {
  // Resolves with { name, url, sleepMinutes, useDefaultSession, iconMode,
  // iconData, css, js, unreadJs } or null when cancelled.
  // options.currentUrl: the page the app shows right now (edit only); the
  // "Make Current Page the Origin" button copies it into the address field.
  open(win, existing = null, options = {}) {
    const doc = win.document;
    const el = (tag, props, kids) => Compat.el(doc, tag, props, kids);

    return new Promise(resolve => {
      let mode = existing?.iconMode || "current"; // current | dynamic | manual
      let manualData = existing?.iconMode === "manual" ? existing.icon || "" : "";
      let fetchedUrl = existing && existing.iconMode !== "manual" ? existing.url : "";
      let fetchedData = existing && existing.iconMode !== "manual" ? existing.icon || "" : "";
      let pending = null;
      let token = 0;
      let busy = false;

      let curUrl = "";
      let curName = "";
      try {
        const cur = win.gBrowser?.currentURI;
        if (cur && (cur.schemeIs("http") || cur.schemeIs("https"))) {
          curUrl = cur.spec;
          const host = cur.host.replace(/^www\./, "");
          // The name is the tab's title (not the address). A leading unread
          // count like "(3) " is dropped. If the page has no title yet, the
          // host name is used.
          const title = String(
            win.gBrowser.selectedBrowser?.contentTitle ||
              win.gBrowser.selectedTab?.label ||
              ""
          )
            .replace(/^\(\d+\+?\)\s*/, "")
            .trim();
          const looksLikeAddress =
            !title || title === cur.spec || title === host || /^https?:\/\//i.test(title);
          curName = looksLikeAddress ? host : title;
        }
      } catch (e) {
        // leave blank
      }

      // ---- Basics ----
      const nameIn = el("input", { type: "text", id: "dd-name" });
      nameIn.value = existing ? existing.name : freeName(curName);
      if (!existing) {
        // a taken name typed by hand is numbered on leaving the field
        nameIn.addEventListener("change", () => (nameIn.value = freeName(nameIn.value)));
      }
      const urlIn = el("input", { type: "text", id: "dd-url" });
      urlIn.value = existing ? existing.url : curUrl;
      // The Hub's address is built in: shown, not editable, not validated.
      const builtin = existing?.id === "dockdragon-hub";
      urlIn.readOnly = builtin;
      const originBtn = el("button", {
        type: "button",
        class: "dd-origin-btn",
        text: "Make Current Page the Origin",
      });
      const appUrl = options.currentUrl || "";
      if (appUrl) {
        originBtn.title = appUrl;
      } else {
        originBtn.disabled = true;
        originBtn.title = "The app is not running, so it has no current page.";
      }
      originBtn.addEventListener("click", () => {
        urlIn.value = appUrl;
        urlIn.dispatchEvent(new win.Event("change")); // look up the icon again
      });

      // ---- Icon ----
      const preview = el("img", { class: "dd-preview" });
      preview.hidden = true;
      const status = el("span", { class: "dd-hint" });
      const chooseBtn = el("button", { type: "button", text: "Choose Image" });

      const radios = {};
      const segItem = (value, text) => {
        const radio = el("input", { type: "radio", name: "dd-icon-mode", value });
        radio.checked = mode === value;
        radio.addEventListener("change", () => setMode(value));
        radios[value] = radio;
        // the explanation is the tooltip now, to save space
        return el("label", { title: MODE_TEXT[value] }, [radio, el("span", { text })]);
      };

      const refreshPreview = () => {
        const data = mode === "manual" ? manualData : fetchedData;
        if (data) {
          preview.src = data;
          preview.hidden = false;
        } else {
          preview.hidden = true;
        }
      };

      const currentTabIcons = url => {
        try {
          const tab = win.gBrowser?.selectedTab;
          const icon = tab?.getAttribute("image");
          if (icon && Services.io.newURI(url).host === win.gBrowser.currentURI.host) {
            return [icon];
          }
        } catch (e) {
          // not available
        }
        return [];
      };

      const fetchIcon = url => {
        const mine = ++token;
        status.textContent = "Fetching icon…";
        pending = IconFinder.findBest(win, url, currentTabIcons(url))
          .catch(() => "")
          .then(data => {
            if (mine !== token) {
              return;
            }
            fetchedUrl = url;
            fetchedData = data;
            status.textContent = data
              ? "Icon found."
              : "No icon found, a letter will be shown.";
            if (mode !== "manual") {
              refreshPreview();
            }
          });
        return pending;
      };

      const maybeFetch = () => {
        if (mode === "manual") {
          return;
        }
        const url = Compat.normalizeUrl(urlIn.value);
        if (!url) {
          status.textContent = "Enter an address to look up its icon.";
          return;
        }
        if (fetchedUrl === url && fetchedData) {
          status.textContent = "Icon found.";
          refreshPreview();
          return;
        }
        fetchIcon(url);
      };

      const setMode = value => {
        mode = value;
        radios[value].checked = true;
        chooseBtn.hidden = value !== "manual";
        refreshPreview();
        if (value === "manual") {
          status.textContent = manualData ? "Using your image." : "No image chosen yet.";
        } else {
          maybeFetch();
        }
      };

      chooseBtn.addEventListener("click", async () => {
        const path = await Compat.pickImage(win);
        if (!path) {
          return;
        }
        try {
          manualData = await Compat.fileToDataUri(path);
          setMode("manual");
        } catch (e) {
          status.textContent = "Could not use that image (max 1 MB).";
        }
      });

      // ---- Behaviour ----
      // Minutes, digits only. 0 = never sleep.
      const sleepIn = el("input", {
        type: "number",
        id: "dd-sleep",
        min: "0",
        max: "10080",
        step: "1",
        inputmode: "numeric",
      });
      sleepIn.value = String(existing?.sleepMinutes ?? 0);
      sleepIn.addEventListener("keydown", e => {
        if (["e", "E", "+", "-", ".", ","].includes(e.key)) {
          e.preventDefault();
        }
      });

      const sessionCb = el("input", { type: "checkbox", id: "dd-session" });
      sessionCb.checked = existing ? !!existing.useDefaultSession : false;

      // ---- Injections ----
      const code = Object.fromEntries(
        INJECTIONS.map(i => [i.key, existing?.[i.key] || ""])
      );
      let openKey = null;
      const codeTitle = el("h2");
      const codeHelp = el("p", { class: "dd-sub" });
      const codeIn = el("textarea", { class: "dd-code", spellcheck: "false" });
      const codePanel = el("div", { class: "dd-side" }, [codeTitle, codeHelp, codeIn]);
      const injButtons = INJECTIONS.map(inj => {
        const button = el("button", {
          type: "button",
          class: "dd-inj",
          text: inj.button,
          "aria-pressed": "false",
        });
        button.classList.toggle("dd-filled", !!code[inj.key].trim());
        button.addEventListener("click", () => showCode(inj));
        return button;
      });
      // Opens the side panel for one kind; pressing it again closes it.
      const showCode = inj => {
        openKey = openKey === inj.key ? null : inj.key;
        dlg.classList.toggle("dd-wide", !!openKey);
        INJECTIONS.forEach((other, n) =>
          injButtons[n].setAttribute("aria-pressed", String(other.key === openKey))
        );
        if (!openKey) {
          return;
        }
        codeTitle.textContent = inj.button;
        codeHelp.textContent = inj.help;
        codeIn.setAttribute("placeholder", inj.example);
        codeIn.value = code[openKey];
        // preventScroll: the panel starts clipped off to the right, and a plain
        // focus() would scroll the dialog sideways to reach it, pushing the
        // form out to the left.
        codeIn.focus({ preventScroll: true });
      };
      codeIn.addEventListener("input", () => {
        code[openKey] = codeIn.value;
        const n = INJECTIONS.findIndex(i => i.key === openKey);
        injButtons[n].classList.toggle("dd-filled", !!codeIn.value.trim());
      });

      const error = el("div", { class: "dd-error" });
      const cancelBtn = el("button", { type: "button", text: "Cancel" });
      const saveBtn = el("button", {
        type: "button",
        class: "dd-primary",
        text: existing ? "Save" : "Add to Dock",
      });

      // Zoom-out, then really close (the zoom-in is plain CSS on [open]).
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
          if (e.animationName === "dd-zoom-out") {
            finish();
          }
        });
        win.setTimeout(finish, 260); // in case animations are off
      };

      const dlg = el("dialog", { id: "dd-pin" }, [
        el("div", { class: "dd-form" }, [
        el("div", { class: "dd-head" }, [
          el("h2", { text: existing ? "Edit App" : "Add Site to Dock" }),
          el("p", {
            class: "dd-sub",
            text: "Dock apps start with the browser and keep running in the background.",
          }),
        ]),
        el("div", { class: "dd-body" }, [
          el("div", { class: "dd-section" }, [
            el("label", { class: "dd-field" }, [
              el("span", { class: "dd-label", text: "Name" }),
              nameIn,
            ]),
            el("label", { class: "dd-field" }, [
              el("span", { class: "dd-label", text: "Address" }),
              urlIn,
            ]),
            ...(existing ? [originBtn] : []),
          ]),
          el("div", { class: "dd-section" }, [
            el("span", { class: "dd-label", text: "Icon" }),
            el("div", { class: "dd-icon-card" }, [
              el("div", { class: "dd-tile" }, [preview]),
              el("div", { class: "dd-icon-text" }, [
                el("div", { class: "dd-seg" }, [
                  segItem("current", "Current"),
                  segItem("dynamic", "Dynamic"),
                  segItem("manual", "Custom"),
                ]),
                status,
              ]),
              chooseBtn,
            ]),
          ]),
          el("div", { class: "dd-section" }, [
            el("label", { class: "dd-field" }, [
              el("span", { class: "dd-label", text: "Power Sleep" }),
              el("div", { class: "dd-inline" }, [sleepIn, el("span", { text: "minutes" })]),
              el("span", {
                class: "dd-hint",
                text: "A sleeping dock app is unloaded to save resources. Keep it 0 to never sleep.",
              }),
            ]),
          ]),
          el("div", { class: "dd-section" }, [
            el("span", { class: "dd-label", text: "Session" }),
            el("label", { class: "dd-switch" }, [
              sessionCb,
              el("span", { class: "dd-switch-text" }, [
                el("span", { class: "dd-switch-title", text: "Share Session With Tabs" }),
                el("span", {
                  class: "dd-hint",
                  text: "Use the same logins and cookies as your normal tabs.",
                }),
              ]),
            ]),
          ]),
          el("div", { class: "dd-section" }, [
            el("span", { class: "dd-label", text: "Injections" }),
            el("div", { class: "dd-inj-row" }, injButtons),
          ]),
        ]),
        error,
        el("div", { class: "dd-buttons" }, [cancelBtn, saveBtn]),
        ]),
        codePanel,
      ]);

      const submit = async () => {
        if (busy) {
          return;
        }
        if (!existing) {
          nameIn.value = freeName(nameIn.value);
        }
        const name = nameIn.value.trim();
        const url = builtin ? existing.url : Compat.normalizeUrl(urlIn.value);
        if (!name) {
          error.textContent = "Enter a name.";
          return;
        }
        if (!url) {
          error.textContent = "Enter a valid web address.";
          return;
        }
        if (!/^\d{1,5}$/.test(sleepIn.value.trim())) {
          error.textContent = "Enter the sleep time in minutes (0 = never).";
          return;
        }
        error.textContent = "";
        busy = true;
        saveBtn.disabled = true;
        let iconData = "";
        if (mode === "manual") {
          iconData = manualData;
        } else {
          if (pending) {
            status.textContent = "Fetching icon…";
            await pending;
          }
          if (fetchedUrl !== url) {
            await fetchIcon(url);
          }
          iconData = fetchedUrl === url ? fetchedData : "";
        }
        resolve({
          name,
          url,
          sleepMinutes: Number(sleepIn.value.trim()),
          useDefaultSession: sessionCb.checked,
          iconMode: mode,
          iconData,
          ...code,
        });
        closeAnimated();
      };

      // The dialog never scrolls sideways (it only clips while sliding).
      dlg.addEventListener("scroll", () => {
        if (dlg.scrollLeft) {
          dlg.scrollLeft = 0;
        }
      });
      saveBtn.addEventListener("click", submit);
      cancelBtn.addEventListener("click", () => closeAnimated());
      // Esc: zoom out instead of vanishing
      dlg.addEventListener("cancel", e => {
        e.preventDefault();
        closeAnimated();
      });
      urlIn.addEventListener("change", maybeFetch);
      for (const input of [nameIn, urlIn]) {
        input.addEventListener("keydown", e => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        });
      }
      dlg.addEventListener("close", () => {
        token++; // ignore any icon lookup still running
        dlg.remove();
        resolve(null); // no effect if already resolved with data
      });

      doc.documentElement.appendChild(dlg);
      dlg.showModal();
      setMode(mode);
      nameIn.focus();
      nameIn.select();
    });
  },
};
