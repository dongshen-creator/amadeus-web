# AmadeusNode 4-Port Contract & 6 Preset Channels

Every component on the Amadeus topology network — continuous audio/video streams, multi-instance background windows, workspace file viewports, MCP/external feeds, DSH sessions, or future embodied actuators — exposes the same minimal 4-port interface (`AmadeusNode`):

1. **`ports`**: declares `channels` (selected from the 6 preset channels below or custom typed ports), `inputs`, and `outputs` with JSON Schema containment (`output.schema ⊆ input.schema`) and byte caps.
   - 6 preset standard channels (shortcuts to lower wiring friction, never a closed wall):
     - `audio-stream` (continuous PCM / VAD frames)
     - `visual-frame` (bounded visual metadata; raw bytes stay private inside the node per R-6)
     - `viewport-window` (cursor/windowed slice of files, sessions, or background windows)
     - `event-salience` (sparse threshold-crossed spatiotemporal ignition signals `(absTime, deltaT, duration)`)
     - `session-control` (structured control/question/checkpoint commands)
     - `speech-output` (unique physical speaker output with `speechItemId` idempotency)
2. **`inspect(query)`**: spotlight pull-on-demand interface. Global Workspace or the main brain may inspect any node at any time by `cursor`, `windowMs`, `maxItems`, or `filter` (`{ stream, quality, refresh }`). Must return bounded sanitized metadata with `observedAt` and `evidenceDepth` (`live-observation` / `pointer-only`). **Raw image bytes and secrets are strictly forbidden in `inspect()` output.**
3. **`salienceGate`**: lightweight silent-by-default peripheral ignition exit (`subscribe(cb) -> unsubscribe`). Emits only when meaningful state change or prompted match occurs.
4. **`control(cmd)`**: direct mechanical control (`start`, `pause`, `resume`, `seek`, `cancelAndDrain`, `modulatePolicy`). Must return honest R-1 receipts (`receive`, `control-applied`, `quiescent` on drain/pause, or `unsupported`).

## Multi-Instance Nodes (e.g. Background Windows)

- Each distinct external target mounts as its own isolated `AmadeusNode` instance (e.g. `node.visual.window:<hwnd>`), never colliding in a shared global slot.
- Unmounting calls `control({ action: 'cancelAndDrain' })` and verifies `quiescent` before releasing node handles.
