/* Dockdragon tray worker (Windows).
 *
 * Runs as a ChromeWorker, so `ctypes` is a global here. It owns the hidden
 * tray window, the tray icon and the popup menu.
 *
 * Why a worker: js-ctypes callbacks (the window procedure) are only safe when
 * Windows calls them *from inside a ctypes call made by JS*. On the main
 * thread Windows also calls the window procedure from Firefox's own event
 * loop, where no JS realm is entered, and stock js-ctypes crashes there.
 * This thread has no such loop: it pumps messages itself with
 * PeekMessageW/DispatchMessageW, so every callback arrives inside that call.
 * That is why no change to Mozilla's js/src/ctypes is needed.
 *
 * Messages in (from TrayNative.sys.mjs):
 *   { type: "init", darkMenus }
 *   { type: "update", rgba|null, size, tip }
 *   { type: "menu", items, dark }
 *   { type: "destroy" }
 * Messages out:
 *   { type: "ready", ok }
 *   { type: "event", kind: "restore" | "pick" | "settings", arg }
 *   { type: "failed", message }
 *   { type: "closed" }
 */

"use strict";

const abi = ctypes.winapi_abi;
const VOIDP = ctypes.voidptr_t;
const INT = ctypes.int;
const UINT = ctypes.unsigned_int;
const DWORD = ctypes.uint32_t;
const WCHARP = ctypes.char16_t.ptr;
const WPARAM = ctypes.uintptr_t;
const LPARAM = ctypes.intptr_t;
const LRESULT = ctypes.intptr_t;

const NIM_ADD = 0;
const NIM_MODIFY = 1;
const NIM_DELETE = 2;
const NIF_MESSAGE = 0x1;
const NIF_ICON = 0x2;
const NIF_TIP = 0x4;
const WM_NULL = 0x0;
const WM_SETTINGCHANGE = 0x1a;
const WM_DISPLAYCHANGE = 0x7e;
const WM_THEMECHANGED = 0x31a;
const WM_DPICHANGED = 0x2e0;
const WM_LBUTTONDBLCLK = 0x203;
const WM_RBUTTONUP = 0x205;
const WM_CONTEXTMENU = 0x7b;
const WM_TRAY = 0x8001; // WM_APP + 1
const MIIM_STATE = 0x1;
const MIIM_ID = 0x2;
const MIIM_STRING = 0x40;
const MIIM_BITMAP = 0x80;
const MIIM_FTYPE = 0x100;
const MFT_SEPARATOR = 0x800;
const MFS_GRAYED = 0x3;
const MFS_CHECKED = 0x8;
const MFS_DEFAULT = 0x1000;
const MF_STRING = 0x0;
const MF_GRAYED = 0x1;
const MF_CHECKED = 0x8;
const TPM_RIGHTBUTTON = 0x2;
const TPM_BOTTOMALIGN = 0x20;
const TPM_NONOTIFY = 0x80;
const TPM_RETURNCMD = 0x100;
const PM_REMOVE = 0x1;
const WS_POPUP = 0x80000000;
const WS_EX_TOOLWINDOW = 0x80;

// uxtheme PreferredAppMode values (undocumented ordinal 135)
const APPMODE_FORCE_DARK = 2;
const APPMODE_FORCE_LIGHT = 3;

const PUMP_MS = 40; // how often the message queue is drained
const CLASS_NAME = "DockdragonTrayWindow";

// js-ctypes refuses winapi_abi for callbacks; stdcall_abi is the same thing
// on 64-bit Windows.
const WNDPROC = ctypes.FunctionType(ctypes.stdcall_abi ?? ctypes.default_abi, LRESULT, [
  VOIDP, UINT, WPARAM, LPARAM,
]);

const WNDCLASSEXW = new ctypes.StructType("WNDCLASSEXW", [
  { cbSize: UINT },
  { style: UINT },
  { lpfnWndProc: WNDPROC.ptr },
  { cbClsExtra: INT },
  { cbWndExtra: INT },
  { hInstance: VOIDP },
  { hIcon: VOIDP },
  { hCursor: VOIDP },
  { hbrBackground: VOIDP },
  { lpszMenuName: VOIDP },
  { lpszClassName: VOIDP },
  { hIconSm: VOIDP },
]);

const NOTIFYICONDATAW = new ctypes.StructType("NOTIFYICONDATAW", [
  { cbSize: DWORD },
  { hWnd: VOIDP },
  { uID: UINT },
  { uFlags: UINT },
  { uCallbackMessage: UINT },
  { hIcon: VOIDP },
  { szTip: ctypes.char16_t.array(128) },
  { dwState: DWORD },
  { dwStateMask: DWORD },
  { szInfo: ctypes.char16_t.array(256) },
  { uVersion: UINT },
  { szInfoTitle: ctypes.char16_t.array(64) },
  { dwInfoFlags: DWORD },
  { guid1: ctypes.uint32_t },
  { guid2: ctypes.uint16_t },
  { guid3: ctypes.uint16_t },
  { guid4: ctypes.uint8_t.array(8) },
  { hBalloonIcon: VOIDP },
]);

const POINT = new ctypes.StructType("POINT", [
  { x: ctypes.int32_t },
  { y: ctypes.int32_t },
]);

const MSG = new ctypes.StructType("MSG", [
  { hwnd: VOIDP },
  { message: UINT },
  { wParam: WPARAM },
  { lParam: LPARAM },
  { time: DWORD },
  { pt: POINT },
  { lPrivate: DWORD },
]);

const BITMAPINFOHEADER = new ctypes.StructType("BITMAPINFOHEADER", [
  { biSize: DWORD },
  { biWidth: ctypes.int32_t },
  { biHeight: ctypes.int32_t },
  { biPlanes: ctypes.uint16_t },
  { biBitCount: ctypes.uint16_t },
  { biCompression: DWORD },
  { biSizeImage: DWORD },
  { biXPelsPerMeter: ctypes.int32_t },
  { biYPelsPerMeter: ctypes.int32_t },
  { biClrUsed: DWORD },
  { biClrImportant: DWORD },
]);

const MENUITEMINFOW = new ctypes.StructType("MENUITEMINFOW", [
  { cbSize: UINT },
  { fMask: UINT },
  { fType: UINT },
  { fState: UINT },
  { wID: UINT },
  { hSubMenu: VOIDP },
  { hbmpChecked: VOIDP },
  { hbmpUnchecked: VOIDP },
  { dwItemData: ctypes.uintptr_t },
  { dwTypeData: WCHARP },
  { cch: UINT },
  { hbmpItem: VOIDP },
]);

const ICONINFO = new ctypes.StructType("ICONINFO", [
  { fIcon: INT },
  { xHotspot: DWORD },
  { yHotspot: DWORD },
  { hbmMask: VOIDP },
  { hbmColor: VOIDP },
]);

const user32 = ctypes.open("user32.dll");
const gdi32 = ctypes.open("gdi32.dll");
const shell32 = ctypes.open("shell32.dll");
const kernel32 = ctypes.open("kernel32.dll");

const RegisterClassExW = user32.declare("RegisterClassExW", abi, ctypes.uint16_t, WNDCLASSEXW.ptr);
const UnregisterClassW = user32.declare("UnregisterClassW", abi, INT, WCHARP, VOIDP);
const CreateWindowExW = user32.declare(
  "CreateWindowExW", abi, VOIDP,
  DWORD, WCHARP, WCHARP, DWORD, INT, INT, INT, INT, VOIDP, VOIDP, VOIDP, VOIDP
);
const DestroyWindow = user32.declare("DestroyWindow", abi, INT, VOIDP);
const DefWindowProcW = user32.declare("DefWindowProcW", abi, LRESULT, VOIDP, UINT, WPARAM, LPARAM);
const RegisterWindowMessageW = user32.declare("RegisterWindowMessageW", abi, UINT, WCHARP);
const PostMessageW = user32.declare("PostMessageW", abi, INT, VOIDP, UINT, WPARAM, LPARAM);
const PeekMessageW = user32.declare("PeekMessageW", abi, INT, MSG.ptr, VOIDP, UINT, UINT, UINT);
const DispatchMessageW = user32.declare("DispatchMessageW", abi, LRESULT, MSG.ptr);
const CreatePopupMenu = user32.declare("CreatePopupMenu", abi, VOIDP);
const AppendMenuW = user32.declare("AppendMenuW", abi, INT, VOIDP, UINT, ctypes.uintptr_t, WCHARP);
const InsertMenuItemW = user32.declare("InsertMenuItemW", abi, INT, VOIDP, UINT, INT, MENUITEMINFOW.ptr);
const TrackPopupMenu = user32.declare("TrackPopupMenu", abi, INT, VOIDP, UINT, INT, INT, INT, VOIDP, VOIDP);
const DestroyMenu = user32.declare("DestroyMenu", abi, INT, VOIDP);
const GetCursorPos = user32.declare("GetCursorPos", abi, INT, POINT.ptr);
const SetForegroundWindow = user32.declare("SetForegroundWindow", abi, INT, VOIDP);
const CreateIconIndirect = user32.declare("CreateIconIndirect", abi, VOIDP, ICONINFO.ptr);
const DestroyIcon = user32.declare("DestroyIcon", abi, INT, VOIDP);
const CreateDIBSection = gdi32.declare(
  "CreateDIBSection", abi, VOIDP,
  VOIDP, BITMAPINFOHEADER.ptr, UINT, VOIDP.ptr, VOIDP, DWORD
);
const CreateBitmap = gdi32.declare("CreateBitmap", abi, VOIDP, INT, INT, UINT, UINT, VOIDP);
const DeleteObject = gdi32.declare("DeleteObject", abi, INT, VOIDP);
const Shell_NotifyIconW = shell32.declare("Shell_NotifyIconW", abi, INT, DWORD, NOTIFYICONDATAW.ptr);
const GetModuleHandleW = kernel32.declare("GetModuleHandleW", abi, VOIDP, WCHARP);
const LoadLibraryW = kernel32.declare("LoadLibraryW", abi, VOIDP, WCHARP);
const GetProcAddress = kernel32.declare("GetProcAddress", abi, VOIDP, VOIDP, VOIDP);

const num = v => Number(String(v));

const state = {
  hwnd: null,
  hIcon: null,
  added: false,
  tip: "",
  taskbarCreated: 0,
  className: null, // kept alive: Windows keeps using this memory
  proc: null, // kept alive: the window procedure callback
  msg: null,
  menu: { items: [], dark: false },
  darkMenus: true,
  lastMenuEnd: 0,
  timer: 0,
  setAppMode: null,
  flushMenus: null,
};

function emit(kind, arg) {
  postMessage({ type: "event", kind, arg });
}

// ---------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------

// RGBA (straight alpha, as a canvas gives it) -> HBITMAP (premultiplied BGRA).
function makeDib(rgba, size) {
  const bmi = new BITMAPINFOHEADER();
  bmi.biSize = BITMAPINFOHEADER.size;
  bmi.biWidth = size;
  bmi.biHeight = -size; // top-down
  bmi.biPlanes = 1;
  bmi.biBitCount = 32;
  const bits = VOIDP();
  const hbm = CreateDIBSection(null, bmi.address(), 0, bits.address(), null, 0);
  if (hbm.isNull() || bits.isNull()) {
    return null;
  }
  const total = size * size * 4;
  const px = ctypes.cast(bits, ctypes.uint8_t.array(total).ptr).contents;
  for (let i = 0; i < total; i += 4) {
    const a = rgba[i + 3];
    px[i] = Math.round((rgba[i + 2] * a) / 255);
    px[i + 1] = Math.round((rgba[i + 1] * a) / 255);
    px[i + 2] = Math.round((rgba[i] * a) / 255);
    px[i + 3] = a;
  }
  return hbm;
}

function createIcon(rgba, size) {
  const hbmColor = makeDib(rgba, size);
  if (!hbmColor) {
    return null;
  }
  const hbmMask = CreateBitmap(size, size, 1, 1, null);
  const info = new ICONINFO();
  info.fIcon = 1;
  info.hbmMask = hbmMask;
  info.hbmColor = hbmColor;
  const icon = CreateIconIndirect(info.address());
  DeleteObject(hbmMask);
  DeleteObject(hbmColor);
  return icon.isNull() ? null : icon;
}

// ---------------------------------------------------------------------
// Tray icon
// ---------------------------------------------------------------------

function notifyData(flags) {
  const nid = new NOTIFYICONDATAW();
  nid.cbSize = NOTIFYICONDATAW.size;
  nid.hWnd = state.hwnd;
  nid.uID = 1;
  nid.uFlags = flags;
  nid.uCallbackMessage = WM_TRAY;
  return nid;
}

function pushIcon() {
  if (!state.hwnd || !state.hIcon) {
    return false;
  }
  const nid = notifyData(NIF_MESSAGE | NIF_ICON | NIF_TIP);
  nid.hIcon = state.hIcon;
  nid.szTip = state.tip;
  let ok = Shell_NotifyIconW(state.added ? NIM_MODIFY : NIM_ADD, nid.address());
  if (!ok && state.added) {
    // The shell lost our icon (for example Explorer restarted): add it again.
    ok = Shell_NotifyIconW(NIM_ADD, nid.address());
  }
  state.added = !!ok;
  return !!ok;
}

function updateIcon(rgba, size, tip) {
  let icon = null;
  if (rgba) {
    icon = createIcon(rgba, size);
  }
  if (!icon && !state.hIcon) {
    return;
  }
  state.tip = String(tip ?? state.tip).slice(0, 127);
  const old = state.hIcon;
  if (icon) {
    state.hIcon = icon;
  }
  pushIcon();
  if (icon && old) {
    DestroyIcon(old);
  }
}

// ---------------------------------------------------------------------
// Menu (built and shown on this thread, inside the window procedure)
// ---------------------------------------------------------------------

function setAppMode(mode) {
  // Undocumented uxtheme exports (ordinals 135 and 136); optional.
  try {
    if (!state.setAppMode) {
      const ux = LoadLibraryW("uxtheme.dll");
      const set = GetProcAddress(ux, ctypes.voidptr_t(135));
      const flush = GetProcAddress(ux, ctypes.voidptr_t(136));
      if (set.isNull()) {
        state.darkMenus = false;
        return null;
      }
      state.setAppMode = ctypes.cast(set, ctypes.FunctionType(abi, INT, [INT]).ptr);
      state.flushMenus = flush.isNull()
        ? null
        : ctypes.cast(flush, ctypes.FunctionType(abi, ctypes.void_t, []).ptr);
    }
    const previous = state.setAppMode(mode);
    state.flushMenus?.();
    return previous;
  } catch (e) {
    console.warn("[Dockdragon] dark tray menu not available", e);
    state.darkMenus = false;
    return null;
  }
}

function showMenu() {
  const { items, dark } = state.menu;
  if (!items.length) {
    return;
  }
  // Windows may send both WM_RBUTTONUP and WM_CONTEXTMENU for one click.
  if (Date.now() - state.lastMenuEnd < 300) {
    return;
  }
  const menu = CreatePopupMenu();
  const bitmaps = [];
  const keep = [];
  let previousMode = null;
  try {
    let position = 0;
    for (const item of items) {
      const mii = new MENUITEMINFOW();
      mii.cbSize = MENUITEMINFOW.size;
      if (item.separator) {
        mii.fMask = MIIM_FTYPE;
        mii.fType = MFT_SEPARATOR;
        InsertMenuItemW(menu, position++, 1, mii.address());
        continue;
      }
      // A tab right-aligns the text after it.
      const label = item.detail ? `${item.label}\t${item.detail}` : item.label;
      mii.fMask = MIIM_ID | MIIM_STRING | MIIM_STATE;
      mii.wID = item.id;
      mii.fState =
        (item.checked ? MFS_CHECKED : 0) |
        (item.disabled ? MFS_GRAYED : 0) |
        (item.bold ? MFS_DEFAULT : 0);
      const text = ctypes.char16_t.array()(label);
      keep.push(text);
      mii.dwTypeData = ctypes.cast(text.address(), WCHARP);
      if (item.icon?.rgba) {
        try {
          const hbm = makeDib(item.icon.rgba, item.icon.size);
          if (hbm) {
            bitmaps.push(hbm);
            mii.fMask |= MIIM_BITMAP;
            mii.hbmpItem = hbm;
          }
        } catch (e) {
          console.warn("[Dockdragon] tray menu icon failed", e);
        }
      }
      if (!InsertMenuItemW(menu, position++, 1, mii.address())) {
        // plain fallback, without icon
        let flags = MF_STRING;
        if (item.checked) {
          flags |= MF_CHECKED;
        }
        if (item.disabled) {
          flags |= MF_GRAYED;
        }
        AppendMenuW(menu, flags, item.id, label);
      }
    }
    if (state.darkMenus) {
      previousMode = setAppMode(dark ? APPMODE_FORCE_DARK : APPMODE_FORCE_LIGHT);
    }
    const pt = new POINT();
    GetCursorPos(pt.address());
    // Windows requires this, or the menu does not close when you click away.
    SetForegroundWindow(state.hwnd);
    const picked = TrackPopupMenu(
      menu,
      TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN | TPM_NONOTIFY,
      pt.x, pt.y, 0, state.hwnd, null
    );
    PostMessageW(state.hwnd, WM_NULL, 0, 0);
    emit("pick", picked);
  } finally {
    if (previousMode !== null) {
      setAppMode(previousMode);
    }
    DestroyMenu(menu);
    for (const hbm of bitmaps) {
      DeleteObject(hbm);
    }
    keep.length = 0;
    state.lastMenuEnd = Date.now();
  }
}

// ---------------------------------------------------------------------
// Window and message pump
// ---------------------------------------------------------------------

function windowProc(hwnd, msg, wParam, lParam) {
  try {
    if (msg === WM_TRAY) {
      const event = num(lParam) & 0xffff;
      if (event === WM_LBUTTONDBLCLK) {
        emit("restore");
      } else if (event === WM_RBUTTONUP || event === WM_CONTEXTMENU) {
        showMenu();
      }
      return 0;
    }
    if (state.taskbarCreated && msg === state.taskbarCreated) {
      state.added = false; // Explorer restarted: the icon must be added again
      pushIcon();
      return 0;
    }
    if (
      msg === WM_SETTINGCHANGE ||
      msg === WM_THEMECHANGED ||
      msg === WM_DISPLAYCHANGE ||
      msg === WM_DPICHANGED
    ) {
      emit("settings");
    }
  } catch (e) {
    console.error("[Dockdragon] tray window procedure failed", e);
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

function createWindow() {
  state.taskbarCreated = RegisterWindowMessageW("TaskbarCreated");
  state.proc = WNDPROC.ptr(windowProc);
  state.className = ctypes.char16_t.array()(CLASS_NAME);
  state.msg = new MSG();
  const instance = GetModuleHandleW(null);
  const wc = new WNDCLASSEXW();
  wc.cbSize = WNDCLASSEXW.size;
  wc.lpfnWndProc = state.proc;
  wc.hInstance = instance;
  wc.lpszClassName = ctypes.cast(state.className.address(), VOIDP);
  if (!RegisterClassExW(wc.address())) {
    throw new Error("RegisterClassEx failed");
  }
  // A real (never shown) top-level window, not a message-only one: only
  // top-level windows receive the "TaskbarCreated" and theme broadcasts.
  state.hwnd = CreateWindowExW(
    WS_EX_TOOLWINDOW, CLASS_NAME, "Dockdragon Tray", WS_POPUP,
    0, 0, 0, 0, null, null, instance, null
  );
  if (state.hwnd.isNull()) {
    state.hwnd = null;
    throw new Error("CreateWindowEx failed");
  }
}

// Drains this thread's queue. DispatchMessageW calls windowProc from inside
// this ctypes call, so the JS realm is entered: that is the supported case.
function pump() {
  state.timer = 0;
  if (!state.hwnd) {
    return;
  }
  try {
    for (let i = 0; i < 200; i++) {
      if (!PeekMessageW(state.msg.address(), null, 0, 0, PM_REMOVE)) {
        break;
      }
      DispatchMessageW(state.msg.address());
    }
  } catch (e) {
    console.error("[Dockdragon] tray message pump failed", e);
  }
  // setTimeout (not a loop) keeps this worker free to receive onmessage.
  state.timer = setTimeout(pump, PUMP_MS);
}

function destroy() {
  clearTimeout(state.timer);
  state.timer = 0;
  try {
    if (state.added) {
      Shell_NotifyIconW(NIM_DELETE, notifyData(NIF_MESSAGE).address());
      state.added = false;
    }
    if (state.hIcon) {
      DestroyIcon(state.hIcon);
      state.hIcon = null;
    }
    if (state.hwnd) {
      const hwnd = state.hwnd;
      state.hwnd = null;
      DestroyWindow(hwnd);
      UnregisterClassW(CLASS_NAME, GetModuleHandleW(null));
    }
  } catch (e) {
    console.error("[Dockdragon] tray cleanup failed", e);
  }
}

onmessage = ev => {
  const m = ev.data;
  try {
    switch (m.type) {
      case "init":
        state.darkMenus = m.darkMenus !== false;
        try {
          createWindow();
        } catch (e) {
          destroy();
          console.error("[Dockdragon] tray window failed", e);
          postMessage({ type: "ready", ok: false });
          return;
        }
        postMessage({ type: "ready", ok: true });
        pump();
        break;
      case "update":
        updateIcon(m.rgba, m.size, m.tip);
        break;
      case "menu":
        state.menu = { items: m.items || [], dark: !!m.dark };
        break;
      case "destroy":
        destroy();
        postMessage({ type: "closed" });
        close();
        break;
    }
  } catch (e) {
    console.error("[Dockdragon] tray worker command failed", m.type, e);
  }
};
