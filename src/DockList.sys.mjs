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

// A small shake for the dragged dock item when it is let go. Apps and Dock Group tiles.
const ITEM = "[data-app-id], .ddg-tile";

function shake(win, node) {
  if (!node || win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const x = px => ({ transform: `translateX(${px}px) rotate(${px * 2}deg)` });
  node.animate([x(0), x(-3), x(3), x(-2), x(2), x(0)], { duration: 320, easing: "ease-in-out" });
}

function attachDragShake(win, list) {
  let drag = null; // { node, id, group, y, moved, touched }
  const again = d =>
    d.id
      ? list.querySelector(`[data-app-id="${d.id}"]`)
      : list.querySelector(`.ddg[data-group="${d.group}"] > .ddg-tile`);

  list.addEventListener(
    "pointerdown",
    e => {
      const node = e.button === 0 && e.target.closest?.(ITEM);
      if (node) {
        const id = node.dataset.appId;
        drag = { node, id, group: node.parentNode.dataset.group, y: e.clientY, moved: false };
      }
    },
    true
  );
  win.addEventListener(
    "pointermove",
    e => {
      if (!drag || (!drag.moved && Math.abs(e.clientY - drag.y) < 6)) {
        return;
      }
      drag.moved = true;
    },
    true
  );
  const end = () => {
    const last = drag;
    drag = null;
    if (last?.moved) {
      // after the dock and the groups have put everything in place
      win.setTimeout(() => shake(win, again(last)), 10);
    }
  };
  win.addEventListener("pointerup", end, true);
  win.addEventListener("pointercancel", end, true);
}

// Items slide to their new place when something is added, removed or moved:
// apps, Dock Group circles and the add button.
function attachSlide(win, root) {
  const MS = 160;
  // The middle of an item and its layout height: neither changes while it is
  // zooming in, so a half-grown item is not taken for one that has moved.
  const within = node => {
    const area = root.querySelector("#dd-scrollwrap") || root;
    const r = node.getBoundingClientRect();
    return { top: r.top + r.height / 2 - area.getBoundingClientRect().top, height: node.offsetHeight };
  };
  const seen = () =>
    new Map(
      Array.from(root.querySelectorAll("[data-app-id], .ddg-tile, .dd-add"), node => [
        node.dataset.appId || node.parentNode.dataset.group || "add",
        // measured from the top of the list area, so that the whole area
        // moving (window buttons appearing) is not mistaken for a change
        { node, box: within(node) },
      ]).filter(([, item]) => item.box.height)
    );
  let last = seen();
  let queued = false;
  const settle = () => {
    queued = false;
    const now = seen();
    // Something was added? Then nothing may travel further than one slot, and
    // the add button starts exactly one slot above where it ends up.
    const added = [...now.keys()].some(key => key !== "add" && !last.has(key));
    if (!win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      for (const [key, { node, box }] of now) {
        let dy = last.has(key) ? last.get(key).box.top - box.top : 0;
        if (added && last.has(key)) {
          const slot = box.height + 4;
          dy = key === "add" ? -slot : Math.max(-slot, Math.min(slot, dy));
        }
        if (Math.abs(dy) > 1) {
          root.ddSlidingUntil = Date.now() + MS;
          node.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
            duration: MS,
            easing: "ease-out",
          });
        }
      }
    }
    last = now;
  };
  // Next frame, when the dock and the groups have finished rearranging.
  new win.MutationObserver(() => {
    if (!queued) {
      queued = true;
      win.requestAnimationFrame(settle);
    }
  }).observe(root, { childList: true, subtree: true });
  // Scrolling moves everything without changing the order.
  root.addEventListener("scroll", () => (last = seen()), true);
  win.addEventListener("resize", () => (last = seen()));
  // Fresh positions at every click, in case something moved without a change
  // to the list (a group that had just slid open, for one).
  root.addEventListener("pointerdown", () => (last = seen()), true);
  // A group has finished sliding shut: the others are already where they belong.
  root.addEventListener("dd-settled", () => (last = seen()));
}

export const DockList = {
  attach(win, { main, list, reorder, openApp }) {
    // Extra animation only: an error here must not stop the dock.
    try {
      attachDragShake(win, list);
    } catch (e) {
      console.error("[Dockdragon] drag shake unavailable", e);
    }
    try {
      attachSlide(win, main);
    } catch (e) {
      console.error("[Dockdragon] slide animation unavailable", e);
    }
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
    const groupAt = y =>
      Array.from(list.querySelectorAll(".ddg")).find(box => {
        const r = box.getBoundingClientRect();
        return r.height && y >= r.top && y <= r.bottom;
      });

    const place = () => {
      if (Date.now() < (main.ddSlidingUntil || 0)) {
        win.setTimeout(() => drag && place(), 60);
        return;
      }
      const { button, lastY } = drag;
      // Inside an open group the app takes a place among that group's apps. On the
      // group's tile it stays still and joins the group when let go. Anywhere else
      // it moves between whole dock items, never into a group.
      const box = groupAt(lastY);
      let parent = list;
      if (box) {
        const oval = box.querySelector(":scope > .ddg-oval");
        const r = oval?.getBoundingClientRect();
        if (!r?.height || lastY < r.top || lastY > r.bottom) {
          return;
        }
        parent = oval;
      }
      const others = [...parent.children].filter(
        n => n !== button && n.matches(".ddg, [data-app-id]") && n.offsetHeight
      );
      const next = others.find(n => {
        const r = n.getBoundingClientRect();
        return lastY < r.top + r.height / 2;
      });
      if (next) {
        if (button.nextElementSibling !== next) {
          next.before(button);
        }
      } else if (others.length) {
        if (others.at(-1).nextElementSibling !== button) {
          others.at(-1).after(button);
        }
      } else if (button.parentNode !== parent) {
        parent.append(button);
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
      const target = commit ? groupAt(state.lastY) : null;
      const dropped = () =>
        commit &&
        list.dispatchEvent(
          new win.CustomEvent("dd-drop", {
            detail: { id: state.button.getAttribute("data-app-id"), group: target?.dataset.group },
          })
        );
      win.setTimeout(() => (suppressClick = false), 80);
      const ids = appButtons().map(b => b.getAttribute("data-app-id"));
      if (commit) {
        dropped(); // groups first: they read their places from what is on screen
        if (ids.join() !== state.originalIds.join()) {
          reorder(ids);
        }
      } else {
        for (const [parent, nodes] of state.originalNodes) {
          parent.append(...nodes); // back to where everything was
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
        drag.originalNodes = [list, ...list.querySelectorAll(".ddg-oval")].map(p => [p, [...p.children]]);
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
