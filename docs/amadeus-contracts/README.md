# Amadeus 全局工作空间核心

**状态：已实现未验收。** 本核心属于 `amadeus.loop`，公共端口 `amadeus.loop.port@1.15.0`；不是另一个预设、服务注册器、任务数据库或模型循环。015 的真实执行记录在 `.specify/specs/015-workspace-kernel-runtime/tasks.md`。

## 一个核心，三份既有责任

- `WorkspaceRuntime` 保留情境、来源、焦点和接收回执。
- `ActivityRuntime` 保留唯一任务记录、owner/revision、executor 与恢复语义；`ActivityRuntime.kernel` 保留有界任务 DAG。
- `OutputCoordinator` / `graphController` 保留输出流和路由；core 只借用，不取得媒体或端点权限。

core 把上述端口组合成前台可调用的图式入口，并管理自有 source binding。后台事件任务由真实 dsh owned child 执行，前台使用原 Agent。没有复制对话 transcript 或新建聊天后端。

## 本轮能力

- `amadeus_kernel_plan` 提交最多 8 节点的有界 DAG，独立任务同组并行，依赖任务等待实际完成。
- `finite` 为兼容默认；`event-driven` 在一次 turn 结束后进入 `waiting-external`，接受外部证据后继续同一 child，而不是模型不断轮询。
- `capabilityIds` 只能选 trusted composition 显式安装的工具能力；`sourceId` 只能选该 session 已附着且获准的输入源。
- 参与者按已发布 AttentionParticipantPort 接收 context、提供 receipt/control-applied/observation；使用事件或显式有界 polling，输出先通过既有 scope/provenance/TTL 验证和 canonical propose。推断保持 inference，成功消费前不推进输入游标；sourceId 可以绑定尚在等待依赖的节点，证据等待合法任务接入。
- 前台重要变化经同一 Agent 的有限队列 `followup` 唤醒；普通进度不自动发言，已发送请求不会被热改。卸载只取消核心自己的通知请求，不误取消用户交谈；真正排空后才回收绑定。
- `amadeus_kernel_revise` / `stop` 走唯一 Activity/CAS/cancel/drain 路径；新源准备遇到卸载被拒绝，不残留轮询。
- snapshot 只读有界情境、任务摘要、source/capability 声明，不复制完整聊天；trace 保留引用和因果。

## 持久插件入口

现有 `@amadeus/dsh-amadeus/activity` 接受 `coreEnabled: true`，同时必须 `enabled: true, coordinated: true`。默认全部保持原值，不自动启用。`@amadeus/dsh-amadeus/kernel` 是同一插件文件的导出，不允许两行同时挂载以制造两个运行时。

trusted composition 可调用 `createWorkspaceCorePlugin({ workerCapabilities, bindSources })`，显式提供受控能力的 setup 和源绑定。factory 不安装依赖、不登录、不把 ID 当权限。

```javascript
const plugin = createWorkspaceCorePlugin({
  workerCapabilities: [{ id: 'approved-messages', toolNames: ['approved_message_send'], setup }],
  async bindSources({ core, agent, contextFactory, persona }) {
    // provider owns its own grant, network session and teardown.
    return attachApprovedInput({ core, agent, contextFactory, persona });
  },
});
ctx.plugin(plugin, { enabled: true, routingMode: 'foreground', allowedRoots });
```

`setup`、`attachApprovedInput`、`allowedRoots` 必须由真实能力提供方实现并取得授权；这段是装配示意，不是已连接网站或获准外发。

## 输入源和执行额度

持续 polling 必须显式给出 intervalMs/durationMs；每次 provider 调用重新鉴权并使用新 deadline，不把最初 attach 的短超时当源寿命。源期限到达后所有投递入口都失效，可调集列表不继续宣称可用。默认事件任务输入队列最多 32，前台待通知最多 8；busy 是可核的背压，不伪装成成功或直接终结任务。事件订阅的consumer busy重试只在最多10秒内以25毫秒回读未消费观察，成功后停止且不重放已接受效果；后来的事件不能越过积压游标。模型调用和网络 await 不占住全局状态提交锁；waiting不占执行额度，重新激活仍受4个同会话后台活动上限约束。

## 状态与限制

真实 Cordis/dsh + 本地 HTTP 与脚本 LlmAdapter 已用于验证机制，但脚本不是厂商模型、人格质量或公共网站验收。任意环图、自动安装/下载、原生媒体全双工、跨进程 exactly-once、长期记忆、隐式自由探索、所有工具自动接入仍不在本轮能力范围。

前台通知排到合法空闲边界，不保证长回复期间立即插话；停止/风险守卫独立。input payload 不携带凭据。Node 同进程 adapter 是受信代码，Cordis scope 不是安全沙箱。
