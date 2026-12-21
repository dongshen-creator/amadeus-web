#!/usr/bin/env python3
"""
Amadeus Stage D · Group D3: Native Multimodal EmbeddingGemma 2 Worker Sidecar.
Model: google/embeddinggemma-2 (Apache 2.0, 740M params, 768d MRL [128/256/512/768], text/image/audio/video).

Guarantees:
 - Lazy model load on first encode request (zero cold-start foreground blocking).
 - Automatic idle unload to release GPU VRAM (yielding to ASR/TTS/vision).
 - Numerical safety: strictly bfloat16 (CUDA bf16-capable) or float32 (CPU/fallback) -- NEVER float16!
 - Native multimodal encoding using transformers AutoModel + AutoProcessor:
   masked mean pooling over last_hidden_state -> optional MRL slice -> L2 normalization.
 - Clean JSON-lines RPC on stdin/stdout:
   {"id": 1, "op": "health" | "load" | "unload" | "encode", ...}
"""
import gc
import json
import os
import sys
import threading
import time
import traceback

MODEL_ID = os.environ.get("AMADEUS_EMBEDDING_MODEL_ID", "google/embeddinggemma-2")
IDLE_UNLOAD_SEC = max(15, int(os.environ.get("AMADEUS_EMBEDDING_IDLE_UNLOAD_SEC", "180")))
LOCAL_FILES_ONLY = os.environ.get("AMADEUS_EMBEDDING_LOCAL_ONLY", "0") == "1"

state_lock = threading.Lock()
model = None
processor = None
loaded_device = None
loaded_dtype = None
last_used_ts = 0.0
load_count = 0


def _ensure_torch():
    import torch
    import torch.nn.functional as F
    return torch, F


def _vram_mb():
    try:
        import torch
        if torch.cuda.is_available():
            return {
                "allocatedMb": round(torch.cuda.memory_allocated(0) / (1024 * 1024), 2),
                "reservedMb": round(torch.cuda.memory_reserved(0) / (1024 * 1024), 2),
            }
    except Exception:
        pass
    return {"allocatedMb": 0.0, "reservedMb": 0.0}


def unload_model(reason="manual"):
    global model, processor, loaded_device, loaded_dtype
    with state_lock:
        was_loaded = model is not None
        model = None
        processor = None
        loaded_device = None
        loaded_dtype = None
    gc.collect()
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    return {"ok": True, "unloaded": was_loaded, "reason": reason, "vram": _vram_mb()}


def load_model(prefer_device=None):
    global model, processor, loaded_device, loaded_dtype, last_used_ts, load_count
    with state_lock:
        if model is not None and processor is not None:
            last_used_ts = time.monotonic()
            return {
                "ok": True,
                "alreadyLoaded": True,
                "modelId": MODEL_ID,
                "device": loaded_device,
                "dtype": str(loaded_dtype),
                "vram": _vram_mb(),
            }

        t0 = time.perf_counter()
        torch, _ = _ensure_torch()
        from transformers import AutoModel, AutoProcessor

        use_cuda = (prefer_device != "cpu") and torch.cuda.is_available()
        device = "cuda" if use_cuda else "cpu"
        # Official EmbeddingGemma 2 requirement: NEVER use float16! Use bfloat16 on bf16 CUDA, float32 otherwise.
        if use_cuda and torch.cuda.is_bf16_supported():
            dtype = torch.bfloat16
        else:
            dtype = torch.float32

        proc = None
        has_native_video_proc = True
        try:
            proc = AutoProcessor.from_pretrained(MODEL_ID, local_files_only=LOCAL_FILES_ONLY)
        except ImportError:
            # Clean fallback when torchvision is not installed: load tokenizer + PIL image processor + audio feature extractor
            from transformers import AutoFeatureExtractor, AutoImageProcessor, AutoTokenizer
            from transformers.models.embedding_gemma2.processing_embedding_gemma2 import EmbeddingGemma2Processor

            class _CompatEmbeddingGemma2Processor(EmbeddingGemma2Processor):
                def check_argument_for_proper_class(self, argument_name, argument):
                    if argument_name == "video_processor":
                        return
                    return super().check_argument_for_proper_class(argument_name, argument)

            tok = AutoTokenizer.from_pretrained(MODEL_ID, local_files_only=LOCAL_FILES_ONLY)
            fe = AutoFeatureExtractor.from_pretrained(MODEL_ID, local_files_only=LOCAL_FILES_ONLY)
            ip = AutoImageProcessor.from_pretrained(MODEL_ID, local_files_only=LOCAL_FILES_ONLY)
            proc = _CompatEmbeddingGemma2Processor(
                feature_extractor=fe,
                image_processor=ip,
                tokenizer=tok,
                video_processor=None,
            )
            has_native_video_proc = False

        mdl = AutoModel.from_pretrained(
            MODEL_ID,
            dtype=dtype,
            local_files_only=LOCAL_FILES_ONLY,
        )
        mdl.to(device)
        mdl.eval()

        processor = proc
        model = mdl
        loaded_device = device
        loaded_dtype = dtype
        setattr(proc, "_amadeus_has_native_video_proc", has_native_video_proc)
        last_used_ts = time.monotonic()
        load_count += 1
        return {
            "ok": True,
            "alreadyLoaded": False,
            "modelId": MODEL_ID,
            "device": loaded_device,
            "dtype": str(loaded_dtype),
            "loadMs": round((time.perf_counter() - t0) * 1000, 1),
            "loadCount": load_count,
            "vram": _vram_mb(),
        }


def _load_image(path_str):
    from PIL import Image
    return Image.open(path_str).convert("RGB")


def _load_audio_16k(path_str):
    import numpy as np
    import soundfile as sf
    wav, sr = sf.read(path_str, dtype="float32", always_2d=False)
    if wav.ndim == 2:
        wav = wav.mean(axis=1)
    if sr != 16000:
        import librosa
        wav = librosa.resample(wav, orig_sr=sr, target_sr=16000)
    return np.asarray(wav, dtype=np.float32)


def _load_video_frames(path_str, fps=1.0, max_frames=12):
    import cv2
    from PIL import Image
    cap = cv2.VideoCapture(path_str)
    if not cap.isOpened():
        raise RuntimeError(f"cannot open video file: {path_str}")
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 24.0
    step = max(1, int(round(src_fps / max(0.2, fps))))
    frames = []
    idx = 0
    try:
        while len(frames) < max_frames:
            ok, bgr = cap.read()
            if not ok:
                break
            if idx % step == 0:
                rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
                frames.append(Image.fromarray(rgb))
            idx += 1
    finally:
        cap.release()
    if not frames:
        raise RuntimeError(f"video has zero readable frames: {path_str}")
    return frames


def _format_text(text, task_type, title):
    if task_type == "query":
        return f"task: search result | query: {text}"
    if task_type == "code-query":
        return f"task: code retrieval | query: {text}"
    if task_type == "document":
        t = (title or "none").strip() or "none"
        return f"title: {t} | text: {text}"
    return text


def encode_item(payload):
    global last_used_ts
    load_res = load_model(payload.get("device"))
    if not load_res.get("ok"):
        return load_res

    torch, F = _ensure_torch()
    t0 = time.perf_counter()

    modality = str(payload.get("modality") or "text").lower()
    task_type = str(payload.get("taskType") or "raw").lower()
    title = payload.get("title") or "none"
    text = payload.get("text") or ""
    image_paths = payload.get("imagePaths") or ([] if not payload.get("imagePath") else [payload.get("imagePath")])
    audio_paths = payload.get("audioPaths") or ([] if not payload.get("audioPath") else [payload.get("audioPath")])
    video_path = payload.get("videoPath")
    truncate_dim = payload.get("truncateDim")
    if truncate_dim is not None:
        truncate_dim = int(truncate_dim)
        if truncate_dim not in (128, 256, 512, 768):
            truncate_dim = 768

    with state_lock:
        if model is None or processor is None:
            return {"ok": False, "error": "model-unloaded-during-encode"}
        last_used_ts = time.monotonic()

        kwargs = {"padding": True, "return_tensors": "pt"}
        if modality == "image" or image_paths:
            imgs = [_load_image(p) for p in image_paths]
            prompt_text = text if "<|image|>" in text else ("<|image|>" * len(imgs) + (f" {text}" if text else ""))
            kwargs["text"] = [prompt_text]
            kwargs["images"] = imgs
        elif modality == "audio" or audio_paths:
            auds = [_load_audio_16k(p) for p in audio_paths]
            prompt_text = text if "<|audio|>" in text else ("<|audio|>" * len(auds) + (f" {text}" if text else ""))
            kwargs["text"] = [prompt_text]
            kwargs["audio"] = auds
        elif modality == "video" or video_path:
            frames = _load_video_frames(video_path)
            if getattr(processor, "_amadeus_has_native_video_proc", False):
                prompt_text = text if "<|video|>" in text else ("<|video|>" + (f" {text}" if text else ""))
                kwargs["text"] = [prompt_text]
                kwargs["videos"] = [frames]
            else:
                # Without torchvision video_processor, encode sampled video keyframes natively through EmbeddingGemma 2's vision encoder!
                prompt_text = "<|image|>" * len(frames) + (f" {text}" if text else "")
                kwargs["text"] = [prompt_text]
                kwargs["images"] = frames
        else:
            kwargs["text"] = [_format_text(text, task_type, title)]

        inputs = processor(**kwargs)
        inputs = {k: (v.to(loaded_device) if hasattr(v, "to") else v) for k, v in inputs.items()}

        with torch.no_grad():
            outputs = model(**inputs)
            hidden = outputs.last_hidden_state.float()
            attn = inputs.get("attention_mask")
            if attn is not None:
                mask = attn.unsqueeze(-1).float()
                denom = mask.sum(dim=1).clamp(min=1e-6)
                pooled = (hidden * mask).sum(dim=1) / denom
            else:
                pooled = hidden.mean(dim=1)
            if truncate_dim is not None and truncate_dim < pooled.shape[-1]:
                pooled = pooled[:, :truncate_dim]
            normed = F.normalize(pooled, p=2, dim=-1)
            vec = normed[0].cpu().tolist()

        last_used_ts = time.monotonic()
        return {
            "ok": True,
            "modelId": MODEL_ID,
            "modality": modality,
            "dimensions": len(vec),
            "vector": vec,
            "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
            "device": loaded_device,
            "dtype": str(loaded_dtype),
            "vram": _vram_mb(),
        }


def _idle_watchdog():
    while True:
        time.sleep(5)
        with state_lock:
            is_loaded = model is not None
            idle_for = time.monotonic() - last_used_ts if last_used_ts > 0 else 0
        if is_loaded and idle_for >= IDLE_UNLOAD_SEC:
            unload_model(reason="idle-timeout")


def main():
    t = threading.Thread(target=_idle_watchdog, daemon=True)
    t.start()
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            op = req.get("op")
            if op == "health":
                res = {
                    "ok": True,
                    "modelId": MODEL_ID,
                    "loaded": model is not None,
                    "device": loaded_device,
                    "dtype": str(loaded_dtype) if loaded_dtype else None,
                    "vram": _vram_mb(),
                }
            elif op == "load":
                res = load_model(req.get("device"))
            elif op == "unload":
                res = unload_model(reason=str(req.get("reason") or "explicit"))
            elif op == "encode":
                res = encode_item(req)
            elif op == "shutdown":
                unload_model(reason="shutdown")
                sys.stdout.write(json.dumps({"id": req_id, "ok": True}) + "\n")
                sys.stdout.flush()
                break
            else:
                res = {"ok": False, "error": f"unknown op: {op}"}
        except Exception as exc:
            res = {"ok": False, "error": str(exc), "traceback": traceback.format_exc(limit=4)}
        out = {"id": req_id, **res}
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
