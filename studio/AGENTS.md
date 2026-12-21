# amadeus-live-studio 工作区指针

本目录是 Amadeus 的边缘 HTTP/SSE 传输网关（`studio-bridge.js`）与前端客户端副本（`client.js`），**不是独立的第二套核心调度系统**。

任何施工 Agent 修改本目录文件前，**必须先通读主仓库全局宪法与架构文档**：

1. `<AMADEUS_REPO>\AGENTS.md`（最高治理宪法、SDD 约束与汇报格式）
2. `<AMADEUS_REPO>\docs\ARCHITECTURE-MAP.md`（四角色物理分离边界、独立主面板方案 B、双目录归属）
3. `<AMADEUS_REPO>\docs\AMADEUS-PIPELINE-PLAYBOOK.md`（组件与管线搭建契约、接线规则与验收套件）
4. `<AMADEUS_REPO>\docs\SCHEMA-ORCHESTRATION-DESIGN.md`（权威图式契约 v0.5）

## 本目录三条硬红线

1. **严禁继续在 `studio-bridge.js` 叠加核心调度/串行主循环**：编排、GW 聚光灯、自驱决策与状态权威全部归 `<AMADEUS_REPO>\app\src\orchestration\`；本目录只做薄 HTTP/SSE 转发与边缘适配。
2. **双份 `client.js` 严格字节同步**：修改本目录 `client.js` 必须同步到 `<AMADEUS_REPO>\bundles\amadeus\client.js` 并验证 `CLIENT_PARITY=True`。
3. **严禁吞错与伪成功**：`whenIdle` 超时、用户忙（`humanTurnPendingCount > 0`）与 `invokeTopology` 失败绝不得返回 `ok: true` 或将待汇报项标记为 `delivered`。
