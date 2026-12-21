# 图式编排核心算法与工作流（设计契约 v0.5）

**状态**：设计契约。

**变更记录｜2026-12-13（v0.5 定版｜Milestone 2 设计契约 + G0 五点评审修订）**：基于本机实查的 DSH `0.3.0-rc.1`（`app.asar`）五组公开接缝、《amadeus 类脑AGI调研（MemOS 2.0 + MemoryBear）》与设计评审五项修订，在完整保留 §1–§13、R-1–R-6、八项编译守卫与核心零任务专名的前提下，新增 §14（§14.1–§14.7）定版 Milestone 2 契约：
0. **顶层红线（The Bitter Lesson 原则）**：**绝不面向任务编程，只面向任务动态组织管线**；少造抽象层、只提供清晰好用的非阻塞工具原语、少写会随模型能力演进被淘汰的软约束——代码只守 R-1–R-6 不可替代的物理/安全机械边界，把策略与创造力还给模型 + 教程体《[Amadeus 管线与临时组件构筑指南](AMADEUS-PIPELINE-PLAYBOOK.md)》；
1. **§14.1 方式 A `amadeus-router` 正式 `@deepseek-ai/dsh-agent-preset` 契约**：在 `bundles/amadeus/cordis.patch.yml` 按 `standard.patch.yml` 精确挂载常规 DSH 会话优化生态（零 `leakedServices`）、经预设内 `dsh-skill-filesystem` 单层安全挂载 `amadeus-architecture` Skill 与构筑指南、并挂载 5s 前台阻塞护栏（`tools.guard` / `tools/execute`），只借底层会话优化、不退回单 ReAct 循环；
2. **§14.2 会话内面向任务自组织动态拓扑与非阻塞并行统筹契约（M2-G1）**：以极薄强 Schema 工具原语（`topology_list_components` / `topology_submit` / `topology_amend` / `topology_stop`）打通动态装配、八项机械编译、两档原生权限门、CAS 热切与模型/人类共享 `cancelAndDrain` 排干；并行统筹严禁新造复杂调度抽象层，阻塞/等待任务立即释放执行槽并投影至 `WorkspaceFrame`；
3. **§14.3 Amadeus 核心展示组件 `amadeus-display`（`output-channel`，M2-G2）**：确立展示投影内核与表面适配器解耦架构，首期版本自适应 `DshSidebarRightAdapter` 接入 DSH 原生右侧栏，支持 ComfyUI 拓扑网络、CUA 电脑操控同步视窗（多标签 + 保安监控式轮播）与完成报告三类核心视图；
4. **§14.4 长程可持续执行双形态契约（M2-G3）**：统一 **Goal 模式**（复用 `dsh-goal` + 阶段完成判据 + `DurableExecutionStore`）与 **持续运行管线**（围绕持久游标 Source 持续运行，**人类一键 R-5 急停最高优先级，同时允许模型通过同一 `topology_amend` / `topology_stop` 自主暂停、改道或停止排干并收 `control-applied` / `quiescent` 回执**，重启无损恢复）；
5. **§14.5 平等全渠道与 DSH 官方连接器（MCP）实时双向升级契约（M2-G4）**：基于 `ctx.mcpManager` + `mcp__<serverName>__*` 以持久游标 Source + `ChannelIn/ChannelOut` + `trustDomain` 升级飞书等官方连接器，并落盘 `studio-bridge.js` 具体拆解归位映射；
6. **§14.6 类脑多模态可扩展 Memory Harness 契约（M2-G5）**：引入对话记忆与 Agent Grounded Trace 双轨、确定性任务成败价值回填 `V(t) = γ·R + (1-γ)·V(t+1)`（Skill / Anti-Pattern / Trace）、Watchdog 3D 反思（时间/事实/逻辑）与选择性遗忘、`PHASE-Tree` 四层阻力递增角色状态（Moment / Session / Persona / Identity 可配置可变度）、轻量 EMU 情绪粒子、`trustDomain` 最小化共享，以及规范原件 + 版本化派生向量槽 `embeddingSlots[]`（M2-G5 首版默认本地部署 `EmbeddingGemma 2` 740M Apache 2.0 四模态统一嵌入 + 零 Docker 本地混合检索引擎）；
7. **§14.7 全局工作空间异步深度思考系统（System 2）与单一自我认知零矛盾护栏**：定义异步慢思考 `processing` 组件与 `basedOnFrameRevision` 机械冲突校验（M2-G1 落盘版本冲突守卫接缝，M2-G3/G5 落地完整慢思考组件），杜绝过期/冲突慢思考推理覆盖前台新决定或分裂出第二人格。

**变更记录｜2026-12-12（v0.4）**：面向终局归位同步权威契约（补齐既有 §4/§9 缺项，新增 §13）：
1. 明确三类独立组件（`input-channel` / `processing` / `output-channel`）与多实例目标绑定（`targetBinding`，如视觉 `camera / screen / window / region`）；
2. 明确显式组件直连热路径边（`Direct Typed Edge`）与 `GlobalWorkspace` 汇流边受同一机械守卫（八项编译、密钥禁跨边、CAS 排干）；
3. 明确平等全渠道标准信封（`ChannelIn / ChannelOut` + `trustDomain` 隐私分域投影）与现有 DSH 四档原生权限映射（`read-only`/`workspace-write`/`auto` → 档 1 稳健审批；`danger-full-access` → 档 2 高自治放行；R-5 物理红线全档强制）；
4. 明确 DSH `0.2.3` 原生常驻 Router（`inject`/`followup`/`steer`/`cancel` + `agent/assistant-stream`）、`dsh-superagent` 持久化单调 `seq` 事件管道（`cursor-gap`）与后端唯一 `Watchdog` 架构；
5. 明确四层可插拔全模态 Memory Harness 契约（M0–M3）及 5 族外部黑盒 Benchmark（BM-1～BM-5，核心零任务专名）。

**变更记录｜2026-12-04**：经负责人批准合入架构纠偏与 M1–M4 增量契约（K5–K8）：明确离散 MCP/Tool Call 与持续动态拓扑的二元边界（§1、§7.1 K5）；确立「热路径数据面直通 + 旁路模型无关小模型控制面」机制并禁止核心业务关键词正则分流（§3、§7.1 K6）；升级组件三端口契约（数据 / 策略调制控制 / 情境摘要）与语言/认知双在场约束（§4.1、§9 K7）；定位 M1 级联全双工默认拓扑与独立 Turn & Duplex Manager 语义（§8.2）；明确统一实时/事件通道契约、最小受众投影隔离与呈现层三分法（§9 K8）。既有 R-1～R-6 红线、八项编译守卫与原 GitHub 等价回归不删减。

**变更记录｜2026-11-04**：本次修订采用「单 run 有界 DAG ＋ 管线网络 ＋ 版本化复合子图」，新增可配置上限、显式端口导出、lineage 防自激、四角色、四类交互、独立 session、C1–C8 构造规则与取消范围。治理红线 R-1～R-6、三层职责、八项机械校验的数量、Kahn 激活、bounded waiting、busy、CAS-取消-排干的行为语义均不变。硬实时移出 v1 承诺范围。

**变更记录｜2026-11-19**：负责人在核心组件评审后回复「可以，开始吧」，首版先搭工作空间、思考接入、动态装配与 dsh 运行。合入批准的 K1–K4（§7、§8）及首版范围（§11）；不改变施工、宿主与验收权限。评审稿 [SHA-256 对应的原文](handoff/amadeus-core-components-design-review.md) 为 `9e6900f1277449aef456b73d891b423df46fe49a7d1bad935332d4090549636e`。

**状态边界**：本文全部新增类型、字段、操作名称和持久化记录均是「设计契约，非已实现」。不据本文声明任何宿主 API 已核实或 A/B/C 已通过；旧项目实现声明不是本工作区的实现证据。实现工程落点登记为 `app/`，M0 不创建该目录。

**术语**：PipelineIR 是一次 run 的管线定义；NetworkIR 是管线实例及跨 run 绑定的网络定义；run 是一次有限执行；lineage 是由一个获准根事件引出的 run 因果族。网络循环不等于 run 内循环。

**定位**：super-agent-evo 项目的内核设计文档；实现方以此为准，改进先改契约再过门，不实现契约外机制、不擅自改语义。
**行为语义出处（结构蒸馏，非简单复制）**：`amadeus/modules/loop/kernel/README.md`（既有有界 DAG / event-driven 等待 / busy 背压 / CAS-取消-排空机制），`amadeus/protocols/ATTENTION-BIDIRECTIONAL.md`（信封、三态、能力清单、unsupported 诚实契约），`amadeus/plans/global-workspace-engineering.md`（WorkspaceFrame、候选→竞争→广播→再整合、工程参数）。本文不声称这些机制在新项目已实现。
**公私边界**：本文是用户自有资产；不引用 super-agent 的内部实现，只以其文章思路为外层骨架参照。

---

## 1. 问题形式化

图式编排要解决的核问题是四句话：

1. **把多个能力插件的调用，组织成一张受控的有界图**——不是聊天记录，不是提示词里口头约定；
2. **让模型能提案图，但必须先过机械守卫的核验才能被执行**——语义规划与机械守卫严格分层（R-5）；
3. **图的运行是确定性状态机**——事件进、状态迁移出；模型不在运行核里，它只是图里的一种节点能力；
4. **每个动作有协议回执**——receive / applied / quiescent 三态分离，没支持的能力回 `unsupported`（R-1）。

四条反设计（明确不做）：

- 不做"模型在循环里自己话"的执行器（那是单 ReAct Loop，不是编排）；
- 不做模型轮询等待外部证据（事件驱动节点等信封，不刷寸、不睡模型）；
- 不做会话级全局广播私有原文（向发只投获准投影）；
- 不把停止/取消交给模型判断（机械守卫独立）。
- 不为离散、一次性外部工具操作强行重建组件拓扑（直接复用 DSH 原生 MCP / Tool Call）；不用硬编码业务关键词正则替代语义控制面判断。

## 2. 参数、配置与资源上限

以下均为设计契约，非已实现配置。

配置落点：本插件在 Cordis 配置中的 `orchestration` 对象。配置是唯一上限来源；组件声明和 IR 只能要求相同或更低的额度，不能自行提升配置或获得授权。额度存在不等于允许产生模型费用、外部作业或外发。

配置在编译时冻结为 `configRevision`。降低安全、权限或资源上限后，下一动作必须重检；已发模型请求保持原输入快照，但不因此保留已撤销权限。

**全部默认值为待人审候选，未批准前不得作为验收依据；配置是唯一上限来源，组件声明与 IR 只能收紧不能放宽。**

| 配置键（均位于 orchestration 下） | 默认值 | IR／运行落点 | 越界行为 |
|---|---:|---|---|
| limits.maxAtomicNodes | 8 | 单 run 展开后的原子节点数 | 拒绝编译 |
| limits.maxCompositeDepth | 2 | 根管线深度为0；第一次嵌套为1 | 拒绝编译 |
| limits.maxFanOut | 8 | 展开后的节点出边、实例出 binding | 拒绝编译 |
| limits.maxInputQueue | 32 | 节点输入及 binding.window | 声明超限拒编译；运行满队列返busy |
| limits.maxForegroundPending | 8 | 前台待通知 | 超限返busy，不假报投递成功 |
| limits.maxConcurrent | 4 | 同授权工作区总执行额度 | 不超额派发；等待节点占0 |
| limits.maxCandidates | 64 | 工作空间候选 | 超限拒收或返busy |
| limits.maxFocusItems | 4 | 工作空间焦点条数 | 超限拒绝配置／投影 |
| limits.maxFocusBytes | 8192（EAW-1 可配软焦 / 突发 24576；旧 4096 显式兼容） | 焦点工作区 UTF-8 字节（受总帧硬顶约束） | 超软焦自动重折叠；遵守用户显式旧限额 |
| limits.maxFrameBytes | 32768（EAW-1 软目标 / 突发 98304 / 绝对硬顶 131072；旧 16384 显式兼容） | 共同情境热帧 UTF-8 字节（统一生命周期回收 + 自动回缩） | 触发确定性生命周期回收与合并；超绝对硬顶普通新写入返 busy/deferred |
| limits.maxPeripheralItems | 8 | 外围摘要条数 | 超限拒绝提交，允许显式合并后重提 |
| limits.maxEnvelopeBytes | 16384 | 非原始媒体信封总字节（独立于弹性工作帧） | 超限拒收 |
| limits.maxControlPending | 8 | 独立控制队列 | 满则明确busy；发送者保留控制请求 |
| limits.maxLineageDepth | 8 | 根run深度0，跨binding加1 | 禁止开新run并返回明确拒绝原因 |
| limits.maxRunsPerLineage | 32 | 同一lineage累计创建run数，含已结束run | 禁止开新run |
| limits.maxActiveRuns | 32 | 工作区尚未终结的run，含waiting | 不准入新run，返busy |
| limits.maxActiveLineages | 32 | 工作区未结束的lineage | 不准入新根事件，返busy |
| limits.maxNetworkInstances | 16 | 一个NetworkIR的实例数 | 拒绝编译 |
| limits.maxNetworkBindings | 64 | 一个NetworkIR的binding数 | 拒绝编译 |
| limits.maxDedupKeysPerBinding | 1024 | binding去重记录容量 | 满则busy，不删除仍有效的键 |
| limits.maxExternalJobs | 4 | 已授权且尚未核实结束的外部作业 | 禁止提交额外作业 |
| timing.busyRereadMs | 25 | 未消费事件的有限重读间隔 | 非法值拒绝配置 |
| timing.maxBusyRetryMs | 10000 | 单次自动重读阶段 | 到期停止自动重读，保留未消费状态并报告 |
| timing.bindingDedupWindowMs | 86400000 | binding最低去重窗口 | 小于要求拒绝编译 |
| lifetimes.maxNetworkMs | 604800000 | 网络最长有效期，默认7天 | 超限拒绝编译／续期 |
| lifetimes.maxBindingMs | 604800000 | binding最长有效期 | 超限拒绝编译 |
| lifetimes.maxLineageMs | 604800000 | 根lineage绝对寿命 | 到期停止新run及新动作 |
| budgets.maxRunSteps | 128 | 单run声明总步数 | 超限拒绝编译 |
| budgets.maxRunWallMs | 60000 | 单run最长真实经过时间，含等待 | 超限拒绝编译；到期机械停止 |
| budgets.maxRunTokens | 65536 | 单run模型token总额度 | 超限拒绝编译／新调用 |
| budgets.maxLineageSteps | 4096 | lineage累计步数 | 禁止新动作及新run |
| budgets.maxLineageTokens | 1048576 | lineage累计token | 禁止新模型调用及新run |

以上新增默认值均须通过本次设计评审才生效，不宣称已经批准。

所有计数为非负整数；容量、时间间隔、有效期必须为正且有限，禁止 Infinity。配置错误拒绝启动新活动，不自动截断 IR、丢节点、丢边或裁小预算。增加额度须重新授权、更新 `configRevision` 并重新编译。

长达数天的活动不要求单次调用持续数天：通常由短 run、持久外部作业身份和进度事件组成。确需同一 run 长期 waiting 时，必须显式批准更大的 `maxRunWallMs`、节点期限及 source TTL；默认 60 秒不被自动提升。

显式 polling 必须声明 `intervalMs` 和 `durationMs`；缺任一项拒绝挂接。停止 polling 不等于停止已提交的外部作业。

## 3. 设计总览：三层架构

```
┌─────────────── 语义规划层 ───────────────┐
│  模型（LLM）只产出 Plan JSON 候选         │  ← 不执行、不直接接触工具
└───────────────┬─────────────────────────┘
                │ schema_submit(plan)
                ▼
┌─────────────── 机械守卫·编译层 ──────────┐
│  静态校验（§5 八项）→ 可执行 Plan 或拒单  │  ← 不带智能；授权/类型/边界/预算
└───────────────┬─────────────────────────┘
                │ admit(planRevision)
                ▼
┌─────────────── 确定性运行层 ─────────────┐
│  Reducer 状态机：事件进、transition 出    │  ← 不含 LLM；节点能力才含
│  busy 背压 / 三态回执 / CAS-取消-排空     │
└─────────────────────────────────────────┘
```

三层职责一句话：**语义层会想、编译层敢拒、运行层算数**。

**数据面与控制面分离（K6 摘要）**：稳态运行时，已编译获准的热路径组件之间沿有界 `data` 边或 `MediaEdge` 直通流转，不强制逐帧经过大模型路由；由一个模型无关的轻量小模型控制面（`ControlPlanePlanner`，兼容低延迟云端 Flash 级模型与本机小模型，复杂开放任务允许按预算升级至大模型深思）常驻旁路监听 `WorkspaceFrame` 与高优先级事件，**仅在情境变化时**提出拓扑变更 Patch 或 DSH Session 协同策略，全部补丁经 Compiler 八项机械守卫与 CAS 真实排干后热切换生效。

## 4. Schema IR（图的中间表示）

### 4.1 数据结构

本小节全部类型是设计契约，非已实现。这里只定义数据，不定义未核实的宿主方法。

**身份与版本**

- id/nodeId/instanceId/port 名采用非空稳定标识；路径段禁止“/”和“~”，避免 nodePath 歧义。
- version 是不可变内容版本；引用必须固定 `id + version`，禁止 latest 和范围引用。
- revision 是同一授权主体、同一制品 id 的单调提交修订；初次为1，后续必须等于现值加1。
- planRevision 由编译准入记录确定；networkRevision 由网络准入记录确定；runRevision 只由 Reducer 的 CAS 改变；frameRevision 只由 Workspace 改变。四个修订域不得互相比大小。
- createdBy 只表示 model/user/config 来源，不是授权主体。principalId 只能由受信宿主调用上下文取得，不能由模型载荷签发。

**预算**

```text
Budget = {
  maxSteps: integer,
  maxWallMs: integer,
  maxTokens: integer
}

LineageBudget = {
  maxDepth: integer,
  maxRuns: integer,
  maxSteps: integer,
  maxWallMs: integer,
  maxTokens: integer,
  maxExternalJobs: integer
}

NetworkBudget = {
  maxActiveRuns: integer,
  maxActiveLineages: integer,
  maxSteps: integer,
  maxWallMs: integer,
  maxTokens: integer,
  maxExternalJobs: integer
}
```

预算必须显式、有限且不超过配置与实际授权。非模型节点 maxTokens 可为0。

**端口与段内边**

```text
PortDecl = {
  name,
  eventType,
  schema,
  maxPayloadBytes,
  required,
  purpose: "observe" | "dispatch" | "consume",  // 输入端口必填；输出端口不填
  classification,                            // 来源数据分类，不是授权
  sourceId?                                  // 仅真实来源声明可填
}

PortRef = { nodeId, port }

Edge = {
  relation: "data",
  from: PortRef,
  to: PortRef,
  window
}

PortExport = {
  direction: "in" | "out",
  port,                                      // PipelineIR公开端口名
  nodeId,
  nodePort                                   // 内部直接子节点端口名
}
```

**段与节点**

```text
PipelineIR = {
  id,
  version,
  revision,
  createdBy: "model" | "user" | "config",
  expiresAt,
  nodes: NodeIR[],
  edges: Edge[],
  portsIn: PortDecl[],
  portsOut: PortDecl[],
  exports: PortExport[],
  workspaceRelations: WorkspaceRelation[],
  sessionRelations: SessionRelation[],
  budget: Budget
}

NodeIR = {
  nodeId,
  kind: "atomic" | "pipeline",
  capabilityId?,                             // atomic恰有此字段
  pipelineRef?: { id, version },              // pipeline恰有此字段
  inputs: PortDecl[],
  outputs: PortDecl[],
  activation: "finite" | "event-driven",
  sourceBinding?: {
    sourceId,
    keyFields[],
    ttlMs,
    mode: "resume"
  },
  budget: Budget,
  retry: { maxAttempts, backoffMs } | null,
  revision
}
```

`kind` 是结构轴（atomic/pipeline）；`activation` 是等待轴（finite/event-driven），两者不可混用。组件类别另由组件声明给出，不从 kind 猜测。

atomic 节点的 capabilityId 必须来自受信组件声明；pipeline 节点的 pipelineRef 必须指向可见的固定版本 PipelineIR，且不得同时填写 capabilityId。复合节点的 inputs/outputs 必须等于所引用管线的公开端口，不隐式添加端口。

sourceBinding 只恢复该 run 内已登记的 waiting 节点，不开启新 run。

**网与段间绑定**

```text
PipelineInstance = {
  instanceId,
  pipelineRef: { id, version },
  enabled,
  entryPolicy: {
    maxPendingRuns,
    maxConcurrentRuns
  }
}

Binding = {
  bindingId,
  relation: "channel",
  purpose: "observe" | "dispatch" | "consume",
  from: { instanceId, port },
  to: { instanceId, port },
  match,
  dedupKey,
  window,
  dedupWindowMs,
  expiresAt,
  lineageBudget: LineageBudget
}

SourceIngress = {
  ingressId,
  sourceId,
  to: { instanceId, port },
  match,
  dedupKey,
  window,
  expiresAt,
  lineageBudget: LineageBudget
}

NetworkIR = {
  id,
  version,
  revision,
  createdBy: "model" | "user" | "config",
  expiresAt,
  instances: PipelineInstance[],
  bindings: Binding[],
  sourceIngresses: SourceIngress[],
  workspaceRelations: WorkspaceRelation[],
  sessionRelations: SessionRelation[],
  budget: NetworkBudget
}
```

Binding 把源实例公开出端口的事件送到目标实例公开入端口，目标因此开一个新 run；它不是当前 run 内 Edge，也不是恢复旧 run 的 sourceBinding。

SourceIngress 把真实外部来源接到网络入口。它与 Binding 使用相同的类型、去重、背压及 lineage 准入要求，但不是管线之间的边。

`Edge` 是段内 data 关系；`Binding` 是段间 channel 关系；`SourceIngress` 是外部来源入口。三者不复用。

match 只允许声明字段上的 eq、in、数值范围及有限 AND 组合；禁止代码、脚本、正则执行器或任意函数。dedupKey 是已声明标量字段路径的有序列表，不是可执行表达式。

**工作空间与 session 关系**

```text
NodeEndpoint = {
  instanceId?,                               // NetworkIR内必填；段内省略
  nodePath                                    // 相对当前管线的明确原子节点路径
}

WorkspaceRelation = {
  relationId,
  relation: "workspace",
  node: NodeEndpoint,
  readScope: {
    subjectId,
    taskScope,
    fields[],
    maxBytes
  },
  writeCandidate: {
    kinds[],
    fields[],
    maxBytes
  },
  expiresAt
}

SessionRelation = {
  relationId,
  relation: "session",
  from: NodeEndpoint,
  to:
    NodeEndpoint
    | { sessionId, generation },              // 已绑定且获准的外部原生session
  messageKinds[],
  fields[],
  maxPayloadBytes,
  maxMessages,
  maxHops,
  ttlMs,
  delivery: "inject" | "steer" | "followup"
}
```

SessionRelation 描述获准的消息关系，不直接授予宿主调用权。实际操作只有经目标宿主公开接口核实后才能适配。

跨 run 目标必须在发送时明确 recipientRunId 和 recipientGeneration，且落在已编译关系内。不得用“任意活跃 session”或模糊匹配选择接收者。

session 消息不能增加节点、创建 binding、开启 run 或隐式完成依赖。审批请求只是请求，不是批准；未经核实的批准入口返回 unsupported，不由聊天文本授予权限。

**信封、lineage 与回执**

```text
Envelope = {
  protocolVersion,
  kind,
  messageId,
  originEventId,
  correlationId,
  causationId: string | null,
  principalId,                               // 受信绑定，非消息自授
  participantId,
  generation,
  recipientId,
  recipientGeneration,
  sessionId: string | null,
  recipientSessionId: string | null,
  personaId: string | null,
  subjectId,
  networkId: string | null,
  networkRevision: integer | null,
  runId,
  recipientRunId: string | null,
  nodePath: string | null,
  planRevision,
  runRevision,
  frameRevision,
  sourceId: string | null,
  sourceKey: string | null,
  bindingId: string | null,
  lineage: {
    rootId,
    parentRunId: string | null,
    depth
  },
  occurredAt,
  recordedAt,
  expiresAt,
  provenance: "fact" | "user" | "tool" | "inference",
  evidenceIds[],
  projectionId: string | null,
  payload,
  receiptKind?
}

Receipt = {
  receiptId,
  requestMessageId,
  targetRunId,
  nodePath: string | null,
  planRevision,
  runRevision,
  frameRevision,
  recipientId,
  receiptKind:
    "receive" | "control-applied" | "quiescent"
    | "busy" | "cursor-gap" | "unsupported",
  error: { code, reason, retryable } | null,
  externalEffects[]
}
```

没有真实 session/persona 归属的来源填 null，不制造身份。与旧参与契约映射时：taskId 对应 runId，taskRevision 对应 runRevision，situationRevision 对应 frameRevision；映射只在显式协议适配器进行，不混比较修订域。

receive、control-applied、quiescent 语义不变。推荐将 receive 作为本契约规范拼写；旧 received/applied 只由声明版本的兼容适配器转换，禁止在核心混用。此命名规范需随 M0 人审批准。

externalEffects 明确记录已提交副作用的已知状态；quiescent 不证明已撤销这些副作用。

**编译产物及持久记录**

```text
CompiledPipeline = {
  pipelineId,
  pipelineVersion,
  planRevision,
  configRevision,
  catalogDigest,
  grantRevision,
  projectionDecisionIds[],
  flatNodes[],                               // 只含原子节点
  flatEdges[],
  exportMap[],
  workspaceRelations[],
  sessionRelations[],
  budget
}

CompiledNetwork = {
  networkId,
  networkVersion,
  networkRevision,
  instances[],                               // 固定CompiledPipeline引用
  bindings[],
  sourceIngresses[],
  workspaceRelations[],
  sessionRelations[],
  budget
}
```

RunRecord 保留 runId、实例、固定编译产物、runRevision、节点状态、等待令牌、预算、lineage 和取消状态；LineageRecord 保留根事件、累计 run 数、预算预约/实际消耗和关闭标志。

编译后节点身份为 `(runId, nodePath)`。nodePath 采用：

```text
instancePath/nodeId
```

其中 instancePath 由根 instanceId 及复合节点 id 依次组成，例如 `I/c1/c2/n`。直接执行管线时使用一个固定根实例 id。标识和版本不变时 nodePath 不变；attemptId 区分重试，不改 nodePath。

同一 run/nodePath 的 LLM 节点拥有自己的原生 dsh session；其他节点和 Assembler session 不能读它的历史。共享输入只能是带来源信封和 Workspace 批准的最小投影。

计划、网络、run 和 lineage 记录复用同一插件 SQLite 持久机制；session 历史仍归 dsh 宿主持久化，不复制为第二套会话库。

**构造规则 C1–C8（本次新增入契约）**

```text
C1 作用覆盖：所需作用有组件声明覆盖；端口语义类型及数据约束兼容；授权与工作空间允许的投影范围成立
   → 生成候选连接；必须输入全部满足，可选输入默认不连；任一条件失败则不加边。
C2 观察订阅：已选端口用途＝observe，生产端声明可发布所需事件，任务要求观察次数/期限明确
   → 加订阅关系；没有观察要求不加。
C3 启动分派：已选端口用途＝dispatch，任务参数兼容，执行及独立 session 配额获准
   → 加分派关系；配额或授权不足不加。
C4 消费直通：已选端口用途＝consume，生产端数据兼容，目标已绑定，投影范围有效
   → 加直通关系；不得自动扩大接收者或字段范围。
C5 顺序与重叠：先后关系只约束必要依赖；重复激活必须经跨 run 事件或等待边表达，须有停止条件及有限预算
   → 无依赖且获准重叠的分支可并发；run 内不得出现静态环（受 D4 两级图约束）；拒绝同步递归或无界循环。
C6 时效与控制：声明的处理、排队、投影最差时延之和满足期限；负载不超过服务与队列额度；取消、排干及独立控制额度齐备
   → 准入对应的软实时要求；缺可核依据不得宣称硬时延上界（v1 不承诺硬实时）；不靠模型承诺。
C7 长期执行：活动寿命超过单次调用期限，且声明支持持久身份、恢复核对与副作用去重
   → 构造持久绑定＋有界执行段＋等待；否则拒绝长期可靠执行要求。
C8 唯一解：多个图均满足上述约束
   → 先取节点数最少，再按稳定组件/端口标识排序取唯一解；无解明确拒配。
```

C1–C8 为本次新增入契约的构造规则，条文来源为规划会话；落盘以前不构成既有前置，不得被引作「已认可」。

### 4.2 类型化端口、binding 与显式导出

以下规则全部机械可判定，不由模型宣称兼容。

1. 每个端口必须声明 eventType、schema、字节上限和数据分类。输入端口同时声明唯一 purpose；用途不明确拒绝编译。
2. schema 首版只允许：标量类型、const/enum、数值范围、长度有界字符串/数组、有限对象字段、required 及 `additionalProperties:false`。禁止递归 schema、任意执行表达式和未支持的 schema 关键字。
3. data Edge 只连接同一次 run 的输出端口与输入端口。每个必需输入必须有且仅有一个明确生产者；多输入通过多个不同端口表达，不能隐式“最后一个写入胜出”。
4. channel Binding 只连接源实例 portsOut 与目标实例 portsIn。eventType 必须一致；match 使用的字段必须存在且类型匹配。生产端声明的输出 schema 必须是消费端输入 schema 的子集。
5. schema 包含检查按有限结构逐项进行：消费者必需字段必须由生产者保证；生产者可能字段不得超出消费者允许字段；enum 集合、范围、数组界和嵌套字段递归检查。**无法证明包含关系即拒绝，不采信模型解释。**
6. 输出 schema 在源节点产出时验证；工作空间投影之后按实际投影 schema 再次验证；binding 入账及目标 run 准入时再验目标端口。任何位置失败均不得开启目标 run。
7. dedupKey 由已声明字段组合；缺键、类型错误或不能稳定规范化时拒收。去重按 `(networkId, networkRevision, bindingId, lineageRootId, dedupKey)` 持久记录。
8. 同一 binding 去重窗口内，重复事件至多创建一个目标 run。仍有效的 lineage 根事件记录不得因短去重窗结束被删除后重新当成新根。
9. window 不得大于 `maxInputQueue`。消费成功并持久提交之后才推进游标；满队列返回 busy 及原游标，不伪报消费成功。
10. 子图 portsIn/portsOut 必须通过 exports 逐个映射到内部直接子节点端口。方向、名称、schema 和字节上限必须匹配；**未导出即不可连接**。
11. 一个导出对应一个明确内部端口。需 fan-out 时在图内显式画多个 Edge；禁止通配导出、同名提升、自动聚合或跨多层隐式引用。
12. 复合节点的外部端口按导出表递归解析到原子端点。Compiler 保存可反查 exportMap；Reducer 不在运行时解析 pipelineRef。
13. `secret:true` 不得跨 Edge、Binding、SourceIngress、子图导出、workspace 或 session 关系；凭据只能由组件方本地装配，不能进入信封、日志或模型输入。
14. 任何 LLM session 的输入在 schema 兼容之外，必须有目标主体、字段范围、有效期和 generation 均匹配的工作空间投影许可；**类型兼容不等于允许披露**。

### 4.3 图形态与网络防自激

1. PipelineIR 表示一次 run，段内永远是 DAG。Compiler 对声明图和完全展开后的图分别做 Kahn 拓扑检查；任一有环整单拒绝。
2. 复合引用依赖也必须无环。嵌套深度不超过配置；同一复合版本可被多个节点实例化，每个实例独立计算 nodePath 与节点数。
3. NetworkIR 允许任意有向形态，包括 A→B→A 和双向互订阅，但实例数、binding 数及 fan-out 仍受配置上限约束。
4. 网络 binding 事件只开启新 run，不能向原 run 插入回边。run 内等待恢复仍使用 sourceBinding 及等待令牌，两者不得混用。
5. 根 lineage 只能由获准的外部 SourceIngress 事件或获准人工启动建立；组件、模型及内部反馈不能把后代事件改写成新根以刷新预算。
6. 根 run 的 lineage.depth 为0；每次跨 Binding 开 run 时 depth 加1。data、workspace 和 session 传递保留既有 rootId 及因果来源，不重置预算。
7. 新 run 准入同时检查：
   - depth 不超过 `maxLineageDepth`；
   - 同 lineage 累计 run 数不超过 `maxRunsPerLineage`；
   - lineage 剩余额度足以预约目标 run；
   - binding 去重键未消费；
   - binding、network、lineage、事件均未过期或关闭。

   任一失败禁止新 run，并返回具体原因。
8. lineage 计数、预算预约、去重消费和目标 run 创建必须在同一短事务中提交。崩溃后重复接收不得多开 run。
9. A→B→A 产生新输出、换 messageId 也不能绕过深度或预算限制。达到限制时明确停止该次传播；不靠模型判断“是否自激”。
10. lineage 关闭、撤权、到期或显式级联取消后，不准入该 lineage 的新 run。旧事件不能凭新网络修订复活已关闭的 lineage。
11. 网络监听具有有限有效期；启动后保留实例及 binding 身份，不按每个事件重建网络。续期须重新授权、编译及 CAS，不无限自动续租。
12. 每节点至多一个 in-flight。waiting-external 占执行额度0，但仍占 active run 名额和已提交外部作业额度。
13. session 消息不是拓扑激活边；需要新 run 或恢复等待时，必须另有获准 channel/source 声明和 Reducer 事件，不能以直接消息暗藏执行循环。

## 5. 编译器校验：仍为八项

Compiler 不理解业务语义、不调用模型、不执行能力。它读取冻结的声明、配置、授权和 Workspace 投影许可，完成展开、逐项检查及机械 CAS 准入；拒单汇总全部可定位原因。

1. **存在性**
   capabilityId、pipelineRef@version、sourceId 均存在、可见且可用；端口、实例、明确 session 对端及参与者声明存在。
   当前原子提交包内的 PipelineIR 可以供同包 NetworkIR 引用，但包内所有制品必须一起校验、一起提交；失败不留下部分可见版本。
   缺能力或公共宿主适配未核实，不以内部导入补齐。

2. **拓扑性**
   段内及展开后 DAG 无环；复合引用无环；节点和实例 fan-out 不超过配置。
   NetworkIR 不做“无环”限制，但每个 binding 必须具备有限 lineage 约束；拒绝能创建新 run 却没有 lineage 限制的关系。
   四类关系必须明确；session 关系不能成为隐藏的节点激活边。

3. **类型性**
   data Edge 与 channel Binding 分别按 §4.2 检查 eventType、schema、必需输入、端口用途、match 及导出方向。
   workspace 和 session 载荷按其声明 schema、字段范围及目标输入校验。
   输出验证、投影后验证、binding 消费验证的位置必须全部有真实消费者，不以登记字段替代。

4. **边界性**
   单 run 展开后原子节点数、复合深度、队列/window、网络实例/binding、active run、信封字节、lineage 深度及累计 run 上限均不超配置。
   nodePath、身份、generation、来源、修订、时间及因果字段完整；未知字段或不能判断的声明拒绝。
   不自动截断图、载荷、导出或预算。

5. **预算性**
   对展开后的原子节点，Σ budget 分别在 steps、wall、tokens 三轴不超过 PipelineIR.budget，且不超过授权和配置。
   wall 的声明预算采用保守求和准入；实际 run 仍以真实经过时间和绝对截止计时。并发缩短实测时间不抵消声明超额。
   复合节点预算是子图包络：Σ其叶节点预算不超过包络；计算上级总额时只计叶节点，不再把包络重复相加。
   每个 binding 的 lineageBudget 单列检查，不能从 planBudget 推导“无限后代额度”；实际有效额度取父 lineage 剩余、binding 上限、network 剩余和授权的交集。
   重试包含在预算内；外部作业额度单独核算，waiting 不释放它。

6. **授权性**
   使用受信 principalId，而不是 createdBy 或消息自报身份。
   校验 capability、source、pipeline 提交、network 创建/修订/销毁、workspace 读域及候选写域、session 对端×作用域×消息类型的权限。
   Workspace 在编译前对候选接收者/字段/受众出具版本化投影许可；拒绝的必需关系导致整单拒配，不连上投空。
   授权快照 CAS 与制品修订 CAS 均须匹配；旧授权版本或旧 expectedRevision 不得部分应用。

7. **凭据性**
   `secret:true` 不跨任何 Edge、Binding、SourceIngress、子图端口、workspace 或 session 关系。
   schema 输出验证、投影与真实能力方的运行检查共同约束；静态 secret 标记不能宣称提供 OS 沙箱或抵御任意恶意同进程插件。
   私有原文不进入共享广播，模型隐藏推理不作为共享载荷。

8. **时效性**
   expiresAt 晚于编译时刻，source/binding/network/投影许可及证据均有效。
   revision 必须严格递增；固定 version 不可用不同内容覆盖。
   入账和执行时再次检查事件 TTL、runRevision、planRevision、networkRevision 及参与者 generation；过期或陈旧数据不能覆盖当前状态。

**拒单与提交**

失败输出为 `{ok:false,reasons[]}`；每条包含校验项、IR 路径、原因和是否可重试。不能安全完成展开时，给出展开失败及被阻断检查；不伪造未执行检查结果。

通过输出为 `{ok:true,compiledArtifact,revision}`。Compiler 通过同一 Store 短事务提交制品和修订，**不执行 run**；Reducer 只有收到已准入制品才可启动。

**范围声明（硬实时）**

> 硬实时不在 v1 承诺范围。v1 只承诺软实时研究目标（阈值属 M1，待用户批准）；不承诺硬时延，不承诺供应商失联时不断流。任何装配不得宣称或接受未获独立核验的硬上界。

## 6. 确定性运行核

### 6.1 展开位置、状态与稳定引用

展开完全发生在 Compiler：
固定版本解析→复合引用检查→显式 exports 解析→叶节点展开→nodePath 重定位→扁平 DAG 与预算校验→保存 CompiledPipeline。

Reducer 只读取 flatNodes、flatEdges、exportMap 及已准入关系，不解析 pipelineRef、不运行另一层子图解释器。

节点状态为七态：
pending、ready、running、waiting-external、succeeded、failed、cancelled。

- pending：必要输入尚未全部满足。
- ready：输入满足、尚未取得执行额度。
- running：已取得额度且拥有一个 in-flight。
- waiting-external：等待带令牌的外部证据，释放执行额度。
- succeeded/failed/cancelled：本次节点执行终态。

同一 run 内对节点的回执、预算、等待、取消及排干都使用 `(runId,nodePath)`。重试使用 attemptId，不能因重试改变 nodePath 或生成新预算。

### 6.2 事件处理与副作用

Reducer 是同步状态迁移函数：读取固定状态和事件，产出新状态、回执及待执行 effect；不 await 模型、网络或工具。

| 事件 | 状态处理 | 提交后的动作 |
|---|---|---|
| run-admit | 检查固定制品、授权/投影许可、lineage及额度，创建run | 排待激活节点 |
| dispatch | Kahn选输入齐备节点，按nodePath稳定排序，先预约额度 | 调用真实能力或原生session适配 |
| node-output | 验输出、修订、来源、投影许可及因果，提交有界输入 | 按flatEdges投递；公开出端口发binding事件 |
| binding-event | 验match、去重、期限、lineage和目标run预算 | 在同事务中消费键、预约预算、创建新run |
| external-evidence | 验source、等待令牌、generation、key及修订 | 仅恢复匹配waiting节点 |
| context/session-message | 验已编译关系、投影、目标和额度 | 下一合法边界投递；不创建隐藏节点或run |
| cancel/deadline/dispose | CAS写停止门、停止新派发与新投递 | 取消自有执行体并检查排干 |
| callback-settled | 递减自有在途计数，提交结果/拒绝事实 | 满足排干谓词才发quiescent |

Kahn 处理只依据已验证输入及状态，不依据模型对“完成”的自报。模型产出只是节点数据，须经声明 schema 及成功判据检查。

effect 复用既有持久队列机制；调用由宿主适配层执行。幂等调用键为 `(runId,nodePath,attemptId,effectId)`。崩溃后先核对已提交效果，不能盲重放写入、外发或 SSH 作业。

### 6.3 预算、背压与恢复

- 步数、token 及尝试消耗以稳定调用/结果标识入账一次；节点、复合包络、lineage、network 共享引用计量事实，不重复计费。
- 创建 run 先预约其最坏声明额度；完成后归还未使用预约，但不退回已发生消耗。binding 不能复制或刷新父预算。
- run 真实经过时间包含排队及 waiting；deadline 取 run 截止、节点截止、事件/source 期限、lineage 和 network 有效期的最早者。
- 外部作业凭持久 job 身份单独占额度；断连或本地 waiting 不能证明远程已结束。
- 输入先持久接受后确认；下游消费提交后才推进游标。队列满 busy 不等于 accepted。
- busy 只进行 25ms/最多 10 秒的有限重读；到期停止自动重读并报告，原事件保持未消费，发送者/来源仍持有恢复责任。禁止超时后静默 drop 或无限自动重试。
- 控制与媒体/普通数据使用独立额度；控制满时明确 busy，发送者保留同 requestMessageId。停止门不等待候选排名或模型注意。
- 恢复读取已持久游标、去重、预约、run 和 session 映射；先核对外部副作用，再恢复允许的节点。陈旧事件只拒绝或经新授权/修订重新评估，不无条件覆盖。

### 6.4 取消范围与三态

**推荐默认：`scope="run"`，只取消指定 run。** 不自动取消已经创建的同 lineage 其他 run；停止该 run 的新派发、输出和尚未提交的后代触发。

`scope="lineage"` 必须显式授权：
先 CAS 关闭该 rootId 的新 run 准入，再对该 lineage 内全部已有 run 逐个走同一取消路径。最大遍历数为 maxRunsPerLineage，深度为 maxLineageDepth；每个 run 只处理一次。已入账待创建的后代触发也受关闭门阻挡。

`scope="network"` 须具备网络销毁/停止权：
关闭网络准入、detach 所有 source/binding，取消网络拥有的 run 并排干；不擅自取消其他网络或无关用户会话。

每个控制请求：

1. 持久接收及 CAS 准入后发 receive，关联原 requestMessageId 和目标。
2. 停止门已生效、自有执行体的取消已在合法边界应用后发 control-applied。
3. 自有派发数、活跃执行数、已接回调数、待投递动作数均为0，来源/订阅停止新投递，才发 quiescent。

run 级回执只描述该 run；lineage/network 聚合 quiescent 要等全部目标的排干结果。失败、unsupported 或未知远程状态不能被折叠成成功。

quiescent 证明的是声明取消范围内的自有活动排干，不证明撤销已提交外部写入。要求停止远程作业时，须另有组件真实停止证据；不能以本地连接关闭替代。

### 6.5 session 隔离

每个 LLM processing 原子节点对应独立 dsh 原生 session，映射键为 `(runId,nodePath,executionGeneration)`。同一 waiting 节点恢复同一映射；不同节点和新 run 默认不复用历史。

Assembler/Router 的 session 也不与执行节点共用历史。禁止复制 parent transcript、共享可写上下文对象或让模型直接读取对端历史。

跨 session 只投已编译关系内的 Envelope 和 Workspace 最小投影；投递到下一合法边界，不热改已发模型请求。使用 inject/steer/followup 的实际签名和取消行为必须在目标宿主适配验收中核实；不能用 whenIdle 代替某条控制请求的三态回执。

这些机制是上下文隔离，**不是 OS 沙箱**。

## 7. 两个互不代权的接缝

### 7.1 装配器接缝

Assembler 只读取：
获准目标及结构化任务约束、受信组件目录的有界只读投影、Workspace 为 Assembler 生成的最小情境投影。

Assembler 产出 PipelineIR、NetworkIR 或补丁；不执行、不做权威校验、不写计划/run/Workspace 权威状态。

Router 是 Assembler 的一种实现：一个 dsh 原生 LLM session。Router 不是共享工作空间所有者，也不是原型 Ticket 分派器进入核心后的别名。

以下名称仅为设计接缝，非已核实 API：

- `schema_submit`：提交 PipelineIR 或原子版本包给 Compiler；
- `network_submit`：提交 NetworkIR 及其固定版本依赖给 Compiler；
- `schema_amend`：提交 pipeline/network/run 目标的补丁，必须带目标 id、expectedRevision 及完整重编译后的候选内容。

首版补丁只允许明确的节点/边/实例/binding/端口导出/预算/生命周期/workspace/session 关系替换；拒绝代码补丁和任意表达式。网络补丁必须走同一 Compiler 八项检查与网络 CAS，不新增未经核实的 network_amend 宿主 API。

正在运行的 run 固定使用准入制品。新网络修订只作用新 run；要改变既有 run 须显式 run 补丁、合法边界和 CAS。删除运行节点前先停止及排干，已完成副作用不被“重新入队”重放。

**确定性构造，不由模型自由决定拓扑**

冻结输入为结构化 TaskConstraints、catalogDigest、configRevision、grantRevision 及 Workspace 投影许可：

- TaskConstraints 明确所需作用/结果、必需端口、先后、重叠、观察/启动/消费用途、次数/寿命、期限及预算；
- 按 C1–C8 构造规则从受信组件声明生成候选关系；
- 同实例的数据依赖生成 data Edge；跨实例事件生成 channel Binding；工作空间和 session 交互另作显式关系；
- 选择满足要求的最少原子节点图，再按稳定组件/端口标识排序取唯一候选；
- 无候选只报告构造失败，不返回伪造的可执行计划；是否准入仍由 Compiler 独立判定。

LLM 可把目标整理成 TaskConstraints 或提出候选，但不能签发授权、添加任意连线或绕过确定性构造。**相同完整冻结输入得到相同拓扑**；自然语言归一结果变化是输入变化，须记录并可审计，不能冒称自由文本天然确定。

首版不新增语义目录检索服务：读取有界、可分页的宿主声明投影，按显式作用/端口字段筛选；这是 Cordis 注册信息的只读视图，不是第二套注册器。

**装配与代码准入（K1）**

装配器从当前可见、有权限的组件声明快照选定不可变 `id + version`，创建节点实例、固定版本复合子图和关系，而非生成可执行组件。模型只整理任务约束或提出候选；按 C1–C8 匹配明确的作用、类型、顺序/重叠、预算、可见域和期限，先取最少节点、再稳定排序选图。相同**完整冻结输入**得到相同拓扑；同一个自然语言目标不保证每次归一相同。没有完整合法图时，给出缺能力/端口/权限等原因并停，不能自动装依赖、执行脚本、加载模型生成代码或给工具扩大权限。新增组件代码由独立开发、审查和宿主准入提供；发布后以新声明快照进入下一次装配，不自动进入在途 run。

**目标快照与运行修订（K2）**

用既有受信 intake/Store 记录引用保存：稳定目标身份及自己的目标修订、源消息/证据、信任绑定的主体、归一后的 `TaskConstraints`、`catalogDigest`、`configRevision`、`grantRevision`、投影许可及其 frame 引用。此为设计记录，不是新增宿主 API；目标修订、计划、网络、run 和 frame 是不同的比较域。候选须追溯至一个确切快照；编译或 CAS 遇到旧基线则拒绝，不能部分应用。当目标、授权或证据变化：

- 新网络版本只接新 run；已准入 run 固定制品。新 frame 是情境变化，不等于已改计划，不会改写已发送的模型请求。
- 改在途 run 须提交针对 `runId + expectedRunRevision` 的候选，重新履行八项检查及当前授权。未获准不写目标 run；撤权或显式停止由机械守卫立即阻止后续危险 effect，不能等模型规划。
- 守卫为受影响节点停止新派发、撤销旧等待令牌、按已有取消/排干路径处置在途调用；应用前要核对实际进度和外部 effect。未受影响的独立获准工作可以继续；未完成且能证明仍有效的节点才能继承状态。不能证明安全继承、排干失败或远程状态未知时，受影响范围停住，不强切换。旧代次回调可记载排干及外部效果事实，不可覆盖新状态或放行。
- 已完成效果保留账目，不重新入队；若新目标需要补偿或再次外发，要走该动作的单独授权及幂等判据。用原控制回执区分持久接受、在合法边界生效与确认排干；`quiescent` 不等于撤销副作用。

**离散工具调用与持续动态拓扑边界（K5）**

- **离散/一次性动作**（如单次抓网页、单次检索信息、单次文件或工具执行）：直接复用 DSH 原生 MCP / Tool Call 或在既有/新建 DSH Session 内执行并留档，不为此重构组件拓扑网络。
- **持续性实时交互或开放式多组件协同**（如全双工音视频通话、社交网站持久在线聊天、实时对弈/多专职组件协同观察）：实例化并动态演化有界 `NetworkIR` / `PipelineIR`。
- DSH 原生 Session 是工作执行与细节留档的合法路线（按情境辩证复用既有 Session 或新建隔离 Session，经 `SessionRelation` 表达），不是人机交互的唯一形态。

**旁路小模型控制面与反正则守则（K6）**

- `ControlPlanePlanner` 是语义规划层的常驻轻量旁路接口，保持模型无关（可挂接低延迟 Flash 级云端模型、本机小模型或离线测试桩；复杂开放规划可按预算升级大模型）。
- 控制面仅读取冻结的 `WorkspaceFrame` 最小投影、受信组件目录视图、已挂载 MCP 工具摘要与新到达的高优先级事件，输出结构化裁决：
  1. `keep-hot-path`：维持当前热路径直通，零拓扑扰动；
  2. `mcp-tool-direct`：离散单次操作，转交 DSH 原生 MCP / Session 路径，不触发拓扑重编；
  3. `topology-patch`：产出 `TaskConstraints` / `PipelineIR` / `NetworkIR` 补丁，送交 Compiler 八项校验与 CAS 真实排干热切换；
  4. `escalate-deep-think`：声明需要更高预算的大模型深思规划。
- **反正则守则**：禁止在调度核心用硬编码业务关键词正则（如站点名、人设词、工具名、业务动词）替代语义控制面做分流或吞掉工具调用；调度核心内的零模型确定性守卫**仅限 R-5 机械安全控制**（显式急停控件/止停指令、显式 1B 检查点取消、已知 ASR 幻觉串过滤、过期/旧代次/超限拦截）。
- 控制面热修订或卸载拓扑时，**必须等待受影响 run / `MediaEdge` 实际排干**后方可签发 `quiescent`；在途节点未结算前禁止同步伪造 `quiescent` 空回执。

### 7.2 工作空间接缝

Workspace 拥有 frameRevision、意图、活动摘要、候选、冲突、焦点和投影回执的唯一写入权。它不跑模型、不决定执行拓扑、不派发节点、不持有另一份 run 权威。

处理闭环：
状态/来源提交→机械过滤→候选竞争→按获准接收者最小投影→关联应用回执→结果再整合。

首版候选竞争用可判定字段：授权、时效、明确任务/意图关联、受信优先级、发生时间及稳定 id。语义解释由已准入 processing 能力产出候选；Workspace 不调用模型补全含糊字段，也不自动提高推断可信度。

冲突保留双方证据和来源；没有明确结构化冲突键时，不宣称自动理解任意自然语言矛盾。

编译前，Workspace 接收候选端点、字段、来源分类、目标 session 主体、外部受众、任务范围和期限，返回版本化投影许可或拒绝。它裁信息可见性，不替 Assembler 选边。必需关系被拒，Compiler 拒配当前候选，不允许“连上投空”。

运行时投影必须同时满足编译许可与当前授权；可收窄，不可静默扩宽。撤权立即封锁后续危险动作与投递；扩大范围须重新编译。旧 frame 不能覆盖新 frame，新情境只能在合法请求边界进入已发模型工作的后续步骤。

所有跨 session 输入均关联 messageId、recipientId、frameRevision 及 projectionId。私有原文、凭据及隐藏模型推理不广播；原始媒体由组件方持有，必要消费使用面向特定获准接收者的受限引用。

Workspace 持久状态仍使用本插件 Store，不复制 dsh 会话历史。**Assembler 没有写 Workspace 的工具，processing 只能写 candidate。**

## 8. 端到端协议边界

外部来源先机械验证并提交受权事件；自然语言整理由正常的 Assembler/processing 模型工作完成，不在 intake 里 await 模型。

Assembler 读取冻结目标、组件声明和 Workspace 投影，交 PipelineIR/NetworkIR；Compiler 展开并执行八项全检查；通过后保存固定编译制品，Reducer 才准入 run。

run 内沿 flatEdges 前进；公开出端口事件经 Binding 机械准入开启目标新 run；等待证据只能恢复已登记 waiting 节点。两者均受去重、预算、时效、授权及 lineage 限制。

进度、结果、拒绝和控制回执回到 Workspace 进行候选竞争、投影及再整合，不进入所有 session 的共享历史。控制不经过模型投票。

网络结束、取消、到期或卸载关闭新 run 准入并处理自有活动；没有排干证据不发 quiescent，不把断连当远程成功/失败/已停止。

### 8.1 根事件、段间激活与等待恢复（K3）

输入组件拥有来源适配、事件生产和恢复游标责任，显式在图里占槽；Runner/Store 持有准入、去重和消费提交的权威状态。不另造图外的“固定任务路由”。

| 收到的事实 | 目标与结果 |
|---|---|
| 已授权外部根事件，匹配有版本的 `SourceIngress` | 绑定必须通过公开端口明确落到该实例图内、同一真实来源的输入槽位。机械校验来源、权限、游标、类型、时效、去重与预算，在同一事务建立根 lineage 和首个 run；输入槽位消费已接收信封，不再隐藏一次源调用。获准的显式人工启动是原契约另一路根准入。 |
| 已准入组件通过 `channel` Binding 发出有效事件 | 创建同一 lineage 的目标新 run，增加 depth，预约既有额度。组件完成事件不是新外部根。 |
| 匹配 `sourceBinding` 的外部证据 | 只恢复明确的 waiting 节点；校验 run、节点、令牌、来源键、当前代次及修订。令牌过期、撤销、重复或目标不符则不恢复，更不能回退成启动。 |
| Workspace 投影或原生会话消息 | 只更新获准情境或投递，不能当 `SourceIngress`、`Binding` 或等待恢复。若业务确需派发，必须有另行编译和授权的真实入口或关系。 |

权限、去重、额度不成立则明确拒绝/`busy`，不推进未消费游标，超出约定的有限重读即停。退出时关闭所属入口、退订并排干；不能把退出事件悄悄变成新根。一个事件若要满足多个明示关系，必须在编译处明确区分分派对象与动作；不能拿一个未匹配的等待信封误开任意其他 run。

### 8.2 固定前台与动态后台（K4）

固定前台是**由获准配置定义、绑定到一个交互身份/代次的稳定网络版本**，不是无限运行的 DAG 或每说一句就重装。沿用有期限的 NetworkIR：每一段运行有界，明确关闭、续期须重查权限、编译和 CAS，不无限自动续租。可声明稳定的接收、处理、发言与机械控制关系；文本、音频、图像存在时仍是普通已注册的组件和不同类型端口。后台由目标另起动态图，不能改写前台拓扑、占用前台原生会话历史或直接抢写输出。改变前台结构须独立准入新版本，经合法边界排干旧绑定；限制影响范围，不偷偷停止其他后台或用户会话。

两边以同一授权范围的 WorkspaceFrame 对齐意图：前台提交用户意图/约束，后台提交进展、结果、阻塞和外部效果证据；候选先过机械过滤，再按既有可判定规则竞争，向获准接收者投最小信息，关联应用回执并再整合。向用户回报经过前台唯一输出协调，忙时合并普通进展，重要控制另有通道且不靠候选排名或模型注意。若后台结果需要激活新的前台段，使用已编译的 `channel` 等合法激活路径，不能以投影或会话消息伪装激活。

前台有已授权的执行入口与保留配额；后台等待释放执行槽但保留 run 和未结束外部作业额度，两边不得超共享上限。前台断连时只继续范围和权限仍有效的后台工作；回到前台先核代次、游标与允许的投影，不传过期数据，不无条件重放工具或发言。供应商只有一路、媒体不支持并发、宿主缺打断接缝时，实际能力只能记串行或 `unsupported`，不声称实时。全双工时输入、输出和背景仍按获准的通道并行；普通话语在下一边界应用，重要插话可在支持时取消旧输出/请求并排干，再按新快照继续；停止先关闭相关动作入口，不能热改在途模型，不承诺硬实时。

**M1 默认级联全双工拓扑与独立 Turn & Duplex Manager 语义**

- 级联全双工（`mic-in → VAD/AEC → 流式 ASR → Turn & Duplex Manager → 分句流式语言生成 → 流式 TTS → speaker/口型`）是 M1 在当前模型条件下选定的默认稳定前台 `NetworkIR` 拓扑，核心不锁死语音范式，后续可凭三类组件契约平滑替换为端到端多模态组件。
- 独立的 **Turn & Duplex Manager** 组件作为前台话轮与双工仲裁槽位，承担五项可测语义：
  1. **语义端点判别**：区分停顿思考与话轮结束，减少误截断；
  2. **听众附和 Soft-Duck**：播报期间检测到短附和时优先柔和压低播放音量而不立刻硬取消，确认纯附和后平滑恢复音量；
  3. **真打断排干与已播前缀回写**：确认实质插话或显式急停后立即推进代次、排干在途生成/TTS/播放，并依据播放端回报将**实际已播文本前缀 + `[被打断]`** 写回对话历史（禁止未播生成文本污染后续上下文；若播放器仅能按句粒估算，须明确记录估算精度边界）；
  4. **耗时操作口语过门**：后台异步任务启动时触发简短口语确认而不阻塞下一条用户指令，语音通道只说短句口语、不朗读 Markdown 或长列表；
  5. **多源事件驱动的主动拟人聊天门控**：仅由视觉/屏幕观察变化、自然对话留白、后台高价值事件产生发言候选，经冷却阀（`cooldownMs`）、用户说话占用检查与打扰预算裁决后放行，禁止机械倒计时催聊。

## 9. 组件与插件编写规范

本节声明均是设计契约，非已发布 SDK。plugin 是打包载体；同一包可贡献多个组件，但每个组件必须独立分类、声明和验收。

### 三类独立声明

所有组件声明共同包含：
componentId/version、category、capabilityId、公开端口/schema/字节界、数据分类、预算、context/receipt 及可支持控制、队列与输出读取、setup/dispose、真实适配入口、不支持项、证据及有效期。

category 只能是：

- **input-channel**：承接事件/消息/订阅源；声明 sourceId、事件供应方式、稳定去重键/游标、寿命及 event 或显式有界 polling。
- **processing**：执行能力/节点逻辑；声明是否 LLM、finite/event-driven、结果/失败判据、允许工具及恢复/取消能力。LLM 节点必须独立原生 session。
- **output-channel**：向外部环境投递；声明目标/受众类型、输入 schema、授权、幂等、忙/失败/回执及排干。不能以“记录日志”代替实际所需输出能力。

三类都是图节点槽位。输入组件不是固定入口例外，输出组件不是固定返回原来源的例外。

`speaker` 是 output-channel；可声明并产出 `playback.completed` 事件，供网络 binding 消费。发出完成事件不改变它的组件类别，不再称它为输入事件源。

### 组件三端口契约与双在场规则（K7）

高速专职组件（如实时对弈算法、流式感官处理）走热路径直通的同时不得沦为失控黑盒；除标准数据端口外，组件声明支持以下三端口契约：

1. **数据端口（Data Ports）**：常规 `inputs`/`outputs` 类型化端口，走有界 `data` 边或 `MediaEdge`。
2. **控制/策略调制端口（Policy Modulation Control Port）**：在 `ComponentControl` 中显式声明 `policyModulation?: { supported: boolean; schema?: Schema; maxPayloadBytes?: number }`。支持调制时，在场认知组件可在授权边界内下发结构化策略约束（例如实时对弈中调整策略倾向），目标组件按 R-1 分别返回 `receive` / `control-applied` / `quiescent`；未声明支持的组件收到调制请求必须诚实返回 `unsupported`，禁止空成功回执。
3. **情境摘要端口（Situation Summary Port）**：可选声明 `situationSummary?: { eventType: Id; schema: Schema; classification: Id; maxPayloadBytes: number }`，向 Workspace 提交低带宽、带 `provenance` 与有效期的状态摘要，供全局情境竞争与认知组件决策。

**双在场硬规则**：
- **语言/人格在场**：凡跨任何外部通道（桌宠、社交网站、IM、通话）面向人类发言，必须经由语言组件从 `WorkspaceFrame` 获准最小投影与人格规则组织表达，杜绝切出主窗口后退化为机械客服。
- **认知在场**：专职组件运行期间，在场认知组件可读取其情境摘要并通过策略调制端口施加受权约束，同时语言组件可同步自然表达。

### 统一通道契约与呈现层三分法（K8）

- 底座向三类外围扩展（实时流式通道、事件消息通道、专职组件）提供统一的 Cordis 声明与生命周期契约；具体社交网站、视频通话、屏幕观察、日常消息/邮件/日程或 P2P 手机端均以独立 DSH Bundle 插件封装于外围插件工作区。
- **最小受众投影隔离**：按 `audienceScope × trustTier` 强制裁剪 `WorkspaceProjection`；私密本地工作区（代码、文件、私人邮件）默认不投影给外部公开/半公开社交通道；默认授权生成器不得为所有受众域自动全量放行；原始音视频与屏幕帧仅走有界 `MediaEdge`，推理结论须标注 `provenance: "inference"` 与 `confidence`。
- **呈现层三分法**：
  1. **桌宠/皮套输出通道**：承担情感、口型动作与日常陪伴感；
  2. **DSH 侧边栏动态呈现通道（Rich Presentation Channel）**：通过 DSH 原生 React Slot（禁止 iframe 嵌套）承载结构化交互、学习/工作行动界面与复杂确认看板；
  3. **DSH 会话视窗拓扑观察窗**：定位为可选只读可观测视图，不喧宾夺主。

### 四类关系与禁止旁路

data、channel、workspace、session 分别按 §4 声明、上图和编译。后面三类不要求经过 Router 模型，但仍经信封、投影、授权、预算、回执及同一活动链。

processing 不得直接向外广播、读对端 session 历史或私下创建 session/run。output-channel 实际外发由统一出站守卫调度，不能用组件封装绕开权限。

### 管线组件与版本

管线组件是带 portsIn/portsOut/exports 的固定版本 PipelineIR 打包：

- 必须列明所引用组件和子图版本，不使用 latest；
- 公开端口只能显式导出，内部端口不自动成为 SDK；
- Compiler 展开后按原子节点和嵌套深度计算，不把一个复合节点算成一份额度；
- 不内嵌授权、secret、共享历史或独立模型循环；
- 相同 id/version 不得替换内容，修改时发布新内容版本并重新准入；
- 所谓发布仅指本插件未来公共契约的版本化提供；本次不授权 npm/Git/外部发布。

### 真实行为义务

接收、控制生效、排干分别回执；不支持控制准确返回 unsupported。cancel/dispose 后停止新投递并排干已接回调；输出带来源、证据与有效期；断线恢复不盲重放副作用。

原 GitHub 能力、Thread 订阅、Ticket 分派和 delivered/read/report 语义保留在 GitHub 管线组件实例及等价回归中，不进入 problem-agnostic 核心。

即时语音的真实采音、识别、对话、合成、播放由三类组件装配验收，不把媒体业务加入核心。接口登记、mock 媒体、固定文本、手写图或源码字符串均不算真实装配成功。

## 10. 差异点与可证伪贡献（成果点在于哪）

| 对比项 | 常见编排（线性链/LangGraph类） | 本文机制 |
|---|---|---|
| 等待外部证据 | 模型轮询或阻塞 await | event-driven + waiting-external；不占执行额度 |
| 背压 | 无 / 由具体框架含混处理 | busy + cursor-gap 为契约状态，永不静默丢控制 |
| 停止语义 | async cancel 一把梭 | received/applied/quiescent 三态；CAS+修订 |
| 凭据 | 依赖工程自觉 | 编译期禁 secret 跨边（红线 mechanistic） |
| 语义-机械边界 | 混在一起 | 模型只产 IR；编译层 八项机械核验后才执行 |
| 全局状态 | 文件/DB 吐字 | WorkspaceFrame 版本化投影；焦点有界 |
| 图结构 | 只支持单图 DAG | run 内 DAG ＋ 段间 binding 网络 ＋ 编译期复合展开 |

评测：§7.1 合成负载做基线消融；加三态命中率、凭据触达次数、候选交付违规率、装配走通率四项；允许某格数字变差——机制是否起效看结果，不预设。

## 11. 切片顺序与门禁

先固定并可执行化 Phase 1 对照任务集，随后：
IR/八项编译/有限执行→事件与网络/来源/背压→复合展开→Assembler与完整Workspace→四类交互及隔离/恢复→两类真实装配及长期SSH验收。

每次只施工一个 feature 的一个 Group；每 Group 从协议到可读日志/真实观察可演示。切片中未实现的关系精确 unsupported，不宣称完整工作空间或 A/B/C 通过。

研究假设、章程、feature 规格必须先批准；每 Group 演示人审、feature 独立验收通过后才能继续。安装、模型费用、媒体、SSH、外发和发布必须另外具备实际授权。

### 首个可运行骨架的交付边界

首个骨架交付功能 Workspace 的最小闭环、dsh 原生思考接入、从获准目标和受信三类组件声明自主装配运行，以及目标版本 dsh 的现场加载与一条本地真实闭环。此阶段可以使用无外部副作用的本地组件样本，须实做输入、处理、输出并产生可核结果，不能用手写图、预填规划结果、空回执或仅 import 代替。

语音、全双工、前后台真实联动、原 GitHub 场景等价装配和长期 SSH 等完整验证后置，不从总体目标与 A/B/C 判据删除。首个骨架不宣称这些能力通过，也不缩减既有 Windows 安全复核、原完整六项或任何已审批基线。施工按受影响切片的三件套和人审另批；批准设计不开放 001 或真实宿主、模型费用、凭据与外部操作。

### 设计评审判据索引

本次获批设计的 D01–D06 判据及来源见[核心组件评审稿](handoff/amadeus-core-components-design-review.md#4-可验收的可见行为)。其证据要求按首版与后续完整验证分配到各自受影响切片；未运行项不得勾选。

## 12. 开放问题

1. 硬实时是否进入后续版本：当前移出 v1，需外部独立核验方与用户批准才可重启。
2. 成本门与完成时延门的具体百分比：属 M1，待用户签字。
3. 语音首响、IM 回应、停止延迟阈值：需部署与业务背景，属 M1 待批。
4. 竞争/广播取代直通策略后的预算竞争规则（后续阶段）。
5. 跨 run 图模板复用与 schema 版本仓（后续阶段）。
6. 媒体通道归属（属 channels/插件方，非编排核）。

---

## 13. 终局归位契约增补（2026-12-12）

本节补齐既有 §4/§9 缺项，并与 R-1～R-6 红线及八项机械编译守卫保持完全同构；所有新增运行体在核心层保持 problem-agnostic（零任务专名）。

### 13.1 三类独立组件与多实例目标绑定（Multi-Instance Target Binding）

- 组件类别严格限定为三类独立图槽位：`input-channel`、`processing`、`output-channel`。Plugin 仅作打包载体，单包可贡献多类组件但每组件必须独立声明、编译与验收。
- 同一种 `input-channel` / `output-channel` 能力支持在单张动态拓扑中按不同 `targetBinding` 实例化为多个独立节点（各自持有独立私有热窗、独立游标与独立 `cancelAndDrain` 排干生命周期），例如视觉输入按 `camera` / `screen` / `window:<handleOrTitle>` / `region:<rect>` 多实例并行绑定，互不串帧、互不抢占前台焦点。
- 多实例节点在 `AmadeusNode` 四口契约（`ports` / `inspect` / `salienceGate` / `control`）下暴露完全一致的探查与控制语义，不向核心写入任何特定窗口或业务名称。

### 13.2 显式组件直连热路径边与工作空间汇流边的统一机械守卫

- 组件间允许两种经编排器显式编译的连通路径：
  1. **Direct Typed Edge（直连热路径边）**：用于高频连续流或低延迟中间产物直通（如音视频帧、流式音频、实时控制信号），不强制绕行 Router 模型；
  2. **GlobalWorkspace Convergence Edge（工作空间汇流边）**：外周感知与任务节点向 `GlobalWorkspace` 提交带 `provenance`、`observedAt` 与稳定 `stateDigest` 的结构化事实/候选，由工作空间差分竞争后向唯一认知主脑与获准受众投递最小投影。
- 两类边受**完全同一套机械守卫**约束：
  - 编译期过全部八项校验（存在 / 拓扑 / 类型子集 `output ⊆ input` / 边界 / 预算 / 授权 / 凭据 / 时效）；
  - `secret: true` 字段**禁止跨越任何边**（无论是直连热路径边还是工作空间汇流边，也禁止进入信封、日志与模型上下文）；
  - 修订、卸载与急停走唯一 CAS + `cancelAndDrain` 路径，并按 R-1 分别回执 `receive` / `control-applied` / `quiescent`。

### 13.3 平等全渠道标准信封、隐私分域与 DSH 四档原生权限映射

- DSH 是唯一运行核心；桌面面板、桌宠、移动端、IM/Webhook 等所有终端与外部平台一律作为**可断连、平等的渠道**，经统一标准信封进出编排核心：
  - **`ChannelIn`**：`{ protocolVersion, messageId, correlationId, causationId, channelId, sessionOrThreadKey, principalId, trustDomain, generation, observedAt, expiresAt, provenance, payload, attachmentsRef? }`；
  - **`ChannelOut`**：`{ protocolVersion, messageId, correlationId, causationId, channelId, targetKey, trustDomain, generation, idempotencyKey, payload, receiptPolicy }`。
- **隐私分域投影（`trustDomain`）**：依据 `trustDomain`（如 `local-trusted` / `team-shared` / `external-untrusted`）机械裁剪出站投影，私密工作区原文与原始媒体帧默认禁止跨 `trustDomain` 外泄。
- **现有 DSH 四档原生权限映射（复用 DSH 原生预设，不另造平行权限系统）**：

| DSH 原生权限预设 | 编排自主档位 | 策略语义 |
|---|---|---|
| `read-only` / `workspace-write` / `auto` | **档 1：稳健审批** | 高影响写操作、外部发送与敏感工具执行经 DSH 原生审批门（`ctx.approval` / `tools/pre-execute`）显式放行 |
| `danger-full-access` | **档 2：高自治放行** | 授予目标会话与受控子会话高自治执行权，零误弹冗余审批窗 |
| **全档强制（不可降级）** | **R-5 物理红线** | 急停、取消排干、`secret: true` 禁跨边、防双播幂等、`trustDomain` 隐私边界与目录禁区在全部四档下由机械守卫无条件执行，不经模型投票 |

### 13.4 DSH 0.2.3 原生常驻 Router、持久化 `seq` 事件管道与后端唯一 Watchdog

- **原生常驻 Router（`NativeRouterAgent`）**：
  - 复用 DSH `0.2.3` 原生 `ctx.agents.resume` / `ctx.agents.create`（固定会话 ID `amadeus-router-main`，`meta.agentPreset: 'amadeus-router'`），在 `setup(agentCtx, agent)` 中严格执行**纯组合注册**（绝不在 `setup` 内驱动对话）：
    - 通过 `agentCtx.tools.register(...)` 注册强 Schema 原生 Tools（含必填 `output: { schema, render }`）；
    - 通过 `agentCtx.systemPrompt.section(...)` 注入精简人设、R-3/R-6 诚实时间边界与动态 `WorkspaceFrame` 摘要；
    - 通过 `agentCtx.on('agent/assistant-stream', ...)` 消费 `frame.type === 'chunk' && frame.chunk.type === 'text-delta'` 进入唯一 `SpeechOutputPipeline`（零双播幂等）。
  - 四种原生驱动语义严格对应：
    - 日常静默环境/视觉摘要 → `agent.inject(...)`（不唤醒空闲 driver）；
    - 用户发言 / 显著跃迁 / 重要 Worker 事件 → 经合法边界门控走 `agent.followup(...)`；
    - 全双工实时语音补充/纠偏 → `agent.steer(...)`；
    - 全双工插话打断 / 物理急停 → `agent.cancel({ kind: 'user' })`（原生保留已播前缀上下文）。
  - 前瞻承诺（`standingIntentions`）独立持久化落盘，与纯感知节点职责物理分离；宿主缺 `ctx.agents` 时诚实声明 `nativeRouterAvailable: false`（R-6）。
- **持久化单调 `seq` 事件管道（`EventPipeline`）**：
  - 所有向外推送事件分配全局单调递增 `seq` 并写入有界内存 + 可选 JSONL 环形缓冲（默认容量 500）。
  - 客户端重连携 `Last-Event-ID` 或 `?sinceSeq=`：游标落在窗口内则按序无损补发；游标早于最旧保留条则返回 `{ cursorGap: true, earliestSeq, latestSeq }`（R-4），通知客户端拉取一次完整状态快照。
  - HTTP/SSE 网关显式关闭 Node 5 分钟默认请求超时（`requestTimeout = 0` / `timeout = 0`），以共享 20s 心跳帧保活并清理死连接，根治长待机与休眠断连。
- **后端唯一 Watchdog（`RuntimeWatchdog`）**：
  - 由后端统一周期巡检常驻 Router 存活、后台 Worker 会话、感官/子进程健康、音频与 `isBusy` 异常超时以及半开连接；
  - 发现僵死按有界冷却执行 `cancelAndDrain` 或复位自愈，将真实健康摘要投影至 `GlobalWorkspace`（`watchdogHealth`）；`dispose()` 时 100% 释放定时器，禁止前端私挂保活轮询。

### 13.5 四层可插拔全模态 Memory Harness 与 5 族外部黑盒 Benchmark

- **四层可插拔全模态 Memory Harness（M0–M3）**：
  - **M0（即时工作记忆）**：版本化 `WorkspaceFrame`（焦点、活动、候选、活跃前瞻承诺与即时投影）；
  - **M1（会话与感官热记忆）**：DSH 原生 Session 账本 + `dsh-compaction` 自动压缩/卸载 + 感官带精确绝对时间戳的情景时间线（原图受预算限制、文字时间线持续保留并显式标明双时间边界）；
  - **M2（引用图按需深挖）**：面向工作区文件、历史会话、折叠摘要与多模态对象的轻量指针图，按需经 `inspect(query)` 穿透回读，不把海量原文常驻提示词；
  - **M3（后台空闲巩固与可插拔检索引擎）**：在系统空闲窗口后台沉淀长期事实与用户偏好，面向可插拔全模态 Embedding 与本地嵌入式混合检索库预留极简适配口（外部依赖与权重按独立里程碑授权引入）。
- **5 族外部黑盒 Benchmark（核心零任务专名）**：
  - **BM-1（长待机与断连恢复）**：连续待机/休眠/网络瞬断下事件流零丢帧、`cursor-gap` 正确恢复、Router 与 Watchdog 无僵死；
  - **BM-2（全双工交互与打断保真）**：流式切句首响、零双播幂等、`steer`/`cancel` 精确保留已播上下文与实时感官静默注入；
  - **BM-3（跨领域动态装配）**：同一未改动调度核心完成多类问题（软件工程协作、实时多模态交互、持续外部事件流）的自主成图与等价回归；
  - **BM-4（故障隔离与边界诚实）**：子会话报错/阻塞/选择题接管不拖死主脑、缺失宿主接缝诚实回 `unsupported`、`secret: true` 与 `trustDomain` 零越界；
  - **BM-5（多模态长程记忆召回）**：跨时间窗与跨重启的精确时间边界召回、零编造超出覆盖窗的事实。

---

## 14. Milestone 2 架构归位与能力扩展契约（v0.5｜2026-12-13）

本节在完整继承 §1–§13（尤其是 R-1–R-6、三层分工、八项机械编译守卫与核心零任务专名）的基础上，结合对本机运行版 DSH `0.3.0-rc.1`（`<DSH_INSTALL_DIR>\resources\app.asar`）五组公开接缝的只读实查结果，定义 Milestone 2（`M2-G1`～`M2-G5`）的六项正式契约。所有接口名称均经宿主源码核验；未获批实现前均属「设计契约」。

### 14.1 方式 A：`amadeus-router` 正式 `@deepseek-ai/dsh-agent-preset` 契约

- **定位与范式边界**：采用**方式 A**——将 `amadeus-router` 升级为正式的 `@deepseek-ai/dsh-agent-preset` 声明（经 `ctx.agentPresets.register({ id: 'amadeus-router', name, description, order, plugins })` 注册），借用 DSH 底层会话优化生态（Prompt Cache 稳定前缀、上下文压缩、超大工具结果头尾裁剪、图像超预算卸载、并行工具调用、瞬态 `llm/retry` 与合作式工具超时）；但**严守图式编排范式**，绝不退回单 ReAct 循环，复杂多组件/持续流任务仍通过 `PlanIR`/`NetworkIR` + `TopologyRuntime` 编排与 Worker 委派执行。
- **零 `leakedServices` 挂载清单**（实查自 `dsh-base/cordis.patch.yml`、`dsh-web-app/presets/standard.patch.yml` 与 `dsh-agent-preset-registry/src/mount.ts:167`）：
  - **宿主根层已常驻（Preset 内绝不重复注册，避免泄漏或冲突）**：`dsh-llm-retry`、`dsh-goal`（`ctx.goals`）、`dsh-goal-round-driver`、`dsh-compaction-image-offload`、`dsh-spill-policy`、`dsh-session-checkpoint-policy`、`dsh-tool-call-timeout-policy`（读取工具定义 `timeoutMs` 并在超时后产出结构化 `TOOL_TIMEOUT`）、`dsh-repeat-tool-reminder`、`dsh-session-query-sqlite`（`ctx.sessionQuery`）、`dsh-session-projection`、`dsh-permission-presets`、`dsh-user-approval`、`dsh-user-questions`、`dsh-mcp-resources`、`dsh-skill`。
- **方式 A 挂载与单层 Skill 注入**：在 `bundles/amadeus/cordis.patch.yml` 顶层直接声明 `id: preset-amadeus-router`（`name: '@deepseek-ai/dsh-agent-preset'`, `config.id: 'amadeus-router'`），内部经 `@deepseek-ai/dsh-skill-filesystem` 的 `customSkillDirs` **单层安全挂载** `bundles/amadeus/skills`（承载 `amadeus-architecture` Skill 与《[Amadeus 管线与临时组件构筑指南](AMADEUS-PIPELINE-PLAYBOOK.md)》），**严禁**在 root `bundles/amadeus/core/index.js` 或 `child.effect` 中双层套壳调用 `ctx.skills.registerProvider`。
  - **`amadeus-router` Preset 子插件清单（按 `standard.patch.yml` 精确隔离）**：
    - 基础与时间/技能：`@deepseek-ai/dsh-time-context`、`@deepseek-ai/dsh-agent-instructions`、`@deepseek-ai/dsh-tool-pwsh`/`bash`、`@deepseek-ai/dsh-tool-fs*`、`@deepseek-ai/dsh-skill-filesystem`（含 `bundles/amadeus/skills`）+ `@deepseek-ai/dsh-tool-skill`、`@deepseek-ai/dsh-command-goal` + `@deepseek-ai/dsh-tool-goal`、`@deepseek-ai/dsh-tool-session-query`、`@deepseek-ai/dsh-tool-jobs`、`@deepseek-ai/dsh-tool-schedule`、`@deepseek-ai/dsh-tool-ask-user`、`@deepseek-ai/dsh-tool-todo`（`allowParallelInProgress: true`）、`@deepseek-ai/dsh-tool-web`；
    - 隔离组 `compaction`（`cordis:group`, `isolate: { compaction: true, toolResultPruner: true }`）：`@deepseek-ai/dsh-compaction-basic`、`@deepseek-ai/dsh-command-compact`、`@deepseek-ai/dsh-compaction-tool-result-pruner`（`thresholdChars: 8192, headChars: 4096, tailChars: 1024`）；
    - 隔离组 `delegation`（`cordis:group`, `isolate: { workflowEngine: true }`）：`@deepseek-ai/dsh-tool-subagent-control`（`interrupt: false`）、`@deepseek-ai/dsh-tool-subagent`（`provider: 'spawn'`, `toolName: 'subagent'`, `modelSelection: true`, `modelDiscovery: true`）；
    - 前台 5s 阻塞护栏：`@local/amadeus/core/router-guard`（非 Service 普通插件，零 `leakedServices`，利用 `ctx.tools.guard` 与 `tools/execute` 协作超时拦截/限流前台长阻塞调用，强制转 `run_in_background` 或 Worker/Job）；
    - Amadeus 编排工具面：由 `setup(agentCtx, agent)` 注册的极薄、问题无关强 Schema 工具（`topology_list_components` / `topology_submit` / `topology_amend` / `topology_stop` / `node_inspect` / `node_control` / `worker_dispatch` / `worker_steer` / `worker_observe` / `worker_cancel` 等），**所有 `systemPrompt.section` 严格不含时间戳/递增计数等高频易变字段**以维持 Prompt Cache 命中率。
- **5 秒转后台 / Worker 委派护栏（前台人类响应优先）**：
  - `amadeus-router` 自身工具调用遵循短时预算原则：预计超过 **5s** 的重计算、长脚本、浏览器/桌面 CUA 操作或长程等待，**必须**转入后台 Job（`dsh-tool-jobs` / `run_in_background: true`）、独立 Worker Session（`subagent` / `worker_dispatch`）或受控拓扑节点（`waiting-external`），释放前台交互槽并立刻向人类给出简洁反馈；
  - 前台阻塞工具由 `@local/amadeus/core/router-guard` + 宿主 `dsh-tool-call-timeout-policy` 机械守底，超时或超预算立即返回结构化拒绝/超时提示而不拖死全双工语音。

### 14.2 会话内面向任务自组织动态拓扑与非阻塞并行统筹契约（M2-G1 核心）

遵守 **The Bitter Lesson 原则**：**绝不面向任务编程，只面向任务动态组织管线；严禁新造复杂的任务调度抽象层**。向 `amadeus-router` 仅暴露极简、清晰的强 Schema 原语工具（`topology_list_components`、`topology_submit`、`topology_amend`、`topology_stop`），打通「查目录 → 提案 → 八项编译与两档权限门 → CAS 热切 → 投影 → 模型/人类排干回收」六步闭环：

```text
[会话内任务需求 / 环境事件]
   │ ① 语义规划（只提案，不执行）
   ▼ 调用 topology_list_components 获知实时三类组件 (input-channel / processing / output-channel) + targetBinding
   │ 调用 topology_submit / topology_amend 提交动态拓扑或临时组件装配提案
   ▼ ② 机械编译层（八项校验全量汇总拒绝原因，绝不短路）
   │ 存在 / 拓扑(DAG≤上限) / 类型(输出⊆输入) / 边界(secret:true 禁跨边 & trustDomain & 工作区围栏)
   │ / 预算 / 授权 / 凭据 / 时效
   ▼ ③ 两档原生权限门（映射自 DSH 四档预设，R-5 物理红线全档强制）
   ├─ DSH read-only / workspace-write / auto ─▶ 档 1 稳健审批（新外部探针/高影响装配需显式审批）
   └─ DSH danger-full-access                ─▶ 档 2 高自治自动试跑（机械编译通过后低风险/只读探针自动试跑并排干）
   ▼ ④ TopologyRuntime CAS 热切换执行
   │ compare-and-swap(expectedRevision -> nextRevision)
   │ 旧拓扑/失效边执行唯一 cancelAndDrain，确认 R-1 receive -> control-applied -> quiescent
   ▼ ⑤ 全运行态自动投影（零业务侵入）
   │ 节点状态、带类型边(Direct Typed Edge / Workspace Edge)、脉冲流向、拒绝诊断与资源占用
   │ 实时推送至 EventPipeline(seq) 与 amadeus-display 右侧栏画布
   ▼ ⑥ 任务完成 / 模型主动停止 / 人类急停 → 同一 topology_stop(cancelAndDrain) 排干回收
     等待全部节点回执 receive -> control-applied -> quiescent，释放执行槽并保留归档摘要
```

- **动态与静态共存规则**：
  - 离散一次性查询/工具调用继续直走 DSH 原生 Tool / MCP Call（不强行建图，保持 K5 边界）；
  - 需要多组件持续协同、流式处理、多源盯梢或跨模态联动的任务，由主脑按需调用 `topology_submit` 建图、按执行证据调用 `topology_amend` 增量修订、完成后由模型自己或人类调用 `topology_stop` 排干卸载；
  - **非阻塞并行统筹（零多余抽象层）**：解决旧异步 ReAct 遇单个阻塞任务就卡死其他并行工作的问题——**严禁新造复杂任务调度框架**！任意后台子任务或外部等待进入 `waiting` / `blocked` 时，**立即释放活跃执行槽**并在 `WorkspaceFrame` 保留结构化状态投影，让模型仅凭极简非阻塞工具自主并行推进其他任务，同时保持前台实时语音交互与连续自我认知；
  - **面向人类的语言统一过筛原则**：临时组件或动态管线产出的内部结构化结果只写入工作空间或端口数据流，**一切面向人类的交互语言输出统一经过语言/发声组件过筛**（保证口语自然、人设与语种一致、单路防双播，详见《[Amadeus 管线与临时组件构筑指南](AMADEUS-PIPELINE-PLAYBOOK.md)》）；
  - **组件多实例与目标绑定（`targetBinding`）**：同一组件类型可同时存在多个受控实例（例如两个 `sensory-vision` 节点分别绑定 `{ kind: 'camera', deviceId }` 与 `{ kind: 'window', hwnd }`），实例间通过 `nodeInstanceId` 区分，预算与 `in-flight=1` 各自独立计量、汇总受 `limits.maxAtomicNodes` 约束。
  - **零业务硬编码约束**：`topology_list_components` / `topology_submit` / `topology_amend` / `topology_stop` / 编译器 / `TopologyRuntime` 全部执行路径与依赖闭包禁止出现具体任务或应用专名（验收 A）。

### 14.3 Amadeus 核心展示组件 `amadeus-display`（`output-channel`，M2-G2 核心）

- **架构理念**：确立**「不拘泥于单一界面与交互形态，让 AI 无所不在」**原则——展示能力本身是标准的 `output-channel` 组件（`id: 'amadeus-display'`），内部严格解耦为两层：
  1. **表面无关的展示投影内核（`DisplayProjectionKernel`）**：消费 `GlobalWorkspace`、`TopologyRuntime`、CUA 视窗流与完成报告的结构化视图模型（`DisplayViewModel`），管理多标签列表、焦点选择、保安监控轮播调度（`carouselIntervalMs` / 手动锁定 / 异常抢占置顶）与 R-1 三态回执，**不包含任何具体 UI 框架或宿主 DOM 依赖**；
  2. **可替换表面适配器（`DisplaySurfaceAdapter`）**：负责把 `DisplayViewModel` 渲染到任意载体（首期为 DSH 原生右侧栏 `DshSidebarRightAdapter`，未来可平等扩展独立桌面悬浮窗、Web 控制台、移动端伴侣或 XR/物理屏）。
- **首期版本自适应 `DshSidebarRightAdapter`（实查自 `dsh-client-ui-sidebar-right` + `dsh-app-cast` + `dsh-frame-forwarding`）**：
  - **顶层安全注册与版本探测**：在客户端插件 `apply(ctx)` 顶层（**绝不放进 `ctx.effect`**）探测 `ctx.sidebarRightTabs?.register` 与 `ctx.sidebarRight?.openTab` 签名；严格对齐 Stage 1 的 `SidebarRightTabDefinition.id` 与 Stage 2 `sidebar.right.pane.tab` 的 slot key，失败不吞错并输出清晰诊断日志；
  - **双视图无缝自适应**：
    - 在 DSH 会话页（`ctx.sidebarRight` 存在 on-screen mounted session）：通过原生 `ctx.sidebarRight.openTab / openContent / focus / toggleExpanded` 直接呼出并切换原生右侧栏多标签；
    - 在独立 Amadeus 主界面（无 mounted DSH session 时）：自动降级到同源样式与同套组件的内置可展开右侧抽屉，**所有 React 视图均套独立 `ErrorBoundary`**，单视图故障局部降级，绝不拖崩宿主窗口。
  - **首期 3 类核心视图**：
    1. **ComfyUI 风格动态拓扑网络视图**（由既有拓扑按钮一键呼出）：展示当前挂载的 `input-channel` / `processing` / `output-channel` 节点、带类型端口与贝塞尔连线（区分 `Direct Typed Edge` 与 `Workspace Edge`）、实时流量脉冲、编译拒绝原因、以及一键撤销盯梢/急停/查看 `inspect()` 摘要；
    2. **CUA 电脑操控同步视窗（多标签 + 保安监控式轮播）**：无侵入订阅并行 Worker 会话的 `AppCast.events(workerSessionId, signal)` 与 `FrameForwardingClient`（GPU 共享纹理 `rx: FrameRxId`；若某 Worker 未启用共享纹理则平滑回落到低频窗口快照帧），支持按 Worker 分标签切换、以及「保安监控式自动轮播」模式（按可配周期循环巡视多路并行电脑操作，遇审批/报错/选择题自动高亮置顶并暂停轮播等待人类介入）；
    3. **结构化完成报告视图**：集中呈现长程任务、Goal 阶段达成、多 Worker 汇总产物与可点击溯源链接（文件/会话/事件引用），支持一键导出与已读归档。

### 14.4 长程可持续执行双形态契约（M2-G3 核心）

统一长程自主工作的两种互补形态，共同复用 `DurableExecutionStore`（原子落盘、Write-Before-Execute、重启对账、人类优先槽、R-5 物理急停）：

| 维度 | 形态 A：Goal 模式（目标驱动收敛） | 形态 B：持续运行管线（事件驱动常驻） |
|---|---|---|
| **适用场景** | 有明确终态与阶段判据的多轮复杂攻关任务 | 挂载后不被显式打断即持续监听与响应的长期协作/值守流 |
| **宿主/架构底座** | 原生复用 `dsh-goal`（`ctx.goals.create/edit/pause/resume/complete/block/clear`）+ `dsh-goal-round-driver` + `DurableExecutionStore` | 对齐 `dsh-superagent` 原型哲学：围绕**持久游标 Source**（`cursor` 原子落盘）挂载的受控 `NetworkIR` 拓扑 |
| **推进与等待语义** | 由阶段完成判据（Stage Criteria）与 `maxGoalRounds` 驱动，轮间落盘检查点，支持 `active / paused / blocked / complete` 与进程内 `armed / disarmed` 激活控制 | 外部无新事件时进入 `waiting-external`（释放活跃执行槽，仅占外部活动配额，零模型轮询）；新事件经批合并（Coalescing Batch）进入有界评估与执行 |
| **中断与重启恢复** | 宿主重启后先对账磁盘 `GoalSnapshot` 与已执行幂等键（不盲目重放副作用），按策略恢复或等待人类确认再 `arm` | 宿主重启后自动按持久化 `NetworkIR` + `Source` 游标对账续接（`sinceCursor` 补齐离线事件，超窗回 `cursor-gap` 触发快照重同步），**无需用户重新口头挂载** |
| **停止与预算守卫** | 遵循 `maxGoalRounds`、时间/费用预算与唯一 `cancelAndDrain`；人类输入永远走「人类优先槽」抢占让权 | 遵循单节点 `in-flight ≤ 1`、背压 `busy`、注意力预算与唯一 `cancelAndDrain`；**人类一键急停为最高优先级（R-5），同时允许模型（`amadeus-router`）经同一 `topology_amend` / `topology_stop`（`cancelAndDrain`）主动暂停、改道或停止排干任意运行中管线**，必验证 R-1 `control-applied` / `quiescent` 回执 |

### 14.5 平等全渠道与 DSH 官方连接器（MCP）实时双向升级契约（M2-G4 核心）

- **标准渠道封装模型（`ConnectorChannelAdapter`）**：
  - 复用 DSH 官方连接器体系（实查自 `dsh-client-ui-connectors` 的 `feishu` / `wecom` / `dingtalk` / `tencent-meeting` / `notion` / `tencent-docs` / `linear` 等官方 MCP 套件）与宿主 `ctx.mcpManager`（`list()` / `watch()` / `probe()` / `'mcp-manager/status'` 事件）及 `ctx.tools` 注册的规范工具名 `mcp__<serverName>__<rawName>`；
  - 针对原生仅支持“被动拉取/发消息”的 MCP 连接器，Amadeus 通过一层极薄的**持久游标 Source + `ChannelIn/ChannelOut` 双向适配组件**将其升级为实时全双工渠道：
    - **入站（`input-channel`）**：在明确声明 `intervalMs` / `durationMs` 的有界游标拉取（或外部 Webhook 推送）下，维护每个会话/群聊的持久 `lastMessageCursor` 与去重集，新到达消息规范封装为带 `trustDomain`、`principalId`、`observedAt`、`provenance: 'external'` 的 `ChannelIn` 信封，经批合并送入 `GlobalWorkspace` 或持续运行管线；
    - **出站（`output-channel`）**：接收带 `idempotencyKey` 的 `ChannelOut` 信封，经 `trustDomain` 隐私裁剪投影与两档权限门核验后，调用对应 `mcp__<serverName>__*` 发送/回复工具执行幂等外发，并回执 R-1 三态；
    - **凭据物理隔离（R-5 / R-6）**：OAuth Token、App Secret 等全部留在 DSH 的 `McpOAuthCredentials` / `dsh-credentials-local`，绝不进入 `ChannelIn/ChannelOut`、`WorkspaceFrame`、日志或模型上下文。
- **`studio-bridge.js`（当前 12,466 行 / 138 路由）系统性拆解归位契约**：
  - 严禁“一刀切砍废”，也不允许继续向单体 `studio-bridge.js` 叠加新功能；按「组件化归位 / 编排层归位 / 极薄网关保留」三路分步瘦身（目标降到极薄传输壳）：

| 现有 `studio-bridge.js` 职责域（现状定位） | M2 归位去向 | 目标归属与契约要求 |
|---|---|---|
| 路由网关与 SSE/WS 传输（`/api/events`、`/api/state`、`/api/chat/stream` 壳） | **极薄传输外壳**（`studio-bridge.js` 保留） | 只做 HTTP/WS 编解码、`EventPipeline(seq)` 游标续传、鉴权与投影转发；剥离业务决策 |
| 视觉采帧、窗口绑定与时间线（`/api/sensory/*`、`/api/vision/*`） | **独立组件**（`components/input/sensory-vision/`） | 完整收敛进 `sensory-vision` 节点四口（`ports/inspect/salienceGate/control`），支持多实例 `targetBinding` |
| 语音流 ASR / 抗噪 / 回声参考（`/api/asr/*`、`/api/audio/echo-ref`） | **独立组件**（`components/input/asr/`） | 收敛为标准 `input-channel` 节点，输出 `ChannelIn` 并由统一 `TurnManager` 消费 |
| 统一发声、语言翻译、双播幂等与播报游标（`/api/tts/*`、`/api/playback/progress`） | **独立组件**（`components/output/speaker/`） | 收敛进 `SpeechOutputPipeline` 与唯一 `Speaker` 节点，移除网关内零散 TTS 状态变量 |
| 拓扑合成、修订、编译、执行与模板（`/api/topology/*`、`/api/nodes/*`） | **编排核心**（`app/src/orchestration/`） | 统一走 `schema_submit`/`schema_amend` + 8 项机械编译 + `TopologyRuntime`（M2-G1） |
| 展示投影、焦点视窗、CUA 画面与右侧栏同步（`/api/focus/*`、`/api/dsh/timeline`） | **展示组件**（`amadeus-display` · `output-channel`） | 迁移至 `DisplayProjectionKernel` + `DshSidebarRightAdapter`（M2-G2） |
| 长程工作/Goal 账本与重启对账（`/api/durable/works*`、`/api/react/goals`） | **长程执行层**（`DurableExecutionStore` + `dsh-goal`） | 统一到 M2-G3 双形态长程执行服务，删除旧孤立 `/api/react/goals` 胶水 |
| DSH 会话/MCP/连接器代理与选择题接管（`/api/dsh/*`、`/api/channels/site/*`） | **渠道与会话适配层**（`ConnectorChannelAdapter` + `DshSessionNode`） | 收敛为平等 `ChannelIn/ChannelOut` 与 `DshSessionNode` 能力（M2-G4） |
| 知识索引、记忆查询、用户模型与反思（`/api/memory/*`、`/api/knowledge/*`） | **记忆基座**（Memory Harness M0–M3） | 迁移至 M2-G5 类脑多模态 Memory Harness，复用 `ctx.sessionQuery` / `ctx.sessionReference` |

### 14.6 类脑多模态可扩展 Memory Harness 契约（M2-G5 核心）

吸收《amadeus 类脑AGI调研》中 **MemOS 2.0（记忆张量）** 与 **MemoryBear（红熊 AI）** 的互补精华，同时严格区别学术论文实证（MSCE `arXiv 2607.16621`、PHASE-Tree `arXiv 2608.06975`）与企业自述指标（不盲信“无限上下文”或模型自评打分），在 §13.5 的 M0–M3 框架下明确六项可落地工程契约：

1. **记忆对象双轨分离（对话记忆 vs. Agent Grounded Trace）**：
   - **对话记忆轨**：记录用户与 Amadeus 的显式偏好、事实陈述、承诺与跨渠道对话摘要；
   - **Agent 轨迹轨（Grounded Trace）**：记录每步执行的结构化轨迹 `trace = (state, action, observation, outcome, cost)`（含命令、工具输出指针、补丁/产物引用、子会话与拓扑修订结果），记住**“做过什么、为什么这么做、哪里踩过坑、怎么修好的”**。
2. **确定性任务成败价值回填（替代不可靠的 LLM 自评）**：
   - 对齐 MSCE 信用分配公式：
     $$V(t) = \gamma \cdot R + (1 - \gamma) \cdot V(t + 1)$$
     其中终态奖励 $R \in \{-1, 0, +1\}$ 严格来源于**客观环境与任务成败信号**（测试通过/退出码 0、用户显式确认/纠正、工具执行成功或失败），不依赖 LLM 自我打分；
   - 基于 $V(t)$ 将历史 Trace 结晶为三层可检索认知：**Tier 1 `Skill`（高正值可执行策略骨架）**、**Tier 2 `Trace / Anti-Pattern`（步级细节与负值避坑警示）**、**Tier 3 `World Model`（环境诊断与路由先验）**；检索排序融合相关性与 $V(t)$ 价值权重。
3. **Watchdog 后台空闲 3D 反思与选择性遗忘**：
   - 在 `RuntimeWatchdog` 检测到的空闲窗口内，周期运行有界预算的 **3D 反思任务**：
     - **时间维度（Temporal）**：核对时效与过期事实，防止用过时状态覆盖新状态；
     - **事实维度（Factual）**：基于 `provenance`（`fact`/`tool`/`user`/`inference`）比对冲突证据，标记或归档被推翻的旧条目；
     - **逻辑维度（Logical）**：合并冗余片段、识别规则自相矛盾并沉淀精简摘要；
   - **选择性遗忘与衰减**：结合激活度衰减（$\text{Activation} = \ln(\sum t_i^{-d}) + \text{offset}$）与低价值阈值，对长期未被调用且 $V(t)$ 低的边缘噪声执行**冷归档/钝化**（不物理破坏审计日志），高价值与用户明示关键约束受保护不遗忘。
4. **`PHASE-Tree` 四层阻力递增角色状态 + 轻量 EMU 情绪粒子**：
   - 解决 **stale-state failure（声音像、状态停在过去）**，角色状态划分为四层递增更新阻力：`Moment`（瞬时层，每轮/每场刷新） → `Session`（会话层，场内累积） → `Persona`（人格偏好层，跨周缓慢演化） → `Identity`（身份根，极高阻力）；
   - **关键改良（吸取调研取舍教训）**：`Identity` 与各层变更阻力采用**可配置可变度策略（`mutabilityPolicy`）**——默认保护核心身份不因单次噪声漂移，但允许在用户显式设定或经确认的重大里程碑下受控演进，而非硬死“绝对不可变”。
   - **轻量 EMU 情绪粒子**：以五维结构 `EMU = { e, m, c, α, t }`（情绪语义向量 `e`、模态来源 `m ∈ {audio, video, text, fused}`、上下文锚点 `c`、显著权重 `α`、时间戳 `t`）附着在多模态工作记忆与长期巩固层中，仅作轻量化语境线索，不作为硬性事实真值来源（R-3）。
5. **最小化共享与隐私边界（R-5 / R-6）**：
   - 复用宿主 `ctx.sessionQuery`（SQLite FTS5 精确全文与事件窗口检索）及 `ctx.sessionReference`（受控跨会话快照与 `dsh-session:` 引用协议），绝不重复造第二套会话日志索引；
   - 跨 Worker / 跨渠道记忆协同遵循**最小化共享（摘要级传递 + 指纹去重）**，强制受 `trustDomain` 与工作区边界过滤，`secret: true` 永不入记忆库。
6. **面向未来的可替换多模态嵌入与本地混合检索架构（零锁死设计）**：
   - **规范原件与派生向量彻底解耦**：本地规范存储原始多模态资产指针与结构化元数据（`CanonicalMemoryAsset`：文本 / 音频片段引用 / 视觉关键帧引用 / 文档指针 + `sha256` + `observedAt` + `trustDomain`），向量索引仅作为可随时重建的**版本化派生槽位** `embeddingSlots[]`（每条记录带 `{ modelId, modelRevision, dim, quantization, vectorRef, computedAt }`）；
   - **M2-G5 首版默认本地部署方案（已获用户决策批准于 M2-G5 执行，M2-G0 不下载）**：默认本地下载部署 **`EmbeddingGemma 2`（740M，Apache 2.0 协议，单模型原生统一支持 文本 / 图像 / 音频 / 视频 四模态嵌入，与本地嵌入式零 Docker 混合检索引擎结合：SQLite FTS5 + 向量近邻检索 + 轻量引用图）**；
   - **面向未来更强模型的无损迁移契约**：任何时候替换为更新/更强的多模态或专域 Embedding 模型时，只需新增一个 `modelId` 槽位并在 Watchdog 空闲窗口执行**后台增量重算（双槽并行灰度检索 → 校验切换 → 清理旧槽）**，规范原件、Trace 价值 $V(t)$、`PHASE-Tree` 与历史指针零丢失、零停机。

### 14.7 全局工作空间异步深度思考系统（System 2）与单一自我认知零矛盾护栏

为避免主脑在前台全双工响应压力下只做浅层反应、又防止后台慢思考与前台新决定互相打架，契约明确定义「异步深度思考系统（System 2）」与「单一自我认知零矛盾护栏」：

- **组件定位**：异步深度思考是一个标准的 `processing` 组件，缓慢、深入地综合 `GlobalWorkspace` 中的多模态信息、历史线索与进行中任务，产出结构化洞察与策略建议（M2-G1 先在 `WorkspaceFrame` 落盘 `basedOnFrameRevision` 机械冲突守卫接缝；M2-G3/G5 落地完整慢思考组件）。
- **单一自我认知零矛盾硬契约**：
  1. **物理不越权直出（R-2）**：System 2 绝不绕过主脑私自对外发言、发消息或执行外部副作用；它只能向 `GlobalWorkspace` 提交带 `provenance: 'inference'` + `basedOnFrameRevision` + `generation`（可选 `intentId` / `supersedesIntentRevision`）的候选洞察；
  2. **机械版本与意图冲突检验（R-3 / R-5）**：在 `GlobalWorkspace.submitCandidate(...)` 整合入口，凡携带 `basedOnFrameRevision` 的推理候选进入前，必须机械核验两项条件：
     - `basedOnFrameRevision < currentFrameRevision` 且期间存在更新的活跃意图修订（`intent.revision > basedOnIntentRevision` 或新意图已取代/取消旧前提）或 `generation` 已递增；
     - 一旦命中过期或前提冲突，机械守卫直接拒收（`code: 'stale-frame-revision'`）并记录拒绝审计，触发丢弃或基于新帧重算，**绝不覆盖当前活跃意图或导致“自己反驳刚才的自己”**；
  3. **统一第一人称人格融合**：通过校验并被主脑采纳的洞察，以统一第一人称连续视角融合进 `amadeus-router` 主脑与共享 `PHASE-Tree` 状态，**绝不分裂出第二个人格或“第三方旁白”**。

### 14.8 宿主常驻控制面、全组件默认多开、三类极简绑定与开放实时会话钩子（M2-G1 终局收口）

遵循 **The Bitter Lesson**：不规定固定业务协作套路、不造多余调度抽象层，仅提供默认多开的三类通用组件底座、宿主常驻控制面、可自由组合的实时交互边钩子与 R-1～R-6 机械安全边界。

1. **宿主常驻控制面（元层与对象层分离）**：
   - 组件目录、`TopologyRuntime`、`SessionBindingRegistry` 与 `GlobalWorkspace` 常驻于 DSH 宿主 `ctx.amadeus`；
   - Fast-Tier（`amadeus-router`）与 Steady-Tier（任意授权常规会话）通过同一套控制面工具与极薄 HTTP 控制面（`/api/components/{register,unregister}`、`/api/topology/{submit,amend,invoke,stop}`）热注册/热调/直调组件与拓扑，**零重启宿主生效**；
   - 支持三类通用动态组件载体 `runner`：`cli-json`（stdin/stdout 交换 JSON；`input-channel` 声明有界 `pollIntervalMs` + 持久游标防重放，`waiting-external` 零模型轮询，停止真杀子进程排干）、`js-module`（本地 ESM `AmadeusNode` 或 `(input, ctx) => output`）、`mcp-tool`（将已连 MCP 工具封装为标准组件）；
   - 注册过两档原生权限门与 R-5 路径围栏/`secret: true` 拦截并原子落盘（默认 `~/.dsh\amadeus-dynamic-components.json`）；卸载前强制对关联活跃拓扑执行 `cancelAndDrain` 验真 `quiescent`；`topology_invoke` 支持免开 Worker 会话直接向已挂载管线/节点投递带 `correlationId` 的信封并拿真实输出与 R-1 回执。
2. **全组件默认多开**：
   - 三类组件（视觉、语言、推理节点、会话节点、外部渠道、动态注册组件等）在拓扑运行期**默认支持多开实例化**（按 `instanceId = topologyId:nodeId` 隔离 `config`、`targetBinding`、`AbortController`、单节点 `in-flight ≤ 1` 与排干）；
   - 仅物理独占资源（如 `subject:primary`、物理发声锁）显式标 `maxInstances: 1`。
3. **一脑思考 × 多口并发表达 × 三类极简 `SessionBindingRegistry`**：
   - 多端/外渠事件汇入 `GlobalWorkspace` 统一思考；面向人类的自然表达走默认可多开的通用 `cap.cognition.language` 实例（共享统一 Amadeus 人格与 `speech-sanitizer`，按 `trustDomain` 机械裁剪并发出话，不阻塞前台语音，发出后带 `basedOnFrameRevision` 回写工作空间）；
   - 极薄持久绑定表 `SessionBindingRegistry`（默认 `~/.dsh\amadeus-session-bindings.json`）仅维护三类键：`subject:primary`、`channel:<ch>:<thread>`（闲置释放内存句柄进入 `hibernated`，来信 `resume()` 秒唤醒）、`topology:<topo>:<node>`（完工留存，**绝不暗中归档**）。
4. **开放式实时跨会话交互边钩子与全量轻量投影**：
   - 在 `edges[]` / `sessionRelations[]` 中开放自由拼接原语：`deliveryMode: 'inject' | 'steer' | 'followup'`（步边界静默注入 / 运行中实时插话纠偏含去重合并 / 阶段交接唤醒）、轻量 `ArtifactHandle` 传递、可选多入边汇聚 `join?: 'all' | 'any'`、以及可选受预算封顶的段间回流钩子 `loopBack?: { fromNodeId, toNodeId, maxRounds, exitField?, exitValue? }`（单轮仍守 DAG，编译期机械封顶 `1 ≤ maxRounds ≤ 5` 防无限消耗）；同 `topologyId` 节点共享轻量协作作用域投影与 `basedOnFrameRevision` 冲突检测；
   - `topology_amend` 实施**局部 CAS 热调**（仅对变更节点/边执行 `cancelAndDrain → quiescent → 热换`，未受影响分支与前台对话零中断；校验失败原子保旧；R-5 禁止后台构建会话拆毁主脑或前台急停链）；
   - `/api/state` 与 `topology_list_components` 暴露全量轻量 `mountedTopologies[]` 投影（每节点 `nodeId/instanceId/capabilityId/category/bindingKey/boundSessionId/sessionTitle/status/inFlight` 及每边 `relation/from/to/deliveryMode/handoffCount/lastHandoffAt/lastReceiptState`，严禁内联大正文或原图）。
