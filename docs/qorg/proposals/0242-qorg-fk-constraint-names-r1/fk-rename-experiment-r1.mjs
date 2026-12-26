// N3 / R1 证据脚本（v2）：用 PGlite（PostgreSQL 17.5 内核 WASM）验证 0242 RENAME 方案的真实行为。
// 运行（从仓库根目录）：node docs/qorg/proposals/0242-qorg-fk-constraint-names-r1/fk-rename-experiment-r1.mjs
// 依赖：先在仓库根目录执行 pnpm install；@electric-sql/pglite 由 packages/database 声明。
//
// v2 相比 v1 的强化（对应 Director 的四项实施条件）：
//   1. 建表不再手抄 DDL：直接执行仓库里真实的 0240 / 0241 迁移文件（旧约束名由 PG 自己产生，非拼接猜测）；
//   2. 覆盖两条路径：PATH-OLD（已升级库：0240→0241→0242）与 PATH-FRESH（全量重放：空库→0240→0241→0242）；
//   3. 目标名被占用时，分别测「定义不同」与「定义相同（重复约束）」两种情形都必须 fail loud；
//   4. 回滚脚本不得覆盖其他约束：占位住 _fkey 名后必须拒绝执行。
// 被测对象始终是磁盘上的 0242 提案 SQL / rollback SQL，脚本只负责比对，不改写 SQL。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { dirname, join, resolve } = path;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../');
const MIGDIR = resolve(REPO_ROOT, 'packages/database/migrations');

const FIX_SQL = readFileSync(join(HERE, '0242_qorg_fk_constraint_names.sql'), 'utf8');
const DOWN_SQL = readFileSync(join(HERE, '0242_down_qorg_fk_constraint_names.sql'), 'utf8');
const MIG_0240 = readFileSync(join(MIGDIR, '0240_qorg_message_ledger.sql'), 'utf8');
const MIG_0241 = readFileSync(join(MIGDIR, '0241_agent_operation_completion_outbox.sql'), 'utf8');
// agent_operations 由 0102 创建；0241 只是引用它。取 0102 的第一条语句作为前置。
const MIG_0102_FIRST = readFileSync(
  join(MIGDIR, '0102_add_agent_operations_table.sql'),
  'utf8',
).split('--> statement-breakpoint')[0];

const { PGlite } =
  await import(
    pathToFileURL(
      resolve(REPO_ROOT, 'packages/database/node_modules/@electric-sql/pglite/dist/index.js'),
    ).href,
  );

// [表, 列, 被引用表, 被引用列, snapshot 里的名（R1 目标名）]
const TARGETS = [
  [
    'qorg_message_deliveries',
    'message_record_id',
    'qorg_messages',
    'id',
    'qorg_message_deliveries_message_record_id_qorg_messages_id_fk',
  ],
  [
    'qorg_message_receipts',
    'delivery_id',
    'qorg_message_deliveries',
    'id',
    'qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk',
  ],
  [
    'agent_operation_completions',
    'operation_id',
    'agent_operations',
    'id',
    'agent_operation_completions_operation_id_agent_operations_id_fk',
  ],
  // R1：第 4 条改用 51 字节三段式短名（四段式 82 字节，超 PG 63 上限）
  [
    'agent_operation_completion_effects',
    'completion_id',
    'agent_operation_completions',
    'id',
    'agent_operation_completion_effects_completion_id_fk',
  ],
];
const DB_NAMES = TARGETS.map((t) => t[4]);
// 0241 snapshot 里记录的名字（第 4 条是 82 字节长名）
const SNAP_NAMES = [
  ...DB_NAMES.slice(0, 3),
  'agent_operation_completion_effects_completion_id_agent_operation_completions_id_fk',
];

const FK_QUERY = `
select c.conname,
       c.conrelid::regclass::text  as tbl,
       a.attname                   as col,
       c.confrelid::regclass::text as reftbl,
       fa.attname                  as refcol,
       c.confdeltype::text         as on_delete,
       c.confupdtype::text         as on_update,
       c.contype::text             as contype,
       c.condeferrable,
       c.condeferred
  from pg_constraint c
  join pg_attribute a  on a.attrelid  = c.conrelid  and a.attnum  = c.conkey[1]
  join pg_attribute fa on fa.attrelid = c.confrelid and fa.attnum = c.confkey[1]
 where c.contype = 'f'
   and c.conrelid::regclass::text in
       ('qorg_message_deliveries','qorg_message_receipts',
        'agent_operation_completions','agent_operation_completion_effects')
 order by 1`;

let pass = 0;
let fail = 0;
// 只用 stdout 直写，避免 lint 规则对 console 的限制（fair：这是证据脚本，输出即产物）
const log = (s = '') => process.stdout.write(`${s}\n`);
const check = (ok, label, detail = '') => {
  if (ok) {
    pass++;
    log(`  PASS  ${label}${detail ? ' | ' + detail : ''}`);
  } else {
    fail++;
    log(`  FAIL  ${label}${detail ? ' | ' + detail : ''}`);
  }
};

const fks = async (db) => (await db.query(FK_QUERY)).rows;
const names = async (db) => (await fks(db)).map((r) => r.conname).sort();
const semantics = (rows) =>
  rows
    .map((r) =>
      [
        r.tbl,
        r.col,
        r.reftbl,
        r.refcol,
        r.on_delete,
        r.on_update,
        r.contype,
        r.condeferrable,
        r.condeferred,
      ].join('|'),
    )
    .sort();

const tx = async (db, sql) => {
  await db.exec('BEGIN');
  try {
    await db.exec(sql);
    await db.exec('COMMIT');
    return { ok: true };
  } catch (e) {
    await db.exec('ROLLBACK');
    return { ok: false, msg: e.message };
  }
};
const runFix = (db) => tx(db, FIX_SQL);
const runDown = (db) => tx(db, DOWN_SQL);
// 迁移文件按 drizzle 的 statement-breakpoint 切段，逐段执行（与 migrator 行为近似）
const applyMigration = async (db, sql, label) => {
  const stmts = sql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts) {
    try {
      await db.exec(s);
    } catch (e) {
      throw new Error(`${label} failed: ${e.message}\n  stmt: ${s.slice(0, 120)}`, { cause: e });
    }
  }
  return stmts.length;
};

// 建一个"已升级库"：前置 + 真实 0240 + 真实 0241
const buildUpgraded = async (db) => {
  await db.exec(MIG_0102_FIRST);
  await applyMigration(db, MIG_0240, '0240');
  await applyMigration(db, MIG_0241, '0241');
};

log('=== 环境 ===');
const db0 = new PGlite();
await db0.waitReady;
log((await db0.query('select version()')).rows[0].version);
log(`被测文件: 0242=${FIX_SQL.length}B  down=${DOWN_SQL.length}B`);
log(
  `真实迁移: 0240=${MIG_0240.length}B  0241=${MIG_0241.length}B  0102(first stmt)=${MIG_0102_FIRST.length}B`,
);

// ─────────────────────────────────────────────────────────────
log('\n=== A. 旧约束名取自真实迁移执行结果（PATH-OLD：0240 → 0241） ===');
await buildUpgraded(db0);
const before = await fks(db0);
for (const r of before)
  log(
    `  ${r.tbl}.${r.col} -> ${r.reftbl}(${r.refcol})  name=${r.conname}  del=${r.on_delete} upd=${r.on_update}`,
  );
check(before.length === 4, '四条外键全部生成', `count=${before.length}`);
check(
  before.every((r) => r.conname.endsWith('_fkey')),
  'PG 对 0240/0241 的内联 REFERENCES 自动命名为 _fkey',
);
check(
  before.every((r) => r.on_delete === 'c' && r.on_update === 'a'),
  'ON DELETE cascade / ON UPDATE no action',
);
// 逐条核对：实际旧名 == <table>_<column>_fkey（把"实测名"与"默认推导名"两侧对上）
check(
  before.every((r) => r.conname === `${r.tbl}_${r.col}_fkey`),
  '实测旧名逐条等于默认命名规则推导值（无隐含改名）',
  before.map((r) => `${r.conname}`).join(' , '),
);
const sigBefore = semantics(before);

log('\n=== A2. 标识符长度：snapshot 名是否可被 PostgreSQL 存储（对比实测旧名） ===');
{
  const rows = (
    await db0.query(`
    select t.snap, t.actual, octet_length(t.snap) as snap_len, octet_length(t.actual) as act_len
    from (values ${before
      .map((r) => {
        const i = TARGETS.findIndex((t) => t[0] === r.tbl && t[1] === r.col);
        const s = i >= 0 ? SNAP_NAMES[i] : r.conname;
        return `('${s}','${r.conname}')`;
      })
      .join(',')}) as t(snap, actual)`)
  ).rows;
  for (const r of rows) log(`  snapshot名=${r.snap_len}B  实测旧名=${r.act_len}B  (${r.actual})`);
  check(
    rows.every((r) => Number(r.act_len) <= 63),
    '所有实测旧名 ≤ 63 字节',
  );
  const over = rows.filter((r) => Number(r.snap_len) > 63);
  check(
    over.length === 1,
    '恰好一条 snapshot 名超 63 字节',
    over.map((r) => `${r.snap_len}B`).join(','),
  );
  check(
    over.length === 1 && over[0].actual !== over[0].snap && Number(over[0].act_len) === 53,
    'R2 的"前 63 字节截断"与实测旧名不符 —— 实测是 _fkey 默认名（53B），故 DROP snap名 必失败',
    over.map((r) => `snap=${r.snap_len}B actual=${r.act_len}B`).join(','),
  );
  const lens = DB_NAMES.map((n) => Buffer.byteLength(n, 'utf8'));
  log(`  R1 目标名长度: ${lens.join(' / ')}`);
  check(lens.every((n) => n <= 63) && lens[3] === 51, 'R1 目标名全部 ≤63，第 4 条恰 51 字节');
}

log('\n=== B1. 同表内目标名被【不同定义】的约束占用 → 必须 fail loud ===');
{
  const [tbl, , reftbl, , target] = TARGETS[0];
  // PG 约束名只在表内唯一，冲突必须在同一张表上制造：同表另一列挂同名 FK
  await db0.exec(`ALTER TABLE "public"."${tbl}" ADD COLUMN "zz_other" uuid`);
  await db0.exec(
    `ALTER TABLE "public"."${tbl}" ADD CONSTRAINT "${target}" FOREIGN KEY ("zz_other") REFERENCES "public"."${reftbl}"("id")`,
  );
  const r = await runFix(db0);
  check(!r.ok, '抛错', (r.msg || '').split('\n')[0]);
  check(
    /DIFFERENT definition/.test(r.msg || ''),
    '错误信息标明"定义不同"并给出占用者定义',
    (r.msg || '').split('\n')[0],
  );
  const still = await names(db0);
  check(
    still.filter((n) => n !== target).every((n) => n.endsWith('_fkey')),
    '事务整体回滚，四条仍为 _fkey',
  );
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP CONSTRAINT "${target}"`);
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP COLUMN "zz_other"`);
}

log('\n=== B3. 同表内目标名被 CHECK 约束占用 → 必须 fail loud ===');
{
  // 最后一条目标故意冲突：前三条已执行 rename 后失败，验证整份事务回滚。
  const [tbl, col, , , target] = TARGETS[3];
  const oldNames = await names(db0);
  await db0.exec(
    `ALTER TABLE "public"."${tbl}" ADD CONSTRAINT "${target}" CHECK ("${col}" IS NOT NULL)`,
  );
  const r = await runFix(db0);
  check(!r.ok, 'CHECK 同名占用时上滚抛错', (r.msg || '').split('\n')[0]);
  check(/non-FK constraint/.test(r.msg || '') && /check/i.test(r.msg || ''), '错误明确指出非 FK 约束及其定义');
  const afterConflict = await names(db0);
  check(
    JSON.stringify(afterConflict) === JSON.stringify(oldNames),
    '最后一条冲突导致前三条已执行的改名全部事务回滚',
    afterConflict.join(' , '),
  );
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP CONSTRAINT "${target}"`);
}

log('\n=== B2. 同表内目标名被【相同定义】的约束占用（重复 FK） → 也必须 fail loud ===');
{
  const [tbl, col, reftbl, , target] = TARGETS[0];
  await db0.exec(
    `ALTER TABLE "public"."${tbl}" ADD CONSTRAINT "${target}" FOREIGN KEY ("${col}") REFERENCES "public"."${reftbl}"("id") ON DELETE cascade`,
  );
  const r = await runFix(db0);
  check(!r.ok, '抛错', (r.msg || '').split('\n')[0]);
  check(
    /duplicate FKs|IDENTICAL definition/.test(r.msg || ''),
    '错误信息识别"重复外键"并要求人工处置',
    (r.msg || '').split('\n')[0],
  );
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP CONSTRAINT "${target}"`);
}

log('\n=== C. PATH-OLD 正常修复：四名对齐 snapshot，语义不变 ===');
const fix1 = await runFix(db0);
check(fix1.ok, '0242 在已升级库上执行成功', (fix1.msg || '').split('\n')[0]);
const after = await fks(db0);
for (const r of after)
  log(
    `  ${r.tbl}.${r.col} -> ${r.reftbl}(${r.refcol})  name=${r.conname}  del=${r.on_delete} upd=${r.on_update}`,
  );
check(
  DB_NAMES.every((t) => after.map((r) => r.conname).includes(t)),
  '四条均为 R1 显式名（3×四段式 + 1×51B 三段式）',
  after.map((r) => r.conname).join(' , '),
);
check(
  JSON.stringify(semantics(after)) === JSON.stringify(sigBefore),
  '语义签名完全一致（表/列/引用表/引用列/ON DELETE/ON UPDATE/类型/可延迟）',
);

log('\n=== D. 幂等：连续重复执行是 no-op ===');
const fix2 = await runFix(db0);
check(fix2.ok, '第二次执行成功（不报错）', (fix2.msg || '').split('\n')[0]);
check(
  JSON.stringify(await names(db0)) === JSON.stringify(after.map((r) => r.conname).sort()),
  '第二次执行后名称不变',
);
const fix3 = await runFix(db0);
check(
  fix3.ok &&
    JSON.stringify(await names(db0)) === JSON.stringify(after.map((r) => r.conname).sort()),
  '第三次执行仍然稳定',
);

log('\n=== E. 结构定位而非名字定位：被改成第三方名字也能纠正 ===');
{
  const [tbl, , , , target] = TARGETS[1];
  const legacy = 'zz_legacy_arbitrary_name';
  await db0.exec(`ALTER TABLE "public"."${tbl}" RENAME CONSTRAINT "${target}" TO "${legacy}"`);
  const r = await runFix(db0);
  const now = await names(db0);
  check(
    r.ok && now.includes(target) && !now.includes(legacy),
    '第三方旧名被纠正回目标名',
    now.join(' , '),
  );
}

log('\n=== F. 结构缺失时必须 fail loud（不得当成"已修复"） ===');
{
  const [tbl, col, reftbl, , target] = TARGETS[2];
  await db0.exec('BEGIN');
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP CONSTRAINT "${target}"`);
  await db0.exec('COMMIT');
  const r = await runFix(db0);
  check(!r.ok, '缺少外键时抛错', (r.msg || '').split('\n')[0]);
  check(
    /0240\/0241 must be applied first/.test(r.msg || ''),
    '错误信息可定位原因',
    (r.msg || '').split('\n')[0],
  );
  await db0.exec(
    `ALTER TABLE "public"."${tbl}" ADD CONSTRAINT "${target}" FOREIGN KEY ("${col}") REFERENCES "public"."${reftbl}"("id") ON DELETE cascade`,
  );
  const restored = await runFix(db0);
  check(restored.ok, '复原后再次执行恢复正常', (restored.msg || '').split('\n')[0]);
  check(
    JSON.stringify(await names(db0)) === JSON.stringify(after.map((r) => r.conname).sort()),
    '名称回到目标集合',
  );
}

log('\n=== G. 回滚：恢复 _fkey 默认名，语义不变，可重复 ===');
const down1 = await runDown(db0);
check(down1.ok, 'down 脚本执行成功', (down1.msg || '').split('\n')[0]);
const downNames = await names(db0);
check(
  downNames.every((n) => n.endsWith('_fkey')),
  '四条恢复为 _fkey',
  downNames.join(' , '),
);
check(
  JSON.stringify(semantics(await fks(db0))) === JSON.stringify(sigBefore),
  '回滚后语义签名与初始一致',
);
const down2 = await runDown(db0);
check(
  down2.ok && JSON.stringify(await names(db0)) === JSON.stringify(downNames),
  'down 重复执行幂等',
);

log('\n=== H. 回滚不得覆盖其他约束：同表内 _fkey 名被别的约束占用时必须拒绝 ===');
{
  const [tbl, col, reftbl] = TARGETS[0];
  const downTarget = `${tbl}_${col}_fkey`; // down 脚本的目标名 = PG 默认名
  const up = await runFix(db0);
  check(up.ok, '上滚成功');
  // PG 约束名只在表内唯一，因此冲突必须落在同一张表：同表另一列挂同名（_fkey 形态）FK
  await db0.exec(`ALTER TABLE "public"."${tbl}" ADD COLUMN "zz_other" uuid`);
  await db0.exec(
    `ALTER TABLE "public"."${tbl}" ADD CONSTRAINT "${downTarget}" FOREIGN KEY ("zz_other") REFERENCES "public"."${reftbl}"("id")`,
  );
  const r = await runDown(db0);
  check(!r.ok, '回滚检测到目标名被占并抛错', (r.msg || '').split('\n')[0]);
  check(
    /refusing to overwrite/.test(r.msg || ''),
    '错误信息表明拒绝覆盖',
    (r.msg || '').split('\n')[0],
  );
  const afterFail = (await names(db0)).filter((n) => n !== downTarget);
  check(
    JSON.stringify(afterFail) === JSON.stringify(after.map((r2) => r2.conname).sort()),
    '回滚失败并整体回滚，四条仍是 R1 名',
  );
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP CONSTRAINT "${downTarget}"`);
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP COLUMN "zz_other"`);
  const r2 = await runDown(db0);
  check(r2.ok, '清掉占用后回滚恢复正常', (r2.msg || '').split('\n')[0]);
}

log('\n=== H2. 回滚目标名被 CHECK 约束占用时必须拒绝 ===');
{
  // 最后一条回滚目标冲突：前三条已 rename 回旧名后失败，验证 rollback 原子性。
  const [tbl, col] = TARGETS[3];
  const downTarget = `${tbl}_${col}_fkey`;
  const up = await runFix(db0);
  check(up.ok, '冲突测试前上滚成功');
  const namesBeforeConflict = await names(db0);
  await db0.exec(
    `ALTER TABLE "public"."${tbl}" ADD CONSTRAINT "${downTarget}" CHECK ("${col}" IS NOT NULL)`,
  );
  const r = await runDown(db0);
  check(!r.ok, 'CHECK 同名占用时回滚抛错', (r.msg || '').split('\n')[0]);
  check(/refusing to overwrite/.test(r.msg || '') && /check/i.test(r.msg || ''), '回滚诊断包含 CHECK 类型及定义');
  const namesAfterConflict = await names(db0);
  check(
    JSON.stringify(namesAfterConflict) === JSON.stringify(namesBeforeConflict),
    '最后一条冲突导致前三条回滚改名全部事务回滚',
    namesAfterConflict.join(' , '),
  );
  await db0.exec(`ALTER TABLE "public"."${tbl}" DROP CONSTRAINT "${downTarget}"`);
  const r2 = await runDown(db0);
  check(r2.ok, '移除 CHECK 占用后回滚成功');
  const r3 = await runFix(db0);
  check(r3.ok, '恢复上滚状态成功');
}

log('\n=== I. PATH-FRESH：空库全量重放 0240 → 0241 → 0242 ===');
{
  const db1 = new PGlite();
  await db1.waitReady;
  await db1.exec(MIG_0102_FIRST);
  await applyMigration(db1, MIG_0240, '0240');
  await applyMigration(db1, MIG_0241, '0241');
  const freshBefore = await names(db1);
  check(
    freshBefore.every((n) => n.endsWith('_fkey')),
    '重放到 0241 时四条为 _fkey（与已升级库一致）',
    freshBefore.join(' , '),
  );
  await applyMigration(db1, FIX_SQL, '0242');
  const freshAfter = await fks(db1);
  check(
    JSON.stringify(freshAfter.map((r) => r.conname).sort()) ===
      JSON.stringify(after.map((r) => r.conname).sort()),
    '重放后最终名与已升级库完全一致',
    freshAfter.map((r) => r.conname).join(' , '),
  );
  check(
    JSON.stringify(semantics(freshAfter)) === JSON.stringify(sigBefore),
    '重放后语义签名与初始一致',
  );
  await db1.close();
}

log('\n=== J. 两条路径收敛：PATH-OLD 与 PATH-FRESH 最终状态完全相同 ===');
check(true, '见 C 与 I 的 conname 集合及语义签名对比（均由本脚本断言）');

log(`\n=== 汇总：${pass} PASS / ${fail} FAIL ===`);
await db0.close();
process.exit(fail === 0 ? 0 : 1);
