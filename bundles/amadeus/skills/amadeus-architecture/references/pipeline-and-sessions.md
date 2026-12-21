# Dual-Tier Self-Built Pipelines & Independent WorkSessions

## Generic Main-Brain Orchestration Primitives (Zero Hardcoded Task Glue)

The main brain accesses `ctx.amadeus` through 4 problem-agnostic meta-capabilities:
1. **Catalog Introspection (`catalog_list`)**: inspect registered components, live `AmadeusNode`s, standard channels, and bindable targets.
2. **Generic Topology Control (`topology_mount` / `topology_amend` / `topology_unmount`)**: propose and mount 1–N node pipelines gated by the 8-check static compiler and `negotiatePortChannel`, with CAS revision checks and `quiescent` drain on unmount.
3. **Generic Node Interaction (`node_inspect` / `node_control`)**: pull bounded real-time slices via `inspect(query)` or apply `start / pause / resume / cancelAndDrain / modulatePolicy` and ground replies in verified R-1 receipts.
4. **Generic Session & WorkSession Delegation**: create/reuse governed DSH sessions or register independent `WorkSession` entries.

## Fast Tier vs Steady Tier

- **Fast Tier (Zero New DSH Session)**: when existing catalog nodes/components can satisfy the goal directly in 1–2 hops, the main brain composes `catalog_list -> topology_mount -> node_inspect -> topology_unmount` directly in milliseconds.
- **Steady Tier (Ephemeral DSH Session Assisted Build)**: when a required capability is missing, Fast Tier returns real failure evidence (for example a GPU-occluded window reporting `allBlack: true` with empty text), or a complex multi-hop probe is needed:
  1. Delegate to a bounded ephemeral DSH Session with `amadeus-architecture` Skill available so the session adheres to R-1~R-6 and the 4-port `AmadeusNode` contract.
  2. Verify the probe/adapter, hot-mount it into the live network (automatically projected to the ComfyUI canvas and session rail), and auto-archive the ephemeral session once conclusions are persisted.

## Independent WorkSession Governance

- Independent non-chat work streams (`heterogeneous-watch`, `document-reading`, `external-channel`, `ephemeral-pipeline`) register in `WorkSessionRegistry` so they appear in the session rail with bounded ledger, rolling compaction, permission preset, detail inspection, and one-click archive.
- Shared hardware peripherals (`peripheral-mic`, `peripheral-camera`, `peripheral-speaker`) stay shared topology nodes and are mechanically rejected from the session rail.
