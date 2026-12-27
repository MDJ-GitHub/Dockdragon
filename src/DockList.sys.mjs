// The behaviour of the list of dock apps, kept out of Dock.sys.mjs:
//
//  1. Up / down buttons at the two ends of the list, shown only while there
//     are more apps than fit (click to scroll, hold to keep scrolling; the
//     mouse wheel works too).
//  2. Grab an app and drag it up or down to reorder the dock.
//  3. Hold a file over an app (a file dragged in from Windows) and the dock
//     goes to that app after a short moment, so you can drop the file into
//     its page.
//
// Standalone: it imports nothing from Dockdragon. Dock.sys.mjs calls attach()
// once, after it has built the list, and passes two callbacks:
//
//   reorder(ids)   the app ids in the new order (the apps that are shown)
//   openApp(id)    show that app (does nothing for a disabled or open one)
//
// The list is found by its buttons: `.dd-app[data-app-id]`. It is wrapped in
// a scroll area of its own (#dd-scrollwrap), so Dock's own CSS is untouched.
// Everything is wired by event delegation on the list, so it does not matter
// that Dock rebuilds the buttons whenever the apps change.

const HTML_NS = "http://www.w3.org/1999/xhtml";
const STYLE_ID = "dockdragon-list-style";
const DRAG_START_PX = 6; // movement before a press becomes a drag
const FILE_HOVER_MS = 700; // how long a file must hover over an app
const EDGE_PX = 30; // dragging this close to an end scrolls the list
const EDGE_STEP = 12;
const HOLD_DELAY_MS = 400;
const HOLD_STEP = 10;

const CSS = `
#dd-scrollwrap {
  position: relative;
  /* Cancels #dd-scroll's padding, so the icons stay where they were */
  margin-block: -4px;
  flex: 1 1 0;
  min-height: 0;
  align-self: stretch;
  display: flex;
  flex-direction: column;
}
#dd-scroll {
  flex: 1 1 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-width: none;
  /* Room for the badges, which stick out above and below the buttons */
  padding-block: 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
}
#dd-scroll > #dd-list { flex: none; }

.dd-scroll-btn {
  display: none;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  width: 32px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  align-items: center;
  justify-content: center;
  color: inherit;
  cursor: pointer;
  opacity: 0.92;
  background: color-mix(in srgb, var(--dd-fill, canvas) 86%, currentColor 14%);
  box-shadow: 0 0 0 1px var(--dd-border, color-mix(in srgb, currentColor 18%, transparent));
}
.dd-scroll-btn:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--dd-fill, canvas) 72%, currentColor 28%);
}
.dd-scroll-btn::before {
  content: "";
  width: 6px;
  height: 6px;
  border: solid currentColor;
  border-width: 2px 0 0 2px;
}
.dd-scroll-btn.dd-up { top: 0; }
.dd-scroll-btn.dd-up::before { transform: translateY(2px) rotate(45deg); }
.dd-scroll-btn.dd-down { bottom: 0; }
.dd-scroll-btn.dd-down::before { transform: translateY(-2px) rotate(225deg); }
#dd-scrollwrap[dd-can-up] > .dd-up,
#dd-scrollwrap[dd-can-down] > .dd-down { display: flex; }

/* Dragging an app to a new place */
.dd-app.dd-dragging { opacity: 0.3; }
.dd-ghost {
  position: fixed;
  z-index: 2147483647;
  pointer-events: none;
  margin: 0;
  opacity: 0.92;
  border-radius: 12px;
  background: color-mix(in srgb, var(--dd-fill, canvas) 82%, currentColor 18%);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
  transform: scale(1.06);
}
#dockdragon-dock[dd-reordering],
#dockdragon-dock[dd-reordering] * { cursor: grabbing !important; }
#dockdragon-dock[dd-reordering] .dd-app:hover { background: transparent; }
#dockdragon-dock[dd-reordering] .dd-app.dd-active:hover {
  background: color-mix(in srgb, currentColor 22%, transparent);
}

/* A file held over an app */
.dd-app.dd-file-hover {
  background: color-mix(in srgb, currentColor 22%, transparent);
  outline: 2px solid currentColor;
  outline-offset: -2px;
  animation: dd-file-pulse ${FILE_HOVER_MS}ms ease-in forwards;
}
@keyframes dd-file-pulse {
  from { outline-color: transparent; }
  to { outline-color: currentColor; }
}
`;

export const DockList = {
  attach(win, { main, list, reorder, openApp }) {
    const doc = win.document;
    if (doc.getElementById("dd-scrollwrap")) {
      return;
    }
    const h = (tag, attrs = {}) => {
      const node = doc.createElementNS(HTML_NS, tag);
      for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute(key, value);
      }
      return node;
    };
    if (!doc.getElementById(STYLE_ID)) {
      const style = h("style", { id: STYLE_ID });
      style.textContent = CSS;
      doc.documentElement.appendChild(style);
    }
    const dock = list.closest("#dockdragon-dock") ?? main;

    // ---- Scroll area and its two buttons ----
    const wrap = h("div", { id: "dd-scrollwrap" });
    const scroller = h("div", { id: "dd-scroll" });
    const up = h("button", { class: "dd-scroll-btn dd-up", title: "Scroll Up", "aria-label": "Scroll Up" });
    const down = h("button", { class: "dd-scroll-btn dd-down", title: "Scroll Down", "aria-label": "Scroll Down" });
    main.insertBefore(wrap, list);
    scroller.append(list);
    wrap.append(scroller, up, down);

    const update = () => {
      const room = scroller.scrollHeight - scroller.clientHeight;
      wrap.toggleAttribute("dd-can-up", scroller.scrollTop > 1);
      wrap.toggleAttribute("dd-can-down", room - scroller.scrollTop > 1);
    };
    scroller.addEventListener("scroll", update, { passive: true });
    const resizeObserver = new win.ResizeObserver(update);
    resizeObserver.observe(scroller);
    resizeObserver.observe(list);
    const mutationObserver = new win.MutationObserver(update);
    mutationObserver.observe(list, { childList: true });

    let holdTimer = 0;
    let holdInterval = 0;
    const stopHold = () => {
      win.clearTimeout(holdTimer);
      win.clearInterval(holdInterval);
      holdTimer = 0;
      holdInterval = 0;
    };
    const scrollContinuously = direction => {
      win.clearInterval(holdInterval);
      holdInterval = win.setInterval(
        () => scroller.scrollBy({ top: direction * HOLD_STEP }),
        30
      );
    };
    const pageStep = () => (list.querySelector(".dd-app")?.offsetHeight || 40) * 2;
    for (const [button, direction] of [[up, -1], [down, 1]]) {
      button.addEventListener("pointerdown", e => {
        if (e.button !== 0) {
          return;
        }
        e.preventDefault();
        stopHold();
        scroller.scrollBy({ top: direction * pageStep(), behavior: "smooth" });
        holdTimer = win.setTimeout(() => scrollContinuously(direction), HOLD_DELAY_MS);
      });
      for (const type of ["pointerup", "pointerleave", "pointercancel"]) {
        button.addEventListener(type, stopHold);
      }
    }

    // ---- A file held over an app ----
    const hasFiles = e => {
      try {
        return Array.from(e.dataTransfer?.types ?? []).includes("Files");
      } catch (err) {
        return false;
      }
    };
    let hover = { id: "", button: null, timer: 0 };
    const clearHover = () => {
      win.clearTimeout(hover.timer);
      hover.button?.classList.remove("dd-file-hover");
      hover = { id: "", button: null, timer: 0 };
    };
    const onFileOver = e => {
      if (!hasFiles(e)) {
        return;
      }
      e.preventDefault(); // we deal with it: Firefox must not open the file
      e.dataTransfer.dropEffect = "none";
      const button = e.target.closest?.(".dd-app");
      if (!button || !list.contains(button)) {
        clearHover();
        return;
      }
      const id = button.getAttribute("data-app-id");
      if (hover.id === id) {
        return;
      }
      clearHover();
      button.classList.add("dd-file-hover");
      hover = {
        id,
        button,
        timer: win.setTimeout(() => {
          clearHover();
          try {
            openApp(id);
          } catch (err) {
            console.error("[Dockdragon] could not open the app for the file", err);
          }
        }, FILE_HOVER_MS),
      };
    };
    list.addEventListener("dragenter", onFileOver);
    list.addEventListener("dragover", onFileOver);
    list.addEventListener("dragleave", e => {
      if (!list.contains(e.relatedTarget)) {
        clearHover();
      }
    });
    for (const type of ["drop", "dragend"]) {
      doc.addEventListener(type, clearHover, true);
    }
    // Over the scroll buttons a file scrolls the list, so every app can be reached.
    for (const [button, direction] of [[up, -1], [down, 1]]) {
      const over = e => {
        if (hasFiles(e)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "none";
          if (!holdInterval) {
            scrollContinuously(direction);
          }
        }
      };
      button.addEventListener("dragenter", over);
      button.addEventListener("dragover", over);
      button.addEventListener("dragleave", stopHold);
      button.addEventListener("drop", e => {
        e.preventDefault();
        stopHold();
      });
    }

    // ---- Drag an app to reorder ----
    // Not the browser's own drag and drop: Firefox cannot drag a <button>.
    let drag = null;
    let suppressClick = false;
    // Images inside the buttons would start a native image drag.
    list.addEventListener("dragstart", e => e.preventDefault());
    list.addEventListener(
      "click",
      e => {
        if (suppressClick) {
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true
    );

    const appButtons = () => Array.from(list.querySelectorAll(".dd-app[data-app-id]"));

    // Moves the dragged button to where the pointer is.
    const place = () => {
      const { button, lastY } = drag;
      const others = appButtons().filter(b => b !== button);
      const next = others.find(b => {
        const r = b.getBoundingClientRect();
        return lastY < r.top + r.height / 2;
      });
      if (next) {
        if (button.nextElementSibling !== next) {
          list.insertBefore(button, next);
        }
      } else if (others.length) {
        const last = others[others.length - 1];
        if (last.nextElementSibling !== button) {
          last.after(button);
        }
      }
    };

    const finish = commit => {
      const state = drag;
      drag = null;
      doc.removeEventListener("pointermove", onMove, true);
      doc.removeEventListener("pointerup", onUp, true);
      doc.removeEventListener("pointercancel", onCancel, true);
      doc.removeEventListener("keydown", onKey, true);
      if (!state) {
        return;
      }
      win.clearInterval(state.edgeTimer);
      if (!state.started) {
        return; // it was only a click
      }
      state.ghost.remove();
      state.button.classList.remove("dd-dragging");
      dock.removeAttribute("dd-reordering");
      suppressClick = true;
      win.setTimeout(() => (suppressClick = false), 80);
      const ids = appButtons().map(b => b.getAttribute("data-app-id"));
      if (commit && ids.join() !== state.originalIds.join()) {
        reorder(ids);
      } else {
        for (const node of state.originalNodes) {
          if (node.isConnected) {
            list.append(node); // back to where everything was
          }
        }
      }
    };

    const onMove = e => {
      if (!drag || e.pointerId !== drag.pointerId) {
        return;
      }
      if (!drag.button.isConnected) {
        finish(false); // the dock was rebuilt under us
        return;
      }
      drag.lastY = e.clientY;
      if (!drag.started) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_START_PX) {
          return;
        }
        const rect = drag.button.getBoundingClientRect();
        drag.started = true;
        drag.offsetY = drag.startY - rect.top;
        drag.originalNodes = Array.from(list.children);
        drag.originalIds = appButtons().map(b => b.getAttribute("data-app-id"));
        const ghost = drag.button.cloneNode(true);
        ghost.classList.add("dd-ghost");
        ghost.removeAttribute("data-app-id");
        ghost.style.width = rect.width + "px";
        ghost.style.height = rect.height + "px";
        ghost.style.left = rect.left + "px";
        dock.append(ghost);
        drag.ghost = ghost;
        drag.button.classList.add("dd-dragging");
        dock.setAttribute("dd-reordering", "");
        drag.edgeTimer = win.setInterval(() => {
          const area = scroller.getBoundingClientRect();
          if (drag.lastY < area.top + EDGE_PX) {
            scroller.scrollBy({ top: -EDGE_STEP });
          } else if (drag.lastY > area.bottom - EDGE_PX) {
            scroller.scrollBy({ top: EDGE_STEP });
          } else {
            return;
          }
          place();
        }, 30);
      }
      drag.ghost.style.top = e.clientY - drag.offsetY + "px";
      place();
    };
    const onUp = e => {
      if (drag && e.pointerId === drag.pointerId) {
        finish(true);
      }
    };
    const onCancel = e => {
      if (drag && e.pointerId === drag.pointerId) {
        finish(false);
      }
    };
    const onKey = e => {
      if (e.key === "Escape" && drag?.started) {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };

    list.addEventListener("pointerdown", e => {
      if (e.button !== 0 || drag) {
        return;
      }
      const button = e.target.closest?.(".dd-app[data-app-id]");
      if (!button || !list.contains(button)) {
        return;
      }
      drag = {
        button,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastY: e.clientY,
        started: false,
      };
      doc.addEventListener("pointermove", onMove, true);
      doc.addEventListener("pointerup", onUp, true);
      doc.addEventListener("pointercancel", onCancel, true);
      doc.addEventListener("keydown", onKey, true);
    });

    win.addEventListener(
      "unload",
      () => {
        stopHold();
        clearHover();
        finish(false);
        resizeObserver.disconnect();
        mutationObserver.disconnect();
      },
      { once: true }
    );
    update();
  },
};
