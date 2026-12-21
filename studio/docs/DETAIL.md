# Amadeus Live Studio (`@local/amadeus-live-studio`)

Dual-entry **DeepSeek Harness UI Plugin** + **Local Browser Full-Duplex Voice Studio** running directly on top of the real Amadeus Cordis orchestration core (`AmadeusOrchestrationService`) and the four modular Amadeus DSH bundles (`amadeus-cognition`, `amadeus-voice-duplex`, `amadeus-avatar-vision`, `amadeus-sample-text`).

## Key Capabilities

- **True Full-Duplex Voice with Hardware AEC**: Uses browser WebAudio + `getUserMedia({ echoCancellation: true, noiseSuppression: true, autoGainControl: true })` to listen continuously while Amadeus speaks; interrupting cancels in-flight LLM & TTS requests, stops audio output immediately, advances `generation`, drops late old-generation audio chunks, resets avatar mouth to `0`, and emits distinct `receive` / `control-applied` / `quiescent` receipts.
- **High-Fidelity Cloud ASR / TTS / LLM Adapters (Zero Extra npm Dependencies)**:
  - LLM: DSH `ctx.llm` (when running inside DSH) or user-configured OpenAI-compatible streaming endpoint (DeepSeek, OpenAI, SiliconFlow, etc.) with real sentence-boundary streaming for low time-to-first-audio.
  - ASR: OpenAI-compatible `/audio/transcriptions` (Whisper / SenseVoice / Groq) with browser `SpeechRecognition` zero-key fallback.
  - TTS: OpenAI-compatible `/audio/speech`, Fish Audio, ElevenLabs, Volcengine (Doubao) with browser `speechSynthesis` zero-key fallback.
- **Clean-Room 60fps Avatar & Privacy-First Manual Vision**:
  - Original MIT SVG/Canvas Amadeus avatar (blinking, smooth head micro-sway, RMS lip-sync, 5 emotions) — zero copyrighted assets or closed-source Live2D binaries.
  - Camera is OFF by default; single downscaled `320x240` capture runs only on explicit click, raw image stays on private `edge.vision.raw-frames`, and Workspace receives only `provenance.kind = 'inference'` + `confidence`.
- **Credential Hygiene**: Session API keys entered in the Studio UI drawer stay strictly in memory and are NEVER written to disk, logs, WorkspaceFrame, or envelopes.
