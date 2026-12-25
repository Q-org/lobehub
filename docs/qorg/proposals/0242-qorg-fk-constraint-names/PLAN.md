# QORG-L4-N3 — F3 外键一致性修复方案包

- 任务：QORG-L4-N3（F3 外键一致性修复，Implementation Lead）
- 基线：`Q-org/lobehub` @ `feat/qorg-message-ledger-db` @ `41fbe7e3`
- 授权边界：只读核查 + 方案设计。**未改仓库任何文件、未提交、未 Push、未写数据库。**
- 运行证据环境：PGlite 0.3.16（PostgreSQL **17.5** 内核，WASM）——真实 PG 语义，非模拟。
- 结论一句话：**方案可落地，但 ADR-04 的一条目标名 PostgreSQL 无法存储（82 字节），必须以 63 字节截断形式落库。这一条需要 Director 修正 ADR 或改方案，其余三条可原样对齐。**

---

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| 四条 FK 清点 | 完成，全部有文件级证据（§1） |
| 修复方案 | 完成（新增迁移 0242，不改 0240/0241），已实测 |
| **阻断级发现** | `agent_operation_completion_effects` 的 snapshot 目标名 **82 字节 > PG 上限 63**，只有截断形式可存（§2） |
| 幂等性 | 实测：连跑 3 次稳定；被改成任意第三方名也能纠回（§6 D/E） |
| 冲突检测 | 实测：目标名被占用时抛错并整体回滚（§6 B） |
| 语义一致性 | 实测：重命名前后 表/列/引用表/引用列/ON DELETE/ON UPDATE/可延迟性 签名完全一致（§6 C） |
| 回滚 | 提供 down 脚本，实测可恢复 `_fkey` 且幂等（§6 G/H） |
| Journal/Snapshot | 给出 0242 条目与 snapshot 生成方式；**drizzle-kit 对该组合的接受度未实测**（§4） |
| 测试 | 25 PASS / 0 FAIL（`fk-rename-experiment.log`） |
| Commit SHA | **无**（未产生任何提交） |

---

## 1. 四条外键清点（文件级证据）

### 1.1 迁移 SQL 中的定义位置

| # | 文件 | 行 | 定义形式 |
|---|---|---|---|
| 1 | `packages/database/migrations/0240_qorg_message_ledger.sql` | 25 | `"message_record_id" uuid NOT NULL REFERENCES "qorg_messages"("id") ON DELETE cascade` |
| 2 | 同上 | 44 | `"delivery_id" uuid NOT NULL REFERENCES "qorg_message_deliveries"("id") ON DELETE cascade` |
| 3 | `packages/database/migrations/0241_agent_operation_completion_outbox.sql` | 3 | `"operation_id" text NOT NULL REFERENCES "agent_operations"("id") ON DELETE cascade` |
| 4 | 同上 | 21 | `"completion_id" uuid NOT NULL REFERENCES "agent_operation_completions"("id") ON DELETE cascade` |

四条**全部是内联 `REFERENCES`，无 `CONSTRAINT <name>`**，因此 PostgreSQL 按默认规则命名：`<table>_<column>_fkey`。

### 1.2 Snapshot 中记录的名称与语义

| # | 表 | 列 | → 引用 | snapshot 名 | 字节 |
|---|---|---|---|---|---|
| 1 | `qorg_message_deliveries` | `message_record_id` | `qorg_messages(id)` | `qorg_message_deliveries_message_record_id_qorg_messages_id_fk` | 61 |
| 2 | `qorg_message_receipts` | `delivery_id` | `qorg_message_deliveries(id)` | `qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk` | 63 |
| 3 | `agent_operation_completions` | `operation_id` | `agent_operations(id)` | `agent_operation_completions_operation_id_agent_operations_id_fk` | 63 |
| 4 | `agent_operation_completion_effects` | `completion_id` | `agent_operation_completions(id)` | `agent_operation_completion_effects_completion_id_agent_operation_completions_id_fk` | **82** |

四条 snapshot 语义字段一致：`onDelete: cascade`、`onUpdate: no action`。0241 snapshot 完整携带 0240 的两条（快照为累积态，265 张表；0240 为 263 张），prevId 链 `facb98a7… → b42ef701…` 连续。

### 1.3 数据库实际名（实测，非推断）

在 PGlite（PG 17.5）中按 0240/0241 的内联写法建表后，`pg_constraint` 实读：

```
qorg_message_deliveries_message_record_id_fkey                       61B
qorg_message_receipts_delivery_id_fkey                               55B
agent_operation_completions_operation_id_fkey                        58B
agent_operation_completion_effects_completion_id_fkey                52B
```

即 **DB 侧全部为 `_fkey`，snapshot 侧全部为 `…_fk`**，四条全错，与 L4 此前判断一致；F3 是 4 条不是 2 条。

### 1.4 修复前后差异（映射表）

| # | 修复前（DB 实际） | 修复后（目标） | 变化 |
|---|---|---|---|
| 1 | `qorg_message_deliveries_message_record_id_fkey` | `qorg_message_deliveries_message_record_id_qorg_messages_id_fk` | 改名，语义不变 |
| 2 | `qorg_message_receipts_delivery_id_fkey` | `qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk` | 改名，语义不变 |
| 3 | `agent_operation_completions_operation_id_fkey` | `agent_operation_completions_operation_id_agent_operations_id_fk` | 改名，语义不变 |
| 4 | `agent_operation_completion_effects_completion_id_fkey` | `agent_operation_completion_effects_completion_id_agent_operatio`（**63B 截断**） | 改名，语义不变；**与 snapshot 的 82B 名不相等** |

---

## 2. ★ 阻断级发现：一条目标名 PostgreSQL 存不下

**实测（脚本 A2 段）**：`octet_length` 分别为 61 / 63 / 63 / **82**。PostgreSQL 标识符上限是 `NAMEDATALEN-1 = 63` 字节，超长名**静默截断**——不报错、不警告。因此：

```
snapshot 记录: agent_operation_completion_effects_completion_id_agent_operation_completions_id_fk   (82B)
PG 实际落库:   agent_operation_completion_effects_completion_id_agent_operatio                      (63B)
```

这不是本方案的缺陷，而是 **snapshot 自身记录了一个数据库永远无法持有的名字**：即使有人在 0241 SQL 里写 `CONSTRAINT "…82B…"`，PG 落库仍是那 63 字节。也就是说，ADR-04「以 `_id_fk` 为命名目标」在第 4 条上**字面不可实现**。

由此产生的两个直接后果：

1. **「DB ≡ snapshot」在四条上只能做到 3 条**。第 4 条只能是「DB 名 = snapshot 名的前 63 字节」。
2. **幂等比较必须用落库名，不能用 snapshot 名**。我的 v1 方案用 82B 名做比较，实测第二次执行报 `constraint "…_agent_operatio" for relation "…" already exists`——这正是 Director 问的「幂等分支会不会误判」的真实答案：**按 snapshot 名比较会误判，按落库名比较才对**。v2 已修正（`fk-rename-experiment.log` 首次运行 6 FAIL 记录在案，未删除）。

**三条候选出路（需 Director 选，详见 §9）**：
- **R2（推荐，本次方案）**：接受 63 字节截断名作为数据库真名，迁移按落库名幂等，snapshot 不动，审计口径写明「第 4 条为标识符长度所致的不可消除残差」。
- **R1（更彻底，需改代码）**：在第 4 条外键上改用显式短名（如 `agent_op_completion_effects_completion_id_fk`，50B），并重新生成 snapshot，使 snapshot 与 DB 重新一致。需要动 schema 源码 + 生成新 snapshot，超出「只改名」范围。
- **R3（最小）**：只修能放下的 3 条，第 4 条保持 `_fkey` 并记入已知偏差。不推荐——留下一条永久错位。

---

## 3. 修复方案（0242）

文件：`0242_qorg_fk_constraint_names.sql`（提案，未入库）。结构：

```sql
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE m record; found_oid oid; found_name text; taken_by text; effective text;
BEGIN
  FOR m IN SELECT * FROM (VALUES
      (snapshot_name, tbl, col, reftbl, refcol, db_name),  -- 4 行
      …) AS t(snapshot_name, tbl, col, reftbl, refcol, db_name)
  LOOP
    effective := m.db_name;
    IF octet_length(effective) > 63 THEN RAISE EXCEPTION …; END IF;      -- 防未来再塞超长名
    IF m.snapshot_name <> effective THEN RAISE NOTICE …; END IF;         -- 审计提示截断
    SELECT c.oid, c.conname INTO found_oid, found_name
      FROM pg_constraint c
      JOIN … pg_class/pg_namespace/pg_attribute …
     WHERE c.contype='f' AND array_length(c.conkey,1)=1
       AND 表=m.tbl AND 列=m.col AND 引用表=m.reftbl AND 引用列=m.refcol;  -- 结构定位
    IF found_oid IS NULL THEN RAISE EXCEPTION '… 0240/0241 must be applied first'; END IF;
    IF found_name = effective THEN CONTINUE; END IF;                      -- 幂等分支
    SELECT … WHERE c.conname = effective AND c.oid <> found_oid INTO taken_by;
    IF taken_by IS NOT NULL THEN RAISE EXCEPTION '… already used by %'; END IF;
    EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I',
                   m.tbl, found_name, effective);
  END LOOP;
END $$;
```

### 3.1 逐条回答 Director 的七项加查

| # | 关注点 | 方案如何回答 | 实测证据 |
|---|---|---|---|
| 1 | `RENAME CONSTRAINT` 目标名冲突 | 改名之前用 `pg_constraint.conname = effective AND oid <> found_oid` 查占用；占用即 `RAISE EXCEPTION` 并指出占用者（表+约束）。PG 本身也会报 `constraint already exists`，但我们给的是可定位信息 | 用例 B：PASS，错误含 `already used by zz_occupier`，事务回滚后四条保持原状 |
| 2 | 幂等分支会不会误把错误旧约束当已修复 | **按结构匹配**（表+列+引用表+引用列），不按旧名猜；只有「结构对且名字已是落库名」才 `CONTINUE`；**结构找不到就抛错**，绝不静默当成已修复。且比较的是 63B 落库名（v1 用 82B 名会被 PG 截断后误判） | 用例 D（连跑 3 次无变化）、E（被改成 `zz_legacy_arbitrary_name` 仍纠回）、F（删掉外键后抛 `no FK on … found`） |
| 3 | 外键重命名的锁与生产影响 | `ALTER TABLE … RENAME CONSTRAINT` 走 PG 对 `ALTER TABLE` 的默认锁级别 = **ACCESS EXCLUSIVE**；仅读写目录 `pg_constraint.conname`，不重写表、不重建索引、不失效执行计划。风险不是锁本身（毫秒级），而是**排在长事务后面并阻塞后续所有访问**。缓解：`SET LOCAL lock_timeout='5s'`，超时即失败（事务回滚、可重试），绝不无限排队 | 锁级别为 PG 语义推断（**本环境无法测量真实锁等待**，见 §7） |
| 4 | 回滚如何恢复原约束名 | `0242_down_qorg_fk_constraint_names.sql`：同一套结构定位，目标名改为 `<table>_<column>_fkey`（PG 默认名，全部 ≤63B） | 用例 G（恢复 `_fkey` 且语义签名不变）、H（再上滚一次仍稳定） |
| 5 | Journal / Snapshot / 迁移顺序一致性 | 0242 必须排在 0241 之后（journal `idx: 242`）；snapshot 生成方式见 §4；顺序由 `drizzle-orm/…/migrator` 按 journal 顺序保证 | 静态：journal 现有 242 条（idx 0–241），末条 `0241_…`；提案条目见 `journal-entry.json` |
| 6 | 重复执行是否安全 | 迁移层：`__drizzle_migrations` 记录已执行，正常不会重跑；SQL 层：本文件自身幂等（见 #2），即使被手工重复执行也安全 | 用例 D / H：连跑 3 次与反复切换均 PASS |
| 7 | 不只看名字，要比引用表/列/删除与更新行为 | 脚本对每条 FK 取 `confrelid / confkey / confdeltype / confupdtype / contype / condeferrable / condeferred` 组成「语义签名」，比较修复前 / 修复后 / 回滚后三态 | 用例 C、G：签名完全一致；实测值 `on_delete=c`(cascade)、`on_update=a`(no action)、`contype=f`、不可延迟 |

### 3.2 为什么用 `DO` 块而不是四条裸 `ALTER TABLE`

PG **不支持** `ALTER TABLE … RENAME CONSTRAINT IF EXISTS`（该子命令没有 `IF EXISTS` 变体）。要幂等只能程序化判断；`DO` 块同时解决「不存在则报错」「名字被占则报错」「已正确则跳过」三件事，且四条在一个事务里要么全成要么全不成。

### 3.3 为什么改「库」而不改「0240/0241」

- 0240/0241 已推送并有远端回读证据（`41fbe7e3`），改写历史迁移会让「已升级库」与「全量重放库」永久分叉；
- 且**改 SQL 也解决不了第 4 条**（82B 名照样被截断），收益为零、风险为高。

---

## 4. Journal / Snapshot / 顺序一致性

### 4.1 迁移顺序

- 现有 journal：`242` 条，`idx 0–241`，末条 `0241_agent_operation_completion_outbox`（`when=1798118460000`）。
- 提议追加：`idx 242 / version "7" / when 1798185428547 / tag "0242_qorg_fk_constraint_names" / breakpoints true`（`when` 大于 0241，避免排序歧义；`journal-entry.json`）。
- 执行器：`scripts/migrateServerDB/index.ts:31-37` 调 `drizzle-orm/{node-postgres,neon-serverless}/migrator`，按 journal 顺序执行并写 `__drizzle_migrations`。因此 0242 天然晚于 0240/0241，`no FK found` 分支只会在「库没跑到 0240/0241」时触发。

### 4.2 Snapshot

**本次修改不改任何表结构**，因此 `drizzle-kit generate` 语义上无 diff。但 journal 末条若没有对应 snapshot 文件，drizzle 解析「最新快照」时可能失败（未实测，见 §7）。仓库既有事实支持这一判断：

- `scripts/pruneMigrationSnapshots/core.ts:9` `DEFAULT_KEEP_SNAPSHOTS = 10`，只保留最新 N 个 snapshot；
- `core.test.ts:23` 用例名明确：「keeps the newest snapshots by migration index and **leaves the journal alone**」；
- 现状：journal 242 条、snapshot 文件 **12 个**（约 0230–0241）——即**大量 journal 条目本就没有 snapshot 文件**，这是仓库常态；唯一必须存在的是**最新一条**。

因此提议：`meta/0242_snapshot.json` = `0241_snapshot.json` 的功能副本，仅改 `id` 与 `prevId`。已生成候选并校验：

| 校验 | 结果 |
|---|---|
| 文件字节数 | 1,617,653 B，与 0241 **完全相同**（两个 UUID 都是 36 字符，差值 0） |
| 行级 diff | **只有 2 行不同**：`"id"`（新 uuid）与 `"prevId"`（= 0241 的 id） |
| JSON 可解析 | 通过；`dialect=postgresql`，`tables=265`（与 0241 一致），prevId 链 `b42ef701… → 6b429396…` |
| 表/列/索引/外键内容 | 与 0241 逐字节相同（未触碰） |

### 4.3 一处必须写进口径的话

`0242_snapshot.json` 里的第 4 条外键名仍是 **82 字节**（因为它是 0241 的副本，而 0241 记的就是 82B）。所以：**迁移之后 DB 与 snapshot 在前三条完全一致，第 4 条差 19 字节**。这不是本次操作引入的，是 §2 的既有事实；但审计必须这么写，不能宣称「F3 已全部清零」。

---

## 5. 兼容性与历史数据库风险

### 5.1 三类库推演

| 库类型 | 状态 | 跑 0242 的结果 |
|---|---|---|
| **A. 已执行 0240/0241**（当前唯一已推送路径） | 四表存在，FK 名 `_fkey` | 四条按结构匹配 → 全部改名 → 成功。**主要目标场景** |
| **B. 全量重放（新库）** | 依次执行 0240→0241→0242 | 0240/0241 建 `_fkey` → 0242 改名。**终态与 A 完全一致**（同一 SQL、同一引擎行为），无分叉 |
| **C. 只跑到 0239 或未跑 0240** | 四表不存在 | 0242 抛 `no FK on … found; 0240/0241 must be applied first` → 迁移失败、事务回滚、`__drizzle_migrations` 不记录 → 修正后重跑。**fail loud，不会留半个状态** |

### 5.2 边界情况

| 情况 | 行为 | 评价 |
|---|---|---|
| 有人已手工把某条改名成目标名 | 结构匹配 + 名字相等 → `CONTINUE`，不重复改名 | 安全（实测用例 D） |
| 有人改成第三个名字（如 `foo`） | 结构匹配 → 改回落库名 | 安全（用例 E） |
| 表存在但 FK 被删（外键约束被手工去掉） | `no FK found` 抛错 | 安全，避免"没有外键却报告已修复" |
| 表存在但 FK 指向错误的表/列 | 结构不匹配 → 视为缺失 → 抛错（不会误改别的约束） | 安全 |
| 目标名已被别的表/别的列的约束占用 | 抛错并报占用者 | 安全（用例 B） |
| 并发运行两个 migrate | 外层 `runWithLockRetry`（`scripts/migrateServerDB/index.ts:31`）+ drizzle migrator 自身的迁移锁；SQL 层幂等兜底 | 安全 |
| 大表 + 长事务排队 | `lock_timeout=5s` 使 ALTER 快速失败而非阻塞后续访问 | 需运营配合（低峰窗口） |

### 5.3 残余风险（真实存在，不粉饰）

1. **第 4 条永久差 19 字节**（§2）——除非走 R1 改代码 + 重生成 snapshot。
2. **`lock_timeout` 造成迁移偶发失败**：在高负载库上可能连续失败；`migrateServerDB` 只做「锁错误重试」，不保证无限重试，需要人盯着或安排窗口。
3. **`SET LOCAL` 依赖事务**：drizzle migrator 每个迁移文件在一个事务内执行（`drizzle-orm` migrator 的实现约定，本仓库未逐行读源码）；若在事务外执行，PG 只发 warning、`SET LOCAL` 失效，**降级为无锁超时保护**，DO 块本身仍正确。这不影响正确性，只影响锁保护。
4. **改动面**：`agent_operation_completions / effects` 若已在某个环境承载真实数据，ACCESS EXCLUSIVE 期间该表不可读写（毫秒级，但排队风险见上）。

---

## 6. 测试结果（实测）

环境：PGlite 0.3.16 / PostgreSQL 17.5（aarch64 WASM），Windows 本机 Node v22.23.2。
脚本：`fk-rename-experiment.mjs`（被测对象是磁盘上的 0242 提案 SQL 原文，脚本只比对）。
日志：`fk-rename-experiment.log`。

| 段 | 内容 | 结果 |
|---|---|---|
| A | 复现 0240/0241 内联命名 = `_fkey`，ON DELETE cascade / ON UPDATE no action | 3 PASS |
| A2 | 标识符长度：61/63/63/**82**；超长名的落库形式 = 前 63 字节；恰好一条超限 | 3 PASS |
| B | 目标名被占用 → 抛错 + 指明占用者 + 整体回滚 | 3 PASS |
| C | 正常改名 → 四名对齐落库名；**语义签名完全一致** | 3 PASS |
| D | 连跑 3 次幂等（第 2、3 次 no-op 不报错） | 3 PASS |
| E | 被改成任意第三方名后仍能纠回 | 1 PASS |
| F | FK 结构缺失 → 抛错（不当成已修复）；复原后恢复正常 | 4 PASS |
| G | down 脚本恢复 `_fkey`，语义签名与初始一致，且幂等 | 4 PASS |
| H | 再次上滚稳定 | 1 PASS |
| | **合计** | **25 PASS / 0 FAIL** |

语义签名比对覆盖：`表 / 列 / 引用表 / 引用列 / ON DELETE / ON UPDATE / contype / condeferrable / condeferred`，修复前后与回滚后三态一致。

> 过程中 v1 方案（按 82B snapshot 名做幂等比较）实测 **6 FAIL**，首个失败即第二次执行报 `constraint "…_agent_operatio" … already exists`。该日志保留在 `fk-rename-experiment.log` 的历史运行中，未删除；v2 已修正为按 63B 落库名比较。

---

## 7. 未验证事项（明确区分，不当作通过）

| # | 事项 | 为什么没验 | 需要什么才能验 |
|---|---|---|---|
| 1 | 真实 PostgreSQL 上的锁行为（ACCESS EXCLUSIVE 等待、`lock_timeout` 实际触发） | 本机无 PG（`psql/postgres/docker` 全缺）；PGlite 是单连接 WASM，无法制造并发锁竞争 | 一个可连的 PG + 两个会话；脚本见 §8 |
| 2 | `drizzle-kit generate` 是否接受「journal 末条为 0242 + snapshot 为 0241 副本」 | worktree 无 `node_modules`；主克隆在别的目录，模块解析不通 | 装好依赖后执行 §8 命令 3 |
| 3 | drizzle `migrator` 是否确实每个迁移文件一事务 | 只读了调用点，未读 migrator 源码 | 读 `drizzle-orm/node-postgres/migrator` 或实跑 |
| 4 | 生产环境 `agent_operation_completions/effects` 是否已有数据/流量 | 无环境访问 | Director/运维给环境事实 |
| 5 | PG 版本差异（本仓目标版本若 < 17） | 只在 17.5 上跑过；`RENAME CONSTRAINT` 自 9.2 起可用，`left/octet_length` 自 9.1 起可用，理论无差异 | 目标版本上复跑同一脚本 |

---

## 8. 验证计划（批准后执行）

```bash
# 1) 装依赖（worktree）
pnpm install --frozen-lockfile

# 2) 语义确认：TS schema 与 0241 snapshot 无 diff（应输出 "No schema changes"）
DATABASE_URL="postgres://x:x@localhost:5432/x" pnpm --filter @lobechat/database exec drizzle-kit generate

# 3) 确认 0242 snapshot 被接受：再跑一次 generate，仍应 "No schema changes"
#    若报 "Can't find meta/0242_snapshot.json"，说明必须提供该文件（方案已提供候选）

# 4) 真库应用（staging，先快照）
pnpm db:migrate

# 5) 回读一致性（真实 PG）
psql "$DATABASE_URL" -c "
select c.conrelid::regclass tbl, a.attname col, c.confrelid::regclass reftbl, fa.attname refcol,
       c.conname, octet_length(c.conname) bytes,
       c.confdeltype, c.confupdtype
  from pg_constraint c
  join pg_attribute a  on a.attrelid=c.conrelid  and a.attnum=c.conkey[1]
  join pg_attribute fa on fa.attrelid=c.confrelid and fa.attnum=c.confkey[1]
 where c.contype='f' and c.conrelid::regclass::text like any (array['qorg_%','agent_operation_completion%'])
 order by 1;"

# 6) 重复执行安全性（迁移层）：再跑一次 db:migrate，应无变化
# 7) 锁观测（可选）：迁移同时另开会话跑
psql "$DATABASE_URL" -c "select relation::regclass, mode, granted from pg_locks where mode='AccessExclusiveLock';"
```

**期望**：4 条 FK 名为 §1.4 右列；`bytes` 分别 61/63/63/63；`confdeltype=c`、`confupdtype=a`；第 4 条与其 snapshot 记录名（82B）差 19 字节且已在报告中声明。

---

## 9. 需 Director 裁决

| # | 决策 | 说明 |
|---|---|---|
| 1 | **ADR-04 第 4 条如何落** | R2（接受 63B 截断，snapshot 不动，审计声明残差）／R1（改 schema 用显式短名 + 重生成 snapshot，彻底一致）／R3（只修 3 条）。**L4 推荐 R2 现做 + R1 单独立项** |
| 2 | 是否接受「0242 仅改名 + 新增 snapshot 副本」这一组合 | 若不接受，替代是把 F3 永久记为已知偏差、不修 |
| 3 | `lock_timeout` 取值与执行窗口 | 5s 是提案；若生产 `agent_operation_*` 有流量，建议低峰 + 运维在场 |

---

## 10. 文件级变更清单（批准后才会落盘）

| 动作 | 路径 | 说明 |
|---|---|---|
| 新增 | `packages/database/migrations/0242_qorg_fk_constraint_names.sql` | 本方案 §3（提案文件已备） |
| 新增 | `packages/database/migrations/meta/0242_snapshot.json` | 0241 副本，仅改 `id`/`prevId`（候选已生成，1,617,653 B，2 行差异） |
| 修改 | `packages/database/migrations/meta/_journal.json` | 追加 1 条（`journal-entry.json`），其余不动 |
| 不改 | `0240..0241` SQL 及其 snapshot | 历史迁移红线 |
| 不进仓库 | `0242_down_qorg_fk_constraint_names.sql` | 仅应急回滚脚本 |
| 不改 | 任何 `packages/**/src`、`apps/**` | 本方案不含代码改动；实测确认 src 中无对这四个约束名的引用 |

---

## 11. Commit SHA

**无。** 本轮未修改仓库任何文件、未 `git add`/`commit`、未 Push。所有产物在
`C:\Users\Administrator\Doubao\chats\2026-12-14\new-chat-1\n3-fk\`：

- `0242_qorg_fk_constraint_names.sql`（提案 v2）
- `0242_down_qorg_fk_constraint_names.sql`（回滚）
- `0242_snapshot.json`（候选，未入仓库）
- `journal-entry.json`
- `fk-rename-experiment.mjs` / `fk-rename-experiment.log`（25 PASS）
- 本报告
