# LobeHub Q — Master Architecture & Design Blueprint

**中文名称**：LobeHub Q 总体架构与设计蓝图  
**文档编号**：LQ-ARCH-L0-001  
**版本**：0.3-draft  
**状态**：DRAFT — 未经 ROLE-QA 专业复核、Director 批准或冻结  
**建立日期**：2026-12-27  
**仓库**：`Q-org/lobehub`  
**设计基线**：`canary@75207344dfb00702f22e88e7c042f829de65ef23`  
**文档层级**：ARCH-0 — 项目总体架构与设计蓝图

> 本文件建立 LobeHub Q 的顶层设计框架与决策边界。它不是代码实现说明，不替代既有 N1/N6 v4 详细设计、风险登记或测试矩阵，也不构成任何未决事项的批准。凡缺少证据或正式裁决的内容，均明确标为 OPEN / BLOCKED / NOT VERIFIED，不得从本蓝图推定为已解决。

---

## 0. 本版提议与目标

本项目采用分层设计基线：

| 层级 | 名称 | 职责 | 主要产物 |
|---|---|---|---|
| ARCH-0 | Master Architecture & Design Blueprint | 定义系统目标、边界、架构视图、质量属性、演进路线和决策治理 | 本文件 |
| ARCH-1 | Architecture Decision Records (ADR) | 记录单项架构决策、备选方案、证据、后果和批准状态 | ADR |
| ARCH-2 | Domain / Component Detailed Design | 定义组件职责、接口契约、状态转换、失败语义和实现约束 | N1/N6 等详细设计 |
| ARCH-3 | Quality & Verification Baseline | 风险、测试矩阵、生产盘点、验收标准和证据映射 | Risk Register、Test Matrix、Prod Inventory |
| ARCH-4 | Implementation & Audit Evidence | 实施记录、运行结果、工程审计、差异与指纹 | 实施报告、审计报告、SHA-256 清单 |

**本版提议（尚未生效）**：
1. 提议将 ARCH-0 作为 LobeHub Q 的最高层设计基准；ARCH-1 至 ARCH-4 的产物与其保持可追溯一致。若发现冲突，应提出 ADR/变更，不得静默改写已批准的架构决策。
2. 现有 N1/N6 v4 对应 ARCH-2 详细设计；风险登记、测试矩阵和生产盘点对应 ARCH-3；L8 执行/审计报告对应 ARCH-4。
3. 本版只提出架构治理框架和已知设计约束，不冻结具体实现，不改变既有项目阶段授权，也不追溯改变已批准或已冻结的 P1-2 v1 等既有基线。
4. 本文件当前为 DRAFT。ROLE-QA（L4 专业复核职责）独立复核与 Director 明确批准是后续独立闸门；批准前本提议不对下层产物产生新的约束，不得标记 APPROVED / FROZEN。

## 1. 项目使命与设计目标

LobeHub Q 的工程目标，是在既有 LobeHub Agent 执行能力之上，建立可验证、可审计、可恢复的关键执行与完成可靠性边界。当前已识别的设计关注点包括：

- Hook 身份与唯一性：避免重复、冲突或静默覆盖造成执行语义不确定。
- Hook 生命周期：区分持久化配置与运行期钩子，明确注册、恢复、派发和清理边界。
- 异常传播：关键配置/生命周期错误不能被非预期吞噬或伪装为成功。
- 完成可靠性：明确持久化、投递、重试和崩溃窗口的责任边界。
- 可验证性：每项关键要求都应映射到证据、测试用例、责任角色和验收状态。
- 可追溯性：设计、实施、测试和审计产物通过版本、commit、文件路径及内容指纹建立关系。

本蓝图不声称上述目标已经全部实现。当前设计文档中存在 NOT RUN、UNVERIFIED、BLOCKER 和待裁决事项，必须按原状态保留。

## 2. 系统范围与边界

### 2.1 纳入范围

本蓝图覆盖 LobeHub Q 当前可靠性工作流涉及的逻辑域：

1. Agent Operation 生命周期与预留状态。
2. Hook 输入解析、注册、身份校验和恢复。
3. Wire hooks 与 runtime tool hooks 的边界及生命周期。
4. Completion Lifecycle 与关键事件派发。
5. 持久化状态、重试/恢复及投递意图的可靠性边界。
6. 风险登记、测试基线、生产配置盘点和工程审计。

### 2.2 不在本版范围内

- 不重写 LobeHub 上游产品的整体业务架构。
- 不因建立 L0 而授权修改业务代码、数据库 Schema、Migration、Outbox 或生产配置。
- 不将设计测试矩阵标记为已执行，也不把静态分析等同运行证据。
- 不裁定尚未由 Director 决定的 R-A 语义。
- 不把尚未获得证据支持的 R-store 能力写成已具备。
- 不宣称 exactly-once；当前已知项目边界仅允许在证据支持范围内描述发布侧重复抑制等语义。

### 2.3 外部依赖与证据边界

LobeHub Q 依赖的代码基线、运行时、持久化介质、消息投递设施及部署配置，必须在具体设计/审计中逐项标注证据来源和验证级别。没有运行或生产证据时，只能标记静态事实、推断或待验证假设。

## 3. 顶层逻辑架构视图

以下是逻辑职责视图，不表示所有组件均已实现，也不预设具体部署拓扑：

```mermaid
flowchart TD
  A[Agent Operation / Execution] --> B[Hook Ingress & Validation]
  B --> W[W-store: wire / durable hooks]
  B --> R[R-store: runtime tool hooks]
  W --> WD[Wire hook dispatch]
  R --> RD[Runtime hook dispatch]
  R --> GATE[eval-tool-gate]
  GATE -->|mockedResult: short-circuit| STOP[Stop later runtime hooks]
  GATE -->|no mock| CONN[eval-connector-bindings]
  WD --> E[Completion Lifecycle]
  RD --> E
  STOP --> E
  CONN --> E
  E --> F[Persistence & Delivery Boundary]
  F --> G[Retry / Recovery]
  H[Risk & Test Baseline] -. verifies .-> B
  H -. verifies .-> W
  H -. verifies .-> R
  H -. verifies .-> WD
  H -. verifies .-> RD
  H -. verifies .-> E
  H -. verifies .-> F
  I[Audit Evidence & Release Gates] -. governs .-> A
```

### 3.1 执行与 Operation 域

负责一次 Agent Operation 的创建、预留、执行、恢复和终结。预留行的 ownership 必须以完整身份条件限定：`id + userId + workspaceId + topicId + agentId + status='idle'`，身份字段比较须采用 `IS NOT DISTINCT FROM` 语义（NULL 与 NULL 等价），不得以普通 `=` 替代。不得仅凭 operationId 或部分身份字段认领、消费或释放预留。状态变化还必须具有明确的允许转换和失败语义；涉及预留行时，必须区分 `idle`、`running` 与终态。任何回滚或释放机制都必须有实际数据层原语和测试证据支撑（静态依据：`agentOperation.ts:200-221`）。

### 3.2 Hook Ingress & Validation 域

负责从不同入口接收 Hook 配置，并在进入状态存储或派发前完成结构校验与身份唯一性校验。当前 N1/N6 v4 识别的入口包括 `parseSerializedHooks`、`register` 和 `registerRuntimeToolHooks`。跨入口规则、错误类型及校验顺序以经批准的 ARCH-2 设计和 ADR 为准。

### 3.3 Hook Lifecycle Stores 域

当前详细设计区分：
- Wire/configuration hooks：可进入持久化状态并参与恢复。
- Runtime tool hooks：运行期构建的本地拦截器，不应被误认为持久化 wire 配置。

两类存储的注册、冲突检测、派发和清理必须明确区分。终态清理与每步清理不能混为一谈；不得因清理一个 store 而误删另一个 store 中仍有效的状态。

### 3.4 Dispatch & Completion 域

负责按既定优先级派发 Hook，并把关键错误按明确策略传递给上游。配置错误、关键投递失败、非关键观察失败必须有不同且经批准的语义；不得仅以日志记录代替必需的错误传播或可观测性。

### 3.5 Persistence, Delivery & Recovery 域

负责持久化状态与外部投递之间的可靠性边界。设计必须分别描述：
- 持久化成功与失败；
- 投递意图是否持久化；
- 投递是否可能重复；
- 重试的幂等键及作用范围；
- 崩溃窗口与恢复行为；
- 哪些保证属于发布侧，哪些属于消费者侧。

不得在没有相应机制和证据时宣称端到端 exactly-once。投递意图持久化等结构性变更应按独立阶段立项，不得借 N1/N6 设计名义隐式纳入。

## 4. 核心架构原则

| 原则 | 要求 |
|---|---|
| Fail explicit, not silent | 关键配置/状态错误必须显式失败或按批准的结构化告警策略上报，不得静默吞噬 |
| Identity before mutation | 身份与唯一性校验应先于状态写入；若无法满足，必须说明原子性和补偿边界 |
| Separate durable and ephemeral state | 持久化配置与运行期状态分离建模、分离验证、分离清理 |
| No invented rollback | 只有数据层真实存在且经过验证的原语才可作为回滚保证 |
| At-least-once reality | 在缺乏端到端去重/事务证据时，按可能重复投递设计 |
| Evidence over assertion | 静态阅读、自动化测试、生产观测分别标注，不互相替代 |
| Narrow authorization | 设计、实现、测试、发布和冻结授权彼此独立 |
| Reproducible delivery | 正式交付必须 Push，远端回读、commit 与内容指纹核验后才算远端验证 |

## 5. 关键质量属性与验收维度

1. **一致性**：同一身份在同一作用域内的冲突行为确定、可测试。
2. **原子性**：校验失败不产生半注册或不可解释的持久化残留。
3. **恢复性（当前不成立，F-ENG-6 BLOCKED）**：目标是冷恢复与重试不得静默丢失关键 Hook；但当前已知链路为 `persistCompletion:461` 先落终态，随后派发异常，即使异常加入重抛白名单，重投仍可能被 `guards.ts:87-107` 的终态守卫 ACK，不能形成有效重放。仅加白名单不构成恢复保证；在 F-ENG-6 根因及可验证重放通道闭合前，本项只是目标属性，不代表当前能力。
4. **可观测性**：错误类别、作用域、Operation 身份和处理结果可追踪。
5. **安全性**：门禁 Hook 的优先级不可被普通观察 Hook 绕过。
6. **可审计性**：每项验收结论都能定位到源文件、测试用例、执行记录和版本指纹。
7. **可发布性**：未通过阶段闸门的设计或代码不得被标记为已冻结/已放行。

具体阈值、测试期望和判定方法由 ARCH-3 基线定义，并由相应责任角色复核；本 L0 不自行创造新的数值阈值。

## 6. 当前阶段路线与依赖

本节只记录项目当前规划，不构成新的阶段授权。

| 阶段 | 目标 | 关键闸门 / 依赖 | 当前口径 |
|---|---|---|---|
| P0 | 裁决闸门：R-A、AC-09′、F-ENG-2/F-ENG-6 | Director 裁决；L4/L6/L7 提供对应证据与结论 | 未完成项不得视为关闭 |
| P1 | V4 整改为 V4.1 | L8 按 L4 判据执行；ROLE-QA 独立复核 | 判据原文缺失时阻断，不得自行解释 |
| P2 | V4 冻结 | FAIL 整改到位；完整指纹；ROLE-QA 判定 + Director 批准 | 未冻结 |
| P3 | V5 / N1-N6 实施 | R3 授权；R-A 边界明确；58 例基线实跑；L4 验收 + L7 工程审计 | 未授权/未验收项保持阻断 |
| P4 | P1-2 收尾 / CB-01 | FIX-004 放行；消费者幂等独立立项 | 不得扩大为 exactly-once 承诺 |
| P5 | R4 | 投递意图持久化独立立项 | 不与 N1/N6 混做 |

路线依赖保持为：`R-A 裁决 → V4.1 整改 → V4 冻结 → V5 → 58 例验收`。任何阶段不得仅因前一阶段文档完成而自动视为放行。

## 7. 当前明确的开放决策与阻断

以下条目来自现有 N1/N6 v4 设计索引及测试基线。它们是开放事项，不是本 L0 的新裁决：

| 事项 | 已知边界 | 所需动作 | 状态 |
|---|---|---|---|
| R-A：runtime hooks 跨调用重复注册语义 | v4 将 R-A1/R-A2/R-A3 留给 Director；E-8 期望值 BLOCKED | Director 正式裁决并记录 ADR；同步 ARCH-2/ARCH-3 | OPEN / BLOCKED |
| F-ENG-2：预留 Operation 回滚原语 | 现有证据指出缺少通用删除行或 running→idle 回退原语 | L6 提交结论；由有权角色决定补原语或调整断言 | OPEN |
| F-ENG-6：R-store 证据 | 当前设计证据指出 handler 不可序列化、缺少持久镜像且生命周期清理可能导致证据不可得 | L7 提交完整证据与 Q-1 映射；Director 裁定适用边界 | OPEN |
| P1-B1 / P1-B2 | HookIdError 的异常传播/观察路径处理存在阻断项 | 按批准判据实施并由 L4/L7 复核 | BLOCKER |
| AC-09（原始验收项） | 原文保留不等于通过；执行状态不得推定 | `Q-org/wei-agent@acc60042d79fa1b6347062aecc12de1194ac571d`：`QORG-L4-COMPLETION-N1-N6-ACCEPTANCE-CRITERIA-001-20261226.md`；SHA-256 `d0893e0b46c631fd5bcef4159025382a8145a21784c96b456f97ca314a8475f3` | OPEN / NOT RUN |
| AC-09′（附加前置条件） | 与 AC-09 分开管理；(a)-(e) 任一不满足或不可验证即拒绝 | 同一归档 commit：`QORG-L4-AC09-LIFECYCLE-CRITERIA-006-20261226.md`；SHA-256 `620717514226f88f566c070cc579d1b68ec085795df452c20814949773127f0b` | OPEN / NOT RUN |
| V4.1 判据材料 | 整改依赖 L4 对应条款原文与映射 | 补齐判据后由 L8 按授权范围整改 | BLOCKED |
| 58 例基线 | 现有 N1/N6 v4 矩阵为 41 例；F 组 14 条来源为 AC-09′ 判据文件 §7，G 组 3 条来源为 `ACCEPTANCE-PREP-008 §3` 中的 G-1/G-2/G-3（F-ENG-6 复核材料仅作引用）；41 + F14 + G3 = 58，全部仍为 NOT RUN | 逐项列名、执行并保留结果；不得只改总数 | NOT RUN / PENDING |

本表状态必须随正式证据更新。任何一项状态变更均需附来源、日期、责任角色和证据位置。

## 8. 设计产物与权威来源

| 产物 | 层级 | 当前权威位置 / 用途 |
|---|---|---|
| 本文件 | ARCH-0 | `docs/architecture/L0-MASTER-ARCHITECTURE.md` |
| Architecture Decision Records | ARCH-1 | `docs/architecture/decisions/`（后续建立；每项决策单独编号） |
| N1/N6 v4 Design | ARCH-2 | `Q-org/wei-agent` 的 L8 R2 设计归档；LobeHub Q 项目仓库的正式镜像需单独核验 |
| Risk Register | ARCH-3 | N1/N6 风险登记；记录风险、阻断、责任和处置状态 |
| Test Matrix | ARCH-3 | N1/N6 测试矩阵；未执行项必须保持 NOT RUN |
| Production Inventory | ARCH-3 | 生产配置盘点；未连接/未验证的数据必须保持 UNVERIFIED |
| L8 execution / audit reports | ARCH-4 | `Q-org/wei-agent` 控制面仓库；作为执行和审计记录 |

控制面记录与项目正式设计交付物分仓管理：
- `Q-org/wei-agent`：Agent 执行记录、工作日志、任务报告、审计/核验报告和控制面规范。
- `Q-org/lobehub`：LobeHub Q 正式设计文档、架构决策、风险登记、测试基线、验收与冻结资料。

跨仓引用必须记录仓库、分支、完整 commit SHA、路径及内容指纹。文件在一个仓库可读，不代表另一个仓库已同步。

## 9. 变更控制与批准流程

任何 L0 变更必须包含：
1. 变更动机与影响范围；
2. 对应 ADR 或明确说明无需 ADR 的理由；
3. 证据与来源等级；
4. 对 ARCH-1/ARCH-2/ARCH-3/ARCH-4 产物的影响分析；
5. 回归测试与验收影响；
6. 责任人、复核人和批准状态；
7. 完整差异及 SHA-256。

批准职责：
- **L8**：按明确授权执行文档/代码工作，不得自创验收判据。
- **L4**：专业判据制定、设计复核和验收结论。
- **L6/L7**：按分工提供工程/证据审计结论。
- **Director**：作出项目计划明确归属 Director 的正式裁决与阶段批准。
- **独立质量审查**：检查跨文档一致性、证据完整性、越权和反向缺陷；不替代上述专业结论或正式批准。

本 L0 在取得 ROLE-QA（L4 专业复核方）的复核意见及 Director 明确批准前，维持 DRAFT。

## 10. 交付与远端验证规则

正式交付必须遵循：

1. 本地修改与自检；
2. 在目标仓库独立 commit；
3. Push 到明确的远端分支；
4. 通过 GitHub 远端读取分支 HEAD 与文件内容；
5. 核对完整 commit SHA、文件清单、SHA-256 和跨仓引用；
6. 完成独立质量审查后，分别标记交付状态。

状态不得混用：
- `LOCAL_ONLY`
- `LOCAL_COMMIT_REPORTED`
- `PUSH_PENDING`
- `PUSH_FAILED`（Push 命令失败；保留原始错误，不以本地 commit 冒充远端交付）
- `PUSHED / REMOTE_CONTENT_NOT_VERIFIED`
- `REMOTE_VERIFIED`
- `REVIEW_PENDING`
- `REVIEW_PASSED`
- `REVIEW_FAILED`

Push 成功不等于内容已验证；Git blob SHA 不等于 SHA-256。只有分支 HEAD 精确匹配目标 commit、远端文件逐项回读且 SHA-256 匹配、MANIFEST/跨仓引用一致，才可标记 `REMOTE_VERIFIED`。

## 11. 本版未决事项与下一步

- [ ] 由 ROLE-QA（L4 专业复核方）复核 L0 的项目边界、质量属性和阶段映射。
- [ ] Director 对 L0 结构与治理层级作正式批准；如需修改，先形成差异意见。
- [ ] 按本蓝图建立 ARCH-1 ADR 目录和 ADR 模板；不预填未裁决结论。
- [ ] 将现有 N1/N6 详细设计、风险登记和测试矩阵逐项映射到 L0 逻辑域。
- [ ] 确认项目仓库内 N1/N6 正式镜像的远端分支与内容指纹；不得以控制面仓库副本替代。
- [ ] 本文件经批准后升级版本与状态；冻结记录单独留档。

---

## 附录 A — 术语

| 术语 | 含义 |
|---|---|
| ARCH-0 | 项目总体架构与设计蓝图 |
| ARCH-1 / ADR | 架构决策记录 |
| ARCH-2 | 领域/组件详细设计 |
| ARCH-3 | 风险、测试与生产验证基线 |
| ARCH-4 | 实施与审计证据 |
| N1 | Hook parse 入口及统一身份校验相关设计面 |
| N6 | Hook register 批量入口及唯一性校验相关设计面 |
| R-A | runtime hooks 跨调用重复注册语义的待裁决边界 |
| W-store / R-store | 当前项目计划中区分的两类证据/状态存储边界；具体定义以批准的 ARCH-2/ADR 为准 |

## 附录 B — 参考资料

- N1/N6 v4 设计索引：`Q-org/wei-agent@3dbfa6f7eb17362518ece31d997cd6132d9170e4`，分支 `delivery/l8-n1n6-v4`，路径 `reports/L8-R2-DESIGNS-20261226/n1n6-v4/R2-INDEX.md`。
- N1/N6 v4 详细设计：同一完整 commit，`R2-P1-2-N1-DESIGN.md`；blob `575ed0f2489b55c43d8dcade57efda8fd179d4f4`；SHA-256 `1c460cb3eca628a1af2439815fa7146a5ad97c00b54fa90e326d379f3d45b7f2`。
- N1/N6 v4 测试矩阵：同一完整 commit，`R2-P1-2-N1-TEST-MATRIX.md`；blob `51596796d4da2ffd6dc8afe0dbafd5db50b5756c`；SHA-256 `ad99c6fd5f4c00b4811af7f3e0975afa5b263956a529bc173e8fb44fcab54b49`。
- AC-09 原文与 AC-09′ 判据：`Q-org/wei-agent@acc60042d79fa1b6347062aecc12de1194ac571d`，归档分支 `delivery/l4-ac09-evidence`；AC-09 原文 SHA-256 `d0893e0b46c631fd5bcef4159025382a8145a21784c96b456f97ca314a8475f3`；AC-09′ 判据 SHA-256 `620717514226f88f566c070cc579d1b68ec085795df452c20814949773127f0b`。

以上参考资料是设计输入，不代表其全部已通过 ROLE-QA（L4 专业复核）、测试或项目冻结。


## 附录 C — v0.2/v0.3 修订记录

本次 v0.3-draft 机械收尾：统一文档层级标识为 ARCH-0…ARCH-4，避免与 ROLE-QA（L4 专业复核职责）混用；修正重复/残损措辞；补充 ownership 条件的 NULL 等价比较语义；将 G 组来源更正为 ACCEPTANCE-PREP-008 §3。L0 继续保持 DRAFT。

依据 ROLE-QA 独立复核：B-1 层级改用 ARCH-0…ARCH-4 并区分 ROLE-QA；M-1 标明恢复性当前不成立并挂接 F-ENG-6；M-2 锁定 N1/N6 v4 完整 commit、blob 与 SHA-256；M-3 补齐 AC-09/AC-09′ 权威归档位置并分开状态；M-4 拆分 W-store/R-store 并补 gate 短路；M-5 补全 ownership 身份不变量；M-6 将裁定语气改为提议并明确生效条件；MINOR 补充 58 例来源与 PUSH_FAILED 状态。本文仍为 DRAFT，不代表复核通过、Director 批准或冻结。
