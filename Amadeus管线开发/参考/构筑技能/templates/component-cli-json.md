# Template: `cli-json` Dynamic Component

> 原样阅读的 HTTP 样例，不含提供这些相对程序/工作区的完整部署步骤或现场主机路径；包装原脚本不是自动获得沙箱/权限。本包的可直接运行示例是 [CLI 子进程示意](../../../示例/插件接口/离线宿主/CLI入口.mjs) 与 [示例索引](../../../示例/README.md)。

Use `cli-json` to wrap any standalone Node/Python/Go/Rust script into a multi-instance `AmadeusNode` with zero host restart.

## 1. Script Contract (`my-processor.mjs`)

- Reads one UTF-8 JSON object from `stdin`: `{ input, config, targetBinding, nodeId, topologyId, correlationId, cursor }`.
- Writes one UTF-8 JSON object to `stdout`: `{ text, summary?, kind?, handleId?, nextCursor? }`.
- Exits cleanly on `SIGTERM` (enforced by `cancelAndDrain` / `component_unregister`).
- **R-5/R-6**: never print secrets or raw credentials to `stdout`/`stderr`.

```js
// my-processor.mjs
process.on('SIGTERM', () => process.exit(0))

let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  raw += chunk
})
process.stdin.on('end', () => {
  const req = raw.trim() ? JSON.parse(raw) : {}
  const tag = String(req?.config?.tag || 'step')
  const incoming = String(req?.input?.text || '')
  const out = {
    text: `[${tag}] ${incoming}`.trim(),
    summary: `${tag}: ${incoming.slice(0, 120)}`,
  }
  process.stdout.write(JSON.stringify(out))
})
```

## 2. Register via Control Plane (`component_register` or `POST /api/components/register`)

```json
{
  "componentId": "comp-my-processor",
  "capabilityId": "cap.custom.my-processor",
  "category": "processing",
  "maxInstances": 8,
  "runner": {
    "kind": "cli-json",
    "command": "node",
    "args": ["./my-processor.mjs"],
    "cwd": "D:/my-workspace",
    "timeoutMs": 5000
  }
}
```

## 3. Optional Bounded Input Poller (`category: "input-channel"`)

Add `pollIntervalMs` (≥ 100ms) and optional `cursorFile` inside an allowed workspace directory; output `{ emit: true, text, nextCursor, causationId }` when a new event arrives, or `{ emit: false }` when idle.
