# Amadeus

Amadeus is packaged as a **single DeepSeek Harness plugin (`@local/amadeus`)** while preserving clean internal module boundaries:

- **Orchestration Core (`ctx.amadeus`)**: Functional Global Workspace, eight-check compiler, deterministic DAG reducer, dynamic assembler, multi-instance port channel negotiation, DSH native permission-preset lattice, approval waterfall, and reactive `@deepseek-ai/dsh-timeline` bridge.
- **Built-in Modular Components (individually declared across 3 categories)**:
  - `input-channel`: `mic-in`, `sensory-video-call`, `sensory-screen-observe`, `avatar-vision`, `studio-turn-in`, `sample-text-in`
  - `processing`: `vad`, `asr`, `cognition` (`deliberation` + `speech-composer`), `turn-manager`, `tts`, `dsh-session-dispatcher`
  - `output-channel`: `speaker`, `avatar-lipsync`, `studio-sse-out`, `sample-text-out`
- **External Extensibility**: Third-party and M2 DeepSeek Harness plugins can inject `ctx.amadeus` and register new components/topologies at runtime without modifying `@local/amadeus`.
