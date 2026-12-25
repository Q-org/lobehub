# QORG-L4-N3 / F3 — R1 方案（v1.1，含 Director 四项裁定落实）

- 分支：`feat/qorg-message-ledger-db`；方案基线 `41fbe7e3`（本包提交的父提交为 `da867a0f87`）
- 阶段：**设计获批，正式数据库迁移未获批**。本包只含审查材料：Schema 补丁、候选 Snapshot、RENAME 迁移与回滚、实测脚本与原始日志、清单。
- 未做：未把 0242 放进 `packages/database/migrations/`，未改正式 journal，未写数据库，未 Merge，未 Deploy。

---

## 1. Director 四项裁定的落实位置

| 裁定                      | 决定                         | 落实位置                                          |
| ------------------------- | ---------------------------- | ------------------------------------------------- |
| 1. DROP/ADD 替换为 RENAME | 批准                         | `0242_qorg_fk_constraint_names.sql`（§5）         |
| 2. 第 4 条 51 字节短名    | 接受                         | Schema 补丁 + 迁移 + Snapshot（§2、§3）           |
| 3. `lock_timeout=5s`      | 原则接受，不代表批准生产执行 | 迁移文件首行 `SET LOCAL lock_timeout='5s'`（§6）  |
| 4. 实验日志 `.txt` 入库   | 批准                         | `fk-rename-experiment-r1.txt`（原始输出全文，§7） |

第 1 项附带的六条硬要求，逐条对应到实现与验证：

| 要求                                            | 实现                                                                                                     | 验证                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 精确确认 PG 实际旧约束名，不靠拼接              | 迁移用结构定位（表 + 列 + 引用表 + 引用列）读真实 `conname`；实验直接执行仓库真实 `0240`/`0241` 文件建库 | A 段：实测四条旧名 = `_fkey` 默认名       |
| 执行前检查旧约束存在 / 目标名不存在             | 结构定位为空 → 抛错；目标名被占 → 抛错                                                                   | F 段（缺失）、B1/B2 段（占用）            |
| 目标名已存在须校验完整 FK 定义，不匹配则失败    | 读占用者的被约束列、引用表、引用列、`confdeltype`、`confupdtype` 与期望逐项比对                          | B1（定义不同）、B2（定义相同 = 重复 FK）  |
| RENAME 后验证引用表 / 列、ON DELETE/UPDATE 未变 | DO 块末尾对四条做全量复验，任一不符即抛错                                                                | C 段语义签名比对                          |
| 回滚不得覆盖其他约束                            | down 脚本先查 `_fkey` 目标名是否被同表其他约束占用，占用即拒绝                                           | H 段                                      |
| 覆盖老库升级与全量重放两条路径                  | 同一份 0242 在两条路径上执行                                                                             | C（PATH-OLD）、I（PATH-FRESH）、J（收敛） |

---

## 2. 第 4 条短名及依据

**`agent_operation_completion_effects_completion_id_fk`（51 字节）**

四段式算术上不可能：

```
34 (表) + 14 (_completion_id) + 1 + len(refTable) + 3 (_id) + 3 (_fk) = 55 + len(refTable) ≤ 63
⇒ len(refTable) ≤ 8
实际 refTable = "agent_operation_completions" = 27 ⇒ 四段式 82 字节，超限 19
```

要压进 63 就得把引用表缩成 ≤8 字符（`aopcomp`），可读性代价大于收益。三段式无歧义：`(表, 列)` 已唯一确定一条外键，且 Schema、迁移、复验三处都同时校验引用表 / 列。

---

## 3. 四条 FK 完整映射

| #   | 表。列                                             | → 引用                            | ON DEL / UPD        | Schema 声明名 = Snapshot 名 = PG 名                               | 字节   |
| --- | -------------------------------------------------- | --------------------------------- | ------------------- | ----------------------------------------------------------------- | ------ |
| 1   | `qorg_message_deliveries.message_record_id`        | `qorg_messages(id)`               | cascade / no action | `qorg_message_deliveries_message_record_id_qorg_messages_id_fk`   | 61     |
| 2   | `qorg_message_receipts.delivery_id`                | `qorg_message_deliveries(id)`     | cascade / no action | `qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk` | 63     |
| 3   | `agent_operation_completions.operation_id`         | `agent_operations(id)`            | cascade / no action | `agent_operation_completions_operation_id_agent_operations_id_fk` | 63     |
| 4   | `agent_operation_completion_effects.completion_id` | `agent_operation_completions(id)` | cascade / no action | `agent_operation_completion_effects_completion_id_fk`             | **51** |

前三条名称与 `0241_snapshot.json` 里既有值一致，只是从隐式派生改为显式声明 ⇒ 对 snapshot 零差异。

当前数据库实况（实测）四条均为 PG 默认 `_fkey`，与上表全部不同 —— 这就是 F3。

---

## 4. Schema 差异

`schema-explicit-fk-names.patch`：**2 文件 / 9 hunk / +31 −11**，`git apply --check` exit 0。

| 文件                                                        | 改动                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/database/src/schemas/qorgMessage.ts`              | import 增加 `foreignKey`；`qorgMessageDeliveries.messageRecordId`、`qorgMessageReceipts.deliveryId` 去掉内联 `.references()` 改 `.notNull()`；两表配置数组各新增一条 `foreignKey({ name, columns, foreignColumns }).onDelete('cascade')` |
| `packages/database/src/schemas/agentOperationCompletion.ts` | import 增加 `foreignKey`；`agentOperationCompletions.operationId`、`agentOperationCompletionEffects.completionId` 同上改造；两表各新增一条具名外键                                                                                       |

等价性：引用表 / 列不变，ON DELETE 仍 cascade，ON UPDATE 仍 no action，TS 类型不变，运行时行为不变（只影响 DDL 生成与类型推导）。未新增 / 删除列，未改索引与 check 约束，未触碰其他表。

---

## 5. 迁移与回滚

### 5.1 为什么 body 是 RENAME 而不是 generate 的 DROP/ADD

`drizzle-kit generate` 会按 `0241_snapshot.json` 里那个 **82 字节名**生成 `DROP CONSTRAINT`，但数据库里从来没有这个名字（PG 自动命名并截断成 `…_completion_id_fkey`，53 字节），DROP 必然报 `constraint does not exist`；且 `ADD CONSTRAINT` 要全表校验、加更强的锁。故保留 generate 的 Snapshot 与 Journal 设计，SQL body 换成本文件的改名逻辑（Director 已批准该替换）。

### 5.2 0242 上滚逻辑

1. 目标名 >63 字节 → 抛错；
2. 同一结构上有多条 FK（重复定义）→ 抛错，不猜该改哪条；
3. 结构不存在 → 抛错并提示 `0240/0241 must be applied first`；
4. 已达标（名字对 + `del=c/upd=a`）→ `CONTINUE`（幂等）；名字对但行为不对 → 抛错；
5. 目标名被同表其他约束占用 → 读出占用者完整定义（被约束列 → 引用表。列，del, upd）：定义不同抛「DIFFERENT definition」，定义相同抛「IDENTICAL definition（重复 FK，需人工处置）」；
6. `RENAME CONSTRAINT`；
7. 循环结束后对四条做全量复验（名字 + 引用表 / 列 + del/upd），任一不符抛错。

### 5.3 0242\_down 回滚逻辑

恢复 PG 默认 `<table>_<column>_fkey`，同样结构定位、幂等；目标 `_fkey` 名若被同表其他约束占用 → **拒绝覆盖**并报出占用者定义；结束后复验 `del=c/upd=a` 与引用表 / 列。

---

## 6. 锁与执行窗口

- `SET LOCAL lock_timeout = '5s'`：作用域仅当前事务，事务结束自动失效；不写进会话 / 实例默认值。
- 取锁超时 → 语句报 `lock timeout` 失败退出，不会无限等待；因为整份迁移在事务内，失败即整体回滚，四条保持原状。
- `RENAME CONSTRAINT` 取 `ACCESS EXCLUSIVE`，只改 `pg_constraint.conname`，不重写表、不重建索引、不校验数据，持锁时间取决于能否立即拿到锁，而非表大小。
- 竞争与中断：`0242` 是单事务单语句块，中断 = 全回滚；有并发访问 `agent_operation_*` 时可能拿不到锁等待 5s 后失败，属于可重试的安全失败。
- **生产执行窗口未获批**：需 L6/L7 审查 + 真实 PostgreSQL 验证后由 Director 另行批准。

---

## 7. 验证与证据

### 7.1 环境

PGlite 0.3.16（PostgreSQL 17.5 内核 WASM），Node v22.23.2。被测对象是磁盘上的 0242 /down SQL；建库用的是仓库中**真实的** `0240_qorg_message_ledger.sql`、`0241_agent_operation_completion_outbox.sql`（以及 `0102` 的首条 `CREATE TABLE "agent_operations"` 作为前置），**不再手抄 DDL**。

### 7.2 结果：37 PASS / 0 FAIL（原始输出见 `fk-rename-experiment-r1.txt`）

| 段  | 内容                                                                | 断言数 |
| --- | ------------------------------------------------------------------- | ------ |
| A   | 执行真实 0240/0241 后的实际旧约束名、行为、与默认命名推导值逐条对齐 | 4      |
| A2  | snapshot 名长度 vs 实测旧名长度；第 4 条 82B→51B；R2 截断说被证伪   | 4      |
| B1  | 同表内目标名被「定义不同」的约束占用 → 抛错并打印占用者定义         | 3      |
| B2  | 同表内目标名被「定义相同」的约束占用（重复 FK）→ 抛错要求人工处置   | 2      |
| C   | PATH-OLD 正常改名成功、四条均为目标名、语义签名完全一致             | 3      |
| D   | 连续三次执行幂等                                                    | 3      |
| E   | 被改成任意第三方名字仍能纠正                                        | 1      |
| F   | 结构缺失 → 抛错；复原后恢复                                         | 4      |
| G   | 回滚恢复 `_fkey`、语义一致、幂等                                    | 4      |
| H   | 回滚遇目标名被占 → 拒绝覆盖，整体回滚后仍是 R1 名                   | 4      |
| I   | PATH-FRESH 空库全量重放 0240→0241→0242                              | 3      |
| J   | 两条路径最终 conname 与语义一致                                     | 1      |

### 7.3 Snapshot 候选

`0242_snapshot.json` = `0241_snapshot.json` 的逐字节副本 + 3 处改动：`id`（新 uuid4）、`prevId`（= 0241.id）、第 4 条 FK 的 key 与 `name`（82B → 51B，文件内出现 2 次）。265 张表不变，其余 264 表逐字节相同；1,617,653 → 1,617,591 字节（−62 = 2×(82−51)）；已过 `prettier --check`。

`drizzle-kit generate` 未在本环境执行（该克隆用于提交，`packages/database` 下无可用 generate 运行环境）；候选 snapshot 按 drizzle 快照规则推导并由结构比对确认。**生成产物需在具备依赖的环境复核一次。**

### 7.4 验证缺口（不当作通过）

1. **三个历史提交未跑钩子**：`e22ff97f`、`41fbe7e3`、`da867a0f87` 均以 `--no-verify` 提交，lint-staged/prettier 未执行；不得表述为已通过格式化或钩子检查。本包提交按常规（不跳过钩子）执行，结果见提交说明。
2. 无真实 PostgreSQL（本机无 psql/postgres/docker）：`ACCESS EXCLUSIVE` 行为与锁等待属 SQL 语义层面结论，未在真实实例实测并发。
3. PGlite 单连接，无法制造真实锁竞争。
4. `drizzle-kit generate` 真实产物未生成（见 7.3）。
5. **已由 Director 复核迁移器事务边界（2026-12-25）**：仓库 `scripts/migrateServerDB/index.ts` 调用 `drizzle-orm/node-postgres/migrator` 或 `drizzle-orm/neon-serverless/migrator`；仓库声明 `drizzle-orm` 为 `^0.45.2`。对照 Drizzle ORM 0.45.2 的 `drizzle-orm/src/pg-core/dialect.ts`，`migrate()` 在 `session.transaction(async (tx) => ...)` 内逐条 `tx.execute(sql.raw(stmt))`，并在同一事务内写入 migration 记录。因此本迁移的 `SET LOCAL lock_timeout` 覆盖同一 migration 的后续 SQL。该源码核查不替代真实 PostgreSQL 锁竞争测试。
6. 生产是否已有 `agent_operation_*` 数据未知。
7. 本轮 Snapshot / Journal 尚未进入 `migrations/`，所以「generate 对 0242 的二次比对」与「journal 顺序一致性」只能在实施阶段验证。

---

## 8. 实施阶段仍待确认

| #   | 事项                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | 具备依赖的环境里跑一次 `drizzle-kit generate`，确认产出的 snapshot 与本候选逐字节一致（不一致以 generate 为准并回写明差异） |
| 2   | journal 追加 `{"idx":242,"version":"7","when":<实施时时间戳>,"tag":"0242_qorg_fk_constraint_names","breakpoints":true}`     |
| 3   | 生产执行窗口与是否低峰执行                                                                                                  |
| 4   | 是否把本实验脚本纳入 CI（当前仅为一次性证据）                                                                               |

---

## 9. 文件清单

见同目录 `MANIFEST.txt`（含每个文件的 blob SHA 与 SHA-256）。
