// Windows tray plumbing for Dockdragon.
//
// The tray window, icon and popup menu live in TrayWorker.js (a ChromeWorker
// with its own message pump), because js-ctypes callbacks are only safe when
// Windows calls them from inside a ctypes call made by JS. See that file.
//
// This module is the main-thread side. It does two things:
//   1. forwards icon / menu / destroy commands to the worker and turns the
//      worker's events into onEvent(kind, arg) calls;
//   2. shows/hides Firefox's own windows with plain js-ctypes calls. Those
//      have no callbacks, so stock js-ctypes handles them fine.
//
// Only Tray.sys.mjs imports this file, inside a try/catch: if anything here
// fails on a future Firefox, the browser still works, just without a tray.

import { ctypes } from "resource://gre/modules/ctypes.sys.mjs";

const WORKER_URL = "resource:///modules/dockdragon/TrayWorker.js";
const INIT_TIMEOUT_MS = 5000;
const DARK_MENUS_PREF = "dockdragon.tray.darkMenus";

const abi = ctypes.winapi_abi;
const VOIDP = ctypes.voidptr_t;
const INT = ctypes.int;

const SW_HIDE = 0;
const SW_SHOW = 5;
const SW_RESTORE = 9;
const SM_CXSMICON = 49;

const user32 = ctypes.open("user32.dll");
const ShowWindow = user32.declare("ShowWindow", abi, INT, VOIDP, INT);
const IsWindowVisible = user32.declare("IsWindowVisible", abi, INT, VOIDP);
const IsIconic = user32.declare("IsIconic", abi, INT, VOIDP);
const SetForegroundWindow = user32.declare("SetForegroundWindow", abi, INT, VOIDP);
const GetSystemMetrics = user32.declare("GetSystemMetrics", abi, INT, INT);

// Per-monitor DPI helpers (Windows 10 1607+). Optional: if one is missing the
// old GetSystemMetrics value is used.
const optional = (lib, name, ...args) => {
  try {
    return lib.declare(name, ...args);
  } catch (e) {
    return null;
  }
};
const FindWindowW = optional(user32, "FindWindowW", abi, VOIDP, ctypes.char16_t.ptr, ctypes.char16_t.ptr);
const GetDpiForWindow = optional(user32, "GetDpiForWindow", abi, ctypes.unsigned_int, VOIDP);
const GetSystemMetricsForDpi = optional(
  user32,
  "GetSystemMetricsForDpi",
  abi,
  INT,
  INT,
  ctypes.unsigned_int
);

// DPI of the taskbar, the window that actually draws the tray icons. Firefox
// itself keeps the DPI it started with, so GetSystemMetrics() goes stale
// after a monitor / scaling change and Windows then stretches the icon,
// which makes it blurry.
function taskbarDpi() {
  try {
    if (FindWindowW && GetDpiForWindow) {
      const bar = FindWindowW(ctypes.char16_t.array()("Shell_TrayWnd"), null);
      if (bar && !bar.isNull()) {
        const dpi = GetDpiForWindow(bar);
        if (dpi >= 96 && dpi <= 960) {
          return dpi;
        }
      }
    }
  } catch (e) {
    // fall through
  }
  return 0;
}

const toPtr = n => ctypes.cast(ctypes.uint64_t(n), VOIDP);

// Typed arrays from canvas getImageData are copied into plain Uint8Arrays so
// they can be sent to the worker without holding on to the canvas buffer.
const copyPixels = rgba => (rgba ? new Uint8Array(rgba) : null);

export class TrayNative {
  // onEvent(kind, arg): "restore" | "pick" (arg = menu id, 0 = dismissed) |
  // "settings" | "failed" (the tray thread died; the tray is gone)
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.worker = null;
    this.ready = null; // null = still starting, then true / false
    this.closed = false;
  }

  // Starts the worker and waits (briefly, spinning the event loop) until its
  // window exists, so the caller still gets a plain true/false.
  init() {
    try {
      const worker = new ChromeWorker(WORKER_URL);
      this.worker = worker;
      worker.onmessage = ev => this.#onWorkerMessage(ev.data);
      worker.onerror = ev => {
        ev.preventDefault?.();
        console.error("[Dockdragon] tray worker error:", ev.message);
        this.#fail();
      };
      worker.postMessage({
        type: "init",
        darkMenus: Services.prefs.getBoolPref(DARK_MENUS_PREF, true),
      });
    } catch (e) {
      console.error("[Dockdragon] tray worker could not start", e);
      this.#fail();
      return false;
    }
    const deadline = Date.now() + INIT_TIMEOUT_MS;
    Services.tm.spinEventLoopUntil(
      "Dockdragon:TrayNative.init",
      () => this.ready !== null || Date.now() > deadline
    );
    if (this.ready !== true) {
      console.error("[Dockdragon] tray worker did not become ready");
      this.#fail();
      return false;
    }
    return true;
  }

  #onWorkerMessage(m) {
    switch (m?.type) {
      case "ready":
        this.ready = !!m.ok;
        break;
      case "event":
        try {
          this.onEvent(m.kind, m.arg);
        } catch (e) {
          console.error("[Dockdragon] tray event failed", e);
        }
        break;
      case "closed":
        this.closed = true;
        break;
    }
  }

  #fail() {
    const wasRunning = this.ready === true;
    if (this.ready === null) {
      this.ready = false;
    }
    try {
      this.worker?.terminate();
    } catch (e) {
      // already gone
    }
    this.worker = null;
    if (wasRunning && !this.closed) {
      this.ready = false;
      this.closed = true;
      try {
        this.onEvent("failed");
      } catch (e) {
        console.error("[Dockdragon] tray failure handler failed", e);
      }
    }
  }

  #send(message) {
    if (!this.worker || this.closed) {
      return false;
    }
    try {
      this.worker.postMessage(message);
      return true;
    } catch (e) {
      console.error("[Dockdragon] tray worker send failed", e);
      return false;
    }
  }

  // Pixel size Windows wants for tray icons right now.
  iconSize() {
    let px = 0;
    const dpi = taskbarDpi();
    if (dpi && GetSystemMetricsForDpi) {
      try {
        px = GetSystemMetricsForDpi(SM_CXSMICON, dpi);
      } catch (e) {
        px = 0;
      }
    }
    if (!(px >= 16 && px <= 64)) {
      px = GetSystemMetrics(SM_CXSMICON);
    }
    return px >= 16 && px <= 64 ? px : 16;
  }

  // Sets the icon pixels and the hover text in one go (adds the tray icon the
  // first time). rgba may be null to only change the hover text.
  update(rgba, size, tip) {
    return this.#send({ type: "update", rgba: copyPixels(rgba), size, tip });
  }

  // items: [{ id, label, detail?, bold?, checked?, disabled?, separator?,
  //           icon?: { rgba, size } }]
  // The worker keeps the latest list and shows it on right-click; the chosen
  // id comes back as onEvent("pick", id).
  setMenu(items, dark) {
    const plain = items.map(item => {
      const copy = { ...item };
      if (item.icon?.rgba) {
        copy.icon = { rgba: copyPixels(item.icon.rgba), size: item.icon.size };
      } else {
        delete copy.icon;
      }
      return copy;
    });
    return this.#send({ type: "menu", items: plain, dark: !!dark });
  }

  // ---- Browser windows (hwnd is a plain number) ----
  hideWindow(hwnd) {
    ShowWindow(toPtr(hwnd), SW_HIDE);
  }

  showWindow(hwnd) {
    const ptr = toPtr(hwnd);
    ShowWindow(ptr, IsIconic(ptr) ? SW_RESTORE : SW_SHOW);
    SetForegroundWindow(ptr);
  }

  isVisible(hwnd) {
    return !!IsWindowVisible(toPtr(hwnd));
  }

  destroy() {
    if (this.#send({ type: "destroy" })) {
      this.closed = true; // the worker removes the icon and closes itself
    }
  }
}
