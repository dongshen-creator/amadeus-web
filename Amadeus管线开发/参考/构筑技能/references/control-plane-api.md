# Host Control-Plane API Reference

> 本压缩包中的草稿/配置项只用于说明契约，不是可搬到其他主机执行的安装或授权。持久化文件地址、全局主机服务、服务名和默认值以实际受信宿主为准。区分 [本页样例](../../../文档/02-接口与版本对照.md) 与 [可执行的离线演练](../../../示例/README.md)。

Both **Fast-Tier (`amadeus-router` LLM tools)** and **Steady-Tier (regular authorized DSH sessions via HTTP)** talk to the same host-resident `ctx.amadeus` control plane with zero host restart.

## 1. Component Registration & Lifecycle

### `component_register` / `POST /api/components/register`
Registers a 3-category `AmadeusNode` (`input-channel` | `processing` | `output-channel`), defaults to `maxInstances: 8` and `amadeus.envelope` ports, persists to `D:\.dsh\amadeus-dynamic-components.json`, and returns R-1 receipts (`receive`, `control-applied`).

```json
{
  "componentId": "comp-log-filter",
  "capabilityId": "cap.custom.log-filter",
  "category": "processing",
  "maxInstances": 8,
  "runner": {
    "kind": "cli-json",
    "command": "node",
    "args": ["./scripts/log-filter.mjs"],
    "cwd": "D:/my-workspace",
    "timeoutMs": 5000
  }
}
```

Supported `runner` kinds:
- `cli-json`: `{ kind, command, args?, cwd?, timeoutMs?, pollIntervalMs?, cursorFile? }`
- `js-module`: `{ kind, modulePath, exportName? }`
- `mcp-tool`: `{ kind, toolName, staticArgs? }`

Mechanical R-5 refusals:
- `code: "secret-crossing"` — any `secret: true` or credential key (`apiKey`, `token`, `password`, etc.) anywhere in spec/runner.
- `code: "workspace-out-of-bounds"` — `cwd`, `cursorFile`, or `modulePath` outside allowed DSH workspace directories.
- `code: "approval-required"` — Tier-1 (`read-only` / `workspace-write` / `auto`) registering `cli-json` / `js-module` without host-verified approval.

### `component_unregister` / `POST /api/components/unregister`
Drains all mounted topologies referencing `capabilityId` to real `quiescent`, kills active child processes/timers, removes from catalog & disk persistence.

```json
{ "capabilityId": "cap.custom.log-filter", "reason": "cleanup" }
```

## 2. Dynamic Topology Control

| Operation | Tool Name | HTTP Endpoint | Key Fields |
|---|---|---|---|
| List catalog & projections | `topology_list_components` | `GET /api/state` | `components[]`, `mountedTopologies[]`, `sessionBindings[]` |
| Compile & mount PlanIR | `topology_submit` | `POST /api/topology/submit` | `topologyId`, `runMode`, `nodes[]`, `edges[]`, `workspaceRelations[]`, `sessionRelations[]`, `loopBack?` |
| Partial CAS hot-amend | `topology_amend` | `POST /api/topology/amend` | `topologyId`, `expectedRevision`, updated `nodes[]` / `edges[]` → returns `untouchedNodeIds`, `drainedNodeIds` |
| Direct execution (no worker session) | `topology_invoke` | `POST /api/topology/invoke` | `topologyId`, `payload`, `targetNodeId?` → returns `executedNodes`, `roundsExecuted`, `outputs`, `receipts` |
| Stop & drain | `topology_stop` | `POST /api/topology/stop` | `topologyId`, `reason?`, `actor?` (`background-session` refused on `topo.foreground.duplex`) |

## 3. Common 8-Check Compile Rejections & Fixes

| Reject Code | Cause | Fix |
|---|---|---|
| `missing-reference` | Unknown `capabilityId` or edge node | Re-read `topology_list_components`; register custom capability first |
| `cycle` | Single-round `edges[]` has a cycle | Keep single round acyclic; use bounded `loopBack` (`1 <= maxRounds <= 5`) for iterative convergence |
| `limit-exceeded` | Nodes > 8, fan-out > 8, or `loopBack.maxRounds > 5` | Split graph or lower `maxRounds` into `[1, 5]` |
| `schema-incompatible` / `event-type-mismatch` | Incompatible port schemas | Align ports to `amadeus.envelope` or explicit matching sub-schema |
| `secret-crossing` | `secret: true` or credential field in config/binding/input | Remove secret from edges; keep credential assembly local inside capability |
| `revision-mismatch` | Stale `expectedRevision` on `topology_amend` | Re-read latest `revision` from `mountedTopologies[]` and retry CAS |
