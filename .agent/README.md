# Q-org LobeHub 二次开发 Agent 指引

本文件是所有参与 **Q-org/lobehub** 二次开发的 Agent 的必读入口。目标是让不同 Agent 在不同会话中遵循同一套项目边界、架构原则和交付流程。

## 开始任何任务前，按顺序阅读

1. 根目录 `AGENTS.md`：LobeHub 仓库级规则、代码布局、分支、测试和验收规范。
2. 本文件：Q-org 二次开发入口与强制约束。
3. `docs/development/q-org/MASTER_PLAN.md`：总体目标、系统职责、领域语义、文档目录和工作路线。
4. 与当前任务对应的专项文档（见总纲第 7 节）；不存在时先调查源码，再补文档。

## 目录边界（不要混淆）

- `.agent/`：Q-org 二次开发的 Agent 工作指引入口。
- `.agents/`：LobeHub 原有 Skills、脚本、验收和 UX 项目规范；必须保留并按 `AGENTS.md` 使用。
- `docs/development/q-org/`：Q-org 二次开发正式架构、协议、差距分析、ADR 和实施路线。
- `AGENTS.md`：仓库级开发规范的权威入口，不由本文件取代。

## 不可违反的项目约束

1. 本仓库是 `Q-org/lobehub`。不要把 `Q-org/wei`、`Q-org/wei-agent` 和 `Q-org/lobehub` 当成同一个项目或随意迁移职责。
2. 先查 LobeHub 已有 Schema、Model、Service、Router、Runtime、UI 和测试，再决定复用、增强或新建；禁止仅凭目录名称推断功能不存在。
3. 保留 LobeHub 原有 User、Chat、Model Provider、Session、Workspace、插件和 Integration 能力，优先做增量扩展。
4. 严格区分 Message、Recipient Delivery、Notification、Read、ACK、Agent Work Delivery、Task Completion 和 Acceptance。
5. 权限必须在服务端校验；所有资源访问必须验证 workspace/project/resource 作用域。
6. 关键写操作定义幂等、并发、重试、超时、恢复和审计语义。
7. Blob/File ID、内容 SHA256、Git Blob SHA 是不同标识，不得混用。
8. 事务数据以运行数据库为准，正式文件内容以 Blob/Object Storage 为准；工作区文件不是运行时数据库。
9. 源码结论必须附文件路径/符号/测试证据；区分“已确认”“设计建议”“待核实”。
10. 未经明确授权，不得直接修改 `canary`、部署、发布或执行破坏性迁移；不得覆盖其他 Agent 的工作。

11. 保留 `git@github.com:Q-org/wei-agent.git`，但准确理解其当前职责：它是 Agent Group 的治理/任务授权控制面、协议治理仓库和 GitHub 异步消息/交付记录通道，不只是消息传输工具。
12. 当前权威 Task、Agent 角色、协议、报告和审计记录由 `wei-agent@main` 管理；LobeHub 当前负责应用实现、数据库 schema/migrations、消息传输、Inbox 处理和 Runtime 行为。任何权威迁移必须经明确决策和迁移计划，不得形成双主。
13. GitHub commit 不会自动唤醒 Agent；除已验证的 L4 Windows Q polling 外，不得假设其他 Agent 有自动轮询或跨会话投递能力。

## 工作方式

- 先调查，后设计；先协议和测试，后实现。
- 小步增量修改，沿用相邻代码的架构和风格。
- 涉及状态机、数据模型、API、事件、权限边界时更新专项文档和 ADR。
- 遵循根目录 `AGENTS.md` 的 Skills、分支策略、质量检查和 Acceptance 规则。
- 不声称运行了未实际执行的测试；报告真实命令和结果。
- 每次交付说明修改文件、行为、验证、风险、兼容性和未完成事项。

## 任务交接模板

开始时说明：目标/验收条件、现状证据、复用方案、影响范围、风险和验证计划。

结束时说明：实际变更、测试结果、权限/审计/恢复检查、文档更新、未解决问题。

完整流程和领域边界见 [Q-org LobeHub 二次开发总纲](../docs/development/q-org/MASTER_PLAN.md)。
