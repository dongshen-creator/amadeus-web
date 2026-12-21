#!/usr/bin/env python3
"""
Persistent warm GPU/BF16 Fun-ASR-Nano-2512 worker for Amadeus ASR component (Spec 016 + Hotfix).
- Enforces UTF-8 stdin/stdout AND pure ASCII escaped JSON (ensure_ascii=True) so Windows CP936/GBK
  codepages can NEVER corrupt Chinese/Japanese transcripts into mojibake.
- Runs a 0.5s dummy CUDA warmup pass during boot so PyTorch/CUDA kernels compile BEFORE the user
  speaks their first word (eliminating multi-second cold-start latency).
- Loads weights strictly from ~/.dsh\\models\\fun-asr-nano (never inside code workspace).
"""

import json
import math
import os
import re
import sys
import time
import traceback

FRAME_MS = 20
FRAME_VOICED_RMS_THRESHOLD = 0.010
MIN_GLOBAL_RMS = 0.008
MIN_VOICED_MS = 120
MIN_MAX_RUN_MS = 80
MIN_PEAK_RMS = 0.018
TRIM_PAD_SEC = 0.15
DEFAULT_EOS_TOKEN_ID = 151645

_CJK_UNIT_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
_LATIN_WORD_RE = re.compile(r"[A-Za-z0-9]+")
_SENTINEL_RE = re.compile(r"(?i)(?:<\|[^|>]*\|>|/sil\b|/nospeech\b)")


def count_content_units(text: str) -> int:
    """Count effective linguistic units: 1 per CJK/Kana/Hangul char, 1 per alphanumeric word."""
    if not text:
        return 0
    return len(_CJK_UNIT_RE.findall(text)) + len(_LATIN_WORD_RE.findall(text))


def analyze_and_trim_audio(audio, sr: int = 16000) -> dict:
    """
    Guard A (Pure Acoustic Physics):
    - Split 16kHz audio into 20ms frames; compute global RMS, peak frame RMS, voiced_ms, and max_run_ms.
    - Reject low-floor silence or brief impulsive clicks (e.g. 25ms keyboard/mouse spike inside floor noise).
    - Trim leading/trailing pure silence keeping ~150ms boundary padding before feeding Qwen3.
    """
    import numpy as np

    arr = np.asarray(audio, dtype=np.float32)
    n = int(len(arr))
    orig_dur = float(n) / float(sr) if sr > 0 else 0.0
    if n < 400 or sr <= 0:
        return {
            "audio": arr,
            "silenceSkipped": True,
            "rms": 0.0,
            "peakRms": 0.0,
            "voicedMs": 0,
            "maxRunMs": 0,
            "voicedRatio": 0.0,
            "durationSec": round(orig_dur, 3),
            "activeDurationSec": round(orig_dur, 3),
        }

    rms = float(np.sqrt(np.mean(np.square(arr))))
    frame_len = max(1, int(round(sr * FRAME_MS / 1000.0)))
    n_frames = int(math.ceil(n / float(frame_len)))

    voiced_frames = 0
    max_run_frames = 0
    cur_run = 0
    peak_rms = 0.0
    first_active = -1
    last_active = -1

    for idx in range(n_frames):
        s = idx * frame_len
        e = min(n, s + frame_len)
        seg = arr[s:e]
        f_rms = float(np.sqrt(np.mean(np.square(seg)))) if len(seg) > 0 else 0.0
        if f_rms > peak_rms:
            peak_rms = f_rms
        if f_rms >= FRAME_VOICED_RMS_THRESHOLD:
            voiced_frames += 1
            cur_run += 1
            if cur_run > max_run_frames:
                max_run_frames = cur_run
            if first_active < 0:
                first_active = idx
            last_active = idx
        else:
            cur_run = 0

    voiced_ms = voiced_frames * FRAME_MS
    max_run_ms = max_run_frames * FRAME_MS
    silence_skipped = (
        rms < MIN_GLOBAL_RMS
        or voiced_ms < MIN_VOICED_MS
        or max_run_ms < MIN_MAX_RUN_MS
        or peak_rms < MIN_PEAK_RMS
        or first_active < 0
    )

    if silence_skipped:
        voiced_ratio = round(voiced_frames / float(max(1, n_frames)), 4)
        return {
            "audio": arr,
            "silenceSkipped": True,
            "rms": round(rms, 5),
            "peakRms": round(peak_rms, 5),
            "voicedMs": int(voiced_ms),
            "maxRunMs": int(max_run_ms),
            "voicedRatio": voiced_ratio,
            "durationSec": round(orig_dur, 3),
            "activeDurationSec": 0.0,
        }

    pad_samples = int(round(sr * TRIM_PAD_SEC))
    start_sample = max(0, first_active * frame_len - pad_samples)
    end_sample = min(n, (last_active + 1) * frame_len + pad_samples)
    trimmed = arr[start_sample:end_sample]
    active_dur = float(len(trimmed)) / float(sr)
    voiced_ratio = round(min(1.0, (voiced_ms / 1000.0) / max(active_dur, 0.02)), 4)

    return {
        "audio": trimmed,
        "silenceSkipped": False,
        "rms": round(rms, 5),
        "peakRms": round(peak_rms, 5),
        "voicedMs": int(voiced_ms),
        "maxRunMs": int(max_run_ms),
        "voicedRatio": voiced_ratio,
        "durationSec": round(orig_dur, 3),
        "activeDurationSec": round(active_dur, 3),
    }


def compute_dynamic_max_tokens(active_dur: float, req_max_tokens: int = 96) -> int:
    """Guard B: Bound max_new_tokens strictly to trimmed active audio duration."""
    req_clamped = max(16, min(256, int(req_max_tokens or 96)))
    dur_bound = max(16, int(max(0.0, float(active_dur)) * 8.0) + 10)
    return int(min(req_clamped, dur_bound))


def _resolve_eos_ids(eos_token_id) -> set:
    if isinstance(eos_token_id, (list, tuple, set)):
        ids = {int(x) for x in eos_token_id if x is not None}
        return ids or {DEFAULT_EOS_TOKEN_ID}
    if eos_token_id is not None:
        return {int(eos_token_id)}
    return {DEFAULT_EOS_TOKEN_ID}


def check_hallucination(
    text: str,
    generated_token_ids,
    dynamic_max_tokens: int,
    active_dur: float,
    voiced_ratio: float,
    eos_token_id=DEFAULT_EOS_TOKEN_ID,
) -> dict:
    """
    Guard C (Pure Decoding & Speech-Rate Physics):
    - Detect hitting dynamic_max_tokens without emitting EOS AND abnormal speech rate / low voiced ratio.
    - Detect physically impossible speech rate (> 14.0 units/sec) regardless of EOS.
    """
    eos_ids = _resolve_eos_ids(eos_token_id)
    token_list = list(generated_token_ids) if generated_token_ids is not None else []
    gen_len = len(token_list)
    ended_with_eos = gen_len > 0 and int(token_list[-1]) in eos_ids
    hit_max_tokens = bool(gen_len >= int(dynamic_max_tokens) and not ended_with_eos)

    units = count_content_units(text)
    units_per_sec = round(units / max(float(active_dur), 0.35), 2)

    hallucination_skipped = bool(
        (hit_max_tokens and (units_per_sec > 10.5 or float(voiced_ratio) < 0.25))
        or (units >= 7 and units_per_sec > 14.0)
    )
    return {
        "hallucinationSkipped": hallucination_skipped,
        "hitMaxTokens": hit_max_tokens,
        "endedWithEos": ended_with_eos,
        "generatedTokens": gen_len,
        "contentUnits": units,
        "unitsPerSec": units_per_sec,
    }

try:
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


def _get_vram_mb() -> dict:
    try:
        import torch

        if torch.cuda.is_available():
            alloc = round(torch.cuda.memory_allocated(0) / (1024 * 1024), 1)
            reserved = round(torch.cuda.memory_reserved(0) / (1024 * 1024), 1)
            free_b, total_b = torch.cuda.mem_get_info(0)
            return {
                "allocatedMb": alloc,
                "reservedMb": reserved,
                "deviceFreeMb": round(free_b / (1024 * 1024), 1),
                "deviceTotalMb": round(total_b / (1024 * 1024), 1),
            }
    except Exception:
        pass
    return {"allocatedMb": 0.0, "reservedMb": 0.0, "deviceFreeMb": 0.0, "deviceTotalMb": 0.0}


def _emit(obj: dict) -> None:
    # CRITICAL: ensure_ascii=True outputs pure ASCII \uXXXX escapes, 100% immune to Windows GBK/CP936 mojibake!
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def _load_wav_16k(wav_path: str):
    import numpy as np
    import soundfile as sf

    audio, sr = sf.read(wav_path, dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    if sr != 16000 and len(audio) > 0:
        from scipy.signal import resample_poly
        from math import gcd

        g = gcd(int(sr), 16000)
        audio = resample_poly(audio, 16000 // g, int(sr) // g).astype(np.float32)
        sr = 16000
    duration_sec = float(len(audio)) / float(sr) if sr > 0 else 0.0
    return audio, sr, duration_sec


def main() -> int:
    model_dir = (
        sys.argv[1].strip()
        if len(sys.argv) > 1 and sys.argv[1].strip()
        else os.environ.get("AMADEUS_FUN_ASR_MODEL_DIR", r"~/.dsh\models\fun-asr-nano")
    )

    if not os.path.isdir(model_dir) or not os.path.isfile(os.path.join(model_dir, "config.json")):
        _emit({
            "type": "ready",
            "ok": False,
            "error": f"Fun-ASR-Nano weights not found in {model_dir}",
            "modelDir": model_dir,
        })
        return 2

    t0 = time.perf_counter()
    try:
        import numpy as np
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

        use_cuda = torch.cuda.is_available()
        device = "cuda:0" if use_cuda else "cpu"
        if use_cuda:
            try:
                torch.backends.cuda.matmul.allow_tf32 = True
                torch.backends.cudnn.benchmark = True
            except Exception:
                pass
        if use_cuda and torch.cuda.is_bf16_supported():
            dtype = torch.bfloat16
            precision_label = "bf16"
        elif use_cuda:
            dtype = torch.float16
            precision_label = "fp16"
        else:
            dtype = torch.float32
            precision_label = "fp32"
        gpu_name = torch.cuda.get_device_name(0) if use_cuda else "cpu"

        processor = AutoProcessor.from_pretrained(model_dir, local_files_only=True)
        model = AutoModelForSpeechSeq2Seq.from_pretrained(
            model_dir,
            dtype=dtype,
            local_files_only=True,
        ).to(device)
        model.eval()

        # Pre-compile CUDA/Transformer kernels with a tiny 0.5s dummy audio pass so the first live utterance is fast!
        warmup_ms = 0.0
        try:
            tw = time.perf_counter()
            dummy = np.zeros(8000, dtype=np.float32)
            w_inputs = (
                processor.apply_transcription_request(audio=dummy)
                if hasattr(processor, "apply_transcription_request")
                else processor(audio=dummy, sampling_rate=16000, return_tensors="pt")
            )
            w_inputs = {
                k: (
                    v.to(device=device, dtype=dtype)
                    if torch.is_tensor(v) and v.is_floating_point()
                    else (v.to(device=device) if torch.is_tensor(v) else v)
                )
                for k, v in w_inputs.items()
            }
            with torch.inference_mode():
                model.generate(**w_inputs, max_new_tokens=8, do_sample=False, use_cache=True)
            if use_cuda:
                torch.cuda.synchronize()
            warmup_ms = round((time.perf_counter() - tw) * 1000, 1)
        except Exception:
            pass

        load_ms = round((time.perf_counter() - t0) * 1000, 1)
        vram = _get_vram_mb()

        _emit({
            "type": "ready",
            "ok": True,
            "model": "FunAudioLLM/Fun-ASR-Nano-2512-hf",
            "modelDir": model_dir,
            "device": device,
            "gpuName": gpu_name,
            "precision": precision_label,
            "loadMs": load_ms,
            "warmupMs": warmup_ms,
            "vram": vram,
        })
    except Exception as exc:
        _emit({
            "type": "ready",
            "ok": False,
            "error": f"Fun-ASR-Nano load failed: {exc}",
            "traceback": traceback.format_exc()[-800:],
            "modelDir": model_dir,
        })
        return 3

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            cmd = req.get("cmd", "transcribe")
            if cmd == "shutdown":
                _emit({"id": req_id, "ok": True, "shutdown": True})
                break
            if cmd == "status":
                _emit({
                    "id": req_id,
                    "ok": True,
                    "model": "FunAudioLLM/Fun-ASR-Nano-2512-hf",
                    "modelDir": model_dir,
                    "device": device,
                    "gpuName": gpu_name,
                    "precision": precision_label,
                    "vram": _get_vram_mb(),
                })
                continue

            wav_path = str(req.get("wavPath", "")).strip()
            if not wav_path or not os.path.isfile(wav_path):
                _emit({"id": req_id, "ok": False, "error": "wavPath missing or not found"})
                continue

            audio, sr, duration_sec = _load_wav_16k(wav_path)
            acoustic = analyze_and_trim_audio(audio, sr)
            if acoustic["silenceSkipped"]:
                _emit({
                    "id": req_id,
                    "ok": True,
                    "text": "",
                    "durationSec": acoustic["durationSec"],
                    "activeDurationSec": acoustic["activeDurationSec"],
                    "rms": acoustic["rms"],
                    "peakRms": acoustic["peakRms"],
                    "voicedMs": acoustic["voicedMs"],
                    "maxRunMs": acoustic["maxRunMs"],
                    "voicedRatio": acoustic["voicedRatio"],
                    "dynamicMaxTokens": 0,
                    "hitMaxTokens": False,
                    "unitsPerSec": 0.0,
                    "latencyMs": 0.0,
                    "rtf": 0.0,
                    "silenceSkipped": True,
                    "hallucinationSkipped": False,
                    "device": device,
                    "precision": precision_label,
                    "vram": _get_vram_mb(),
                })
                continue

            trimmed_audio = acoustic["audio"]
            active_dur = float(acoustic["activeDurationSec"])
            req_lang = str(req.get("language", "") or "").strip()
            ts = time.perf_counter()
            if hasattr(processor, "apply_transcription_request"):
                if req_lang and req_lang.lower() != "auto":
                    try:
                        inputs = processor.apply_transcription_request(audio=trimmed_audio, language=req_lang)
                    except TypeError:
                        inputs = processor.apply_transcription_request(audio=trimmed_audio)
                else:
                    inputs = processor.apply_transcription_request(audio=trimmed_audio)
            else:
                inputs = processor(audio=trimmed_audio, sampling_rate=sr, return_tensors="pt")

            inputs = {
                k: (
                    v.to(device=device, dtype=dtype)
                    if torch.is_tensor(v) and v.is_floating_point()
                    else (v.to(device=device) if torch.is_tensor(v) else v)
                )
                for k, v in inputs.items()
            }

            req_max_tokens = int(req.get("maxNewTokens", 96) or 96)
            dynamic_max_tokens = compute_dynamic_max_tokens(active_dur, req_max_tokens)
            text_cfg = getattr(model.config, "text_config", None)
            eos_token_id = getattr(text_cfg, "eos_token_id", None) if text_cfg is not None else None
            if eos_token_id is None:
                eos_token_id = getattr(model.config, "eos_token_id", DEFAULT_EOS_TOKEN_ID)

            with torch.inference_mode():
                generated_ids = model.generate(
                    **inputs,
                    max_new_tokens=dynamic_max_tokens,
                    do_sample=False,
                    repetition_penalty=1.15,
                    no_repeat_ngram_size=6,
                    use_cache=True,
                )

            input_ids = inputs.get("input_ids")
            if input_ids is not None and generated_ids.shape[1] >= input_ids.shape[1]:
                generated_ids = generated_ids[:, input_ids.shape[1]:]

            gen_id_list = generated_ids[0].detach().cpu().tolist() if generated_ids.shape[0] > 0 else []
            text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0].strip()
            # Strip Fun-ASR-Nano silence / non-speech sentinel markers (e.g. "/sil", "<|nospeech|>").
            text = _SENTINEL_RE.sub("", text).strip()

            hallucination = check_hallucination(
                text=text,
                generated_token_ids=gen_id_list,
                dynamic_max_tokens=dynamic_max_tokens,
                active_dur=active_dur,
                voiced_ratio=acoustic["voicedRatio"],
                eos_token_id=eos_token_id,
            )
            if hallucination["hallucinationSkipped"]:
                text = ""

            latency_ms = round((time.perf_counter() - ts) * 1000, 1)
            rtf = round((latency_ms / 1000.0) / max(0.05, duration_sec), 4)
            _emit({
                "id": req_id,
                "ok": True,
                "text": text,
                "durationSec": acoustic["durationSec"],
                "activeDurationSec": acoustic["activeDurationSec"],
                "rms": acoustic["rms"],
                "peakRms": acoustic["peakRms"],
                "voicedMs": acoustic["voicedMs"],
                "maxRunMs": acoustic["maxRunMs"],
                "voicedRatio": acoustic["voicedRatio"],
                "dynamicMaxTokens": dynamic_max_tokens,
                "hitMaxTokens": hallucination["hitMaxTokens"],
                "unitsPerSec": hallucination["unitsPerSec"],
                "silenceSkipped": False,
                "hallucinationSkipped": hallucination["hallucinationSkipped"],
                "latencyMs": latency_ms,
                "rtf": rtf,
                "device": device,
                "gpuName": gpu_name,
                "precision": precision_label,
                "vram": _get_vram_mb(),
            })
        except Exception as exc:
            _emit({
                "id": req_id,
                "ok": False,
                "error": str(exc),
                "traceback": traceback.format_exc()[-600:],
            })

    return 0


if __name__ == "__main__":
    sys.exit(main())
