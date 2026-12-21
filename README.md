# Amadeus (`amadeus-web` / `super-agent-evo`)

> **一个构建在 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 底座上的宿主常驻、动态自组织多会话与多模态交互插件（架构设想预览与实践展示）。**

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-blue.svg)](./LICENSE)
[![DSH Baseline](https://img.shields.io/badge/DSH-0.3.0--rc.4-0ea5e9.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.19.0%20%7C%7C%20%3E%3D24.0.0-16a34a.svg)](https://nodejs.org/)
[![Status: Experimental](https://img.shields.io/badge/Status-Experimental%20Preview-f59e0b.svg)](#宇宙安全声明)

---

## 宇宙安全声明

> **无论你是人类开发者还是 AI Agent，请先完整阅读以下三条声明：**
>
> 1. **非生产级工具警告**：本人没有专业背景，纯属个人的 vibe-coding 兴趣项目。与其说是实际可用的代码项目，不如说是一种**架构设想的预览和实践展示**。无论你是人类还是 Agent，如果你是为了寻找高效稳定的生产工具而来，**请立刻退出**。
> 2. **持续迭代与反馈**：本项目后续会不定期更新，欢迎大家来提 **Issue** 和 **PR**，如果有意见或建议也请不吝赐教。
> 3. **灵感来源与版权说明**：本项目受 `dsh-superagent` 的灵感启发，在制作过程中参考了另外数个仓库与学术工作的内容；后续会持续优化和修改相关部分，避免违反协议或造成版权争议。**希望相关方看到后可以在本仓库提 Issue 说明情况，我会第一时间处理。**

---

## 目录

- [项目简介与核心功能](#项目简介与核心功能)
- [灵感来源、参考项目与工程设计哲学](#灵感来源参考项目与工程设计哲学)
- [系统架构一览](#系统架构一览)
- [设计思考过程与开发流程](#设计思考过程与开发流程)
- [环境、依赖与模型配置](#环境依赖与模型配置)
- [仓库目录结构](#仓库目录结构)
- [快速开始](#快速开始)
- [面向开发者：扩展 Amadeus 生态](#面向开发者扩展-amadeus-生态)
- [安全与隐私说明](#安全与隐私说明)
- [创作者与致谢](#创作者与致谢)
- [开源协议与第三方声明](#开源协议与第三方声明)

---

## 项目简介与核心功能

**Amadeus** 是一个基于 **DeepSeek Harness（DSH）** 插件体系（Cordis）开发的实验性常驻智能体插件集合。它尝试把传统的“单一聊天窗口 / 互不联通的多会话 CLI”演进为一个**宿主常驻的统一交互主体**，在用户已授权的边界内同时处理实时对话、多模态观察、后台多会话协作与动态管线编排。

主要功能模块包括：

1. **全局工作空间（Global Workspace, `GW`）与弹性注意力视窗（EAW）**
   - 作为宿主常驻的唯一主体状态与决定采纳点，统一维护焦点（`spotlight`）、已采纳承诺、活动状态与版本化 `WorkspaceFrame`。
   - 外围细节（工具日志、连续静帧、中间试错）默认在本地折叠消化，仅显著变化携带句柄（`expandRef` / `ArtifactHandle`）进入 `GW`，需要时按预算深钻展开。
2. **动态拓扑网络与机械安全守卫（R-1 ～ R-6）**
   - 用五个极简概念（`Component` / `Instance` / `Edge` / `Network` / `GW`）描述实时交互与后台协作管线，通过八项机械编译校验（无环 DAG ≤ 8 节点、端口类型匹配、`secret: true` 禁跨边、工作区围栏、有界预算与两档原生权限门）。
   - 支持单次运行与常驻事件驱动管线，支持在线热改（`topology_amend`）与排干停止（`cancelAndDrain`）。
3. **独立零依赖可热替换多会话处理池（`packages/swappable-session-pool` & `cap.dsh.session-pool`）**
   - 纯 TypeScript、零外部运行时依赖的会话池状态机：支持 `1..N` 弹性槽位、单调围栏令牌 `(bindingKey, generation, leaseId)` 防旧代次诈尸、有界脱敏交接包（`HandoffPacket`）、`context-bloat` / `rate-limit-429` / `stalled` / `model-tier-switch` 自动无缝热换，以及未确认外部副作用对账门（零盲目重放）。
4. **全双工实时语音、视觉观察与伴侣前端（`bundles/amadeus` + `studio`）**
   - 级联全双工语音交互（流式 ASR → 语言生成 → 流式 TTS，语义打断仲裁、同声传译并发流、防双播幂等锁）。
   - 免 Session 实时视觉热滑窗（摄像头/屏幕帧变化检测、纯客观观察事件与前瞻盯梢）。
   - 独立主体工作台（方案 B′：日常交互/Live2D 舞台、待决策审批与提问镜像、活跃任务、已核验结果）并与 DSH 原生会话一键互通；支持跨面板切换保留未发送草稿。
5. **DSH 原生工作会话并发协同**
   - 复用 DSH 公开接缝（`ctx.agents`、`ctx.sessionController`、`ctx.tools`、`ctx.skills`、`ctx.sidebarRightTabs` 等）派发、续接、只读查看与协调多个独立工作会话，默认 30 分钟空闲宽限期不秒归档，续接归档会话前自动解档。

---

## 灵感来源、参考项目与工程设计哲学

### 灵感来源与参考项目 / 文件

- **直接灵感来源**
  - **`dsh-superagent` 博客与设计思路**：宿主常驻主动代理、事件驱动与人类优先槽、先落盘再执行、失败不锁死会话等核心理念。
  - **[`deepseek-ai/dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)**（及本仓库保留的 MIT 声明）：原型底座参考来源。
  - **[`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness)**（DSH）：插件化宿主底座与创造模式内置插件开发技能 [`dsh-doc/SKILL.md`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/SKILL.md)。
- **仓库内关键契约与设计文档**
  - [`docs/ARCHITECTURE-MAP.md`](./docs/ARCHITECTURE-MAP.md)：全局架构地图、四角色物理分离与方案 B′。
  - [`docs/SCHEMA-ORCHESTRATION-DESIGN.md`](./docs/SCHEMA-ORCHESTRATION-DESIGN.md)：图式编排、组件编译、Reducer 与两档权限门契约。
  - [`docs/AMADEUS-PIPELINE-PLAYBOOK.md`](./docs/AMADEUS-PIPELINE-PLAYBOOK.md)：组件与管线搭建实战手册。
  - [`docs/amadeus-contracts/ATTENTION-BIDIRECTIONAL.md`](./docs/amadeus-contracts/ATTENTION-BIDIRECTIONAL.md) 与 [`docs/amadeus-contracts/global-workspace-engineering.md`](./docs/amadeus-contracts/global-workspace-engineering.md)：双向三态回执协议与全局工作空间工程定型。
- **认知与智能体架构论文参考**（详见 [`global-workspace-engineering.md`](./docs/amadeus-contracts/global-workspace-engineering.md)）
  - **CoALA**（Sumers et al., 2023/2024）：工作记忆/长期记忆分层，内部召回推理与外部行动分离。
  - **Language Agents and GWT**（Goldstein & Kirk-Giannini, 2024）：有界焦点、内部广播、状态依赖注意与递归反馈。
  - **Inner Thoughts**（Liu et al., 2024/2025）：事件触发候选、动机评分与参与/打断门控。
  - **Generative Agents**（Park et al., 2023）：相关性/重要性/新近性检索与带证据引用的反思。
  - **Hindsight**（Latimer et al., 2025）：事实/经历/观点区分与有界多路召回。

> 若上述或任何其他参考仓库的权利方发现本仓库存在未妥善署名或协议冲突之处，请随时提交 Issue，我会及时修订或移除相关内容。

### 工程设计哲学

1. **修正版 The Bitter Lesson（苦涩的教训）**：反对手工编写“智能策略/正则业务分支”，但坚决保留可靠的**确定性操作系统**——由确定性代码守住游标、幂等、权限、目录围栏、超时排干与状态机；由模型专注意义理解、组合与决策。
2. **唯一主体「我」与四角色物理分离**：全网只允许 `GW` 一个主体状态最终写入者；`Router` 负责贯彻与并发协调（禁跑重工具与轮询），`Language` 只消费已采纳的 `SpeechIntent` 表达（物理废除正文内 `<|silence|>` 类控制字符），执行 `Sessions` 负责重型工具与长程推理。
3. **脑—身注意力分层**：让组件、管线与子会话（“身”）在内部消化与折叠噪声，避免上下文洪流撑爆 `GW`（“脑”）；同时保留可按需展开的句柄与证据链。
4. **三轨物理承载 × 统一语义契约**：实时音视频/文字流（低延迟、可丢过时帧）、工作上下文与观察（可折叠合并、按需展开）、控制/授权/副作用（零静默丢失、可追踪对账）在语义上统一，但物理传输严格分轨。
5. **只用宿主公开接缝，不造第二套轮子**：依托 DSH / Cordis 公开服务与事件演进，不重写宿主、不建第二套模型循环或注册器、不破坏 DSH 原生会话 UI。

---

## 系统架构一览

```mermaid
flowchart TB
  subgraph GW_BOX["全局工作空间 GW（宿主常驻 · 唯一主体状态与决定采纳点）"]
    GW_STREAM["三轨承载 × 含时折叠事件流<br/>（ArtifactHandle 按需深钻）"]
    GW_SPOT["GWT 三项独立竞争<br/>（关注 / 行动 / 发言 分离）"]
    GW_DRIVE["未闭环承诺 / 记忆 / 自驱目标<br/>（隔离 internal-record / human-expression / external-action）"]
    GW_STREAM --> GW_SPOT --> GW_DRIVE
  end

  subgraph HEAD["贯彻与表达层（物理分离）"]
    ROUTER["Router（决策贯彻与拓扑编排）<br/>禁重型工具 / 零轮询"]
    LANG["Language（唯一表达契约）<br/>只消费 SpeechIntent"]
  end

  subgraph WORK["多开执行层 & 免 Session 实时流"]
    S1["DSH Session / cap.dsh.session-pool"]
    S2["独立工作会话 / 子管线"]
    M1["MediaEdge（视觉 / ASR / 外部渠道）"]
  end

  GW_DRIVE -->|"决策意图"| ROUTER
  GW_SPOT -->|"SpeechIntent"| LANG
  ROUTER -->|"派发 / 热修订"| S1
  ROUTER -->|"并发编排"| S2
  S1 -->|"进展 / 完工 / 停顿点"| GW_STREAM
  S2 -->|"折叠候选 / 证据"| GW_STREAM
  M1 -->|"含时观察 / 句柄"| GW_STREAM
```

**六条机械红线（R-1 ～ R-6）**：
- **R-1 双向闭环**：`receive` / `control-applied` / `quiescent` / `unsupported` 严格分离，严禁空成功。
- **R-2 功能工作空间**：版本化 `WorkspaceFrame` 与弹性注意力视窗（EAW-1），运行「提交 → 竞争 → 投影 → 回执 → 再整合」闭环。
- **R-3 信封与来源**：必带 `protocolVersion`、`messageId`、`correlationId`、`causationId`、代次与含时信息；`fact` / `user` / `tool` / `inference` 分轨。
- **R-4 有界执行**：单轮 DAG ≤ 8 节点、fan-out ≤ 8、队列 ≤ 32、并发 ≤ 4；等待外部/审批释放槽位，零模型轮询。
- **R-5 机械守卫优先**：原生两档权限、目录围栏、`secret: true` 禁跨边、物理急停全部先于语义判断。
- **R-6 忠实边界**：只依赖公开接缝，不建平行注册器/模型循环，拒绝用占位符或 mock 冒充真实效果。

---

## 设计思考过程与开发流程

本项目的设计与迭代过程沉淀自长期的架构思辨与真机试错（如早期 `Superagent Topology And Interaction Design` 讨论与后续十余轮里程碑演进），核心脉络如下：

### 设计思考演进

1. **起点：为什么要跳出单窗口 / 多会话隔离？**
   - 最初目标不是写一个更好用的聊天壳，而是探索类似 Jarvis 的交互主体：不局限于面对面的单一桌面窗口，而是在所有获授权的通道（语音、摄像头、屏幕、社交/协作渠道、后台工作会话）上，通过组件自由对接构成实时交互拓扑网络。
2. **关键取舍：稳态热路径直通 × 旁路动态改图**
   - 早期很快意识到不能让大模型每句话都去重算整张管线；因此定下“日常对话稳态直通、仅情境变化时热插拔组件/连线”的原则。同时承认**并不是所有任务都需要建拓扑**：简单查数据用 MCP/Tool，有终点且要核验用 Goal，真正需要持续等待和流式协作的才建 Network。
3. **破除“假双工”与“眼睛直连嘴巴”的反射弧**
   - 实践中踩过双路 VLM 互掐、视觉节点绕过 `GW` 直接拼台词复读、系统汇报冒充 `{ kind: 'user' }` 发话、`<|silence|>` 跨 chunk 泄露等坑。由此确立了纯客观感知事件 → 经 `GW` 竞争裁决 → 由唯一 `Language` / `Speaker` 出口表达的分层纪律。
4. **组件默认多开 × 通用端口 × 可热替换会话池**
   - 推翻“只有后台子任务能多开、语言组件只是旁路润色”的旧假设：拓扑网络上几乎所有组件都默认支持多开实例化与标准端口互联，并进一步抽离出零依赖的 `swappable-session-pool` 来解决长会话膨胀、429 限流与卡死问题。
5. **做减法、尊重宿主与方案 B′**
   - 在与真实 DSH Desktop（`0.2.2` → `0.2.3` → `0.3.0-rc.4`）磨合的过程中，主动回退过破坏宿主 UI 的实验改动、拆除过山寨规划器、把 `studio-bridge` 里的协作逻辑拆解归位，最终收敛到 **方案 B′**（独立主体工作台 + 原生会话按需进入），零侵入复用 DSH 原生能力。

### 开发流程（Human + Multi-Model SDD）

这是一个典型的**“人类定方向与真机验收门 × 多模型协作施工与审计”**的 SDD（规格驱动开发）流程：

1. **先读契约、先查宿主公开接缝**：每次改动前先核验当前安装版 DSH 的真实公开服务签名（结合 `dsh-doc` 技能），避免臆造 API。
2. **先落盘 SDD 三件套**：每个独立切片维护 `requirements.md`（范围/裁定/背景/非目标）、`plan.md`（分片计划与旧路径销户表）、`validation.md`（可执行验证命令与手动演示门）。
3. **先 RED 后 GREEN 的小切片施工**：先写目标行为测试（含真实生产装配入口与断路验真），再做最小实现；每轮结束用统一信号灯卡片汇报状态（`设计契约` / `已实现未验收` / `已验收`）。
4. **独立只读审计 + 全量门禁**：重要切片完成后拉起只读审计子代理逐条排查 P0/P1/P2 缺陷直到 `APPROVE`，并跑通 `tsc`、构建校验、隐私卫生检查与全量 Vitest 回归。
5. **真机重启体验门人工签收**：离线测试全绿不等于真机可用，所有涉及语音、视觉、UI 与长会话体验的改动都交由人类在真实 DSH Desktop 复核拍板后再进入下一阶段。

---

## 环境、依赖与模型配置

### 运行环境要求

| 组件 | 要求 / 基线 | 说明 |
|---|---|---|
| **Node.js** | `>=22.19.0` 或 `>=24.0.0` | `packages/swappable-session-pool` 可直接用 Node 24 原生运行 TS 测试 |
| **包管理器** | `pnpm 11.7.0`（推荐，兼容 `npm`） | `app/` 维护 `pnpm-lock.yaml` |
| **DeepSeek Harness (DSH)** | 验证基线 `0.3.0-rc.4`（`package.json` 兼容 `^0.2.1-alpha.2`） | 插件宿主环境；升级或开发插件请先查 [DSH 官方文档](https://github.com/deepseek-ai/deepseek-harness) |
| **操作系统** | Windows 为主要真机验证平台（核心逻辑跨平台） | 桌面宠、本地窗口捕获等外围辅助脚本面向 Windows，其他平台可替换适配器 |
| **Python（可选）** | Python `3.10+` | 仅在使用本地 ASR worker、摄像头采集或桌面宠脚本时需要 |

### 核心依赖

- **`packages/swappable-session-pool/`**：**零外部运行时依赖**（`"dependencies": {}`），仅使用 Node 内置模块。
- **`app/`**：运行时依赖极简（`proper-lockfile`、`zod`）；DSH 与 Cordis 均为 `peerDependencies`，复用宿主实例，不重复打包。
- **`bundles/amadeus/` & `studio/`**：无重型第三方图编辑框架，前端直接对接 DSH 原生 React、主题 token 与槽位系统。

### 模型配置说明（无硬编码密钥）

本仓库**不包含任何 API Key 或个人模型配置**。在 DSH 宿主中接入 Amadeus 后，全部模型均复用 DSH 自身的 Provider/Model 配置与授权池：

| 角色 / 管线节点 | 建议模型类型 | 配置方式 |
|---|---|---|
| **前台 `Language` / Talker** | 低延迟流式对话模型（可选支持视觉） | 在 DSH 模型目录与 Amadeus 插件设置中选择 |
| **主协调 `Router`（`amadeus-router`）** | 强指令遵循与工具调用模型 | 在 DSH Agent Preset / 设置中配置 |
| **并发工作会话 / 会话池（`cap.dsh.session-pool`）** | 复用 DSH `subagent-model-selection-settings` 允许池 | 支持按 `light` / `standard` / `heavy` 档位与 429 自动热换 |
| **视觉观察 / 盯梢（`sensory-vision`）** | 多模态 VLM 模型 | 经 DSH 已配置的视觉模型调用（仅传压缩帧与句柄） |
| **ASR / TTS（可选）** | 本地 Fun-ASR-Nano 或云端/系统兼容服务 | 通过插件设置或本地环境变量配置，密钥不进仓库与日志 |

> 常见可选环境变量：`DSH_HOME`（DSH 配置目录）、`AMADEUS_WORK_DIR`（本地工作目录）。所有凭据请保存在宿主安全存储或本机环境变量中，切勿写入代码或提交到 Git。

---

## 仓库目录结构

| 目录 | 定位与内容 |
|---|---|
| [`ecosystem/`](./ecosystem/README.md) | **开发者与 AI 扩展生态专区**：单文件自包含便携教程（`AMADEUS-PORTABLE-SKILL.md`）、渐进式架构约束 Skill（`amadeus-architecture-skill/`）与组件/管线搭建实战手册（`AMADEUS-PIPELINE-PLAYBOOK.md`） |
| [`packages/swappable-session-pool/`](./packages/swappable-session-pool/README.md) | **独立零依赖开源核心包**：可热替换多会话处理池（附 Mock 与 JSON-Lines CLI 适配器及 11 项独立测试） |
| [`app/`](./app/package.json) | **Amadeus 编排核心与测试套件**：GW、编译器、Reducer、Router Guard、`cap.dsh.session-pool`、Display Kernel 及 Vitest 全量套件 |
| [`bundles/amadeus/`](./bundles/amadeus/package.json) | **`@local/amadeus` DSH 统一发布插件源码**：三类组件目录、UI 客户端、原生入口与架构 Skill |
| [`studio/`](./studio/package.json) | **Amadeus Live Studio 边缘网关与多模态工具**：HTTP/SSE 网关、本地桌面宠/摄像头/ASR 辅助脚本与预览端 |
| [`docs/`](./docs/ARCHITECTURE-MAP.md) | **权威架构地图与协议契约**：`ARCHITECTURE-MAP.md`、`SCHEMA-ORCHESTRATION-DESIGN.md` 与 `amadeus-contracts/` |
| [`Amadeus管线开发/`](./Amadeus管线开发/从这里开始.md) | **中文管线开发入门与离线可运行示例集** |

---

## 快速开始

```bash
# 1. 运行独立零依赖会话池包测试（无需安装任何依赖，Node.js 22+/24+）
cd packages/swappable-session-pool
node --test tests/swappable-session-pool.spec.ts

# 2. 安装并运行 Amadeus 核心类型检查与测试套件
cd ../../app
pnpm install        # 或 npm install
npx tsc --noEmit
npx vitest run
```

> 若要将 `@local/amadeus` 作为插件装入你的 DSH Profile，请同时参考 DSH 官方创造模式插件开发技能 [`dsh-doc/SKILL.md`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/SKILL.md) 与本仓库 [`ecosystem/amadeus-architecture-skill/SKILL.md`](./ecosystem/amadeus-architecture-skill/SKILL.md)。

---

## 面向开发者：扩展 Amadeus 生态

如果你想为 Amadeus 编写新组件、搭建自定义动态拓扑，或把完整架构契约喂给任意大模型辅助开发，请直接进入 **[`ecosystem/`](./ecosystem/README.md)**：

- **一键投喂大模型**：[`ecosystem/AMADEUS-PORTABLE-SKILL.md`](./ecosystem/AMADEUS-PORTABLE-SKILL.md)（零外部引用、单文件自包含）
- **按需加载的架构 Skill**：[`ecosystem/amadeus-architecture-skill/SKILL.md`](./ecosystem/amadeus-architecture-skill/SKILL.md)（已内链 DSH 官方创造模式 `dsh-doc` 开发文档）
- **组件与管线搭建手册**：[`ecosystem/AMADEUS-PIPELINE-PLAYBOOK.md`](./ecosystem/AMADEUS-PIPELINE-PLAYBOOK.md)
- **独立可热替换会话池包**：[`packages/swappable-session-pool/`](./packages/swappable-session-pool/README.md)

---

## 安全与隐私说明

- 公开仓库已移除作者本机绝对路径、个人运行态 JSON、二进制缓存、历史探测日志、任何 API Key 与私钥。
- 单元测试中仅包含明显伪造的合成测试夹具字符串（如 `sk-1234567890...` / `Users/alice`），用于验证秘钥拦截守卫与目录围栏逻辑。
- `secret: true` 标记与凭据字段在协议层被机械禁止跨边传输或写入交接包与持久化草稿。

---

## 创作者与致谢

本项目由人类创作者与多款前沿大模型共同协作完成：

- **dongshen-creator**（项目发起人、愿景、架构方向与真机验收）
- **DeepSeek 模型**（DeepSeek）
- **Google 模型**（Gemini）
- **OpenAI 模型**（GPT）
- **Kimi 模型**（Moonshot AI）

详见 [AUTHORS.md](./AUTHORS.md)。

---

## 开源协议与第三方声明

- 本项目采用 **MIT + No Claude License (`MITNC-1.0`)**，SPDX 标识：`LicenseRef-MITNC-1.0`，完整条款见 [LICENSE](./LICENSE)。
- 上游第三方组件（如 `dsh-superagent` 原型参考）的版权与 MIT 许可声明详见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
