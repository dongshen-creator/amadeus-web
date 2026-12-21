# Group 2 契约冲突登记（001 编排核心）

固定六列；每行对应 requirements「冲突记录」CT01—CT13 原表，不新增设计能力。
契约路径均指 `docs/SCHEMA-ORCHESTRATION-DESIGN.md`（v0.2）。

| 编号 | 契约路径及行号 | 散文说法 | S1 TS/行为决定 | 理由 | 对应需求/测试 |
|---|---|---|---|---|---|
| CT01 | 154—163、478、487 | `PortDecl` 单一结构，`required`/`purpose` 与输出端口同形 | 拆为 `InputPort`/`OutputPort` 方向联合（`direction:'in' \| 'out'`），输入独有 `required`、`purpose`；`PortBase.classification` 必填；接线/export/节点镜像逐项校验 | 输出端口无 purpose 语义，共用结构无法表达互斥 | S1-03、S1-05；G2-T03、G2-T07 |
| CT02 | 201—218 | `NodeIR` 单对象，`capabilityId?`/`pipelineRef?` 皆可选 | `AtomicNodeIR`/`PipelineNodeIR` 判别联合，`kind` 分派；atomic 固定 `capabilityId+capabilityVersion` 且 `pipelineRef?:never`；pipeline 固定 `pipelineRef` 且 `capabilityId?:never` | 可选字段允许同时填写或都缺失，无法机械互斥 | S1-03；G2-T02、G2-T03 |
| CT03 | 209—214 | `sourceBinding` 只有 sourceId/keyFields/ttlMs/mode | 补 `SourceBinding.port`，并要求连接分类相等 | 无端口名只能隐式取第一个匹配端口，与 S1-05「显式 name」冲突 | S1-03、S1-05；G2-T01、type-contract ct03 |
| CT04 | 265—277 | NetworkIR 内联在管线体系中 | Network 独立输入类型 `NetworkIR`，目录/实例固定 `id+version` 引用 | 网络与管线生命周期、校验归属不同 | S1-03；G2-T01、ct04 |
| CT05 | 577—580 | 复合节点展开与 nodePath 重定位 | `PipelineNodeIR` 可表达，但 S1 compile 固定返回 `bounds/unsupported-feature`，不展开 | 展开需运行核，超出静态检查范围 | S1-04；G2-T01、ct05 |
| CT06 | 547—551、567 | 授权检查依赖受信主体与会话 | 只校验受信 `GrantSnapshot`（principalId/revision/expiresAt/…），不认证、不签发、不 CAS | S1 不实现主体认证与状态写入 | S1-03、S1-04；ct06 |
| CT07 | 130—146、72—76 | 预算以配置键分散表述 | `CompileContext.budgetCaps` 显式三元组 `run/lineage/network`，三轴 `maxSteps/maxWallMs/maxTokens` 均必填 | 缺失轴无法机械判界，不从 IR 补默认 | S1-03；G2-T03、ct07 |
| CT08 | 340—396、623—649 | Envelope/Receipt/会话关系为完整运行时类型 | S1 不定义信封/回执；`PipelineIR`/`NetworkIR` 的 `workspaceRelations`/`sessionRelations` 为 `readonly never[]`（只接受空数组） | 运行核与 session 不在本 S1 范围 | S1-04；G2-T04 |
| CT09 | 725—732 | 组件声明未闭合，SourceDecl 无 classification | `ComponentDecl` 三类闭合联合（input/processing/output）；`ComponentBase.classifications` 为端口分类去重集合摘要；`SourceDecl.classification` 必填；不宣称真实隐私验收 | 开放组件类别无法穷举校验 | S1-03、S1-05；G2-T01、G2-T08 |
| CT10 | 41、45—76 | 全部默认值为待人审候选 | 11 项用户锁定值 `ORCHESTRATION_DEFAULT_LIMITS` 取精确字面量并有编译期锁定探针；10 项非锁定为 S1 保守工程默认，不作吞吐/时延验收阈值 | 锁定与保守默认必须分开登记 | S1-03、默认资源值表；G2-L01、ct10 |
| CT11 | 479—482 | 端口 schema 描述为允许集合 | 受限 `Schema` 联合：字符串/数组显式 `maxLength`/`maxItems`，对象 `additionalProperties:false`，`const`/`enum` 互斥 | 无界长度与开放对象不可机械判包含 | S1-03；G2-T06 |
| CT12 | 240—263 | SourceIngress 无去重窗口；Binding 有 dedupWindowMs（251） | `Binding` 与 `SourceIngress` 独立结构，两者都必填 `dedupWindowMs`，同一谓词：1…`Number.MAX_SAFE_INTEGER` 安全整数，`bounds` 检查；不实现去重运行 | 两处去重语义相同，字段缺失即不可校验 | S1-06；G2-T09、G2-T05、ct12 |
| CT13 | 547—550、699—705 | 分类可能被当作可见性授权 | `CompileContext.classificationIds` 仅为受信静态分类目录（元素唯一）；分类相同不授予权限；不实现 Workspace 投影 | 分类是数据标识，不是授权 | S1-05、S1-04；G2-T08、portContext 夹具 |

## 保留既有导出的理由

| 项 | 位置 | 决定 | 理由 |
|---|---|---|---|
| `ScalarChoices`、`SchemaAnnotations` | `app/src/orchestration/ir.ts` | requirements 代码块中声明为未导出的 `type`/`interface`，S1 保持 `export` | Group 1 已公开并经 RED 冻结；撤销导出会破坏既有导入与类型探针，且不改变结构语义 |
| `CHECK_ORDER` | `app/src/orchestration/limits.ts` | 八项固定顺序的工程常量名 | requirements 只规定八项检查的名称与顺序，未给常量名；命名不改判据 |
| `ORCHESTRATION_DEFAULT_LIMITS` | `app/src/orchestration/limits.ts` | 21 字段默认对象常量名 | 同上：规格规定字段与值，常量名为工程命名 |

新增矛盾按 requirements 要求先停组、同步三份文件并重新批准；本文件不据此扩张任何能力。
