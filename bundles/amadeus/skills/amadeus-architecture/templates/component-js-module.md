# Template: `js-module` Dynamic Component

Use `js-module` for low-latency in-process ESM processing inside an allowed workspace directory.

## 1. ESM Module Contract (`my-transform.mjs`)

Export `default` (or a named function specified by `runner.exportName`). Always honor `ctx.signal` for cancellation and never leak secrets into return objects.

```js
// my-transform.mjs
export default async function run(input, ctx) {
  if (ctx.signal?.aborted) {
    throw new Error('aborted')
  }
  const prefix = String(ctx.config?.prefix || 'processed')
  const text = String(input?.text || '').trim()
  return {
    text: `${prefix}: ${text}`,
    summary: `${prefix} (${text.length} chars)`,
  }
}
```

## 2. Register via Control Plane (`component_register` or `POST /api/components/register`)

```json
{
  "componentId": "comp-my-transform",
  "capabilityId": "cap.custom.my-transform",
  "category": "processing",
  "maxInstances": 8,
  "runner": {
    "kind": "js-module",
    "modulePath": "D:/my-workspace/my-transform.mjs",
    "exportName": "default"
  }
}
```

## 3. Fact-Check & Cleanup

1. Mount in a topology via `topology_submit` / `POST /api/topology/submit`.
2. Verify execution with `topology_invoke` / `POST /api/topology/invoke`.
3. Tear down via `topology_stop` or `component_unregister` and verify `quiescent`.
