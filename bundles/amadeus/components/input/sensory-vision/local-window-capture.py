#!/usr/bin/env python3
"""
Amadeus multi-instance Windows background window capture & enumeration helper (Spec 021 Group A - A6).
- Strictly read-only, zero SetForegroundWindow (NEVER steals foreground focus!).
- `--list`: enumerates visible top-level windows with hwnd, title, pid, rect.
- `--window <hwnd-or-title-substr>`: captures target window via Win32 PrintWindow (PW_RENDERFULLCONTENT=2)
  with BitBlt fallback, computes 8x6 local grayscale blockGrid + HD (1280px) & fast (512px) JPEG frames,
  detects GPU hardware-accelerated black screen (`allBlack`), and extracts window/child control text via
  Win32 WM_GETTEXT + EnumChildWindows without bringing the window to the foreground.
"""

import base64
import ctypes
from ctypes import wintypes
import io
import json
import sys


user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

# Explicit 64-bit Win32 prototypes so HWND/HDC/HBITMAP handles never truncate to 32-bit int.
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextLengthW.restype = ctypes.c_int
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.restype = ctypes.c_int
user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.SendMessageW.restype = ctypes.c_ssize_t
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.c_void_p]
user32.GetWindowRect.restype = wintypes.BOOL
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
user32.GetWindowDC.argtypes = [wintypes.HWND]
user32.GetWindowDC.restype = wintypes.HDC
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.ReleaseDC.restype = ctypes.c_int
user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
user32.PrintWindow.restype = wintypes.BOOL
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.BitBlt.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.DWORD]
gdi32.BitBlt.restype = wintypes.BOOL
gdi32.GetDIBits.argtypes = [wintypes.HDC, wintypes.HBITMAP, wintypes.UINT, wintypes.UINT, ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT]
gdi32.GetDIBits.restype = ctypes.c_int
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.DeleteObject.restype = wintypes.BOOL
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.DeleteDC.restype = wintypes.BOOL

WM_GETTEXT = 0x000D
WM_GETTEXTLENGTH = 0x000E
PW_RENDERFULLCONTENT = 0x00000002
SRCCOPY = 0x00CC0020
BI_RGB = 0
DIB_RGB_COLORS = 0


class RECT(ctypes.Structure):
    _fields_ = [("left", wintypes.LONG), ("top", wintypes.LONG), ("right", wintypes.LONG), ("bottom", wintypes.LONG)]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", wintypes.DWORD * 3)]


def _enable_dpi_awareness() -> None:
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            user32.SetProcessDPIAware()
        except Exception:
            pass


def _get_window_title(hwnd: int) -> str:
    length = user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(length + 2)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value.strip()


def _send_wm_gettext(hwnd: int, max_chars: int = 4096) -> str:
    try:
        length = user32.SendMessageW(hwnd, WM_GETTEXTLENGTH, 0, 0)
        if not length or length <= 0:
            return ""
        cap = min(int(length) + 1, max_chars)
        buf = ctypes.create_unicode_buffer(cap)
        got = user32.SendMessageW(hwnd, WM_GETTEXT, cap, ctypes.addressof(buf))
        return buf.value[:got].strip() if got > 0 else ""
    except Exception:
        return ""


def _extract_window_texts(hwnd: int, max_total_chars: int = 6000) -> str:
    parts = []
    seen = set()

    def _add(txt: str) -> None:
        clean = txt.strip()
        if not clean or clean in seen:
            return
        seen.add(clean)
        parts.append(clean)

    _add(_get_window_title(hwnd))
    _add(_send_wm_gettext(hwnd))

    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _child_cb(child_hwnd, _lparam):
        txt = _send_wm_gettext(int(child_hwnd))
        if txt:
            _add(txt)
        if sum(len(p) for p in parts) >= max_total_chars:
            return False
        return True

    try:
        cb_inst = WNDENUMPROC(_child_cb)
        user32.EnumChildWindows(wintypes.HWND(hwnd), cb_inst, 0)
    except Exception:
        pass

    joined = "\n".join(parts)
    return joined[:max_total_chars]


def list_windows() -> dict:
    _enable_dpi_awareness()
    windows = []
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _cb(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        title = _get_window_title(int(hwnd))
        if not title:
            return True
        rect = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        w = int(rect.right - rect.left)
        h = int(rect.bottom - rect.top)
        if w < 40 or h < 20:
            return True
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        windows.append(
            {
                "hwnd": hex(int(hwnd)),
                "hwndInt": int(hwnd),
                "title": title[:160],
                "pid": int(pid.value),
                "width": w,
                "height": h,
                "rect": {"left": int(rect.left), "top": int(rect.top), "right": int(rect.right), "bottom": int(rect.bottom)},
            }
        )
        return True

    user32.EnumWindows(WNDENUMPROC(_cb), 0)
    return {"ok": True, "count": len(windows), "windows": windows[:120]}


def _resolve_target_hwnd(target: str):
    raw = str(target or "").strip()
    if raw.lower().startswith("window:"):
        raw = raw[7:].strip()
    if not raw:
        return None, ""
    try:
        val = int(raw, 16) if raw.lower().startswith("0x") else int(raw)
        if user32.IsWindow(val):
            return val, _get_window_title(val)
    except ValueError:
        pass
    listed = list_windows().get("windows", [])
    low = raw.lower()
    for w in listed:
        if low in str(w.get("title", "")).lower():
            return int(w["hwndInt"]), str(w["title"])
    return None, ""


def capture_window(target: str, max_width: int = 1280, fast_width: int = 512, jpeg_quality: int = 80) -> dict:
    _enable_dpi_awareness()
    hwnd, title = _resolve_target_hwnd(target)
    if not hwnd:
        return {"ok": False, "error": f"window_not_found: {target}"}

    rect = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    w = max(1, int(rect.right - rect.left))
    h = max(1, int(rect.bottom - rect.top))
    extracted_text = _extract_window_texts(hwnd)

    try:
        from PIL import Image  # type: ignore
    except Exception as exc:
        return {
            "ok": True,
            "hwnd": hex(int(hwnd)),
            "title": title,
            "width": w,
            "height": h,
            "allBlack": False,
            "stoleFocus": False,
            "extractedText": extracted_text,
            "imageDataUrl": "",
            "fastImageDataUrl": "",
            "blockGrid": [],
            "warning": f"pil_unavailable: {exc}",
        }

    hwnd_dc = user32.GetWindowDC(hwnd)
    mem_dc = gdi32.CreateCompatibleDC(hwnd_dc)
    bmp = gdi32.CreateCompatibleBitmap(hwnd_dc, w, h)
    old_obj = gdi32.SelectObject(mem_dc, bmp)
    try:
        ok_pw = user32.PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT)
        if not ok_pw:
            gdi32.BitBlt(mem_dc, 0, 0, w, h, hwnd_dc, 0, 0, SRCCOPY)

        bmi = BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = w
        bmi.bmiHeader.biHeight = -h  # top-down DIB
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = BI_RGB
        buf_size = w * h * 4
        raw_buf = ctypes.create_string_buffer(buf_size)
        gdi32.GetDIBits(mem_dc, bmp, 0, h, raw_buf, ctypes.byref(bmi), DIB_RGB_COLORS)
        img = Image.frombuffer("RGB", (w, h), raw_buf.raw, "raw", "BGRX", 0, 1)
    finally:
        gdi32.SelectObject(mem_dc, old_obj)
        gdi32.DeleteObject(bmp)
        gdi32.DeleteDC(mem_dc)
        user32.ReleaseDC(hwnd, hwnd_dc)

    gray = img.convert("L")
    grid_img = gray.resize((64, 48))
    grid_bytes = grid_img.tobytes()
    block_grid = []
    for r in range(6):
        for c in range(8):
            acc = 0
            for dy in range(8):
                off = (r * 8 + dy) * 64 + c * 8
                for dx in range(8):
                    acc += grid_bytes[off + dx]
            block_grid.append(int(round(acc / 64.0)))

    # Detect GPU-occluded / hardware-accelerated all-black frames honestly so Steady Tier can escalate.
    all_black = max(block_grid) <= 2 if block_grid else True

    hd_img = img
    if w > max_width:
        scale = max_width / float(w)
        hd_img = img.resize((max_width, max(1, int(round(h * scale)))))
    hd_buf = io.BytesIO()
    hd_img.save(hd_buf, format="JPEG", quality=int(jpeg_quality), optimize=True)
    hd_b64 = base64.b64encode(hd_buf.getvalue()).decode("ascii")

    fast_img = hd_img
    if hd_img.size[0] > fast_width:
        fscale = fast_width / float(hd_img.size[0])
        fast_img = hd_img.resize((fast_width, max(1, int(round(hd_img.size[1] * fscale)))))
    fast_buf = io.BytesIO()
    fast_img.save(fast_buf, format="JPEG", quality=70, optimize=True)
    fast_b64 = base64.b64encode(fast_buf.getvalue()).decode("ascii")

    return {
        "ok": True,
        "hwnd": hex(int(hwnd)),
        "title": title,
        "width": int(hd_img.size[0]),
        "height": int(hd_img.size[1]),
        "allBlack": bool(all_black),
        "stoleFocus": False,
        "extractedText": extracted_text,
        "blockGrid": block_grid,
        "imageDataUrl": f"data:image/jpeg;base64,{hd_b64}",
        "fastImageDataUrl": f"data:image/jpeg;base64,{fast_b64}",
    }


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args or args[0] == "--list":
        out = list_windows()
    elif args[0] == "--window" and len(args) > 1:
        out = capture_window(args[1])
    else:
        out = capture_window(args[0])
    sys.stdout.write(json.dumps(out, ensure_ascii=True))
    sys.stdout.flush()
    sys.exit(0 if out.get("ok") else 1)
