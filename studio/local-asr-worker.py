"""Persistent local offline ASR worker using already-cached faster-whisper (local_files_only=True).
Protocol: one JSON request line on stdin -> one JSON response line on stdout.
Never downloads models over the network and never logs or persists audio outside transient temp files.
Hardened against Whisper prompt-echo & silence hallucinations (no sentence-style initial_prompt, VAD filter + segment confidence/no_speech gating + boilerplate filter).
"""

import json
import os
import re
import sys
import time

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

# Force UTF-8 stdio on Windows so Chinese text never hits GBK encoding errors.
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)


# Known Whisper silence/noise hallucinations and legacy prompt-echo strings.
HALLUCINATION_PATTERNS = [
    re.compile(r"以下是普通话", re.IGNORECASE),
    re.compile(r"简体中文日常对话", re.IGNORECASE),
    re.compile(r"^词[0-9０-９\s]*以下", re.IGNORECASE),
    re.compile(r"常用词[：:]\s*牧濑红莉栖", re.IGNORECASE),
    re.compile(r"^(谢谢观看|感谢观看|感谢收看|请不吝点赞|订阅|点赞|转发|打赏|字幕由|优优独播剧场|Amara\.org|Subtitles by|Thank you for watching)[。！!.,\s]*$", re.IGNORECASE),
    re.compile(r"^[\s\.,，。！？!?~～…·\-_—]+$"),
]


def is_hallucination(text: str) -> bool:
    cleaned = text.strip()
    if not cleaned:
        return True
    for pat in HALLUCINATION_PATTERNS:
        if pat.search(cleaned):
            return True
    return False


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def find_cached_model_name() -> str:
    hub = os.path.join(os.path.expanduser("~"), ".cache", "huggingface", "hub")
    preferred = ["small", "medium", "base", "tiny", "large-v3-turbo", "large-v3"]
    if os.path.isdir(hub):
        entries = set(os.listdir(hub))
        for name in preferred:
            if f"models--Systran--faster-whisper-{name}" in entries:
                return name
    return "small"


def load_model():
    device = "cpu"
    compute_type = "int8"
    try:
        import torch  # Registers torch/lib CUDA DLLs (cublas64_12.dll, etc.) on Windows.

        if torch.cuda.is_available():
            device = "cuda"
            compute_type = "float16"
    except Exception:
        pass

    from faster_whisper import WhisperModel

    model_name = find_cached_model_name()
    t0 = time.perf_counter()
    try:
        model = WhisperModel(
            model_name,
            device=device,
            compute_type=compute_type,
            local_files_only=True,
        )
    except Exception:
        device = "cpu"
        compute_type = "int8"
        model = WhisperModel(
            model_name,
            device=device,
            compute_type=compute_type,
            local_files_only=True,
        )
    load_ms = int((time.perf_counter() - t0) * 1000)
    return model, model_name, device, compute_type, load_ms


def main() -> None:
    try:
        model, model_name, device, compute_type, load_ms = load_model()
        emit(
            {
                "type": "ready",
                "model": model_name,
                "device": device,
                "computeType": compute_type,
                "loadMs": load_ms,
            }
        )
    except Exception as exc:
        emit({"type": "fatal", "error": str(exc)})
        sys.exit(1)

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("cmd") == "ping":
                emit({"id": req_id, "ok": True, "device": device, "model": model_name})
                continue
            audio_path = req.get("audioPath", "")
            language = req.get("language") or "zh"
            if not audio_path or not os.path.isfile(audio_path):
                emit({"id": req_id, "ok": False, "error": "audio file missing"})
                continue
            t0 = time.perf_counter()
            # Never inject a descriptive sentence as initial_prompt — Whisper echoes it on noise/silence!
            segments, info = model.transcribe(
                audio_path,
                language=language,
                beam_size=1,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 250, "threshold": 0.45},
                condition_on_previous_text=False,
                no_speech_threshold=0.6,
                log_prob_threshold=-0.85,
                compression_ratio_threshold=2.2,
                initial_prompt=None,
            )
            kept = []
            filtered_segments = 0
            for seg in segments:
                seg_text = (getattr(seg, "text", "") or "").strip()
                no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
                avg_logprob = float(getattr(seg, "avg_logprob", 0.0) or 0.0)
                if no_speech > 0.65 or avg_logprob < -1.1 or is_hallucination(seg_text):
                    filtered_segments += 1
                    continue
                kept.append(seg_text)
            text = "".join(kept).strip()
            filtered = False
            if is_hallucination(text):
                text = ""
                filtered = True
            latency_ms = int((time.perf_counter() - t0) * 1000)
            emit(
                {
                    "id": req_id,
                    "ok": True,
                    "text": text,
                    "filtered": filtered or (filtered_segments > 0 and not text),
                    "language": getattr(info, "language", language),
                    "latencyMs": latency_ms,
                }
            )
        except Exception as exc:
            emit({"id": req_id, "ok": False, "error": str(exc)})


if __name__ == "__main__":
    main()
