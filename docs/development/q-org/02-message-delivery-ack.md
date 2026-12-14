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

