# swappable-session-pool

Zero-dependency TypeScript deterministic state machine for **hot-swappable multi-session agent/LLM pools**.

Treat any LLM/agent session as an **ephemeral compute slot** whose authoritative task state lives outside the session in a bounded, redacted `HandoffPacket`. Swap slots seamlessly on context bloat, HTTP 429 rate-limits, silent stalls, or model-tier switches—without zombie callbacks overwriting fresh state and without blindly replaying unconfirmed external side effects.

## Architecture

```text
                ┌───────────────────────────────────────────────────────┐
                │                 SwappableSessionPool                  │
                │  • Partition-sticky scheduler (1..N bounded slots)    │
  submit(task) ─┼─▶ • Monotonic (bindingKey, generation, leaseId) fence │
  control(cmd) ─┼─▶ • 4 hot-swap triggers: bloat | 429 | stalled | tier │
                │  • Unknown side-effect reconciliation gate            │
                └──────────┬─────────────────────────────┬──────────────┘
                           │ HandoffPacket (no secrets)  │ cancelAndDrain
                           ▼                             ▼
               ┌───────────────────────┐     ┌───────────────────────┐
               │ Session Slot (gen N+1)│     │ Old Slot (gen N)      │
               │ Provider B / Fresh ctx│     │ Late callbacks REJECT │
               └───────────────────────┘     └───────────────────────┘
                           │
               SessionBackendAdapter (6 methods)
         ┌─────────────────┴──────────────────┐
         ▼                                    ▼
   CliStdioAdapter                      Custom Host Adapter
   (JSON-Lines subprocess)              (DSH / OpenAI / Anthropic / Local)
```

## Four Mechanical Invariants

1. **Separated State & Bounded `HandoffPacket`**: Authoritative state (`bindingKey`, `generation`, `partitionKey?`, `commitmentId?`, `goalSummary`, `verifiedFacts[]`, `artifactRefs[]`, `cursor?`, `committedSideEffectKeys[]`, `unknownSideEffectKeys[]`, `blockers[]`, `createdAt`) lives outside sessions. `buildHandoffPacket()` mechanically rejects `secret: true`, credential keys, and bearer/API token patterns before any slot transfer.
2. **Monotonic Fencing Token (`bindingKey + generation + leaseId`)**: Every hot-swap atomically increments `generation` and rotates `leaseId`. Any late completion or callback arriving from an evicted slot is mechanically rejected with `stale-generation-rejected`.
3. **1..N Elastic Pool, Partition Stickiness & 4 Hot-Swap Triggers**: Bounded `minSessions` (`0 | 1`), `maxSessions` (default `<= 4`), optional `warmStandby`, and `idleScaleDownMs`. Tasks sharing `partitionKey` / `threadId` execute serially on a sticky slot; distinct partitions fan out concurrently. Supports automatic and manual swaps for `context-bloat`, `rate-limit-429` (avoiding throttled providers), `stalled` (silent timeout), and `model-tier-switch` / `manual`.
4. **Safe Boundary Handoff, Zero Blind Replay & 4-State Control Receipts**: Swaps execute at safe boundaries or after `cancelAndDrain`. Any `unknownSideEffectKeys` must pass through `SideEffectReconciler` before resuming (if absent or unresolved, the slot halts honestly with `reconciliation-required`). Control commands (`pause`, `resume`, `steer`, `hot-swap`, `stop`) return strict receipts (`receive`, `control-applied`, `quiescent`, `unsupported`) with zero leaked timers or subprocesses on `dispose()`.

## Quickstart

```ts
import {
  createSwappableSessionPool,
  createMockSessionAdapter,
} from 'swappable-session-pool'

const adapter = createMockSessionAdapter()
const pool = createSwappableSessionPool({
  poolId: 'research-pool',
  adapter,
  minSessions: 1,
  maxSessions: 4,
  providers: [
    { provider: 'provider-a', model: 'model-fast', tier: 'fast' },
    { provider: 'provider-b', model: 'model-strong', tier: 'strong' },
  ],
  maxContextTokens: 80_000,
})

const result = await pool.submit({
  taskId: 'job-1',
  partitionKey: 'thread-alpha',
  prompt: 'Summarize recent build telemetry',
})

console.log(result.ok, result.generation, result.output)
await pool.dispose()
```

## Implementing a Custom `SessionBackendAdapter`

Implement 6 minimal methods (see `src/types.ts`):

1. `spawn(input)` — allocate a fresh backend session slot (optionally seeded with a redacted `HandoffPacket`).
2. `send(handle, input)` — execute one bounded turn on the slot, reporting `output`, `tokenUsage`, `committedSideEffectKeys`, `unknownSideEffectKeys`, or structured `errorCode` (`rate-limit-429`, `stalled`, etc.).
3. `steer?(handle, input)` — optional in-flight steering (returns `unsupported` receipt when omitted).
4. `inspect(handle)` — read compact telemetry (`contextTokens`, `alive`, `lastActivityAt`, `healthy`).
5. `cancelAndDrain(handle, reason)` — abort in-flight work and wait until the slot reaches `quiescent`.
6. `close(handle, reason)` — release backend resources cleanly.

For standalone CLI workflows without a custom host, use the bundled zero-dependency `createCliStdioAdapter()` (JSON-Lines over stdin/stdout).

## Running Tests & Typecheck

```bash
npm run typecheck
npm test
```

## License

MIT
