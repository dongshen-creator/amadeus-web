# R-2 Functional Global Workspace & 4-Layer Nervous System Connectivity

## 4-Layer Plugin Connectivity Iron Law

```text
[Layer 1: Peripheral Sensory Plugins (Vision / Audio / Window / Session Watcher / MCP)]
   │  Upward: ONLY pure objective PerceptionEvent (provenance + observedAt + stateDigest + observation + evidence)
   │  Downward: ONLY neutral Attention Bias (condition + optional goalContext, quality/pause modulation)
   │  (Physically NO handle to Speaker/TTS, chat bubbles, or Tool/Session hands; NO spokenReply templates!)
   ▼
[Layer 2: Thalamus + Consciousness Space (GlobalWorkspace + PerceptionWakeupGate)]
   │  Modality-agnostic state-diff dedup (stable semantic stateDigest, never raw VLM phrasing)
   │  Foreground-busy legal-boundary queue + deterministic drain on turn/playback idle (zero black-hole drops!)
   │  Revocation immediately purges pending wakeups & edge state (zero residual ignition)
   ▼
[Layer 3: Unique Prefrontal Cortex (Unified Cognitive Main Brain)]
   │  Reads full bounded WorkspaceFrame (perceptionEvent + recentTurns + active tasks/sessions + active attentions)
   │  Freely outputs any combination:
   │    - absorb_silently  (retain in episodic memory; 0 speech, 0 actions)
   │    - speak_only       (drive unique Speaker naturally, grounded in context)
   │    - act_only         (drive Hands: cancel/continue/create/observe session, drill-down, node_inspect/control, modulate_attention)
   │    - act_and_speak    (Act-Before-Claim: execute real actions first -> verify receipts -> speak grounded in receipts)
   ▼
[Layer 4: Effectors — Unique Physical Speaker (`speechItemId` idempotent gate) & Hands (Tools / Sessions / Nodes)]
※ ONLY R-5 spinal reflexes (emergency stop, barge-in, mute, speechItemId dedup, secret/path barriers) bypass cognition.
```

## Anti-Pattern: Why "Eyes Wired Directly to Mouth" Fails

- **Wrong**: A vision observer prompts VLM for `spokenReply` and holds a callback directly calling `emitProactiveSpokenMessage` / TTS.
  - Failure mode 1 (Dumb Reflex): Seeing something can only recite a canned phrase — it can NEVER silently absorb, stop a runaway session, inspect logs, escalate to high-res, or chain tools.
  - Failure mode 2 (Repeat-Speech Race): Peripheral ticks lack conversation context and race with foreground replies.
- **Wrong (Half-Fix)**: Deferring events into a `hold_in_workspace` queue with NO deterministic `drain` consumer silently swallows rising edges forever.
- **Correct**:
  1. Peripheral sensory plugin emits neutral `PerceptionEvent` (`{ eventId, sourceNodeId, modality, stream, observedAt, stateDigest, observation, salience, matchedAttentions: [{ watchId, condition, goalContext, evidence }], qualityUsed }`).
  2. `GlobalWorkspace` records the sanitized fact (zero raw image bytes, R-6) and `PerceptionWakeupGate` wakes the unique `runPerceptionCognitiveTurn` immediately when idle or deterministically on foreground turn/playback completion.
  3. The unified cognitive main brain decides `absorb_silently` / `act_only` / `speak_only` / `act_and_speak` with full context and zero hardcoded task branches.
