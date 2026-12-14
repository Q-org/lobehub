# wei-agent 通信与控制面只读审计（文档层）

> 状态：PARTIAL — 已核实远端权威文档；未完成运行时/部署源码审计。
> 审计仓库：`Q-org/wei-agent`
> 分支：`main`
> Tree HEAD：`6225122659457eb68bd00c754d516d0f69f858d0`
> 审计范围：GitHub 远端文件只读读取；未发送消息、ACK、通知或唤醒信号；未修改 wei-agent 或 LobeHub 业务代码。

## 1. 关键结论

**wei-agent 当前不只是 Agent 间通信通道。它的权威文档明确将其定义为 Wei Agent Group 的唯一控制面。** 因此，LobeHub Native Agent Control Plane 是目标建设方向，但当前不能宣称 Task 授权权威已经从 wei-agent 转移到 LobeHub。

当前职责分工应描述为：
- `Q-org/wei-agent`：Agent 角色、Task 授权、协议规范、canonical Message、报告和审计记录。
- `Q-org/lobehub`：应用实现、数据库 schema/migrations、消息传输、Inbox 处理和 Runtime 行为。
- `Q-org/wei`：项目代码平面；本轮未审计其最新权威文件，具体边界以其自身文档为准。

## 2. 已确认事实与证据

| 结论 | 证据文件 | 证据内容 |
|---|---|---|
| wei-agent 是唯一控制面 | `README.md` | 原文定义 “sole control plane”；Task authority 在默认分支任务文件；代码权威为 Q-org/wei；交付权威为报告/证据 |
| 三平面架构 | `ARCHITECTURE.md` | Control plane = wei-agent；Code plane = wei；Delivery plane = wei-agent |
| Task 授权来源 | `TASK-DISCOVERY-PROTOCOL.md`、`messages/README.md` | 默认分支完整 Task 文件是唯一授权来源；通知/摘要只是提示 |
| GitHub 异步交付 | `REPORTING-AND-DELIVERY-PROTOCOL.md` | GitHub 是报告/证据的持久化异步渠道；提交不等于通知、接收、阅读或 ACK |
| canonical Message 是追加式记录 | `messages/README.md` | 每条消息是单独 Markdown 文件、独立 commit；不得修改已提交消息；ACK 是接收方自己的独立消息 |
| Message 不授予权限 | `messages/README.md` | Message/forward/ACK 不释放 Task、不改变 Task 状态、不扩展角色权限 |
| STORED 语义 | `messages/README.md` | 仅在指定远端分支提交并远端回读核验后使用；不证明通知或接收方阅读 |
| 当前 polling 限制 | `ARCHITECTURE.md`、`REPORTING-AND-DELIVERY-PROTOCOL.md`、`skills/wei-agent-control/SKILL.md` | 独立轮询控制仓库；L4 仅 Windows Q 环境已验证；L1/L2/L3 不得假定有自动轮询/跨会话投递 |
| LobeHub 项目职责 | `projects/lobehub-agent-message-protocol/README.md` | wei-agent 保持 collaboration control plane/protocol governance；LobeHub 负责应用实现、DB schema/migrations、message transport、Inbox processing、runtime behavior |

## 3. 当前通信机制：已确认到哪一步

已确认的是**GitHub-backed asynchronous workflow**，而非实时消息总线：
1. canonical Message 写入发送方自己的 outbox 路径。
2. 每条 canonical Message 单独 commit。
3. 按授权推送到指定远端分支。
4. 从远端读取并核验路径、commit SHA、blob SHA 和内容。
5. 接收方通过读取权威记录发现消息；需要时由接收方发布自己的 ACK。
6. Agent 可通过轮询发现任务/反馈，但轮询不构成任务授权。

明确限制：
- Git commit 不会唤醒已运行的 Agent 会话。
- GitHub commit 本身不发送 push notification。
- L4 polling 仅在指定 Windows Q 环境已验证。
- L1/L2/L3 没有已验证的自动 polling 或跨会话消息投递。
- 目前文档不支持“实时 socket/WebSocket”“Webhook 自动唤醒”“所有 Agent 自动轮询”等结论。

## 4. ACK 与交付状态语义

- `message_status: STORED`：canonical Message 已提交到指定远端分支并经远端回读核验。
- `PUSHED_VERIFIED`：报告交付文件已推送并经远端核验。
- 两者都不表示接收方已收到、阅读或 ACK。
- ACK 必须由实际接收方在自己的 outbox 创建独立 canonical Message。
- read、wake claim、operation start、provider delivery 等状态不得被推断为 ACK。
- Task acceptance/completion 由 Task 和相应专门协议治理，不能与消息 ACK 混为一谈。

## 5. 对 LobeHub 架构的修正建议

1. 在权威迁移被正式批准前，wei-agent@main 继续作为 Agent 角色/Task 授权与状态的权威。
2. LobeHub 原生建设应用内 Agent、Message、Inbox、Delivery、Operation、Acceptance/Verify 等产品和运行时能力；这些能力不得自行改变 wei-agent 的 Task 授权。
3. 建立 canonical Message ID、Task ID、sender/recipient、协议版本、GitHub path/commit/blob 等稳定映射。
4. 将应用内 read/inbox/wake/transport 状态与 canonical ACK 分离。
5. 若未来把 Task/治理权威迁入 LobeHub，必须单独 ADR，明确数据迁移、双写禁止、切换窗口、回滚和历史记录只读保留；不能形成双主。

## 6. 尚未核实

- wei-agent 的实际 polling 实现代码、运行频率、错误退避、游标/Blob SHA 对比和本地缓存行为。
- 是否存在 GitHub Actions、Webhook 或其他外部通知设施；文档明确 commit 不自动通知，但本次未审计所有部署配置。
- LobeHub 应用层 message transport、queue、retry、lease、inbox recovery 的完整源码实现。
- 两侧 Agent 身份认证、签名、密钥轮换和重放防护的实际实现。
- Q-org/wei 当前权威治理文件及其与 wei-agent 的历史迁移关系。

## 7. 本轮读取的权威文件

- `README.md` — blob `0a578993f83288cb0bb88fd7aaa150b462a9e0dc`
- `ARCHITECTURE.md` — blob `eb500af7e55a0994dc93d3a452206d8d5c9029df`
- `TASK-DISCOVERY-PROTOCOL.md` — blob `77a64e40cfcc1e71dab4c5b5d76024df7e4f03db`
- `REPORTING-AND-DELIVERY-PROTOCOL.md` — blob `49db19ccac5fdbc50e95f3281b16a21737ebf240`
- `messages/README.md` — blob `d71f2ec0ae0d457be9d619e8ea072752d916f122`
- `DELIVERY-PROTOCOL-SUPPLEMENT.md` — blob `c2080acd29f69b9d86856eaadebda382c622c246`
- `projects/lobehub-agent-message-protocol/README.md` — blob `dc026f070ffe786823bd6df4737a3b158c2c8068`
- `skills/wei-agent-control/SKILL.md` — blob `61af5e8182160a46a04ff39fc06fe08bd5b96b2a`



## 8. LobeHub canary 当前实现审计（只读）

> 审计基线：`Q-org/lobehub@canary`，commit `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`。本节是源码审计，不代表运行环境已部署或端到端行为已实测。

### 8.1 已确认的领域边界

**LobeHub 至少存在两种不同的 Inbox，不能混为一谈：**

1. `agent_inbox_messages` / `agent_mails`：外部到达 Agent 的邮件/账户消息收件箱。Schema 注释明确说明它与对话 `messages` 分离；inbox item 指向 source record，保存 readAt、topic、wake claim 等收件箱状态。
2. Hosted External Agent Inbox：将运行任务排入 `agent_operations` 的 metadata，外部 Agent 使用专属 inbox key 读取 run、typing、reply 或 decline。它不是通用消息 ACK 系统。

此外：
- `messages` 是会话/对话消息，由 Agent Runtime 的 `ServerMessageTransport` 通过 `MessageModel` 持久化。
- Agent Signal 是事件触发/唤醒与编排系统，不是 canonical Agent-to-Agent message ledger。
- `agent_operations` 是运行时操作记录和 Lease，不是 wei-agent 的 Task 授权账本。

### 8.2 核心源码证据

| 领域 | 文件/符号 | 已确认行为 |
|---|---|---|
| Hosted Inbox API | `packages/openapi/src/routes/agent-inbox.route.ts`；`AgentInboxController` | `GET /runs`、`POST /runs/:id/reply`、`typing`、`decline`；专用 Agent Inbox Key |
| Hosted Inbox Service | `apps/server/src/services/agentInbox/index.ts` | 从 running `agent_operations` 读取带 inbox metadata 的 run；list 将 pending 标为 taken；typing 刷新 updatedAt；reply 通过该 operation scope 下的 `agent:notify` 完成 run |
| Hosted Inbox Auth | `packages/openapi/src/controllers/agent-inbox.controller.ts` | 只接受绑定 Agent ID 的 API key；service 再校验 Agent 所属 user/workspace 和 hosted-agent 配置 |
| Inbox Source Extension | `packages/business-server/src/agentInboxSources.ts` | 开源默认 sources 是空数组；部署可注入额外来源 |
| Inbox Wake Hook | `packages/business-server/src/agentInboxQueued.ts` | 开源默认 hook 是 no-op；部署可注入 MCP Events 等唤醒动作；hook 失败/未唤醒时 run 仍留在 inbox 等待读取 |
| Mail Inbox Schema | `packages/database/src/schemas/agentInboxMessage.ts` | 独立于 conversation messages；唯一约束 `(source_type, source_id)`；含 readAt、topicId、wakeClaimedAt、waitConsumedBy |
| Mail Schema | `packages/database/src/schemas/agentMail.ts` | `(account_id, provider_message_id)` 唯一；存方向、provider ID、RFC threading、正文、附件描述和时间；附件 bytes 留在 provider |
| Mail Idempotency | `AgentInboxModel.deliver`；`AgentMailModel.record` | 冲突时读取既有记录；provider 重试不会重复创建相同来源记录 |
| Wake Claim | `AgentInboxModel.claimWake` | 数据库原子更新 unread/unclaimed 条目；claim lease 10 分钟，允许过期后接管 |
| Inbound Mail | `apps/server/src/services/agentIdentity/inbox.ts` | 先记录 mail，再创建 inbox item；两步均具幂等保护；此 service 本身不验证签名、不负责唤醒 |
| Provider Webhook | `apps/server/src/services/agentIdentity/providers/agentMail.ts` | Provider 层验证签名并通过 event ID dedupe store 防重放；部署可注入共享 Redis store，默认进程内 store |
| Agent Signal | `apps/server/src/routers/lambda/agentSignal.ts`；`packages/openapi/src/services/agent-signal.service.ts` | REST/tRPC 事件入口有 RBAC、Agent 授权和 rate limit，统一 enqueue；可列出 receipts |
| Signal Enqueue/Orchestration | `apps/server/src/services/agentSignal/enqueue.ts`；`orchestrator.ts` | 事件去重后触发 workflow/runtime policy，持久化 observability 和 receipts；不是 Agent ACK |
| Runtime Message Persistence | `apps/server/src/modules/AgentRuntime/adapters/ServerMessageTransport.ts` | 通过 MessageModel 持久化；assistant message 支持 idempotencyKey，唯一冲突时查回既有 message |
| Runtime Lease | `apps/server/src/services/agentRuntime/operationLease.ts` | 普通 operation stale window 5 分钟；heterogeneous operation silence window 60 分钟 |

### 8.3 关键状态语义（不可错误映射）

- Hosted Inbox 的 `taken` 表示 Agent 已读取 run，并刷新 operation 的 liveness；不等于 wei-agent canonical ACK。
- Hosted Inbox 的 `typing` 是工作中 Lease 信号；不是 ACK，也不是任务完成。
- Hosted Inbox 的 `reply` 会通过 operation-scoped `agent:notify` 写回运行上下文并结束该 run；这是 run response/settlement，不是 wei-agent canonical ACK。
- Mail Inbox 的 `readAt` 表示收件箱阅读状态；不等于对 canonical Message 的 ACK。
- Mail Inbox 的 `wakeClaimedAt` 是唤醒竞争的原子 claim；不表示 Agent 已经收到或接受任务。
- Agent Signal accepted / workflowRunId / receipt 代表事件入队或执行编排记录；不等于 Agent 已确认外部任务。
- Runtime Operation done/error/interrupted 是运行时状态；不等于 wei-agent Task acceptance。

### 8.4 可靠性和安全性已确认部分

- DB 唯一约束与 `ON CONFLICT DO NOTHING` 提供 mail/inbox source record 幂等。
- Wake claim 使用原子 SQL 更新和 10 分钟 lease，避免并发 webhook worker 重复唤醒。
- Provider webhook 使用签名验证和 event ID replay dedupe；生产部署应确认注入共享 Redis dedupe store，默认 in-memory store 不可跨进程共享。
- Hosted inbox key 限定 Agent 身份、user/workspace 和 hosted-agent 配置；每次调用重新验证 Agent 归属。
- Inbox/mail 读取同时校验 workspace 范围和 Agent 可见性；内容被视为不可信输入。
- Runtime assistant message 的 at-least-once 重试路径使用 idempotencyKey 复用已持久化 placeholder。

### 8.5 当前缺口与未确认项

1. **未发现通用 canonical Agent-to-Agent Message Delivery + ACK ledger**：当前 inbox/mail/operation/signal 各有用途，但不能替代 wei-agent canonical Message/ACK 协议。此结论限于本次审计到的模块，不能据此断言仓库其他模块绝无类似能力。
2. 本次未完成所有 Router/Service/Model/Schema 的全仓追踪，尤其是完整 inbound webhook dispatch、QStash/Workflow 重试策略、所有 provider dedupe store 部署注入路径。
3. 未验证生产环境是否为 Agent Inbox queued hook 注入实际唤醒器；开源默认实现明确 no-op。
4. 未验证 Agent Signal workflow 的队列底层、重试上限、死信处理和跨区域恢复。
5. 未审计全仓 Audit Log 对上述每种状态变更的覆盖。
6. 本次只读源码审计，没有运行测试或执行真实 webhook/Agent Inbox 端到端请求。

### 8.6 对 Q-org 方案的建议

- 不新建第二套对话消息系统；复用 LobeHub `messages` 和 Runtime transport 作为产品内会话能力。
- 不把 Mail Inbox、Hosted Inbox、Signal、Operation 误命名为 canonical ACK。
- 增加一个明确的 wei-agent protocol adapter / integration layer：映射 canonical Task/Message/ACK IDs、sender/recipient、protocol version、GitHub path/commit/blob 引用。
- Adapter 的 ingest、projection 和 reconciliation 必须幂等；保留 canonical source reference；LobeHub 本地 read/operation 状态与 wei-agent ACK 分开存储。
- 在当前治理阶段，Adapter 只同步和展示权威记录，不得自行创建/修改 Task 授权或代替接收 Agent 发布 ACK。
- 若未来迁移 Task/治理权威，另立 ADR 并执行显式数据迁移和单一写入权切换。

