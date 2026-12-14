// The "pin this site" / "edit app" dialog, built as an HTML <dialog>
// inside the browser window (no extra chrome files needed).

import { Compat } from "resource:///modules/dockdragon/Compat.sys.mjs";
import { IconFinder } from "resource:///modules/dockdragon/IconFinder.sys.mjs";

const SLEEP_CHOICES = [
  [0, "Never"],
  [5, "5 minutes"],
  [15, "15 minutes"],
  [30, "30 minutes"],
  [60, "1 hour"],
  [120, "2 hours"],
];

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

export const PinDialog = {
  // Resolves with { name, url, sleepMinutes, useDefaultSession, iconMode,
  // iconData, css, js, unreadJs } or null when cancelled.
  open(win, existing = null) {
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
          curName = cur.host.replace(/^www\./, "");
        }
      } catch (e) {
        // leave blank
      }

      // ---- Basics ----
      const nameIn = el("input", { type: "text", id: "dd-name" });
      nameIn.value = existing ? existing.name : curName;
      const urlIn = el("input", { type: "text", id: "dd-url" });
      urlIn.value = existing ? existing.url : curUrl;

      // ---- Icon ----
      const preview = el("img", { class: "dd-preview" });
      preview.hidden = true;
      const modeDesc = el("p", { class: "dd-mode-desc" });
      const status = el("span", { class: "dd-hint" });
      const chooseBtn = el("button", { type: "button", text: "Choose Image…" });

      const radios = {};
      const segItem = (value, text) => {
        const radio = el("input", { type: "radio", name: "dd-icon-mode", value });
        radio.checked = mode === value;
        radio.addEventListener("change", () => setMode(value));
        radios[value] = radio;
        return el("label", {}, [radio, el("span", { text })]);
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
        modeDesc.textContent = MODE_TEXT[value];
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
      const sleepSel = el("select", { id: "dd-sleep" });
      for (const [value, label] of SLEEP_CHOICES) {
        sleepSel.append(el("option", { value: String(value), text: label }));
      }
      sleepSel.value = String(existing ? existing.sleepMinutes : 30);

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
      codePanel.hidden = true;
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
        codePanel.hidden = !openKey;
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
        codeIn.focus();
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
        text: existing ? "Save" : "Pin to Dock",
      });

      const dlg = el("dialog", { id: "dd-pin" }, [
        el("div", { class: "dd-form" }, [
        el("div", { class: "dd-head" }, [
          el("h2", { text: existing ? "Edit App" : "Pin Site to Dock" }),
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
          ]),
          el("div", { class: "dd-section" }, [
            el("span", { class: "dd-label", text: "Icon" }),
            el("div", { class: "dd-seg" }, [
              segItem("current", "Current"),
              segItem("dynamic", "Dynamic"),
              segItem("manual", "Manual"),
            ]),
            el("div", { class: "dd-icon-card" }, [
              el("div", { class: "dd-tile" }, [preview]),
              el("div", { class: "dd-icon-text" }, [modeDesc, status]),
              chooseBtn,
            ]),
          ]),
          el("div", { class: "dd-section" }, [
            el("label", { class: "dd-field" }, [
              el("span", { class: "dd-label", text: "Sleep After Inactivity" }),
              sleepSel,
              el("span", {
                class: "dd-hint",
                text: "A sleeping app is unloaded to save memory. Choose Never for apps that must keep notifying you.",
              }),
            ]),
            el("label", { class: "dd-switch" }, [
              sessionCb,
              el("span", { class: "dd-switch-text" }, [
                el("span", { class: "dd-switch-title", text: "Share Session With Tabs" }),
                el("span", {
                  class: "dd-hint",
                  text: "Use the same logins and cookies as your normal tabs. Leave off for a separate, isolated session.",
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
        const name = nameIn.value.trim();
        const url = Compat.normalizeUrl(urlIn.value);
        if (!name) {
          error.textContent = "Enter a name.";
          return;
        }
        if (!url) {
          error.textContent = "Enter a valid web address.";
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
          sleepMinutes: Number(sleepSel.value) || 0,
          useDefaultSession: sessionCb.checked,
          iconMode: mode,
          iconData,
          ...code,
        });
        dlg.close();
      };

      saveBtn.addEventListener("click", submit);
      cancelBtn.addEventListener("click", () => dlg.close());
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
