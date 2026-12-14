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
| `Q-org/wei-agent` | 保留为 Agent 间通信与协作通道；通过版本化协议/API/事件和 Adapter 与 LobeHub 对接，不作为 LobeHub 正式 Task/ACK 等事务状态的第二权威来源 |
| LobeHub 运行数据库 | 运行时事务数据的正式来源 |
| Blob/Object Storage | 正式文件和附件内容的存储来源 |
| 工作区 `.agent` | Agent 指令、项目元数据、工作区文件、协议模板和导入/导出上下文；不是运行时事务数据库的替代品 |

### 2.1 不要混淆两个目录

- 仓库现有的 `.agents/` 是 LobeHub 自身的 Agent Skills、验收、UX 和脚本规范目录。必须保留，遵循根目录 `AGENTS.md` 的说明。
- 本目录 `.agent/` 是 Q-org 二次开发工作指引入口。它不替代 `.agents/`，不复制或覆盖其中的技能。
- 根目录 `AGENTS.md` 仍是仓库级通用开发规范的权威入口；本总纲补充 Q-org 产品方向和领域约束。冲突时不得静默覆盖上游规则，应先提出冲突并通过 ADR 决定。

### 2.2 Communication Architecture：wei-agent 与 LobeHub

**架构决定（项目方向基线）：继续保留 `git@github.com:Q-org/wei-agent.git` 作为 Agent 间通信与协作通道；`Q-org/lobehub` 原生承载正式 Agent Control Plane。** 两者是协作关系，不是互相替代关系。任何替换、合并或绕过该通信通道的提议，必须先提交 ADR、说明迁移和兼容方案，并获得明确授权。

核心边界：
- **LobeHub 是控制面与正式运行事务记录的 owner**：Agent/组织治理、Task、逻辑 Message、每个接收方的 Delivery、ACK、Operation/运行状态、Acceptance/Verify/Evidence、Audit 等正式业务状态由 LobeHub 数据模型和运行数据库负责持久化与查询。
- **wei-agent 是 Agent 间通信/协作通道**：负责既定 Agent 协作协议下的通信交互和通道适配。其具体协议格式、传输机制、消息存储方式、离线行为和重试能力，必须通过审计 `Q-org/wei-agent` 源码及其权威文档确认；在确认前一律标记为待核实，不推断 Git 操作本身等于实时消息传输。
- **协议与 Adapter 是边界**：通过版本化协议、明确的 API/事件契约和 Adapter 对接。LobeHub 不应直接依赖 wei-agent 的内部实现细节；wei-agent 也不应成为 LobeHub Task/Acceptance 等正式事务状态的第二权威数据库。
- **Git 地址与传输语义必须区分**：`git@github.com:Q-org/wei-agent.git` 标识通信项目/协议仓库的访问地址，不足以证明运行时通信一定通过 Git push/pull、Webhook、轮询或其他某种机制。具体 transport 必须以源码和部署配置审计为准。

权威数据归属基线：

| 数据/状态 | 权威 owner | 通信通道中的角色 |
|---|---|---|
| Agent 组织、身份映射、项目权限 | LobeHub | 可传递必要身份/路由标识，不形成第二套权限事实 |
| Task 及其生命周期 | LobeHub | 传递任务通知/协议引用；不维护竞争的 Task 主状态 |
| 逻辑 Message | LobeHub | 作为通信内容的传递载体或协议映射；需通过稳定 ID 关联 |
| 接收方 Delivery 与投递尝试 | LobeHub | 执行或承载传输动作，回传结果 |
| ACK 及确认时间/主体 | LobeHub | 传递 ACK 信号；通过幂等接口/事件回写正式记录 |
| Agent Operation / 执行状态 | LobeHub Runtime | 可传输状态通知，不取代运行时记录 |
| 成果、Acceptance、Verify、Evidence | LobeHub | 传递成果引用/回执；正式证据归档在 LobeHub 管理的存储体系 |
| Audit | LobeHub | 可提供相关通信事件作为证据输入，不替代控制面审计记录 |
| 文件内容 | Blob/Object Storage | 可传递文件引用、内容哈希和访问信息，不以 Git commit SHA 冒充内容 SHA256 |
| 通信协议定义与通道配置 | wei-agent 仓库及其权威配置 | LobeHub Adapter 按受支持的协议版本适配 |

可靠性要求：
1. LobeHub 先持久化逻辑 Message/Delivery，再发起通道投递；通道不可用时，正式记录仍保留并进入可恢复状态。
2. 每条逻辑消息、每个接收方投递和每次投递尝试使用稳定关联 ID；重复投递、重复回调和重复 ACK 必须幂等处理。
3. 明确区分 queued、sent、delivered、read、acknowledged 等语义；不得用 Git push 成功、通道发送成功或 Inbox taken 推断接收方已 ACK。
4. 定义超时、有限/退避重试、失败队列或人工介入、断线缓存、恢复补投和双向对账；重连后按稳定 ID 对账，不创建重复逻辑消息或重复确认。
5. ACK 必须绑定具体 Message/Delivery、接收 Agent/身份、协议版本和时间；LobeHub 是 ACK 正式记录的 owner。
6. 通信通道中断不得导致 Task、Delivery、ACK 历史或运行状态丢失；恢复后不得用通道侧的陈旧状态覆盖 LobeHub 的正式状态。
7. 跨系统调用需要认证、授权、签名/完整性校验、重放防护、版本协商和可观测性；敏感内容与文件通过受控引用传递。

实施前置审计（未完成前不得声称具体 transport 已确定）：
- 审计 `Q-org/wei-agent` 的权威 README、协议定义、消息模型、发送/接收入口、持久化、重试、ACK、身份认证、部署配置和测试。
- 核对 `Q-org/wei` 中相关配置/治理约定，确定其与 wei-agent、LobeHub 的边界。
- 在 LobeHub 侧审计 Adapter 落点、现有 Message/Inbox/Notification/Runtime API 和事务一致性。
- 输出协议版本矩阵、事件/API 契约、失败恢复时序和数据对账规则；在专项文档 `02-message-delivery-ack.md` 与 `06-api-event-contracts.md` 固化。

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
