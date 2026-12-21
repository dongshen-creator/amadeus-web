# M2 架构设计契约、DSH 公开接缝核验与胶水层三路归位清单

状态：设计契约（阶段 0 落盘，动工前基准）。
对齐：[SCHEMA-ORCHESTRATION-DESIGN.md](./SCHEMA-ORCHESTRATION-DESIGN.md)、[roadmap.md](../.specify/memory/roadmap.md)、`D:\deepseek amadeus project\amadeus\tmp\plugin-survey\REPORT.md`。

---

## 1. 本机运行版 DSH Desktop 公开 Cordis 接缝只读核验

核验基线：
- 本机安装版本：`@deepseek-ai/dsh@0.2.2-rc.5`（路径：`D:\Programs\Nodejs\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`）
- 本机 Desktop Profile：`~/.dsh\profiles\desktop\cordis.patch.yml`（`defaultPreset: danger-full-access`，`@local/amadeus` 通过 Junction 指向 `<AMADEUS_REPO>\bundles\amadeus`）
- 原则：只依赖稳定 Cordis 服务名与事件名，严禁硬编码上游易漂移内部包路径（R-6）。

### 1.1 重点核验的 7 个公开接缝

| 接缝名称 | 所属包（本机 0.2.2-rc.5） | 核验源码锚点 | 实测公开签名与关键行为约束 | M2 使用策略 / 已发现契约偏差 |
|---|---|---|---|---|
| **`ctx.agentPresets`** | `@deepseek-ai/dsh-agent-preset-registry` | `src/index.ts:27-31,54-117,193-306` | `register(def)` 返回异步 disposer；`list()` 返回 `AgentPreset[]`；`resolve(id?)`；`presetForSession(session)`；`mount(ctx, id?)` 绑定未发布 Agent；`readDocument(id)`；触发 `agent-preset/selected` 事件 | **M2-G1** 用于注册精简 `amadeus-worker` 原生 Preset（通过 `dsh-agent-preset` 声明或 `ctx.agentPresets.register`），白嫖 DSH 会话级插件树隔离与代际回收 |
| **`agent/assistant-stream`** | `@deepseek-ai/dsh-agent` | `src/runtime-types.ts:155-188,392-400` | Cordis `emit`（scope-filtered by `Agent`）：payload `{ agent, frame: AssistantStreamFrame }`，`frame.type ∈ 'start' \| 'chunk' \| 'end'`，带单调 `revision`、`attemptId`、`index`、`time`、`chunk: StreamChunk`、`outcome` | **M2-G1** `DshSessionNode` 订阅该流式事件实现实时零轮询观测与探照灯 `inspect()` |
| **`agent/pre-step`** | `@deepseek-ai/dsh-agent` | `src/runtime-types.ts:139-146,340-351` | Cordis `waterfall`（scope-filtered by `Agent`）：`(payload: { agent, messages, turn, step, signal, modelSelection }, next) => Promise<PreStepDecision>`；`PreStepDecision = { kind: 'reject' } \| { kind: 'enter', messages, startsRequestSeries? }`；**必须调用 `next()` 委托** | **M2-G1** 用于在合法步边界注入最小受权投影与 K7 策略提示，严格遵守 R-5（不热改已发请求） |
| **`tools/pre-execute`** | `@deepseek-ai/dsh-tools` | `src/events.ts:8-18` | Cordis `waterfall`（scope-filtered by `ToolsService`）：`(exec: ToolExecution, next) => Promise<PreToolDecision>`；`PreToolDecision` 为 `'allow' \| 'deny' \| 'cancel' \| 'ask'`；**注释明文规定：“Async gates must observe `exec.signal`; the registry rechecks cancellation after they settle but never abandons their promise.”** | **M2-G0 发现致命 Bug**：`dsh-work-bridge.ts:2283` 调 `hostApproval.request()` 时**未透传 `exec.signal`**，取消时 Promise 永不收敛导致工具链挂死！必须透传 `exec.signal` 并加有界超时 |
| **`ctx.sessionProjections`** | `@deepseek-ai/dsh-session-projection` | `src/index.ts:30-73,83-120,282-340` | `register(def: ProjectionDefinition<K,S>) => Promise<ProjectionHandle<S>>`；handle 提供 `stateOf(session)`、`readerFor(session)`、`dispose()`；支持宿主侧 `snapshot(session, keys)` 与客户端 `faceOf(key)` | **M2-G1/G3** 用于零重复维护读取 `permissions`、`timeline`、`inbox`、`modelSelection` 等 DSH 原生投影 |
| **`ctx.approval` & `approval/request`** | `@deepseek-ai/dsh-user-approval` | `src/index.ts:25-29,56,68,211-222,242-333` | `OUTCOMES = ['allowed-once', 'rejected', 'cancelled', 'unavailable']`；`request(req)` 先查 `effectivePolicy(session)`，**`'never'` 直接返回 `'rejected'` 不触发 waterfall**；触发 `approval/request` waterfall 后将非词表值一律规范化为 `'unavailable'`（fail-closed）；`setPolicy(agent, 'ask' \| 'never')`；`overrideOf(session)` | **M2-G0 发现致命 Bug**：`dsh-work-bridge.ts:2338,2369,2462` 在 `approval/request` 返回 `'approved'`（不在 DSH `OUTCOMES` 中！），真实 DSH 宿主将其强行归为 `'unavailable'`，触发 `tools/pre-execute` 再次降级弹检查点并造成连环误弹/点不掉！必须修正为 `'allowed-once'` |
| **`ctx.permissionPresets`** | `@deepseek-ai/dsh-permission-presets` | `src/index.ts:39-43,174-200,283-418` | 公开方法：`catalog()`、`defaultPreset`、`names`、`current(session)`、`resolve(name)`、`optionOf(name)`、`set(session, name)`、`registerAuto(admit)`；**不存在 `setPreset(...)` 方法**；`set(session, name)` 写入 `permission/preset`、`sandbox/mode`、`approval/policy` | **M2-G0 发现致命 Bug**：`dsh-work-bridge.ts:1860` 仅检查不存在的 `setPreset`，且传入 `{ id: sid }` 伪造对象时 `current()`/`set()` 抛异常静默吞错，导致长会话/复用会话回退到 `workspace-write + ask` 误弹审批！必须使用真实 `Session` 引用调用 `set(session, name)`（并兼容 `setPreset` mock）及 `ctx.approval.setPolicy(agent, policy)` |

### 1.2 M2 优先复用的 DSH 原生能力清单（零重造轮子）

| DSH 原生插件 / 服务 | 作用 | M2 复用方式 |
|---|---|---|
| `dsh-time-context` | 步前注入准确时间上下文 | `amadeus-worker` Preset 直接挂载，不再手拼时间提示词 |
| `dsh-compaction-basic` + `dsh-tool-result-pruner` | 长会话自动/手动上下文压缩与工具结果头尾裁剪 | 通过 `ctx.compaction.compactNow(agent, signal)` 与 Preset 内置挂载复用 |
| `dsh-compaction-image-offload` | 图像超预算时自动卸载最老图像并重试 | 视觉长会话直接白嫖，不再在胶水层重复写图片淘汰队列 |
| `dsh-llm-retry` | 模型请求失败重试策略 | `DshSessionNode` 托管会话直接继承 |
| `dsh-tool-jobs` | 后台长时作业注册、输出查看与终止 | 长时作业/SSH 等待与 `waiting-external` 语义对齐 |
| `dsh-tool-subagent-control` + `subagent-model-selection-settings` | 子代理派发/消息/打断/等待与模型池白名单 | 保持只读复用 DSH 原生子代理模型池配置，不建第二套模型目录 |

---

## 2. 现有 `studio-bridge.js` 胶水层资产盘点与三路精准归位清单

`<AMADEUS_STUDIO_DIR>\studio-bridge.js`（当前 10,088 行）沉淀了大量经过真机磨合的宝贵协作逻辑。M2 **严禁一刀切丢弃**，按「**能用组件定义就用组件定义 / 能给编排层决定就给编排层决定 / 传输外壳保持极薄**」原则逐项三路归位：

| # | 既有胶水资产（`studio-bridge.js` 位置） | 核心协作价值（不可丢失） | M2 归位类别 | M2 目标落点与改造边界 |
|---|---|---|---|---|
| 1 | **流式双轨输出与标签净化**（`createAvatarTagFilter`, `stripAvatarControlTags`, `translateClauseViaModel`, L582-655, 1203-1233, 1657-1680） | 字幕轨/语音轨双语流式分离、`[exp:][mot:]`/内部前缀/signal 块跨 chunk 无泄漏剥离 | **独立组件** | 归入 `components/processing/cognition/` 与 `components/output/speech-sanitizer`（标准 `speech-output` 端口），消除 `studio-bridge.js` 与 `amadeus-cognition` 双份重复正则 |
| 2 | **单路播报仲裁与租约续期**（`audioArbitrator`, `speechOutputPipeline`, L1173-1234） | 主 UI 与独立桌宠单路播报租约防撞、服务端幂等去重锁、tts-pipeline 诊断遥测 | **独立组件** | 已初拆至 `components/output/speaker/`；M2-G1 包装为 `AmadeusNode`（暴露 `speech-output` 端口 + `inspect()` 播报进度 + `control()` 急停排干） |
| 3 | **TTS→ASR 回声参考对齐**（`ttsEchoRefs`, `registerTtsEchoRef`, `isSelfTtsEcho`, L1022-1068） | 跨中/日/英字符二元组重叠过滤、3.8s 播放尾窗自回声抑制 | **独立组件** | 归入 `components/input/asr/echo-guard.js`（M2-G2 与硬件 AEC + 近场人声置信组成三层抗干扰） |
| 4 | **视觉帧环形缓冲与变化检测**（`cameraFrameBuffer`, `screenFrameBuffer`, `computeVisualChangeScore`, `evaluateVisualFrameProactively`, L69-94, 1295-1324, 3803-3969） | 屏幕/摄像头/贴图通道物理隔离不互挤、变化分数计算、防重帧去抖、无死锁 `stop-drain` | **独立组件** | 归入 `components/input/sensory-vision/`（`AmadeusNode`：`visual-frame` 端口 + `inspect()` 按游标拉最新帧 + `salienceGate` 时空异常点火 + K7 FPS 调制） |
| 5 | **本地屏幕/摄像头进程管理**（`captureNativeSingleFrame`, `captureLocalWindowsScreen`, `stopManagedScreenObserve/VideoObserve`, L115-185, 1397-1655） | 单调 token 防竞态复活、子进程跟踪与取消强杀、排干回执 | **独立组件** | 归入 `components/input/sensory-vision/capture-drivers.js`，脱离 HTTP 网关 |
| 6 | **版本化对话账本与分层长记忆**（`chatLedger`, `recordChatEntry`, L752, 1682-1693, 9195-9211） | 独立 JSONL 持久化、密钥正则脱敏、近期原文+滚动摘要+按需召回 | **独立组件** | 归入 `components/processing/memory-ledger/`（`AmadeusNode`：支持 `inspect(query)` 探照灯检索，M2-G0 先止血保证用户输入必落盘不丢失） |
| 7 | **全局只读知识索引与主动探究器**（`knowledgeIndex`, `proactiveExplorer`, `synthesizeDeepKnowledgeWithLlm`, L753, 3252-3339） | 跨工作区/历史会话只读深挖、`evidenceDepth` 认识论分层、用户画像提炼 | **独立组件** | 归入 `components/processing/knowledge-node/`（`AmadeusNode`：`viewport-window` 视口切片 + `inspect()` 实时只读钻取） |
| 8 | **环境态势遥测快照**（`buildAmbientTelemetrySnapshot`, L1793-1877） | 实时本地时间/时区/活跃工作区/感官开关/运行任务数（`live-observation`） | **独立组件** | 归入 `components/input/telemetry/`（并与 DSH 原生 `dsh-time-context` 协同） |
| 9 | **子代理模型池路由与临时会话自动归档**（`subagentModelRouter`, `ephemeralSessionRegistry`, `maybeAutoArchiveEphemeralSession`, L1236-1287） | 只读对齐 DSH 原生模型池、保护用户既有会话绝不误归档、临时子会话写回结论后自动归档 | **独立组件 + 编排层策略** | 归档账本保留在 `components/processing/session-orchestrator/`；选模型/选会话/临时归档决策权交由编排层与模型动态决定（M2-G3） |
| 10 | **前台先行动取回执规划器**（`pre-speech-act-before-claim`, `handleNegotiatedStructuredSignal`, `executeForegroundSessionAction`, L4860-5555, 9324-9422） | 先执行真实动作拿到 verified receipts 再开口（防空口编造）、并发执行多动作 | **交由编排层动态决定** | 不再写死在 `/api/chat/stream` 路由内；拆为编排层的动态工具/拓扑决策阶段，允许模型自由决定直答、探查 `inspect()`、调 MCP 或驱动 `DshSessionNode` |
| 11 | **实时会话内容观察与主动认知评估**（`watchPolicies`, `evaluateRealtimeSessionEvent`, `wakeCognitiveEngineOnEvent`, `flushProactiveBatch`, L2426-3160, 3344-3490） | 开放自然语言 `naturalDirective`、防自激间距、多源聚合与 DND 底线 | **交由编排层动态决定（M2-G2 时空门控升级）** | 旁路过滤下沉为各 `AmadeusNode.salienceGate`（有提示目标匹配 + 无提示时空异常），过阈后唤醒异步主脑自由决定开口/静默/干活 |
| 12 | **语义回合仲裁与打断排干**（`/api/turn/arbitrate`, `triggerBargeIn`, `abortAllActiveStreams`, L5557-5596, 6931-7118） | 4 策略流控（`append-stream`/`queue-after-current`/`merge-pending`/`interrupt-and-pivot`）+ R-5 机械急停与代次推进 | **独立组件 + 编排层** | 机械急停与已播游标归 `components/processing/turn-manager/`（M2-G2 补齐 `ignore-noise`）；语义流控由编排层调用 |
| 13 | **多步 Async ReAct 持久化引擎绑定**（`asyncReactEngine`, `cancelGoalAndSessions`, `sweepZombieGoalsNow`, L3492-4105） | 断电可恢复 Stored Work、同计划强复用会话、机械取消零新会话、僵尸计划清扫 | **独立组件 + 编排层** | 引擎本体已在 `app/src/orchestration/async-react.ts`；步骤分派适配器归入 `components/processing/session-orchestrator/`，路由选择交编排层 |
| 14 | **审批与权限会话协同桥接**（`/api/dsh/permissions`, `/api/dsh/approvals/resolve`, `/api/workspace/checkpoint/resolve`, L6028-6121, 6348-6383） | 跨会话权限最小交集、非阻塞审批栏、语音/点击双通道处置 | **独立安全守卫（R-5）** | 机械守卫逻辑收敛在 `app/src/orchestration/dsh-work-bridge.ts`（**M2-G0 立即止血修复**），HTTP 路由只做极薄转发 |
| 15 | **动态站点通道热挂接**（`dynamicSiteChannels`, `connectDynamicSiteChannel`, L4240-4451） | 运行时将任意外部站点/频道热插拔为标准 input/output 通道与独立 `audienceScope` | **独立组件（M2-G3 异构节点范式）** | M2-G3 升级为通用 `AmadeusNode` 注册协议，涵盖常用 MCP 与持续运行异构互动插件 |
| 16 | **HTTP / SSE / WebSocket / 跨窗同步与桌宠进程启动**（`handleRequest`, `handleUpgrade`, `broadcastEvent`, `/api/pet/*`, L5598-9945） | 跨窗口 `chat_sync`、SSE 实时投影、RFC6455 WS PCM 音频流、桌宠回环令牌启动 | **极薄传输外壳** | 保留在 `surfaces/gateway/`，只负责协议编解码、鉴权与事件推送，逐步剥离全部业务与编排状态机 |

---

## 3. 极简统一节点契约 `AmadeusNode`（M2-G1 核心契约）

一体化原则：**全网只有一张多速率拓扑网——外周高频知觉默认本地默跑不吵工作空间，全局工作空间作为探照灯想查任意节点时一探即达。**

薄契约、零重框架、不锁自由度：每个组件（音视频流、工作区文件、MCP/异构插件、DSH 原生会话、未来具身节点）只需暴露 4 个极简口：

```ts
export type StandardChannelKind =
  | 'audio-stream'     // 连续 PCM/音频流、VAD/ASR 帧
  | 'visual-frame'     // 摄像头/屏幕/图片多速率帧流
  | 'viewport-window'  // 文件/长文档/会话历史的按游标滑动视口切片（支持边看边聊与流式朗读续读）
  | 'event-salience'   // 旁路低噪显著性点火事件（带 absTime, deltaT, duration）
  | 'session-control'  // DSH/异构会话控制指令与三态回执
  | 'speech-output'    // 双轨字幕/语音播报输出与已播游标本体感觉

export interface AmadeusNode {
  readonly nodeId: string
  readonly category: 'input-channel' | 'processing' | 'output-channel'
  /** 1. 端口声明：可直接选用 6 类预置标准信道，也允许自由扩展自定义端口，不锁死连接拓扑 */
  readonly ports: {
    readonly inputs: readonly PortDecl[]
    readonly outputs: readonly PortDecl[]
    readonly channels?: readonly StandardChannelKind[]
  }
  /** 2. 探照灯穿透探查口：全局工作空间按游标/时间窗实时直拉有界切片（统一绝对时间戳、证据深度与 R-6 脱敏） */
  inspect(query: {
    readonly cursor?: string | number
    readonly windowMs?: number
    readonly maxBytes?: number
    readonly maxItems?: number
    readonly filter?: Record<string, unknown>
  }): Promise<{
    readonly ok: boolean
    readonly nodeId: string
    readonly observedAt: number       // 绝对时间戳 ms
    readonly evidenceDepth: 'live-observation' | 'content-verified' | 'pointer-only' | 'inference'
    readonly cursor: string | number | null
    readonly hasMore: boolean
    readonly slice: unknown           // R-6 脱敏后的有界切片
  }>
  /** 3. 轻量旁路门控点火出口：平时默跑不吵工作空间，过阈（自顶向下目标匹配或自底向上时空异常）才上报 */
  readonly salienceGate?: {
    subscribe(onIgnition: (signal: {
      readonly nodeId: string
      readonly absTime: number
      readonly deltaT: number
      readonly duration: number
      readonly mode: 'prompted-target' | 'unprompted-anomaly'
      readonly score: number
      readonly summary: string
      readonly inspectCursor?: string | number
    }) => void): () => void
  }
  /** 4. 直连控制与 K7 策略调制：R-1 三态回执（receive/control-applied/quiescent）+ R-5 急停直达 */
  control(cmd: {
    readonly action: 'start' | 'pause' | 'resume' | 'seek' | 'cancelAndDrain' | 'modulatePolicy'
    readonly requestMessageId: string
    readonly cursor?: string | number
    readonly policy?: Record<string, unknown>
    readonly reason?: string
  }): Promise<{ readonly ok: boolean; readonly receipts: readonly ControlReceipt[] }>
}
```

---

## 4. M2 分组切片路线（M2-G0 ~ M2-G3）与人审验收门

| Group | 规格目录 | 核心交付 | 独立验收与人审门 |
|---|---|---|---|
| **M2-G0（当前执行）** | `017-m2-g0-long-session-approval-deadlock` | 彻底根治长会话 `danger-full-access` 误弹审批、审批点不掉（`stale-approval` 僵尸锁 + `'approved'` vs `'allowed-once'` 词表错配）、以及点掉后聊天无 LLM 输出且用户输入不进 `chatLedger` 的全部死锁链条 | RED→GREEN 全量单测 + 真实 DSH/网关端到端压测与真机验证 → **经用户确认后再开 M2-G1** |
| **M2-G1** | `018-m2-g1-amadeus-node-and-dsh-native` | 落地极简 `AmadeusNode` 四口契约 + 6 类预置信道；按 §2 拆解胶水层核心组件；注册精简 `amadeus-worker` 原生 Agent Preset 并包装 `DshSessionNode`；工作区文件/DSH 会话/视听流统一接入 `inspect()` 与 `viewport-window`（支持长文档逐窗流式朗读与插话游标续读） | 双管线共核验证 + 长文档流式朗读插话续读真机演示 → 用户确认 |
| **M2-G2** | `019-m2-g2-proprioception-anti-noise-spatiotemporal` | 发声本体感觉（`speaker` 实时回写已播句/字游标）；三层抗干扰（AEC + 近场人声置信 + `TurnArbitrator` `ignore-noise`）；MOSS-VL 式 `(absTime, deltaT, duration)` 时空门控（自顶向下目标匹配 + 自底向上异常显著性）秒级唤醒真异步主脑 | 三层抗干扰回放测 + 可变帧率时空点火延迟测 + 真机口语打断续说验证 → 用户确认 |
| **M2-G3** | `020-m2-g3-heterogeneous-routing-and-focus-ui` | 常用 MCP 与至少 1 个持续运行可 K7 实时调参的异构互动插件接入 `AmadeusNode` 拓扑网；子代理模型池内高自由度自主路由；DSH 侧栏/主界面轻量呈现 `Focus Viewport` 与活跃节点一键接管；M2 全场景真机回归 | 异构 K7 实时调参演示 + 全场景端到端真机回归验收 → M2 结项 |
