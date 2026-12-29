# LobeHub Q 多 Agent 协同机制研究

- 文档版本：0.1
- 研究日期：2026-12-29
- 研究对象：`Q-org/lobehub`，远端 `canary` 分支
- 文档性质：初步源码研究记录（非最终架构决策）
- 状态：初步研究完成；等待 L6 独立交叉审查
- 关联控制面任务：`Q-org/wei-agent/tasks/pending/TASK-20261229-004-l6-multi-agent-collaboration-review.md`

## 1. 研究目的

本研究用于回答：LobeHub Q 是否具备多个 Agent 自动协作的机制，能否避免组织内各 Agent 分别打开独立会话、人工复制粘贴任务与结果的工作方式，以及如何与 `wei-agent` 管理控制面连接。

本研究区分四类证据：

1. **源码已确认**：本次已直接读取的 `canary` 源码与数据库 schema。
2. **文档描述**：产品文档对功能与使用方式的说明。
3. **架构推断**：基于已读实现提出的集成可能性，尚非端到端验证。
4. **运行时未验证**：没有通过真实运行环境验证的行为，不视为已可用。

本文件不是完整的独立代码审计，也不代表产品负责人已经批准最终架构。

## 2. 初步结论

LobeHub Q 当前源码中存在专门的 Multi-Agent Group Orchestration 实现。它不是简单地把多个聊天窗口并排展示，而是采用 **Supervisor + Executor + Runtime Loop** 的编排结构：

- Supervisor 根据上一执行步骤的结果决定下一步动作。
- Executor 执行 Supervisor 指令，例如调用一个 Agent、并行调用多个 Agent、委派或执行异步任务。
- Runtime 在 Supervisor 与 Executor 之间循环，直到完成、达到最大步数或被中止。

因此，源码层面已经具备多 Agent 自动交接与并行协作的基础机制。**这不能直接推导为 wei-agent 中的 L4/L6/L7/L8 已经可以被自动调度进同一个 Group，也不能证明外部 Doubao 会话已经能作为 Group 的一等成员。**

初步判断：

- LobeHub 内部 Agent Group 协作：源码已确认存在。
- Supervisor 决策与执行器循环：源码已确认存在。
- 单 Agent 调用、广播并行调用、delegate、异步任务和批量异步任务：编排指令类型已确认。
- Group 与 Agent 成员的持久化关系：数据库 schema 已确认。
- 每个成员 Agent 的上下文隔离、共享范围及完整持久化语义：尚未完成全链路确认。
- 外部 Agent 是否能作为 Group 成员参与 Supervisor 编排：尚未确认。
- Task/Run 与 Group Orchestration 的端到端集成：尚未确认。
- 与 wei-agent 的自动任务分发和交付回传：尚未实现或验证为完整闭环。

## 3. 已检查的核心实现

### 3.1 GroupOrchestrationRuntime

文件：`packages/agent-runtime/src/groupOrchestration/GroupOrchestrationRuntime.ts`

本次读取的 Git blob：

`d73c2f01c914ae20f38c8f9177362a6cd52a9c3f`

核心流程：

1. `run()` 以 `init` 结果启动编排。
2. 调用 `step()`，递增 stepCount 并更新状态时间。
3. 调用 Supervisor 的 `decide(result, state)` 获取下一条指令。
4. 如果指令为 `finish`，将状态置为 done 并结束。
5. 根据指令类型选择对应 Executor。
6. Executor 执行后返回新状态、事件和下一条结果。
7. Runtime 将新结果交回 Supervisor，继续循环。
8. 每轮后检查 operation abort controller；若已中止则结束。

Runtime 支持 maxSteps 限制，并可通过 operationId/getOperation 获取 operation context 与 abort controller。

重要边界：此文件证明了编排循环和抽象接口存在，但不能单独证明每种 Executor 在当前部署中都已注册、正常运行或具有持久化恢复能力。

### 3.2 GroupOrchestrationSupervisor

文件：`packages/agent-runtime/src/groupOrchestration/GroupOrchestrationSupervisor.ts`

本次读取的 Git blob：

`492448a7e1d8847d9e3430cb489734f1ab65eb2d`

Supervisor 对结果作状态机决策：

- `init` → `call_supervisor`
- `speak` → `call_agent`
- `broadcast` → `parallel_call_agents`
- `delegate` → `delegate`
- `execute_task` → `exec_async_task` 或 `exec_client_async_task`
- `execute_tasks` → `batch_exec_async_tasks`
- `finish` → `finish`

Agent 回复、广播完成、异步任务完成后，Supervisor 可以再次被调用，继续下一轮决策。Supervisor 配置包含 `maxRounds` 与 `supervisorAgentId`。

广播路径的指令中带有 `agentIds`、`instruction` 和 `toolMessageId`，并将 `disableTools` 设为 true（默认广播成员不调用工具）。单 Agent 调用、delegate 和异步任务是不同路径，不应混为一种会话语义。

### 3.3 编排类型与执行协议

文件：`packages/agent-runtime/src/groupOrchestration/types.ts`

本次读取的 Git blob：

`242b2ff70c9aa7891e6a42b8ef56146bbdd1260a`

源码定义的主要指令：

| 指令类型 | 语义 |
|---|---|
| `call_supervisor` | 调用 Supervisor 作下一轮决策 |
| `call_agent` | 调用一个成员 Agent |
| `parallel_call_agents` | 并行调用多个成员 Agent |
| `exec_async_task` | 服务端异步 Agent 任务 |
| `exec_client_async_task` | 客户端异步 Agent 任务，注释注明 desktop-only |
| `batch_exec_async_tasks` | 批量异步任务 |
| `delegate` | 委派控制权 |
| `finish` | 结束编排 |

结果类型包括 `agent_spoke`、`agents_broadcasted`、`task_completed`、`tasks_completed` 和 `delegated`。

这表明代码设计了显式的指令/结果协议，而不是依赖人工在多个聊天窗口之间转发文本。

## 4. Group 与成员的持久化模型

文件：`packages/database/src/schemas/chatGroup.ts`

本次读取的 Git blob：

`1f3b62d02be152bc6bb65609e1c4ae445ee93c57`

已确认的 schema：

### chat_groups

包括：

- Group id、title、description、avatar、backgroundColor。
- `config` JSONB，类型为 `ChatGroupConfig`。
- owner `userId`、`workspaceId`。
- `groupId`，关联 sessionGroups。
- workspace visibility（private/public）。
- 时间戳和软删除字段。

### chat_groups_agents

这是 Group 与 Agent 的关联表，记录：

- `chatGroupId`
- `agentId`
- `userId`
- `workspaceId`
- `enabled`
- `order`
- `role`（注释示例：supervisor / participant）

因此，Group 及其 Agent 成员关系有明确数据库模型，不只是前端临时列表。

但 schema 本身不能回答完整的 Agent turn 是否写入哪些 message/topic/session 表、各成员是否有独立 topic、恢复运行时如何重建状态。这些需要沿实际 executor、message service 和 session/topic 读写路径继续追踪。

## 5. Agent Inbox 与跨渠道消息

文件：`packages/database/src/schemas/agentInboxMessage.ts`

本次读取的 Git blob：

`5bd9cbe8bfd40bf3437073466d5492db15b2589b`

该 schema 描述 Agent Inbox：

- 每条 inbox item 指向来源记录（`sourceType` + `sourceId`）。
- 保存接收 Agent、用户、workspace、发送者、标题、预览、threadKey、receivedAt/readAt。
- 可关联处理该 item 的 `topicId`。
- 有 `wakeClaimedAt` lease 字段，注释说明用于原子 claim，避免并发重复唤醒；worker 异常退出后 lease 可过期。
- `waitConsumedBy` 记录已消费该 item 的 operation。

schema 注释明确区分 Inbox item 与 conversation message：Inbox item 是外部到达、需要被 Agent 处理的数据；实际内容保存在来源记录中。

这为外部消息到 Agent 的唤醒与路由提供了数据模型线索，但当前读取的 schema 主要描述 mail 来源，不能据此宣称任意外部 Agent 平台都能通过该 Inbox 直接加入 Agent Group。

## 6. 产品文档描述的协作能力

文档入口：

- Agent Groups：`docs/usage/agent/agent-team.mdx`
- Connect External Agents：`docs/usage/agent/connect-external-agents.mdx`

Agent Groups 文档描述了多 Agent 团队及协作模式。研究中需要进一步将文档中的 Sequential、Parallel、Iterative、Debate 等模式逐一映射到当前 canary 源码和真实 UI 路径；本文件不把文档描述自动升级为运行时验证结果。

External Agents 文档描述了连接外部 Agent/runtime 的能力。外部 Agent 连接与内部 Agent Group 成员是两个不同概念：

- 外部连接：表示 LobeHub 能与某个外部运行环境建立连接或展示其会话。
- Group 成员：表示该 Agent 可被 Group Supervisor 发现、选择、调用，并将结果纳入编排回合。

需要确认两者是否已经打通。特别是 Doubao 是否有受支持的 runtime adapter、会话恢复标识、双向事件传输和 Group executor adapter，目前尚未由本轮已读源码证明。

## 7. 初步能力矩阵

| 能力 | 初步证据状态 | 说明 |
|---|---|---|
| Agent Group 数据模型 | IMPLEMENTED_IN_SOURCE | chat_groups 与 chat_groups_agents 已确认 |
| Supervisor 状态机 | IMPLEMENTED_IN_SOURCE | GroupOrchestrationSupervisor 已确认 |
| Supervisor/Executor 循环 | IMPLEMENTED_IN_SOURCE | GroupOrchestrationRuntime 已确认 |
| 单 Agent 调用指令 | IMPLEMENTED_IN_SOURCE | call_agent 指令类型已确认 |
| 多 Agent 并行广播 | IMPLEMENTED_IN_SOURCE | parallel_call_agents 指令类型已确认 |
| Agent delegate | IMPLEMENTED_IN_SOURCE | delegate 指令类型已确认 |
| 异步单任务/批量任务 | IMPLEMENTED_IN_SOURCE | async task 指令类型已确认 |
| Group 会话/成员关系持久化 | IMPLEMENTED_IN_SOURCE | Group schema 已确认 |
| Agent turn 的完整上下文隔离语义 | RUNTIME_NOT_VERIFIED | 尚未追踪全部消息与 topic 生命周期 |
| Group 运行的断点恢复/重放 | RUNTIME_NOT_VERIFIED | 仅看到 step loop 和 operation abort context |
| 外部 Agent 作为 Group 一等成员 | NOT_YET_ESTABLISHED | 外部连接与 Group 成员尚未证明打通 |
| Doubao 直接参与 Group 编排 | NOT_YET_ESTABLISHED | 尚无足够源码或运行证据 |
| Task/Run 对 Group 的完整编排集成 | PARTIAL / NEEDS_REVIEW | 两套机制都存在，端到端绑定未确认 |
| wei-agent 自动下发并回收 Group 结果 | NOT_YET_ESTABLISHED | 尚无已验证的双向适配闭环 |

注：`NOT_YET_ESTABLISHED` 表示本轮证据不足，不等于断言仓库绝对不存在相关实现。L6 独立审查应补充或修正该矩阵。

## 8. 与 wei-agent 控制面的目标集成

建议保持职责分离：

### wei-agent：组织控制面

负责：

- Agent 组织身份与角色。
- 任务发布、认领、状态与优先级。
- 任务依赖、治理规则和权限边界。
- 交付报告、证据、review 与 acceptance 决策。
- 跨项目状态汇总。

### LobeHub Q：执行面

负责：

- Agent 定义、模型和工具配置。
- Group 与 Supervisor 编排。
- Agent session/topic 与运行上下文。
- Run/Operation 生命周期。
- 消息、事件、输出与执行记录。
- 运行成本、错误和可观测性。

### 建议的最小集成路径（架构建议，非现有能力声明）

1. 在 wei-agent 为每个 Agent 建立稳定的外部身份映射，映射到 LobeHub Agent ID 或受支持的 External Runtime ID。
2. wei-agent 发布结构化任务，包含 taskId、目标、输入、约束、验收标准和关联证据。
3. 通过受认证的 LobeHub API/服务接口创建或启动一个 Group Run；当前具体 API 与服务边界需进一步审查，不能假定已有公开 endpoint。
4. Supervisor 在 Group 内拆分任务，调用内部 Agent；并行或异步执行后回收结果。
5. LobeHub 将 Run/Operation 状态、消息引用和产物引用持久化。
6. 通过可靠事件/回调或可轮询的状态接口，将状态和交付引用回传 wei-agent。
7. wei-agent 依据自身治理规则执行独立 review/acceptance，不把模型自报完成等同于验收通过。

### 必须具备的工程保障

- 稳定的 Agent 身份映射。
- Task ID / Group ID / Run ID / Operation ID 关联。
- 幂等创建与重复投递保护。
- 任务超时、取消、重试和失败恢复。
- 访问控制与 workspace 边界。
- 事件审计和可追溯日志。
- 产物引用、版本和校验信息。
- 由控制面执行的人工审批与最终验收。

## 9. 建议的目标交互序列

以下是建议架构，不代表当前已实现：

```mermaid
sequenceDiagram
    participant H as Human / Director
    participant W as wei-agent Control Plane
    participant Q as LobeHub Q API
    participant S as Group Supervisor
    participant A as Agent A
    participant B as Agent B
    participant R as Run/Result Store

    H->>W: 发布目标与验收要求
    W->>Q: 提交结构化执行请求
    Q->>R: 建立 Group Run / Operation
    Q->>S: 启动 Group Orchestration
    S->>A: 分配子任务
    S->>B: 并行分配子任务
    A-->>S: 返回结果与产物引用
    B-->>S: 返回结果与产物引用
    S->>S: 汇总、判断是否需要下一轮
    S-->>R: 持久化最终执行结果
    R-->>W: 回传状态与交付引用
    W->>W: 独立 review / acceptance
    W-->>H: 展示交付与验收结果
```

## 10. 当前不能作出的结论

在进一步源码审查和运行验证前，不能宣称：

- 每个组织 Agent 都已经有独立且可恢复的 LobeHub 会话。
- Doubao/L4/L6/L7/L8 已经能够自动成为同一个 Agent Group 的成员。
- Supervisor 已经能跨外部平台会话委派任务。
- Task/Run 已经能够完整创建、驱动、恢复并验收 Group Orchestration。
- wei-agent 与 LobeHub Q 已经实现自动双向任务同步。
- 当前部署实例已实际运行过多 Agent 并行协作闭环。

## 11. 后续行动

1. 等待 L6 完成 `TASK-20261229-004` 独立只读审查。
2. L6 应继续追踪 Group 的创建/更新 API、前端入口、executor 注册、Agent 调用服务、消息与 topic 持久化、外部 Agent adapter，以及 Task/Run 集成点。
3. 将 L6 证据与本文件逐项比对，修订能力矩阵。
4. 在没有运行证据前，不创建业务 Group/Run，不触发外部 Agent 执行。
5. 独立审查通过后，再形成正式架构决策（ADR），决定 wei-agent 与 LobeHub Q 的接口契约和实施顺序。

## 12. 已核验源码入口

- [GroupOrchestrationRuntime.ts](https://github.com/Q-org/lobehub/blob/canary/packages/agent-runtime/src/groupOrchestration/GroupOrchestrationRuntime.ts)
- [GroupOrchestrationSupervisor.ts](https://github.com/Q-org/lobehub/blob/canary/packages/agent-runtime/src/groupOrchestration/GroupOrchestrationSupervisor.ts)
- [groupOrchestration/types.ts](https://github.com/Q-org/lobehub/blob/canary/packages/agent-runtime/src/groupOrchestration/types.ts)
- [chatGroup.ts](https://github.com/Q-org/lobehub/blob/canary/packages/database/src/schemas/chatGroup.ts)
- [agentInboxMessage.ts](https://github.com/Q-org/lobehub/blob/canary/packages/database/src/schemas/agentInboxMessage.ts)
- [Agent Groups documentation](https://github.com/Q-org/lobehub/blob/canary/docs/usage/agent/agent-team.mdx)
- [Connect External Agents documentation](https://github.com/Q-org/lobehub/blob/canary/docs/usage/agent/connect-external-agents.mdx)

---

**研究结论：** LobeHub Q 已有可复用的内部多 Agent 编排基础。当前关键未知不是“有没有多 Agent”，而是 Group 编排、Agent 会话持久化、外部 Agent 接入、Task/Run 生命周期和 wei-agent 控制面之间是否已形成可用的端到端连接。下一步应以 L6 独立源码审查补齐证据，再决定集成设计。
