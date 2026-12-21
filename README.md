# Amadeus (super-agent-evo)

> **A host-resident, dynamically self-organizing multi-session & multimodal agent architecture built on DeepSeek Harness (DSH).**

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-blue.svg)](./LICENSE)

## Creators / 创作者

本项目由人类创作者与多款前沿大模型共同创作完成：
- **dongshen-creator**（项目发起人与架构总设计师）
- **DeepSeek 模型**（DeepSeek）
- **Google 模型**（Gemini）
- **OpenAI 模型**（GPT）
- **Kimi 模型**（Moonshot AI）

详见 [AUTHORS.md](./AUTHORS.md)。

---

## 核心架构特性

1. **唯一主体全局工作空间（Global Workspace, GW）与弹性注意力视窗（EAW）**
   - 物理分离 **GW（唯一主体状态与决定采纳点）**、**Router（决策贯彻与并发拓扑编排）**、**Language（唯一表达契约，决定/生成/提交三段分离）** 与 **多开执行 Sessions / 免 Session 实时感官流（MediaEdge）**。
   - 统一全四层级异步含时折叠信封（`TemporalFoldedPacket`）与按需深钻展开（`expandRef`）。
2. **动态拓扑网络与机械安全红线（R-1 ～ R-6）**
   - 以极简五概念（`Component` / `Instance` / `Edge` / `Network` / `GW`）与八项机械编译校验（无环 DAG、端口类型子集、`secret: true` 禁跨边、工作区围栏、有界预算与原生权限门）让模型自由组合实时交互与后台协作管线。
3. **独立零依赖可热替换多会话处理池（`packages/swappable-session-pool`）**
   - 纯 TypeScript、零外部运行时依赖，支持 `1..N` 弹性槽位、单调围栏代次防诈尸、有界脱敏 `HandoffPacket`、`context-bloat` / `rate-limit-429` / `stalled` / `model-tier-switch` 自动无缝热换与未确认外部副作用对账门（零盲目重放）。
4. **原生插件与实时全双工伴侣体验（`bundles/amadeus` + `studio`）**
   - 实时语音（ASR/TTS 流式双轨分流、打断仲裁）、视觉时序观察与主动盯梢、桌面 Live2D 伴侣、DSH 原生工作会话并发协同与跨页面草稿保护。

---

## 仓库目录结构

| 目录 | 定位与内容 |
|---|---|
| [`ecosystem/`](./ecosystem/README.md) | **★ 开发者与 AI 扩展生态专区**：单文件自包含便携教程（`AMADEUS-PORTABLE-SKILL.md`）、渐进式架构约束 Skill（`amadeus-architecture-skill/`）与组件/管线搭建实战手册（`AMADEUS-PIPELINE-PLAYBOOK.md`） |
| [`packages/swappable-session-pool/`](./packages/swappable-session-pool/README.md) | **独立零依赖开源核心包**：可热替换多会话处理池（支持任意 CLI / Agent 宿主，附 Mock 与 JSON-Lines CLI 适配器） |
| [`app/`](./app/package.json) | **Amadeus 编排核心与测试套件**：GW、编译器、Reducer、Router Guard、`cap.dsh.session-pool`、Display Kernel 及完整 Vitest 套件 |
| [`bundles/amadeus/`](./bundles/amadeus/package.json) | **`@local/amadeus` DSH 统一发布插件源码**：组件目录、UI 客户端、原生入口与架构 Skill |
| [`studio/`](./studio/package.json) | **Amadeus Live Studio 边缘网关与多模态工具**：HTTP/SSE 网关、本地桌面宠/摄像头/ASR 辅助脚本与预览界面 |
| [`docs/`](./docs/ARCHITECTURE-MAP.md) | **权威架构地图与协议契约**：`ARCHITECTURE-MAP.md`、`SCHEMA-ORCHESTRATION-DESIGN.md` 与 `amadeus-contracts/` |
| [`Amadeus管线开发/`](./Amadeus管线开发/从这里开始.md) | **中文管线开发入门与离线可运行示例集** |

---

## 面向开发者：扩展 Amadeus 生态

如果你想为 Amadeus 编写新组件、搭建自定义动态拓扑、或把 Amadeus 架构契约直接喂给任意网页/本地大模型辅助开发，请直接从 **[`ecosystem/`](./ecosystem/README.md)** 开始：

- **一键投喂大模型**：[`ecosystem/AMADEUS-PORTABLE-SKILL.md`](./ecosystem/AMADEUS-PORTABLE-SKILL.md)（零外部引用、单文件自包含）
- **按需加载的架构 Skill**：[`ecosystem/amadeus-architecture-skill/SKILL.md`](./ecosystem/amadeus-architecture-skill/SKILL.md)
- **组件与管线搭建手册**：[`ecosystem/AMADEUS-PIPELINE-PLAYBOOK.md`](./ecosystem/AMADEUS-PIPELINE-PLAYBOOK.md)
- **独立会话池核心包**：[`packages/swappable-session-pool/`](./packages/swappable-session-pool/README.md)

---

## 快速开始（本地开发与测试）

```bash
# 1. 运行独立零依赖会话池包测试（Node.js 22+/24+）
cd packages/swappable-session-pool
node --test tests/swappable-session-pool.spec.ts

# 2. 安装并运行 Amadeus 核心编译与测试
cd ../../app
npm install
npx tsc --noEmit
npx vitest run
```

> **隐私与配置说明**：本仓库已彻底移除作者本机路径、个人运行态数据与任何密钥凭据。部署到本地 DSH 环境时，请通过环境变量（如 `DSH_HOME`、`AMADEUS_WORK_DIR`）或本机插件设置自行配置模型 API Key 与工作区。

---

## License / 开源协议

本项目采用 **MIT + No Claude License (MITNC-1.0)**（SPDX: `LicenseRef-MITNC-1.0`），完整条款见 [LICENSE](./LICENSE)。上游第三方组件声明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
