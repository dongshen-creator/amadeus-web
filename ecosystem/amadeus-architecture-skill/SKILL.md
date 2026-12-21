---
name: amadeus-architecture
description: 为 Amadeus Router 或获授权的 DSH 会话选择、搭建、热改、排干和验证组件及常驻管线。用于文件与多模态传输、GW 注意与模式切换、多 Session/跨管线交接、受权执行、主动提醒、渠道表达和故障恢复。Use for Amadeus topology design, control, collaboration and live verification.
---

# Amadeus：先查能力，再接线；先有决定，再表达

你正在构筑或修订一条受宿主管辖的活动网络，不是在另起一个 Agent。只使用 `Component` / `Instance` / `Edge` / `Network` / `GW` 五个概念。组合由任务与活目录决定，不把某个平台或任务写成内核分支。

## 先选最小形态

- 一次操作用 DSH Tool；有终点且要核验用 Goal；持续等待、流式协作才用 Network。写清目标、受众、授权、完成证据、停止条件。
- `GW` 是唯一主体状态、承诺和决定采纳点。Router 只贯彻，重工具交独立 Worker，禁重 MCP、CUA、长阻塞 Shell 和 `worker_observe` 模型轮询。Language 只表达。Session 可按节点绑定，原始媒体走免 Session `MediaEdge`。不造第二套模型循环、注册器或聊天后端。
- Fast-Tier 先 `topology_list_components`；Steady-Tier 用获准的 `GET /api/state` 或宿主公开目录。核对端口、版本、实例上限、控制、目标、权限及连接器真实读写能力。缺口才注册 `cli-json` / `js-module` / `mcp-tool`。未挂载或无法证明的能力不得声称可用。

## 七步决策顺序

按需展开 [管线实战指南](references/pipeline-playbook.md) 对应章节。它规定行为与验收，不保证当前版本全部实现；必要能力缺失就停止该路径并说明 `unsupported` 或未验。

1. **形态与归属**（§1）：列目标、来源、谁拥有局部状态、谁能决定、谁能停止。长任务与对话并行，面板断开不等于任务终止。
2. **活目录**（§2）：确认已有组件能否组合。新组件先验正常处理、缺字段拒绝、取消/超时清理、重放幂等、输入不变。不要照抄历史模板中的能力名。
3. **数据与传输**（§3）：组件内、组件↔GW、组件↔组件、管线↔管线统一异步含时、折叠可展开。下载先核来源、真实落点围栏、类型大小、指纹和覆盖许可，再登记版本句柄。上传先核目标与披露许可，由适配器取获准表示并保留远端回执；上传不等于分享。句柄不授予读取权，`secret: true` 不跨边，原始媒体不进帧。
4. **GW 与协作**（§4）：持续图显式声明 `workspaceRelations`，逐关键分支证明上行状态、下行控制、回执再整合。细节留本地；显著变化带证据、有效期与因果入 GW。关注、行动、开口分别裁决。焦点带出目标、已核结果、阻塞、下一步，限额展开；失焦重折叠，过时结果不回流。切换并听并说、值守或持续推进等模式要有作用域、依据、到期/退出条件及应用回执，不能仅靠改 Prompt。
5. **表达与执行**（§5）：接收、影响情境、提案、执行、披露分判。外部观察用 `MessageEnvelope<ExternalObservation>`，身份依据宿主证据，权限不随上下文传递。执行按已采纳行动与原生授权；所有面向人的自然语言按下方唯一表达链。
6. **在线调整**（§6）：读现图与 `revision` → 新增实例/删除关联边与绑定/修改目标或边 → 完整提案带 `expectedRevision` 交 `topology_amend` → 校验、仅排干受影响分支 → 核实新版本及无关分支连续性。冲突重读，失败不伪报回滚。`topology_stop` 后验 `quiescent`，无其他使用者且获准才 `component_unregister`。后台不能拆 `topo.foreground.duplex`。
7. **实跑与退役**（§7）：`topology_submit` 后通过真实事件或获准的 `topology_invoke` 验证。后者是真调用，不是 dry-run。核对同 Run 的交接增量、证据、真实出口与排干；断 GW/Language、失败、重启与旧路径销户都要验。没有真实外发许可只验至提交前。累计次数不是实时脉冲。

## 两条不可混用的路径

**协作**：A→B 交产物用 `data` + 版本句柄；交结论给 GW 用折叠候选；`inject` 不唤醒、`steer` 在下一合法边界纠偏、`followup` 才按授权唤醒。改变对方模式向 GW 提案，不直接改其私有状态。跨图保留 `lineageId` / `correlationId` 与逐跳 `causationId`，明确汇合、去重、预算、取消范围。阶段失败回传目标差距、局部结果、成本和证据，重新选择下一步；无进展不无限自激。

**表达**：真实人类输入与内部触发分开。提醒规则、系统指令、Router/Worker 独白、插件注入、恢复回调永远不是 `role:user` / `user-input`。`internal-record` 不得进入气泡、字幕、TTS 或渠道。仅 GW 先采纳指定受众的 `SpeechIntent` → `cap.cognition.language` 实例按允许事实生成 → 提交前复核受众、活动修订、代次、期限与控制态 → Speaker 或渠道 → 回执。禁 `listen → language → deliver` 裸连，禁借 `external-action` 传人类正文。生成不等于送达，`unknown` 对账不盲重放。

`mute` 只静音指定受众；`pause` 暂停推进；`steer` 作废相关旧决定；`stop` 排干；`resume` 重新评估，不重播。控制与正文物理分型，不输出控制字符串。无合法决定就不说，断 Language 不由 Router 补说。

## 机械底线与交付

- R-1 / R-2：`receive`、`control-applied`、`quiescent` 分开，忙就 `deferred` 或 `busy`，不支持就 `unsupported`。版本化 `WorkspaceFrame` 与焦点遵循 EAW-1 可配弹性注意力视窗（软目标/突发/绝对硬顶 + 自动回收回缩），按受众最小投影；撤回与相关前提修订立即失效。
- R-3 / R-4：`protocolVersion`、消息/关联/因果 ID、主体代次、`observedAt`、单调 `deltaMs` 及首条/缺口基线、`durationMs`、`expiresAt`、`seq`；事实、用户、工具、推断分轨。单轮 DAG 节点/扇出 ≤8、队列 ≤32、并发 ≤4、段间 `loopBack` 1..5。等待外部/审批释放槽；断档取快照；控制与副作用不静默丢失。
- R-5 / R-6：八项编译、两档 DSH 原生权限、目录与信任域、立即急停优先于语义。只用公开接缝，不改原生会话 UI。输出已验证行为、证据 ID、未验项和停止办法；不暴露私人原文，不用接口存在或测试替身冒充真实效果。

## 按需参考

- `references/control-plane-api.md`：工具及 HTTP 参数；有差异以当前受信宿主的公开契约为准。
- `references/canonical-contracts-v2.md` 与 `PORTABLE-SKILL.md`：与单文件便携构筑指南同源生成的 v2 全套规范、类型、公开 API、行为语境、可信主体通道、退行/持续/投机/Watchdog 契约。
- `references/node-and-channels.md`、`references/workspace-loop.md`、`references/pipeline-and-sessions.md`、`references/dsh-seams.md`：节点、GW、Session 与 DSH 接缝。
- `templates/component-cli-json.md`、`templates/component-js-module.md`、`templates/topology-hooks-example.json`、`templates/topology-channel-example.json`：仅作参考。先核对 GW 实控、已采纳表达和当前端口，再决定能否复用。

## 装机与 DSH 官方插件开发参考（创造模式 `dsh-doc`）

将本技能或 Amadeus 插件装入 DeepSeek Harness（DSH）宿主、编写/升级 Cordis 插件、配置 MCP 或调整 Agent Preset 时，**先查阅 DSH 官方最新源码与内置创造模式技能 `dsh-doc`**，不要凭记忆假设旧版本签名（本技能当前验证基线：`DSH 0.3.0-rc.4`）：

- **DSH 官方仓库**：[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)
- **创造模式内置插件开发技能（`dsh-doc`）**：[SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/SKILL.md)
  - [插件与 Bundle 开发流程（plugin-development.md）](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/plugin-development.md)
  - [宿主导出与配置（host-plugin.md）](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/host-plugin.md)
  - [前端 UI 与插槽注册（ui-plugin.md）](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/ui-plugin.md)
  - [Tool / Skill / Workflow 设计（tool-design.md）](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/tool-design.md)
- **Skills 子系统文档**：[docs/subsystems/skills.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md)
