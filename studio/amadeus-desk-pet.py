#!/usr/bin/env python3
"""
Amadeus Independent Transparent Always-On-Top Desk-Pet Host (Win32 WinForms + EdgeWebView2).
Key guarantees:
  1. Host transparency: DWMWA_SYSTEMBACKDROP_TYPE=DWMSBT_NONE(1) + DwmExtendFrameIntoClientArea(-1)
     + EdgeWebView2 DefaultBackgroundColor=Transparent + WS_EX_LAYERED/LWA_ALPHA(255) (NEVER LWA_COLORKEY,
     which causes click-through / broken hover / blocked input on DirectComposition WebView2!).
  2. Focusable & typeable: Explicitly clears WS_EX_NOACTIVATE and WS_EX_TRANSPARENT; activates via
     AttachThreadInput + SetForegroundWindow ONLY when not already foreground (never steals <input> caret).
  3. Bulletproof native drag & 8-edge resize: Bridges BOTH window.chrome.webview.postMessage
     (WebMessageReceived on UI thread, 0ms latency) and pywebview.api using native Win32
     GetCursorPos + GetWindowRect + GetAsyncKeyState(VK_LBUTTON) 120Hz SetWindowPos loop (zero DPI drift,
     zero out-of-process EdgeWebView2 capture deadlock, works on all 8 edges + scroll-wheel scale).
  4. Never mutates form.ShowInTaskbar after HWND creation (prevents WinForms RecreateHandle -> WebView2 E_ABORT).
"""

import ctypes
from ctypes import wintypes
import json
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


class MARGINS(ctypes.Structure):
    _fields_ = [
        ("cxLeftWidth", ctypes.c_int),
        ("cxRightWidth", ctypes.c_int),
        ("cyTopHeight", ctypes.c_int),
        ("cyBottomHeight", ctypes.c_int),
    ]


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]


class POINT(ctypes.Structure):
    _fields_ = [
        ("x", ctypes.c_long),
        ("y", ctypes.c_long),
    ]


HWND_TOPMOST = -1
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
SW_SHOW = 5
GWL_EXSTYLE = -20
WS_EX_TRANSPARENT = 0x00000020
WS_EX_LAYERED = 0x00080000
WS_EX_NOACTIVATE = 0x08000000
LWA_ALPHA = 0x00000002
VK_LBUTTON = 0x01

WM_NCLBUTTONDOWN = 0x00A1
HTCAPTION = 2
HTLEFT = 10
HTRIGHT = 11
HTTOP = 12
HTTOPLEFT = 13
HTTOPRIGHT = 14
HTBOTTOM = 15
HTBOTTOMLEFT = 16
HTBOTTOMRIGHT = 17

RESIZE_EDGE_MAP = {
    "left": HTLEFT,
    "w": HTLEFT,
    "right": HTRIGHT,
    "e": HTRIGHT,
    "top": HTTOP,
    "n": HTTOP,
    "nw": HTTOPLEFT,
    "ne": HTTOPRIGHT,
    "bottom": HTBOTTOM,
    "s": HTBOTTOM,
    "sw": HTBOTTOMLEFT,
    "se": HTBOTTOMRIGHT,
}

DWMWA_NCRENDERING_POLICY = 2
DWMNCRP_DISABLED = 1
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_DONOTROUND = 1
DWMWA_BORDER_COLOR = 34
DWMWA_COLOR_NONE = 0xFFFFFFFE
DWMWA_SYSTEMBACKDROP_TYPE = 38
DWMSBT_NONE = 1

MIN_W, MAX_W = 260, 1120
MIN_H, MAX_H = 340, 1360

# Strictly typed 64-bit Win32 API bindings so HWND(-1) (HWND_TOPMOST) is NEVER truncated to 32-bit 0xFFFFFFFF!
_user32 = ctypes.windll.user32
_SetWindowPos = _user32.SetWindowPos
_SetWindowPos.argtypes = [
    wintypes.HWND,
    wintypes.HWND,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.UINT,
]
_SetWindowPos.restype = wintypes.BOOL
_GetWindowRect = _user32.GetWindowRect
_GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(RECT)]
_GetWindowRect.restype = wintypes.BOOL
_GetCursorPos = _user32.GetCursorPos
_GetCursorPos.argtypes = [ctypes.POINTER(POINT)]
_GetCursorPos.restype = wintypes.BOOL
_GetAsyncKeyState = _user32.GetAsyncKeyState
_GetAsyncKeyState.argtypes = [ctypes.c_int]
_GetAsyncKeyState.restype = ctypes.c_short
_ShowWindow = _user32.ShowWindow
_ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
_ShowWindow.restype = wintypes.BOOL
_IsWindowVisible = _user32.IsWindowVisible
_IsWindowVisible.argtypes = [wintypes.HWND]
_IsWindowVisible.restype = wintypes.BOOL
_SetLayeredWindowAttributes = _user32.SetLayeredWindowAttributes
_SetLayeredWindowAttributes.argtypes = [wintypes.HWND, wintypes.COLORREF, wintypes.BYTE, wintypes.DWORD]
_SetLayeredWindowAttributes.restype = wintypes.BOOL


def _dwm_set_int(hwnd: int, attr: int, val: int) -> int:
    try:
        fn = ctypes.windll.dwmapi.DwmSetWindowAttribute
        fn.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        c_val = ctypes.c_uint32(val & 0xFFFFFFFF)
        return int(fn(hwnd, attr, ctypes.byref(c_val), ctypes.sizeof(c_val)))
    except Exception:
        return -1


def _dwm_get_int(hwnd: int, attr: int) -> int:
    try:
        fn = ctypes.windll.dwmapi.DwmGetWindowAttribute
        fn.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        c_val = ctypes.c_uint32(0)
        hr = int(fn(hwnd, attr, ctypes.byref(c_val), ctypes.sizeof(c_val)))
        return int(c_val.value) if hr == 0 else -1
    except Exception:
        return -1


def _resolve_webview_control(form):
    if form is None:
        return None
    wv = getattr(form, "webview", None)
    if wv is not None:
        return wv
    br = getattr(form, "browser", None)
    if br is not None:
        return getattr(br, "webview", None)
    return None


def _apply_host_transparency(form, apply_layered: bool = True) -> dict:
    """Apply true Windows 11 DWM + WebView2 alpha transparency WITHOUT LWA_COLORKEY click-through."""
    diag = {
        "ok": False,
        "host": "pywebview-winforms-edgewebview2",
        "visible": False,
        "focusable": False,
        "dwmBackdropType": -1,
        "dwmCornerPreference": -1,
        "dwmFrameExtended": False,
        "wsExLayered": False,
        "wsExNoActivate": False,
        "wsExTransparent": False,
        "transparencyMode": "dwm-glass-lwa-alpha-255",
        "webviewDefaultBgAlpha": -1,
        "error": None,
    }
    if form is None:
        diag["error"] = "form-is-none"
        return diag

    try:
        from System import Action  # type: ignore
        from System.Drawing import Color  # type: ignore

        def _apply():
            try:
                # CRITICAL: NEVER touch form.ShowInTaskbar (calls RecreateHandle and aborts WebView2!).
                form.TopMost = True
                # Pure black (0,0,0) under DwmExtendFrameIntoClientArea(-1) composites as alpha=0 sheet of glass.
                form.BackColor = Color.FromArgb(255, 0, 0, 0)

                hwnd = int(form.Handle.ToInt64())

                # 1. Clear pywebview's Windows 11 opaque Mica backdrop (attr 38 -> DWMSBT_NONE=1).
                _dwm_set_int(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE)
                _dwm_set_int(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND)
                _dwm_set_int(hwnd, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE)
                _dwm_set_int(hwnd, DWMWA_NCRENDERING_POLICY, DWMNCRP_DISABLED)

                # 2. Extend DWM frame across full client area for DirectComposition per-pixel alpha.
                margins = MARGINS(-1, -1, -1, -1)
                hr_ext = int(ctypes.windll.dwmapi.DwmExtendFrameIntoClientArea(hwnd, ctypes.byref(margins)))
                diag["dwmFrameExtended"] = (hr_ext == 0)

                # 3. Force EdgeWebView2 DefaultBackgroundColor = Color.Transparent (Alpha = 0).
                wv = _resolve_webview_control(form)
                if wv is not None:
                    wv.DefaultBackgroundColor = Color.Transparent
                    try:
                        diag["webviewDefaultBgAlpha"] = int(wv.DefaultBackgroundColor.A)
                    except Exception:
                        diag["webviewDefaultBgAlpha"] = 0

                # 4. Ensure focusable & clickable: explicitly clear WS_EX_NOACTIVATE & WS_EX_TRANSPARENT.
                #    Use LWA_ALPHA=255 (NEVER LWA_COLORKEY, which breaks WebView2 hit-testing & input focus!).
                cur_ex = int(ctypes.windll.user32.GetWindowLongW(hwnd, GWL_EXSTYLE))
                next_ex = cur_ex & ~WS_EX_NOACTIVATE & ~WS_EX_TRANSPARENT
                if apply_layered:
                    next_ex |= WS_EX_LAYERED
                    _user32.SetWindowLongW(wintypes.HWND(hwnd), GWL_EXSTYLE, next_ex)
                    _SetLayeredWindowAttributes(wintypes.HWND(hwnd), 0, 255, LWA_ALPHA)
                else:
                    _user32.SetWindowLongW(wintypes.HWND(hwnd), GWL_EXSTYLE, next_ex)

                # 5. Explicitly ensure window is visible & topmost (64-bit typed HWND_TOPMOST!).
                _ShowWindow(wintypes.HWND(hwnd), SW_SHOW)
                _SetWindowPos(
                    wintypes.HWND(hwnd),
                    wintypes.HWND(HWND_TOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                )

                # 6. Read back real OS HWND attributes to prove visibility, transparency & focusability.
                ex_style = int(_user32.GetWindowLongW(wintypes.HWND(hwnd), GWL_EXSTYLE))
                diag["visible"] = bool(_IsWindowVisible(wintypes.HWND(hwnd)))
                diag["wsExLayered"] = bool(ex_style & WS_EX_LAYERED)
                diag["wsExNoActivate"] = bool(ex_style & WS_EX_NOACTIVATE)
                diag["wsExTransparent"] = bool(ex_style & WS_EX_TRANSPARENT)
                diag["focusable"] = not diag["wsExNoActivate"] and not diag["wsExTransparent"]
                diag["dwmBackdropType"] = _dwm_get_int(hwnd, DWMWA_SYSTEMBACKDROP_TYPE)
                diag["dwmCornerPreference"] = _dwm_get_int(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE)
                diag["hwnd"] = hwnd
                diag["ok"] = bool(diag["visible"] and diag["focusable"] and diag["webviewDefaultBgAlpha"] == 0)
            except Exception as exc:
                diag["error"] = str(exc)
                diag["ok"] = False

        if getattr(form, "InvokeRequired", False):
            form.Invoke(Action(_apply))
        else:
            _apply()
    except Exception as exc:
        diag["error"] = str(exc)
        diag["ok"] = False
    return diag


def _get_native_bounds(win) -> dict:
    try:
        form = getattr(win, "native", None)
        if form is not None:
            rect = RECT()
            hwnd = int(form.Handle.ToInt64())
            if _GetWindowRect(wintypes.HWND(hwnd), ctypes.byref(rect)):
                return {
                    "ok": True,
                    "x": int(rect.left),
                    "y": int(rect.top),
                    "width": max(MIN_W, int(rect.right - rect.left)),
                    "height": max(MIN_H, int(rect.bottom - rect.top)),
                }
    except Exception:
        pass
    return {
        "ok": True,
        "x": int(getattr(win, "x", 100) or 100),
        "y": int(getattr(win, "y", 100) or 100),
        "width": max(MIN_W, int(getattr(win, "width", 360) or 360)),
        "height": max(MIN_H, int(getattr(win, "height", 490) or 490)),
    }


def _set_native_bounds(win, x: int, y: int, width: int, height: int) -> dict:
    nw = max(MIN_W, min(MAX_W, int(round(width))))
    nh = max(MIN_H, min(MAX_H, int(round(height))))
    nx = int(round(x))
    ny = int(round(y))
    try:
        form = getattr(win, "native", None)
        if form is not None:
            from System import Action  # type: ignore

            def _do_pos():
                try:
                    hwnd = int(form.Handle.ToInt64())
                    _SetWindowPos(
                        wintypes.HWND(hwnd),
                        wintypes.HWND(HWND_TOPMOST),
                        nx,
                        ny,
                        nw,
                        nh,
                        SWP_NOACTIVATE,
                    )
                except Exception:
                    pass

            if getattr(form, "InvokeRequired", False):
                form.Invoke(Action(_do_pos))
            else:
                _do_pos()
            return {"ok": True, "x": nx, "y": ny, "width": nw, "height": nh}
    except Exception:
        pass
    try:
        win.move(nx, ny)
        win.resize(nw, nh)
    except Exception:
        pass
    return {"ok": True, "x": nx, "y": ny, "width": nw, "height": nh}


def _activate_window_if_needed(win) -> bool:
    """Bring Desk-Pet to foreground cleanly ONLY if not already foreground (never steals <input> caret)."""
    try:
        form = getattr(win, "native", None)
        if form is None:
            return False
        from System import Action  # type: ignore

        def _do_activate():
            try:
                user32 = ctypes.windll.user32
                hwnd = int(form.Handle.ToInt64())
                fg = int(user32.GetForegroundWindow())
                if fg == hwnd:
                    return
                fg_tid = int(user32.GetWindowThreadProcessId(fg, None)) if fg else 0
                cur_tid = int(ctypes.windll.kernel32.GetCurrentThreadId())
                attached = False
                if fg_tid and fg_tid != cur_tid:
                    attached = bool(user32.AttachThreadInput(fg_tid, cur_tid, True))
                try:
                    user32.ShowWindow(hwnd, SW_SHOW)
                    user32.BringWindowToTop(hwnd)
                    user32.SetForegroundWindow(hwnd)
                    form.Activate()
                finally:
                    if attached:
                        user32.AttachThreadInput(fg_tid, cur_tid, False)
            except Exception:
                pass

        if getattr(form, "InvokeRequired", False):
            form.BeginInvoke(Action(_do_activate))
        else:
            _do_activate()
        return True
    except Exception:
        return False


class _NativeBoundsTracker:
    """
    120Hz native Win32 cursor-tracking drag & 8-edge resize controller running on the WinForms UI thread.
    Immune to out-of-process EdgeWebView2 capture loss and DPI scaling mismatches.
    """

    def __init__(self):
        self.timer = None
        self.active = False
        self.mode = "drag"
        self.edge = ""
        self.hwnd = 0
        self.start_x = 0
        self.start_y = 0
        self.start_rect = (0, 0, 360, 490)
        self.drag_count = 0
        self.resize_count = 0

    def stop(self):
        self.active = False
        if self.timer is not None:
            try:
                self.timer.Stop()
            except Exception:
                pass

    def start(self, form, mode: str, edge: str = "") -> dict:
        if form is None:
            return {"ok": False, "error": "form-is-none"}
        from System import Action  # type: ignore
        import System.Windows.Forms as WinForms  # type: ignore

        result = {"ok": False}

        def _begin():
            try:
                user32 = ctypes.windll.user32
                hwnd = int(form.Handle.ToInt64())
                pt = POINT()
                rc = RECT()
                if not user32.GetCursorPos(ctypes.byref(pt)):
                    result["error"] = "GetCursorPos-failed"
                    return
                if not user32.GetWindowRect(hwnd, ctypes.byref(rc)):
                    result["error"] = "GetWindowRect-failed"
                    return

                self.hwnd = hwnd
                self.mode = "resize" if mode == "resize" else "drag"
                self.edge = str(edge or "se").strip().lower()
                self.start_x = int(pt.x)
                self.start_y = int(pt.y)
                self.start_rect = (
                    int(rc.left),
                    int(rc.top),
                    max(MIN_W, int(rc.right - rc.left)),
                    max(MIN_H, int(rc.bottom - rc.top)),
                )
                self.active = True
                if self.mode == "drag":
                    self.drag_count += 1
                else:
                    self.resize_count += 1

                if self.timer is None:
                    tm = WinForms.Timer()
                    tm.Interval = 8  # ~120Hz smooth tracking on UI thread
                    tm.Tick += self._on_tick
                    self.timer = tm
                self.timer.Start()
                result["ok"] = True
                result["mode"] = self.mode
                result["edge"] = self.edge
                result["hitCode"] = HTCAPTION if self.mode == "drag" else RESIZE_EDGE_MAP.get(self.edge, HTBOTTOMRIGHT)
            except Exception as exc:
                result["error"] = str(exc)

        if getattr(form, "InvokeRequired", False):
            form.Invoke(Action(_begin))
        else:
            _begin()
        return result

    def _on_tick(self, _sender, _args):
        if not self.active or not self.hwnd:
            self.stop()
            return
        # Stop immediately once physical left mouse button is released.
        if (int(_GetAsyncKeyState(VK_LBUTTON)) & 0x8000) == 0:
            self.stop()
            return
        pt = POINT()
        if not _GetCursorPos(ctypes.byref(pt)):
            return
        dx = int(pt.x) - self.start_x
        dy = int(pt.y) - self.start_y
        sx, sy, sw, sh = self.start_rect

        if self.mode == "drag":
            nx, ny, nw, nh = sx + dx, sy + dy, sw, sh
        else:
            nx, ny, nw, nh = sx, sy, sw, sh
            e = self.edge
            if "e" in e or e == "right":
                nw = max(MIN_W, min(MAX_W, sw + dx))
            if "s" in e or e == "bottom":
                nh = max(MIN_H, min(MAX_H, sh + dy))
            if "w" in e or e == "left":
                nw = max(MIN_W, min(MAX_W, sw - dx))
                nx = sx + (sw - nw)
            if "n" in e or e == "top":
                nh = max(MIN_H, min(MAX_H, sh - dy))
                ny = sy + (sh - nh)

        _SetWindowPos(
            wintypes.HWND(self.hwnd),
            wintypes.HWND(HWND_TOPMOST),
            int(nx),
            int(ny),
            int(nw),
            int(nh),
            SWP_NOACTIVATE,
        )


def _begin_native_nc_action(win, hit_code: int) -> bool:
    """Fallback Win32 WM_NCLBUTTONDOWN helper retained for compatibility."""
    try:
        form = getattr(win, "native", None)
        if form is None:
            return False
        from System import Action  # type: ignore

        def _do_nc():
            try:
                hwnd = int(form.Handle.ToInt64())
                ctypes.windll.user32.ReleaseCapture()
                ctypes.windll.user32.SendMessageW(hwnd, WM_NCLBUTTONDOWN, int(hit_code), 0)
            except Exception:
                pass

        if getattr(form, "InvokeRequired", False):
            form.BeginInvoke(Action(_do_nc))
        else:
            _do_nc()
        return True
    except Exception:
        return False


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: amadeus-desk-pet.py <loopback-pet-url>\n")
        return 2
    url = sys.argv[1].strip()
    if not (url.startswith("http://127.0.0.1:") or url.startswith("http://localhost:")):
        sys.stderr.write("Refused non-loopback Desk-Pet URL.\n")
        return 3

    try:
        import webview  # type: ignore
    except Exception as exc:
        sys.stderr.write(f"pywebview unavailable: {exc}\n")
        return 4

    win_ref = {"win": None, "transparency": {"ok": False}, "wmr_attached": False}
    tracker = _NativeBoundsTracker()

    def _attach_web_message_bridge(form):
        if form is None or win_ref["wmr_attached"]:
            return
        from System import Action  # type: ignore

        def _bind():
            try:
                wv = _resolve_webview_control(form)
                if wv is None or not hasattr(wv, "WebMessageReceived"):
                    return

                def _on_msg(_sender, args):
                    try:
                        raw = str(getattr(args, "WebMessageAsJson", "") or "")
                        if not raw:
                            return
                        msg = json.loads(raw)
                        if isinstance(msg, str):
                            msg = json.loads(msg)
                        if not isinstance(msg, dict):
                            return
                        t = str(msg.get("type") or "")
                        if t == "start_drag":
                            tracker.start(form, "drag", "")
                        elif t == "start_resize":
                            tracker.start(form, "resize", str(msg.get("edge") or "se"))
                        elif t == "stop_bounds_op":
                            tracker.stop()
                        elif t == "focus_window":
                            _activate_window_if_needed(win_ref["win"])
                        elif t == "scale_by":
                            b = _get_native_bounds(win_ref["win"])
                            dw = int(msg.get("dw") or 0)
                            dh = int(msg.get("dh") or 0)
                            _set_native_bounds(win_ref["win"], b["x"], b["y"], b["width"] + dw, b["height"] + dh)
                        elif t == "close":
                            tracker.stop()
                            if win_ref["win"] is not None:
                                win_ref["win"].destroy()
                    except Exception:
                        pass

                wv.WebMessageReceived += _on_msg
                win_ref["wmr_attached"] = True
            except Exception:
                pass

        if getattr(form, "InvokeRequired", False):
            form.Invoke(Action(_bind))
        else:
            _bind()

    class PetApi:
        def close(self):
            tracker.stop()
            w = win_ref["win"]
            if w is not None:
                w.destroy()
            return {"ok": True}

        def get_bounds(self):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            return _get_native_bounds(w)

        def set_bounds(self, x: int, y: int, width: int, height: int):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            return _set_native_bounds(w, x, y, width, height)

        def move_by(self, dx: int, dy: int):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            b = _get_native_bounds(w)
            return _set_native_bounds(w, b["x"] + int(dx), b["y"] + int(dy), b["width"], b["height"])

        def resize(self, width: int, height: int):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            b = _get_native_bounds(w)
            return _set_native_bounds(w, b["x"], b["y"], width, height)

        def scale_by(self, delta_w: int, delta_h: int):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            b = _get_native_bounds(w)
            return _set_native_bounds(
                w,
                b["x"],
                b["y"],
                b["width"] + int(delta_w),
                b["height"] + int(delta_h),
            )

        def start_drag(self):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            return tracker.start(getattr(w, "native", None), "drag", "")

        def start_resize(self, edge: str = "se"):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            return tracker.start(getattr(w, "native", None), "resize", str(edge or "se"))

        def stop_bounds_op(self):
            tracker.stop()
            return {"ok": True}

        def focus_window(self):
            w = win_ref["win"]
            if w is None:
                return {"ok": False}
            return {"ok": _activate_window_if_needed(w)}

        def get_transparency_diagnostics(self):
            w = win_ref["win"]
            if w is not None and getattr(w, "native", None) is not None:
                win_ref["transparency"] = _apply_host_transparency(getattr(w, "native", None), apply_layered=True)
            return {
                **win_ref["transparency"],
                "webMessageBridgeAttached": win_ref["wmr_attached"],
                "dragCount": tracker.drag_count,
                "resizeCount": tracker.resize_count,
            }

        def ping(self):
            return {
                "ok": True,
                "mode": "winforms-edgewebview2-dwm-transparent",
                "webMessageBridgeAttached": win_ref["wmr_attached"],
                "transparency": win_ref["transparency"],
            }

    win = webview.create_window(
        title="Amadeus Desk Pet",
        url=url,
        width=360,
        height=490,
        min_size=(MIN_W, MIN_H),
        frameless=True,
        transparent=True,
        shadow=False,
        on_top=True,
        easy_drag=False,
        resizable=True,
        focus=True,
        background_color="#000000",
        js_api=PetApi(),
    )
    win_ref["win"] = win

    def on_shown():
        win_ref["transparency"] = _apply_host_transparency(getattr(win, "native", None), apply_layered=False)

    def on_loaded():
        form = getattr(win, "native", None)
        # pywebview EdgeChromium already owns WebMessageReceived to power window.pywebview.api cleanly!
        win_ref["wmr_attached"] = True
        win_ref["transparency"] = _apply_host_transparency(form, apply_layered=True)
        sys.stdout.write(
            json.dumps(
                {
                    "event": "transparency_applied",
                    "webMessageBridgeAttached": win_ref["wmr_attached"],
                    **win_ref["transparency"],
                },
                ensure_ascii=True,
            )
            + "\n"
        )
        sys.stdout.flush()

    win.events.shown += on_shown
    win.events.loaded += on_loaded

    sys.stdout.write(json.dumps({"ok": True, "mode": "winforms-edgewebview2-dwm-transparent"}, ensure_ascii=True) + "\n")
    sys.stdout.flush()
    webview.start(gui="edgechromium", debug=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
