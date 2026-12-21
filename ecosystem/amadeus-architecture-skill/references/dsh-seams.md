# Stable DSH Cordis Seams & UI Projection Contract

Always target stable public DSH Cordis services and events; never hardcode volatile internal package paths or mutate `app.asar`.

## Verified Host Seams

- **Skills**: `ctx.skills.registerProvider(() => provider)` (`@deepseek-ai/dsh-skill`, `BUNDLED_SKILL_RANK = 600`, `invocation: { modelInvocable: true, userInvocable: true }`, `resourceBase: { kind: 'directory', path }`).
- **Agent Presets**: `ctx.agentPresets.register(...)` (`amadeus-worker`).
- **Session Lifecycle & Projections**: `agent/assistant-stream`, `tools/result`, `agent/turn-stopping`, `agent/pre-step`, `ctx.sessionProjections` (`timeline`, `userQuestions`).
- **Approvals & Permissions**: `tools/pre-execute`, `approval/request` (return `'allowed-once'` / `'denied'`), `ctx.permissionPresets.set(session, name)` + `ctx.approval.setPolicy(...)`.
- **User Questions (`ask_user_question`)**: `user-questions/request` waterfall (intercept ONLY managed sessions; ALWAYS delegate unrelated sessions via `next()`!) and `ctx.userQuestions.answer(agent, callId, answer)` for continued questions.
- **Host Governance Reuse**: leverage native `dsh-time-context`, `dsh-compaction-basic`, `dsh-compaction-image-offload`, `dsh-llm-retry`, `dsh-tool-jobs`, `dsh-tool-subagent-control`.

## Client Right-Sidebar & ComfyUI Canvas Projection

- **Official Two-Stage Right-Sidebar Registration**:
  - Call `ctx.sidebarRightTabs.register(def)` at `apply(ctx)` top-level via `ctx.inject(['sidebarRightTabs'], ...)` — **never** inside an outer `ctx.effect`, **never** wrap in silent `catch {}`.
  - Align Stage 1 `def.id === def.kind` with Stage 2 `sidebar.right.pane.tab` and `sidebar.right.pane.tab.title` `key`, and include `guide: [...]` entries.
- **Automatic Runtime Projection**:
  - Any mounted/amended/unmounted topology, active `AmadeusNode`, negotiated edge activity pulse, pending `ask_user_question`, session fault, or `WorkSession` automatically projects via `/api/state` and SSE into both the ComfyUI-style interactive node canvas (compact & expanded) and the DSH right-sidebar views.
- **Theme & Typography**:
  - Strictly bind to DSH CSS tokens (`--dsw-alias-bg-layer-*`, `--dsw-alias-label-*`, `--dsw-alias-border-*`, `--dsw-alias-brand-primary`, `--dsh-font-size-base`); zero heavy third-party graph libraries.

## Official DSH Documentation & Creator-Mode Plugin Skill

Always verify against the installed DSH version and official upstream docs before building, installing, or upgrading plugins (verified baseline: `DSH 0.3.0-rc.4`):

- Repository: https://github.com/deepseek-ai/deepseek-harness
- Built-in Creator-mode plugin development skill (`dsh-doc`): https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/SKILL.md
  - Plugin & bundle lifecycle: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/plugin-development.md
  - Host plugin exports & config: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/host-plugin.md
  - UI plugin & slot registration: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/ui-plugin.md
  - Tool, skill & workflow design: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/tool-design.md
- Skills subsystem docs: https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md
