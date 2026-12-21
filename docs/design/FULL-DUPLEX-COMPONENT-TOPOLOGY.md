# Amadeus 全双工多模态组件-管线拓扑与源码/许可核实报告

状态：设计契约（含已核实源码/许可事实，不宣称真机麦克风/摄像头/模型调用已验收）。

## 1. 已核实的外部参考与许可裁决

### 1.1 级联全双工参考选型：`pipecat-ai/pipecat`
- **核实来源**：GitHub `pipecat-ai/pipecat`（`main` 分支，2,302 文件，公开 `LICENSE` 原文已逐字核对）。
- **许可证**：**BSD-2-Clause**（Copyright 2024–2026 Daily），允许修改、派生与商用，只需在文档中保留归属声明。
- **排除理由对照**：
  - `TEN-framework/ten-framework`：非 OSI 开源（自定义 Apache-2.0 附带 Agora 竞争与端侧硬件限制条款），排除。
  - `livekit/agents`：深度绑定 LiveKit WebRTC SFU 房间基础设施，不适合作单机 Windows DSH 插件底座。
- **采纳的核心架构机制（TypeScript/ESM 洁净室适配）**：
  - 帧流级联处理（`AudioFrame` / `VADFrame` / `TranscriptFrame` / `UtteranceCandidateFrame` / `TTSAudioFrame` / `PlaybackStateFrame` / `LipSyncFrame`）；
  - 独立并发阶段（`mic-in → vad → asr → speech-composer → tts → speaker`），原始音频走**显式有界组件媒体边**（`MediaEdge`），不进 Workspace；
  - 打断（Barge-in）触发**代次递增（`generation += 1`）+ 队列即时冲刷（flush）+ 上下游取消与三态排干（`receive / control-applied / quiescent`）**；
  - 显式**回声参考门控（Echo-Reference Gate / AEC boundary）**：扬声器播放参考帧反馈给 `vad` 抑制自回声，避免助手把自己声音当用户插话。

### 1.2 皮套与视觉参考核实：`ai-poet/amadeus-system-new`
- **核实来源**：GitHub `ai-poet/amadeus-system-new`（`main` 分支，118 文件，实读 `README_EN.md`、`src/constants/live2d.ts`、`src/components/Live2dModel/AnimationControl.ts`、`service/webrtc/ai/emotion.py`、`src/components/VideoChat/index.tsx`）。
- **许可证风险（高）**：
  - 仓库**无 `LICENSE` 文件**（GitHub API 返回 `license: undefined`）；
  - 内含专有二进制 `public/utils/live2d/live2dcubismcore.min.js`（Live2D Cubism SDK 专有运行库）与受版权保护的动画角色立绘/远端模型 URL（`static.amadeus-web.top/live2dmodels/steinsGateKurisuNew/...`）；
  - 自带独立 Electron + Express + Python WebRTC 三套宿主。
- **裁决（严格零侵权、零第二宿主）**：
  - **禁止复制任何源码、Live2D 二进制或角色素材，禁止照搬其独立宿主**；
  - **仅吸收其通用配置与交互设计理念，以原创 MIT TypeScript/ESM 代码重构为 DSH 插件组件**：
    1. 皮套控制参数化配置（模型路径/缩放/偏移/表情映射/头眼微动与眨眼平滑边界，用户自行配置合法素材，核心与插件不内置第三方版权模型）；
    2. 说话状态与音频振幅驱动口型（`mouthOpenY ∈ [0, 1]`）+ 表情标签（`neutral / happy / thinking / surprised / concerned / speaking`）与扬声器真实播放状态及 `generation` 强绑定；
    3. 视觉低分辨率有界采样配置（默认 `320×240`、质量 `0.6`、显式采样间隔与字节上限），原始图像仅走私有组件边，产出的描述**必须标注 `provenance.kind = 'inference' | 'candidate'` 与 `confidence`**，绝不作为 `fact` 或广播原始图像。

## 2. 已核实的 DSH 公开接口（`0.2.1-alpha.2` 已装包源码核实）

- **Cordis Service（`@deepseek-ai/cordis@4.0.5-alpha.1`）**：`class AmadeusOrchestrationService extends Service` 调用 `super(ctx, 'amadeus')`（仅 2 参，无第 3 布尔参）。外围插件禁止写不存在的 `{ optional: [...] }`，统一使用 `ctx.inject(['amadeus'], child => { ... })`（可选响应式挂载）或 `ctx.get('amadeus')`；注册全部包在 `ctx.effect(() => cleanup)` 中，卸载自动清理。
- **模型与会话接缝（`@deepseek-ai/dsh-agent` / `dsh-llm` / `dsh-tools` / `dsh-system-prompt`）**：
  - 复用 `ctx.llm.stream(options)` / `ctx.llm.prepareCall(config, signal)` 或隔离 `Agent`（取消用 `agent.cancel(cause, options)`，事件监听 `ctx.on('session/event', ...)` 观察 `turn/end` / `assistant/message`）；
  - 对 `deliberation` 与 `speech-composer` 使用 `agent.ctx.tools.restrict({ allow: [] })`（或最小声明工具集）与 `ctx.tools.guard()` 机械隔离权限；
  - 绝不向 `Session.append()` 写入自定义事件类型（`dsh-doc-skill/references/practices.md`）。

## 3. 统一组件-管线拓扑与职责边界

```text
[<AMADEUS_REPO>\app]  主体核心（AmadeusOrchestrationService）
  ├─ compile.ts      八项机械编译守卫（R-4/R-5）
  ├─ envelope.ts     双向信封 + 五类来源 + 三态回执 + unsupported（R-1/R-3）
  ├─ workspace.ts    功能工作空间：竞争选焦点 + 最小授权投影 + 再整合（R-2）
  ├─ reducer.ts      七态确定性 DAG Reducer + waiting-external + CAS 取消排干（R-4）
  ├─ media-edge.ts   显式有界组件边：代次围栏 + 背压 + 插话冲刷（R-4/R-5）
  ├─ assembler.ts    无业务专名确定性 C1-C8 动态装配器（K1/K2）
  └─ host-service.ts 薄 Cordis Host Service（ctx.amadeus），不造第二注册器/模型循环（R-6）

[<AMADEUS_STUDIO_ROOT>\]  四个独立可安装的 DSH Bundle 插件包（符合 dsh-doc-skill）
  ├─ amadeus-cognition/      贡献 2 个独立 processing 组件：
  │    ├─ deliberation       全局思维：读授权投影，吐结构化 Plan/patch/约束/候选；禁直接对人说话、禁扩权
  │    └─ speech-composer    语言机能：仅读获准投影（意图/焦点/事实/候选/人格规则），产带来源+代次 utterance 候选；禁持执行工具
  ├─ amadeus-voice-duplex/   贡献 5 个独立级联全双工组件：
  │    ├─ mic-in (input)     真实/模拟设备驱动边界，推送 PCM 帧到显式音频边
  │    ├─ vad (processing)   并发监听 + 回声参考门控；检测到用户插话立即触发代次递增与取消排干
  │    ├─ asr (processing)   消费语音段产出带来源转写候选，提交 Workspace（非 raw 音频）
  │    ├─ tts (processing)   消费 speech-composer utterance 候选，分块合成音频帧至显式边，支持中途取消
  │    └─ speaker (output)   并发播放音频帧 + 输出回声参考 + 产出口型振幅帧；丢弃迟到旧代次帧
  ├─ amadeus-avatar-vision/  贡献 2 个独立组件：
  │    ├─ avatar-control (output) 消费说话/播放状态、口型振幅与表情事件，与打断同步停嘴复位
  │    └─ vision-observer (input+processing) 私有边采样图像 → 产出 inference/candidate 描述+置信度入投影，绝不广播原图
  └─ amadeus-sample-text/    贡献 4 个本地样本组件（text-in / color-counter / dedup-ordered / text-out）
       验证同一未改核心可自主装配本地文本双目标与全双工多模态两类完全不同的管线
```

## 4. 真实设备与模拟设备诚实边界

本轮未获得开启真实麦克风、扬声器、摄像头、下载语音权重或调用付费模型 API 的授权。因此：
- 所有外围组件均按 DSH Bundle 规范完整交付，内部清晰分离 **Driver/Model Seam（真实设备/DSH `ctx.llm` 适配口）** 与 **Deterministic Concurrent Harness（用于离线自动验证并发全双工、回声抑制、插话打断、迟到旧代次丢弃、三态排干与后台不饿死）**；
- 验收结论严格标明为「真实 Cordis 挂载 + 真实并发异步全双工仿真验证」，不将模拟音频帧冒充真机麦克风物理声学验收。
