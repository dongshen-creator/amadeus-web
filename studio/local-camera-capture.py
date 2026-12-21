#!/usr/bin/env python3
"""
Amadeus user-authorized single-frame local Windows camera capture component.
- Strictly one-shot: opens camera, warms 4 frames for auto-exposure, grabs 1 frame, immediately releases camera.
- Zero continuous recording, zero disk persistence, zero background loop.
- Emits a single JSON line to stdout for studio-bridge.js to route through edge.vision.raw-frames.
"""

import base64
import json
import sys


def _compute_block_grid(frame, cols: int = 8, rows: int = 6) -> list:
    import cv2  # type: ignore

    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(gray, (cols * 8, rows * 8), interpolation=cv2.INTER_AREA)
    grid = []
    for r in range(rows):
        y0 = r * 8
        for c in range(cols):
            x0 = c * 8
            block = small[y0 : y0 + 8, x0 : x0 + 8]
            grid.append(int(round(float(block.mean()))))
    return grid


def capture_single_frame(
    camera_index: int = 0,
    max_width: int = 1280,
    fast_width: int = 512,
    jpeg_quality: int = 82,
    fast_jpeg_quality: int = 72,
) -> dict:
    try:
        import cv2  # type: ignore
    except Exception as exc:
        return {"ok": False, "error": f"opencv_unavailable: {exc}"}

    backends = []
    if hasattr(cv2, "CAP_DSHOW"):
        backends.append(("CAP_DSHOW", cv2.CAP_DSHOW))
    if hasattr(cv2, "CAP_MSMF"):
        backends.append(("CAP_MSMF", cv2.CAP_MSMF))
    backends.append(("CAP_ANY", cv2.CAP_ANY))

    last_err = "camera_open_failed"
    for backend_name, backend_flag in backends:
        cap = None
        try:
            cap = cv2.VideoCapture(camera_index, backend_flag)
            if not cap or not cap.isOpened():
                last_err = f"{backend_name}: cannot open camera index {camera_index}"
                continue

            # Request 720p HD for crisp fine-detail escalation; hardware falls back to its native resolution if lower.
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)

            frame = None
            for _ in range(5):
                ok, candidate = cap.read()
                if ok and candidate is not None and getattr(candidate, "size", 0) > 0:
                    frame = candidate

            if frame is None:
                last_err = f"{backend_name}: camera opened but returned empty frame"
                continue

            # Compute 8x6 (48-block) local grayscale motion grid before JPEG compression.
            block_grid = _compute_block_grid(frame, cols=8, rows=6)

            hd_frame = frame
            h, w = hd_frame.shape[:2]
            if w > max_width and w > 0:
                scale = max_width / float(w)
                hd_frame = cv2.resize(
                    hd_frame,
                    (max_width, max(1, int(round(h * scale)))),
                    interpolation=cv2.INTER_AREA,
                )
                h, w = hd_frame.shape[:2]

            ok_enc, buf = cv2.imencode(".jpg", hd_frame, [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)])
            if not ok_enc or buf is None:
                last_err = f"{backend_name}: jpeg encode failed"
                continue

            fast_frame = hd_frame
            fw, fh = w, h
            if w > fast_width and w > 0:
                fscale = fast_width / float(w)
                fw = fast_width
                fh = max(1, int(round(h * fscale)))
                fast_frame = cv2.resize(hd_frame, (fw, fh), interpolation=cv2.INTER_AREA)

            ok_fast, fast_buf = cv2.imencode(
                ".jpg", fast_frame, [int(cv2.IMWRITE_JPEG_QUALITY), int(fast_jpeg_quality)]
            )

            raw_bytes = buf.tobytes()
            b64 = base64.b64encode(raw_bytes).decode("ascii")
            fast_data_url = f"data:image/jpeg;base64,{b64}"
            if ok_fast and fast_buf is not None:
                fast_b64 = base64.b64encode(fast_buf.tobytes()).decode("ascii")
                fast_data_url = f"data:image/jpeg;base64,{fast_b64}"

            return {
                "ok": True,
                "backend": backend_name,
                "width": int(w),
                "height": int(h),
                "fastWidth": int(fw),
                "fastHeight": int(fh),
                "bytes": len(raw_bytes),
                "blockGrid": block_grid,
                "imageDataUrl": f"data:image/jpeg;base64,{b64}",
                "fastImageDataUrl": fast_data_url,
            }
        except Exception as exc:
            last_err = f"{backend_name}: {exc}"
        finally:
            if cap is not None:
                try:
                    cap.release()
                except Exception:
                    pass

    return {"ok": False, "error": last_err}


if __name__ == "__main__":
    idx = 0
    if len(sys.argv) > 1:
        try:
            idx = int(sys.argv[1])
        except ValueError:
            idx = 0
    result = capture_single_frame(camera_index=idx)
    sys.stdout.write(json.dumps(result, ensure_ascii=True))
    sys.stdout.flush()
    sys.exit(0 if result.get("ok") else 1)
