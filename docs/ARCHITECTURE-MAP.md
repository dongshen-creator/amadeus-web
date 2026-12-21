---
description: Amadeus 全局工程架构地图，定义四大系统构成、唯一主体 GW 与四角色分离边界、独立主面板方案 B′、双目录代码归属与 M2 四阶段收口基线。
kind: architecture-overview
---

# Amadeus 全局架构地图（ARCHITECTURE-MAP）

## Summary

本页提供 Amadeus（`super-agent-evo`）在 DeepSeek Harness（DSH `0.3.0-rc.4`）上的完整架构全景，让新进入的施工 Agent 与评审者在不翻阅全部源码的前提下，三分钟内看清系统边界、文件归属与不可触碰红线。Amadeus 以宿主常驻主体形态运行，物理分离「唯一主体全局工作空间 `GW`」「决策贯彻层 `Router`」「唯一表达契约 `Language`」与「互联多开 Sessions/管线」，并通过独立主体工作台 + 原生会话按需进入（方案 B′）对接宿主界面。修改任何核心模块前，必须先对照本图确认职责归属，避免逻辑重新塌缩回单一 Session 或 `studio-bridge.js`。

## Table of Contents

- [Amadeus 四大构成](#amadeus-四大构成)
- [认知与运行拓扑：四角色物理分离](#认知与运行拓扑四角色物理分离)
- [独立主面板与原生会话分工（方案 B′ · 2026-12-18 修订 D5）](#独立主面板与原生会话分工方案-b-2026-12-18-修订-d5)
- [双目录工程与核心文件归属](#双目录工程与核心文件归属)
- [当前里程碑基线与修订后 M2 四阶段收口路线（2026-12-18 拍板 D1～D7）](#当前里程碑基线与修订后-m2-四阶段收口路线2026-12-18-拍板-d1d7)
- [Further Exploration](#further-exploration)
- [Dev Note](#dev-note)

-----

## Amadeus 四大构成

Amadeus 不是单一聊天机器人或硬编码工作流，而是由四个职责清晰的层次组合而成的可演进动态拓扑主体。每一层只承担自己的边界义务，禁止跨层混写。

| 层次 | 职责定位 | 典型载体 | 禁止越界 |
|---|---|---|---|
| **1. DSH 公开接缝适配层** | 对接 DSH `0.3.0-rc.4` 公开宿主与客户端服务/插槽 | `app/src/orchestration/dsh-*.ts`、`bundles/amadeus/cordis.patch.yml`、`client.js` 适配层 | 禁止私调或复制未导出内部实现；禁止破坏或拦截 DSH 原生会话 UI |
| **2. 极简底层连接架构** | 提供信封、分桶 `ArtifactHandle`、Session 双向桥、跨会话边、防损坏持久化，以及贯穿**组件内 / 组件↔GW / 组件↔组件 / 管线↔管线**全四层级的统一**「异步、可折叠可展开、含时（`observedAt`/`deltaMs`/`durationMs`）推送」**传输基石协议 | `envelope.ts`、`amadeus-node.ts`、`workspace.ts`、`session-binding-registry.ts`、`durable-execution-store.ts` | 禁止把业务决策塞进连接层；禁止 `catch {}` 静默清空状态；禁止强制模型被动拉取当前实时状态 |
| **3. 常用默认拓扑网络** | M1 立下的全双工伴侣基础网络：GW + 级联全双工解耦 + 皮套/视觉/展示 | 默认装配的 `input-channel` / `processing` / `output-channel` 组合 | 禁止写死为唯一不可改结构；所有常用管线均须接入 `GW` |
| **4. 可自定义拓扑修改器** | 支持模型靠 Skill 动态自组装与人类可视化查看/编辑/热改/急停 | `topology-runtime.ts`、`dynamic-component-registry.ts`、`amadeus-architecture` Skill、ComfyUI 画布 | 禁止绕过八项编译与两档权限门；后台会话禁止拆毁主前台拓扑 |

-----

## 认知与运行拓扑：四角色物理分离

本架构严格落实全局工作空间理论（GWT）与 `dsh-superagent` 宿主常驻理念：**GW、Router、语言组件与执行 Sessions 必须物理分离**，严禁把它们重新塞进同一个重型 DSH Session。

```mermaid
flowchart TB
  subgraph GW_BOX["全局工作空间 GW（宿主常驻 · 唯一主体状态与决定采纳点 D1）"]
    GW_STREAM["三轨承载 × 含时事件流<br/>（默认折叠摘要 · ArtifactHandle 按需深钻）"]
    GW_SPOT["GWT 三项独立竞争<br/>（关注 / 行动 / 发言 分离 · 聚光灯平滑转移）"]
    GW_DRIVE["未闭环承诺评估 / 记忆召回 / 自驱目标发现<br/>（机械隔离 internal-record / human-expression / external-action）"]
    GW_STREAM --> GW_SPOT --> GW_DRIVE
  end

  subgraph EXEC_HEAD["贯彻与表达层（物理分离，不创立分裂承诺）"]
    ROUTER["Router（决策贯彻与资源协调者 · 非第二意志）<br/>• 贯彻 GW 采纳决策、多开并发任务/拓扑<br/>• 维护 Session 互联与一体化<br/>• 物理禁跑 cua_run_code / 重 MCP / 零轮询"]
    LANG["语言组件 Language（唯一表达契约 · 受 SpeechIntent 约束）<br/>• 只按 GW 签发的 SpeechIntent 与检索事实表达<br/>• 严禁自创未确认承诺 · 物理废除 <|silence|> 文本控制<br/>• 复杂报告交由主体工作台 / 原生会话展示"]
  end

  subgraph WORK_NET["并发多开执行层（完整 DSH 工具与原生能力）"]
    S1["Session A / DshSessionNode"]
    S2["Session B / 自成体系闭环"]
    P1["外围组件（视觉 / ASR / 外部渠道）"]
    S1 <-->|"实时跨会话交互边<br/>data / inject / steer / followup"| S2
  end

  GW_DRIVE -->|"决策意图 / 新目标"| ROUTER
  GW_SPOT -->|"最小投影 & 发言意图"| LANG
  ROUTER -->|"动态派发 / 搭边 / 热修订"| S1
  ROUTER -->|"动态派发 / 搭边 / 热修订"| S2
  S1 -->|"实时进展 / 完工 / 停顿点"| GW_STREAM
  S2 -->|"实时进展 / 完工 / 停顿点"| GW_STREAM
  P1 -->|"折叠观察 / 句柄 / 外部信号"| GW_STREAM
```

### 五项不可妥协的运行语义
1. **脑—身注意力分层（局部消化 + 按需深钻）**：管线、组件与执行会话作为“身”，能在内部自行消化或折叠的细节上下文（如工具日志、连续原始帧、低显著心跳）默认**不占用 `GW` 的记忆与处理预算**，仅保留轻量句柄；仅显著状态与全局决策候选才进入 `GW`，但始终保留穿透接口，使 `GW` 在必要时能把聚光灯集中到与它们的细节交互之上，交互完毕即重新折叠释放脑力。
2. **GWT 聚光灯转移（Spotlight Shift）**：`GW` 平时将聚光灯打在当前主聚焦任务/对话上；当来自视觉盯梢、后台任务完工/受阻、外部消息或冲突信号的显著度超过阈值时，聚光灯按确定性竞争 + 滞后保护机制平滑转移，绝不因普通噪声反复抖动。
3. **自我驱动发现目标（Self-Driven Goal Discovery）**：任意子任务/Session 完成后，结果不是简单塞给“传话筒”报完就结束，而是回流 `GW` 触发自驱评估——对照未闭环承诺、全局目标与新证据，由 `GW` 自主发现并提出下一步目标交由 `Router` 延续推进，确保严格的长程持续性；且 `GW` 内部思维/决策绝不冒充用户发言或外泄至外部渠道（如 TH）。
4. **免 Session 实时热路径 & 零模型轮询**：Session 仅是适合长程推理与工具调用的执行载体之一，高实时性画面/音视频流（含 MOSS-VL 含时信息感知，带 `observedAt` + `deltaMs`）走免 Session 直连 `MediaEdge`；后台 Worker 状态一律由宿主代码 0-token 实时折叠推送至 `GW`，严禁大模型反复调用 `worker_observe` 轮询烧 Token（R-4）；全双工轮次管理由基础组件按管线协议组装为可替换子管线，底座仅留物理防双播锁。
5. **Session 间与 Session↔GW 实时互联**：非独立任务通过显式跨会话边（`inject` / `steer` / `followup` / `data`）和 `GW` 保持实时共享上下文；任何后台 Session 不得私自直接对用户输出聊天回复，统一经 `GW` 汇总后由唯一语言/呈现出口协调输出。

-----

## 独立主面板与原生会话分工（方案 B′ · 2026-12-18 修订 D5）

经只读核查本机 DSH `0.3.0-rc.4`（`dsh-client-ui-sidebar-right/lib/client.js` 与 `dsh-client-ui-slots/lib/client.js`），宿主在全局 Panel 激活时强制隐藏原生右侧栏（`activePanelId === null` 才可见），且 `rightbar.session` 具有单所有权不可跨 Panel 声明；同时 R-6 严禁代码级复制 141KB 私有源码且严禁修改原生会话 UI。经用户拍板，正式将原方案 B 修订为**方案 B′（独立主体工作台 + 原生会话按需进入）**：

- **Amadeus 独立主面板（方案 B′ 四区精简 MVP · 绝非运维监控台）**：只保留 4 个高价值核心区——① **日常交互与人格舞台**（Live2D、语音/对话、打断）；② **需要你决定**（真实待审批、待提问与冲突项，附一键进入原生会话）；③ **正在进行**（活跃任务、进度、暂停/静音/急停与原生会话入口）；④ **最近已核验结果与证据**（摘要、溯源与进入原会话）。完整 ComfyUI 拓扑画布、CUA 监控与诊断日志下沉为按需打开的专业视图；牢记 **`GW` 注意力 ≠ 用户 UI 注意力**（禁止普通聚光灯切换反复抢走用户当前视图，手动固定优先）；
- **DSH 原生会话页面（专业执行细节环境）**：保留 100% 原汁原味的完整原生会话记录、原生文件/终端/浏览器/CUA 右侧栏与原生审批/提问交互，零修改、零劫持、零代码复制；
- **演进预留**：待未来 DSH 官方导出嵌入式 Session Surface 或独立组件公开接口后，再经 `DisplaySurfaceAdapter` 平滑升级。

-----

## 双目录工程与核心文件归属

开发时必须严格区分主体核心、统一插件包与边缘网关三个目录，禁止在边缘网关中继续叠加核心编排逻辑。

<details>
<summary>展开：核心代码目录与模块归属表</summary>

| 路径 | 所有者与职责 | 关键约束 |
|---|---|---|
| `<AMADEUS_REPO>\app\src\orchestration\workspace.ts` | `GlobalWorkspace`、`WorkspaceFrame`、聚光灯竞争与分桶 `ArtifactHandleStore` | EAW-1 弹性注意力视窗（可配软目标/突发/绝对硬顶 + 自动回收回缩，替代旧固定 16KB/4KB）、零原始媒体字节入帧 |
| `<AMADEUS_REPO>\app\src\orchestration\compile.ts` & `reducer.ts` | 八项机械编译守卫与确定性 DAG 状态机 | 纯确定性、不含 LLM、遵守 R-4/R-5 |
| `<AMADEUS_REPO>\app\src\orchestration\topology-runtime.ts` | `PlanIR` 编译、多开实例、局部 CAS 热修订、有界 `loopBack` 与到期自动续期 | 常驻拓扑默认 7 天寿命，禁止 1 小时硬过期 |
| `<AMADEUS_REPO>\app\src\orchestration\dynamic-component-registry.ts` | `cli-json` / `js-module` / `mcp-tool` 动态热注册与排干 | 校验两档权限门、`secret: true` 与路径围栏 |
| `<AMADEUS_REPO>\app\src\orchestration\core-plugin.ts` & `dsh-work-bridge.ts` | DSH 宿主主服务 `ctx.amadeus`、控制面、Session 桥与审批/提问只读监听 | 零劫持原生 UI；一次性审批绑定 `callId` |
| `<AMADEUS_REPO>\app\src\orchestration\router-guard.ts` & `native-router-agent.ts` | `amadeus-router` 白名单限制、重工具物理封杀与容灾切换 | 严禁 `cua_run_code` 穿透；兜底防 429 跨供应商分散 |
| `<AMADEUS_REPO>\app\src\orchestration\display-kernel.ts` | `amadeus-display` 表面无关投影内核（多标签、保安监控轮播、异常置顶） | 零 DOM/React 依赖，带 R-1 三态回执 |
| `<AMADEUS_REPO>\app\src\orchestration\durable-execution-store.ts` & `session-binding-registry.ts` | 持久化任务/绑定快照 | 损坏文件必告警并保留 `.corrupt.<ts>`，严禁空覆盖 |
| `<AMADEUS_REPO>\bundles\amadeus\` | DSH 安装包：`cordis.patch.yml`、`core/lib/`、`client.js`、`skills/amadeus-architecture/` | `CHUNKS=1`、`CLIENT_PARITY=True`、`INDEX_HAS_SKILL=False` |
| `<AMADEUS_STUDIO_DIR>\studio-bridge.js` & `client.js` | 极薄 HTTP/SSE 传输网关与前端 UI 副本 | 严禁新增业务串行链；超时/忙不得伪报 `ok:true` |

</details>

-----

## 当前里程碑基线与修订后 M2 收口路线（2026-12-18 拍板 D1～D6 + Rv-1～Rv-7）

截至 2026-12-18 14:25，全量离线测试基线为 **134/134 文件、1,930/1,930 用例通过**（DSH 宿主 `0.3.0-rc.4`）。经两轮独立架构复审与用户全项拍板（**D1～D6 + Rv-1～Rv-7**），确立**六项权力唯一性目标**（主体写入者=1、执行状态机=1、语言协调入口=1、物理输出所有者=1、健康权威=1、`studio-bridge.js` 业务决策=0）与**退役工程（每项替换必附「旧路径销户表」，组合根 `core-plugin.ts` 不承接巨石业务）**，按以下路线推进：

1. **阶段 A（`已实现未验收` · M2-Fix 唯一主体与唯一表达链）**：前台 ~1.3–2.0s 秒回、12+ 隔离分桶、真实单调时钟与因果 ID 落盘已跑通，待阶段 C 内 `C0` 彻底销户旧路径后补签六项唯一性；
2. **阶段 B（`已实现未验收` · M2-G3 常驻受控活动网络）**：五类生命周期、编译守卫、CAS 热改、System 2 前提核验与单一 `ProviderTrafficShaper` 已实现，待 `C0` 取消默认关系静默补挂并完成历史拓扑/旧 Router 绑定迁移后补签；
3. **阶段 C（当前启动 · 单次面向用户交付，内部严格按 `C0 → C1 → C2 → C3` 顺序执行与销户）**：
   - **`C0`（权力收口与旧路径退役）**：`GW` 决定 / `Language` 生成 / 出口提交三段分离（前台本地 0-token `<50ms` 签发），`Router` 永久退出直接用户正文路径并退役 `archiveOnlyToGw`，取消 `workspaceRelations === undefined` 静默补挂并把历史拓扑/旧 `-v2` 绑定移入一次性迁移流程，拆分 `language-composed` 与 `dispatch-confirmed`/`playback-progress`，修复 `deltaMs: 0`、推算延迟混入与同 Run 失败阻断；
   - **`C1`（通用外部事件与受权执行闭环）**：复用 `MessageEnvelope<ExternalObservation>`（不另造平行大信封）与 `ExternalDispatch`（`human-expression` / `external-action` + 完整投递对账含 `unknown`），落地五层机械判权（渠道平等 ≠ 权限平等，非 owner 仅限显式公共能力），接入至少一个官方 MCP 连接器，并落盘阶段 D 所需事实与局部成本/纠正锚点；
   - **`C2`（7 节新版 Playbook、跨领域自组织与巨石业务清空）**：重写 7 节精简 Playbook（默认教决策顺序，完整样例按需展开），退役 `selfPipeline` / `asyncReact` 独立调度权与 `studio-bridge.js` 全部业务主循环（`core-plugin.ts` 保持薄组合根），过跨两类问题域真实自组织与六项唯一性全路径举证；
   - **`C3`（方案 B′ 四区精简工作台）**：只保留日常舞台 / 需要你决定 / 正在进行 / 已核验结果四区（拓扑与 CUA 按需打开），严守 `GW` 注意力 ≠ 用户 UI 注意力，合法公开接缝一键进原生会话，零复制私有右栏源码；
4. **阶段 D（M2-G5 · 可验证的持续记忆与有限成长，须先过 `C→D` 5 项证据门）**：落地对话记忆 + Grounded Trace 双轨、规范原件与可替换向量槽、删除/撤回传播、基于阶段效果/成本/纠正的可重算价值回填（不依赖单一终态布尔值）、普通处理节点承接有界反思（不归 Watchdog），再按真实召回效果演进 `PHASE-Tree`。

-----

## Further Exploration

- [AGENTS.md](../AGENTS.md) — 施工前最高宪法、SDD 三件套约束与信号灯汇报格式
- [AMADEUS-PIPELINE-PLAYBOOK.md](AMADEUS-PIPELINE-PLAYBOOK.md) — 组件契约、接线组合契约、跨工作流边界、在线热改规则与验收测试包
- [SCHEMA-ORCHESTRATION-DESIGN.md](SCHEMA-ORCHESTRATION-DESIGN.md) — 图式编排核心契约 v0.5（§1–§14）
- [roadmap.md](../.specify/memory/roadmap.md) — Milestone 1～4 分 Group 演进总路线图
- [global-workspace-engineering.md](amadeus-contracts/global-workspace-engineering.md) — 全局工作空间工程定型与认知论文依据

-----

## Dev Note

<details>
<summary>展开：非权威工作备忘（Dev Note）</summary>

- 本节为非权威工作备忘，不替代上述稳定契约。
- 2026-12-16 经用户拍板新增本架构地图，用于解决施工 Agent 缺乏工程全貌导致的“回退单 Session 塌缩”与“自绘假右侧栏”偏差；后续每完成一个 Milestone Group 验收门，仅需同步更新「当前里程碑基线」一节。
- 2026-12-18 经只读核查 DSH `0.3.0-rc.4` `app.asar` 与独立架构审查（D1～D7），确认原生右侧栏在全局 Panel 激活时强制隐藏且 `rightbar.session` 为单所有权，故将原方案 B 正式修订为**方案 B′（独立主体工作台 + 一键进入 DSH 原生会话）**，并确立 M2 阶段 A～D 渐进收口路线。

</details>
