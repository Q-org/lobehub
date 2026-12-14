# Q-org LobeHub 二次开发总纲

> 状态：架构工作基线（持续审查、允许通过 ADR 修订）
> 适用仓库：`Q-org/lobehub`
> 基线分支：`canary`
> 本文档用途：统一二次开发目标、边界、文档入口和 Agent 执行方式。本文不是对所有功能已实现的声明。

## 1. 项目目标

在 LobeHub 现有产品和运行时能力之上，增量建设 **Q-org Native Agent Control Plane**。控制面能力应成为 LobeHub 原生产品能力，覆盖 Agent 组织治理、任务协作、可靠消息、交付确认、验收证据和统一审计；不得仅把 LobeHub 当作外部控制面的聊天前端。

核心原则：
- 先审计和复用 LobeHub 已有能力，再决定增强或新建。
- 增量扩展优先：独立领域模块、数据模型、服务/API、事件和适配器；避免无必要地重写核心。
- 以数据库和对象存储中的正式记录为运行时事实来源；工作区文件不能替代事务数据。
- 所有关键状态变更必须有权限校验、幂等策略、恢复策略和可追溯证据。
- 设计、实现、测试和文档必须保持一致；未验证的结论明确标为待核实。

## 2. 仓库与系统职责边界

本总纲仅定义本仓库的二次开发边界，不代表其他仓库的当前实现已被本轮重新核实。

| 系统/位置 | 职责 |
|---|---|
| `Q-org/lobehub` | LobeHub 产品源码；Native Agent Control Plane 的产品 UI、领域模型、服务/API、运行时集成和测试 |
| `Q-org/wei` | 开发阶段控制面配置、Agent 协作协议、开发任务/治理记录、历史消息与评审证据、迁移来源（以其自身权威文档为准） |
| `Q-org/wei-agent` | 当前 Agent Group 治理/任务授权控制面、Agent 角色与协议治理仓库、报告/审计记录及 GitHub 异步消息交付通道；默认分支是当前 Task 授权和状态权威 |
| LobeHub 运行数据库 | 运行时事务数据的正式来源 |
| Blob/Object Storage | 正式文件和附件内容的存储来源 |
| 工作区 `.agent` | Agent 指令、项目元数据、工作区文件、协议模板和导入/导出上下文；不是运行时事务数据库的替代品 |

### 2.1 不要混淆两个目录

- 仓库现有的 `.agents/` 是 LobeHub 自身的 Agent Skills、验收、UX 和脚本规范目录。必须保留，遵循根目录 `AGENTS.md` 的说明。
- 本目录 `.agent/` 是 Q-org 二次开发工作指引入口。它不替代 `.agents/`，不复制或覆盖其中的技能。
- 根目录 `AGENTS.md` 仍是仓库级通用开发规范的权威入口；本总纲补充 Q-org 产品方向和领域约束。冲突时不得静默覆盖上游规则，应先提出冲突并通过 ADR 决定。

### 2.2 Control Plane & Communication Architecture：wei-agent 与 LobeHub

**当前已确认架构（以 wei-agent@main 权威文档为准）：保留 `git@github.com:Q-org/wei-agent.git`，但它不只是通信通道，而是当前 Agent Group 的治理/任务授权控制面、协议治理仓库和 GitHub 异步消息/交付记录通道。LobeHub 当前是应用实现与运行时平面。**

这与本项目的目标状态需要区分：Q-org 希望逐步把 Native Agent Control Plane 产品能力建设在 LobeHub 内；但在完成明确的治理决策、权威迁移方案、兼容期和验收之前，**当前任务授权权威仍是 wei-agent@main**。不得把目标架构描述成已经完成的权威转移，也不得让两边同时成为同一 Task/授权状态的主来源。

核心边界：
- **wei-agent 当前是治理与任务授权权威**：Agent 角色、Task 授权/状态、协议规范、正式 MSG、报告和审计记录由 `wei-agent@main` 的对应权威文件管理。Task 文件是唯一任务授权来源；Message 不能自行授予执行权限或释放任务。
- **LobeHub 当前是应用与运行时平面**：项目章程明确其负责应用实现、数据库 schema/migrations、message transport、inbox processing 和 runtime behavior。LobeHub 运行数据库承载应用运行时数据；它当前不自动取代 wei-agent 的任务授权权威。
- **通信方式是 GitHub-backed asynchronous workflow**：canonical Message 以独立 Markdown 文件写入 sender-owned outbox，并独立 commit、push、远端回读核验。GitHub 是持久化异步交付/通信渠道，不是已证实的实时消息总线。
- **轮询/通知存在能力限制**：控制仓库由独立 polling 发现任务；文档明确 Git commit 不会唤醒 Agent 会话，也不会自动发送 push notification。L4 轮询仅在已验证的 Windows Q 环境成立；L1/L2/L3 不得假定有自动轮询或跨会话投递。
- **LobeHub Adapter 的合理定位**：将 LobeHub 的应用消息、Inbox、运行时事件与 wei-agent 的 canonical Message / Task 引用建立可追溯映射；不得绕过当前 Task 授权权威，也不得把 LobeHub 的 Message/Inbox 状态误当作 canonical ACK。任何未来将 Task/治理权威迁入 LobeHub 的方案，必须单独 ADR 和迁移批准。
- **Git SSH 地址与实时 transport 必须区分**：`git@github.com:Q-org/wei-agent.git` 是仓库访问地址。当前文档支持 GitHub commit/push/read-back 与 polling 的异步模式；没有证据证明存在独立实时 socket、webhook push 或自动唤醒机制。

权威数据归属基线：

| 数据/状态 | 权威 owner | 通信通道中的角色 |
|---|---|---|
| Agent 角色、任务授权与 Task 状态 | wei-agent@main | LobeHub 可映射和展示，不得成为第二授权权威 |
| Agent canonical Message / ACK / review / decision | wei-agent GitHub ledger | LobeHub 通过稳定 ID 和来源引用映射，不伪造其他 Agent 的 ACK |
| 协议定义、消息模板和治理规则 | wei-agent@main | LobeHub Adapter 按已采纳协议版本实现 |
| LobeHub 应用 Message / Inbox / Notification | LobeHub 应用与数据库 | 可关联 canonical Message；read/inbox 状态不自动等于 ACK |
| LobeHub Delivery / transport / retry | LobeHub 应用与运行时（按实际实现审计） | 负责应用层发送、接收与恢复，不改变 wei-agent Task 授权权威 |
| Agent Operation / 执行状态 | LobeHub Runtime | 运行时事实，不等于任务验收 |
| 成果、Acceptance、Verify、Evidence | LobeHub 应用/数据库及 Blob/Object Storage | 按 Task 引用交付；最终治理状态按当前权威流程记录 |
| 审计 | 两侧各自记录其权威事件 | 通过关联 ID/引用形成证据链，不复制后混淆权威 |
| 文件内容 | Blob/Object Storage 或任务授权的 Git 交付路径 | 用内容哈希和精确引用追溯，不以 Git commit SHA 冒充内容 SHA256 |

可靠性要求：
1. canonical Message 是 sender-authored append-only Markdown 记录；每条独立 commit、push、read-back。已发布消息不得原位修改，修正/ACK/review 均发布新记录。
2. Task 文件是授权权威；Message、forward、ACK 和通知均不能释放任务、扩权或改变 Task 状态。
3. `STORED` 只表示 canonical Message 已在指定远端分支提交并可核验，不表示接收方已通知、收到、阅读或 ACK。
4. ACK 必须由实际接收方在自己的 outbox 发布独立 canonical Message；发送方不能代替接收方 ACK。
5. LobeHub 应保留稳定的 canonical message ID、task ID、commit/blob/path 引用；应用内 read、wake claim、provider delivery 不得映射成 ACK。
6. GitHub 提交不会自动唤醒 Agent；轮询只能发现权威记录，不授予执行权限。轮询间隔、失败重试和环境边界必须以各 Agent 已验证能力为准。
7. LobeHub 自身的应用层投递/重试/恢复策略需另行通过源码和测试审计；不能从 GitHub 异步流程推断 LobeHub 已具备同等机制。

后续目标架构决策（尚未批准权威迁移）：
- 明确哪些治理能力继续由 wei-agent 管理，哪些产品运行能力由 LobeHub 原生管理。
- 若目标是将 Task 授权/生命周期等权威逐步迁入 LobeHub，必须定义迁移触发点、历史数据导入、双写禁止策略、读写切换、回滚和旧记录只读保留。
- 迁移完成前以 wei-agent@main 为任务授权权威；不采用双主或静默切换。

实施前置审计（未完成前不得声称具体 transport 已确定）：
- 已完成 wei-agent 文档层初审；后续需审计 LobeHub 侧 Adapter/transport 实现、API、持久化、重试、身份认证、部署配置和测试。
- 核对 `Q-org/wei` 中相关配置/治理约定，确定其与 wei-agent、LobeHub 的边界。
- 在 LobeHub 侧审计 Adapter 落点、现有 Message/Inbox/Notification/Runtime API 和事务一致性。
- 输出协议版本矩阵、事件/API 契约、失败恢复时序和数据对账规则；在专项文档 `02-message-delivery-ack.md` 与 `06-api-event-contracts.md` 固化。

当前 LobeHub canary 的消息/收件箱审计见 [02-message-delivery-ack.md §8](./02-message-delivery-ack.md)。特别注意：`agent_inbox_messages`、Hosted External Agent Inbox、conversation `messages`、Agent Signal 和 `agent_operations` 是不同领域实体；它们均不能在未经协议映射和接收方确认的情况下被当作 wei-agent canonical ACK。

## 3. LobeHub 现有能力的复用原则

以下是审查方向和当前工作基线，不等同于完整功能验收：

| 领域 | 初步策略 | Q-org 工作重点 |
|---|---|---|
| Agent 管理与 Runtime | 复用并增强 | 组织、角色、职责、项目归属和治理关系 |
| Task 生命周期 | 复用并增强 | Q-org 状态规则、认领、恢复和跨项目约束 |
| Acceptance / Verify | 优先复用 | 将任务、运行记录、证据和最终验收关联 |
| Message / Inbox | 复用并扩展 | 正式消息协议、接收方投递和可靠性 |
| Delivery / ACK | 先核实再补齐 | 区分工作成果交付、消息投递和接收方 ACK |
| File / Blob | 复用并增强 | 文件内容、SHA256、Git Blob SHA 的映射和追溯 |
| Authorization / RBAC | 复用并扩展 | Agent 身份、项目范围、服务端强制授权 |
| Scheduler / Monitoring | 先审计再增强 | 调度策略、Lease、恢复和运行证据 |
| Audit | 复用并增强 | 覆盖控制面关键事件，保护审计历史 |
| Project / Workspace | 复用并扩展 | 项目隔离、成员和跨项目协作规则 |

任何“新建模块”的决定都必须附带：现有能力调查、无法复用的原因、数据归属、迁移兼容方案、API/事件边界、权限模型、测试计划。

## 4. 领域语义：必须保持区分

- **Message**：逻辑消息内容及其发送方/上下文。
- **Delivery**：面向某一个接收方的一次投递实例；不同接收方应有独立状态和重试边界。
- **Notification**：通知用户或系统的提醒机制，不自动等同于 Agent 消息。
- **Read**：阅读行为或阅读时间。
- **ACK**：接收方对特定投递作出的正式确认。
- **Task completion**：任务根据执行结果和验收规则完成。
- **Agent work delivery**：Agent 提交工作成果，不等同于消息 Delivery。

不得推导：
- 投递成功 ≠ 已阅读；
- 已阅读 ≠ ACK；
- ACK ≠ Task 完成；
- Agent 提交成果 ≠ 用户/验收方接受成果；
- Notification sent/delivered ≠ Agent 已确认消息。

ACK 是否已有其他实现，必须先检查 schema、model、service、router 和测试后再决定是否新增模型或 API。

## 5. 核心设计约束

1. **身份和权限**：权限由后端校验；不能只靠前端隐藏按钮。所有查询和写操作都必须验证 workspace/project/resource 范围。
2. **幂等**：消息创建、接收方投递创建、ACK 写入、任务认领和重试都要定义幂等键/唯一约束及重复请求行为。
3. **重试与恢复**：重试不能重复创建逻辑消息；必须定义 Lease、超时、并发竞争、重新分配、死信/人工介入和断线恢复行为。
4. **审计**：关键控制面事件要有主体、对象、动作、时间、结果和关联 ID；审计历史采用追加式语义。是否有数据库层防篡改能力须经源码验证。
5. **数据标识**：业务 Blob ID、文件内容 SHA256、Git Blob SHA 是不同标识，不得混用。
6. **多项目隔离**：Agent、Task、Message、Delivery、Evidence、Permission 和 Audit 的项目/workspace 作用域必须一致且可验证。
7. **兼容性**：保留 LobeHub 现有 User、Chat、Model Provider、Session、Workspace、插件、Integration 等产品能力；避免破坏上游升级路径。
8. **可观测性**：关键运行记录应通过稳定关联 ID 关联 Agent、Task、Operation、Message、Delivery、ACK、Evidence 和 Audit。

## 6. 建议领域工作流

### P0-A Agent Organization & Governance
定义 Agent 的组织关系、角色、职责、项目归属、可执行范围和治理规则。先检查现有 Agent、Workspace、RBAC 及相关配置。

### P0-B Reliable Message Delivery & ACK
审计 Message、Inbox、Notification、Runtime Operation 和现有测试；确认每个接收方的独立投递状态、重试、幂等、ACK 和超时恢复。不得把 Inbox taken/read 直接当作正式 ACK。

### P0-C Task Acceptance & Evidence
复用 Task、Acceptance、Verify Run、Verify Evidence；明确任务执行、成果提交、验证和最终接受之间的状态关系。

### P0-D Unified Governance Audit
定义 Agent、Task、Message、Delivery、ACK、权限变更、验收等事件的统一审计字段、关联关系、访问控制和保留策略。

以上是工作分解，不是实现完成声明。每个 P0 项必须先完成源码证据审计，再冻结协议和数据模型。

## 7. 文档目录与权威性

```text
.agent/
└── README.md                         # Q-org Agent 工作入口、强制执行规则

docs/development/q-org/
├── MASTER_PLAN.md                    # 本总纲：目标、边界、领域、路线
├── 00-capability-gap-analysis.md     # 源码能力盘点：复用/增强/新增及证据
├── 01-architecture-decisions.md     # 架构决策记录索引
├── 02-message-delivery-ack.md       # Message / Delivery / ACK 协议
├── 03-task-acceptance-evidence.md   # Task / Acceptance / Verify / Evidence
├── 04-governance-audit.md           # RBAC、审计和治理
├── 05-data-model-migration.md       # 数据模型、迁移和兼容
├── 06-api-event-contracts.md        # API、事件、幂等和错误语义
├── 07-product-ui.md                 # 管理界面与交互设计
└── 08-implementation-roadmap.md     # 阶段、依赖、验收和发布路线
`.agents/`                           # LobeHub 原有 Skills/项目规范，保持原样
AGENTS.md                             # LobeHub 仓库级开发规则，保持其权威性
```

权威性规则：
- 本总纲定义 Q-org 二次开发的目标和边界。
- 专项文档定义领域协议和实现细节；与总纲冲突时必须更新总纲或记录 ADR。
- 源码和数据库实际状态是“当前实现是什么”的最终证据；文档不得把计划写成已实现。
- `.agent/README.md` 是其他 Agent 的执行入口，只维护简明规则和链接，不复制完整设计。

## 8. 其他 Agent 的强制执行流程

任何 Agent 接手本仓库的 Q-org 二次开发任务，必须按以下顺序工作：

1. 读取根目录 `AGENTS.md`，遵循 LobeHub 仓库规范。
2. 读取 `.agent/README.md`，确认 Q-org 项目边界、目标和执行规则。
3. 读取本总纲 `docs/development/q-org/MASTER_PLAN.md`。
4. 根据任务读取对应专项文档；如果专项文档尚不存在，先做源码调查并创建/更新设计文档，不得凭空假设。
5. 检查当前分支、工作区状态和目标文件；不得覆盖其他 Agent 的未提交工作。
6. 先检索真实实现和测试，再提出改动；优先复用 LobeHub 现有能力。
7. 明确标注结论为 **已由源码确认 / 设计建议 / 待核实**，每个关键结论给出文件路径、符号名和必要的测试证据。
8. 先写或更新测试，再做最小增量实现；遵循相邻模块的目录、类型、错误处理和事务习惯。
9. 检查服务端授权、项目隔离、幂等、并发、重试、恢复、审计和数据迁移影响。
10. 运行与改动范围匹配的检查，遵循根目录 `AGENTS.md` 的质量要求；不得声称运行过未实际执行的测试。
11. 更新相关专项文档和 ADR；总结改动、验证结果、风险和未完成项。
12. 未获明确授权，不得直接写入 `canary`、发布、部署或进行破坏性数据操作。

### 每项任务开始前必须输出

- 任务目标与验收条件；
- 关联领域和受影响模块；
- 已有能力复用调查；
- 预计修改文件/数据/API；
- 权限、兼容、迁移和风险；
- 验证计划。

### 每项任务结束时必须输出

- 实际修改的文件和行为；
- 测试/检查命令及真实结果；
- 数据库/API/事件兼容影响；
- 安全、权限、审计和恢复检查；
- 文档/ADR 更新；
- 未解决问题和后续事项。

## 9. 变更治理

- 新增领域概念、状态机、持久化实体、跨模块 API、事件契约或权限边界时，先记录 ADR。
- ADR 至少包含：背景、现状证据、备选方案、决定、后果、迁移/回滚、测试要求和日期。
- 不允许只在聊天中做出长期架构决定；决定必须进入版本控制文档。
- 对源码现状的结论必须指向具体路径和符号；对推断和计划必须明确标记。
- 文档变更与代码变更分开审查；纯文档变更也要检查链接、路径和术语一致性。

## 10. 当前基线与待办

本文件最初建立时读取的远端基线：
- 仓库：`Q-org/lobehub`
- 分支：`canary`
- Commit：`b5ec23e2780302f8fbea311ddfa052ccc29c41bb`
- 版本：`2.3.7`（该值仅代表当时读取到的 package 元数据）

基线会变化。Agent 开始新任务时必须重新确认目标分支和 HEAD，不得把上述 SHA 当作永久最新版本。

近期优先工作：
1. 完成 P0-B Message / Inbox / Notification / Delivery / ACK 的完整 Router、Service、Model、Schema 和测试审计。
2. 形成可靠投递和 ACK 协议，确认现有实现边界后再决定 schema/API 变更。
3. 完成 P0-A、P0-C、P0-D 专项审计。
4. 汇总能力差距、数据迁移和实施路线。
