# Amadeus Developer Ecosystem / 开发者扩展生态专区

本目录专为**第三方开发者与 AI 编程助手**整理，包含将 Amadeus 能力扩展到新工具、新渠道、新处理组件与自定义动态拓扑所需的全部自包含契约与技能包。

## 包含内容

1. **[`AMADEUS-PORTABLE-SKILL.md`](./AMADEUS-PORTABLE-SKILL.md)**（推荐一键投喂）
   - 单文件自包含架构与管线构筑指南，零本地外链、零宿主私有路径。
   - 可直接上传给任意网页版/本地大模型，引导其按 R-1～R-6 红线与 `PlanIR` 协议设计合法组件和动态拓扑（含 `cap.dsh.session-pool` 可热替换多会话池）。
2. **[`amadeus-architecture-skill/`](./amadeus-architecture-skill/SKILL.md)**（渐进披露 Skill 包）
   - 包含 `SKILL.md`、`references/`（规范契约、控制面 API、管线与会话协议）及 `templates/`（JS 模块组件、CLI JSON 组件、拓扑钩子模板）。
   - 可直接安装到支持 Agent Skills 规范的 IDE 或 DSH 宿主中按需加载。
3. **[`AMADEUS-PIPELINE-PLAYBOOK.md`](./AMADEUS-PIPELINE-PLAYBOOK.md)**
   - 组件四口契约、接线组合契约、跨工作流边界、在线热改规则与完整验收规范。
4. **配套零依赖核心包**：[`../packages/swappable-session-pool/`](../packages/swappable-session-pool/README.md)
   - 可直接脱离 DSH 独立集成到任何多会话 Agent / CLI 编排系统中。
