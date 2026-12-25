// N3 证据脚本：用 PGlite（PostgreSQL 内核的 WASM 构建）验证 0242 修复方案的真实行为。
// 运行：node fk-rename-experiment.mjs
// 依赖：D:\dev\lobehub-qorg-message-ledger-db\packages\database\node_modules\@electric-sql\pglite
// 说明：被测对象是磁盘上的 0242 提案 SQL 与 rollback SQL，脚本只负责比对，不改写 SQL。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX_SQL = readFileSync(join(HERE, '0242_qorg_fk_constraint_names.sql'), 'utf8');
const DOWN_SQL = readFileSync(join(HERE, '0242_down_qorg_fk_constraint_names.sql'), 'utf8');

const { PGlite } = await import(
  'file:///D:/dev/lobehub-qorg-message-ledger-db/packages/database/node_modules/@electric-sql/pglite/dist/index.js'
);

const TARGETS = [
  ['qorg_message_deliveries', 'message_record_id', 'qorg_messages', 'qorg_message_deliveries_message_record_id_qorg_messages_id_fk', 'qorg_message_deliveries_message_record_id_qorg_messages_id_fk'],
  ['qorg_message_receipts', 'delivery_id', 'qorg_message_deliveries', 'qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk', 'qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk'],
  ['agent_operation_completions', 'operation_id', 'agent_operations', 'agent_operation_completions_operation_id_agent_operations_id_fk', 'agent_operation_completions_operation_id_agent_operations_id_fk'],
  // snapshot 记 80 字节，PostgreSQL 只能存 63 字节 → db_name 为截断形式
  ['agent_operation_completion_effects', 'completion_id', 'agent_operation_completions', 'agent_operation_completion_effects_completion_id_agent_operation_completions_id_fk', 'agent_operation_completion_effects_completion_id_agent_operatio'],
];
const DB_NAMES = TARGETS.map((t) => t[4]);

// 与 0240/0241 中的内联 REFERENCES 逐字对应（只保留外键相关列与表）
const DDL = `
CREATE TABLE "qorg_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL
);
CREATE TABLE "qorg_message_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "message_record_id" uuid NOT NULL REFERENCES "qorg_messages"("id") ON DELETE cascade,
  "recipient" text NOT NULL
);
CREATE TABLE "qorg_message_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "delivery_id" uuid NOT NULL REFERENCES "qorg_message_deliveries"("id") ON DELETE cascade,
  "event" text NOT NULL
);
CREATE TABLE "agent_operations" (
  "id" text PRIMARY KEY NOT NULL
);
CREATE TABLE "agent_operation_completions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "operation_id" text NOT NULL REFERENCES "agent_operations"("id") ON DELETE cascade,
  "payload_version" integer NOT NULL
);
CREATE TABLE "agent_operation_completion_effects" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "completion_id" uuid NOT NULL REFERENCES "agent_operation_completions"("id") ON DELETE cascade,
  "effect_key" text NOT NULL
);
`;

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

const db = new PGlite();
await db.waitReady;

let pass = 0;
let fail = 0;
const log = (s = '') => console.log(s);
const check = (ok, label, detail = '') => {
  if (ok) { pass++; log(`  PASS  ${label}${detail ? ' | ' + detail : ''}`); }
  else { fail++; log(`  FAIL  ${label}${detail ? ' | ' + detail : ''}`); }
};

const fks = async () => (await db.query(FK_QUERY)).rows;
const names = async () => (await fks()).map((r) => r.conname).sort();

// 语义签名：忽略约束名，只比 表/列/被引用表/列/删除行为/更新行为/类型/可延迟性
const semantics = (rows) =>
  rows
    .map((r) => [r.tbl, r.col, r.reftbl, r.refcol, r.on_delete, r.on_update, r.contype, r.condeferrable, r.condeferred].join('|'))
    .sort();

const runFix = async () => {
  await db.exec('BEGIN');
  try { await db.exec(FIX_SQL); await db.exec('COMMIT'); return { ok: true }; }
  catch (e) { await db.exec('ROLLBACK'); return { ok: false, msg: e.message }; }
};
const runDown = async () => {
  await db.exec('BEGIN');
  try { await db.exec(DOWN_SQL); await db.exec('COMMIT'); return { ok: true }; }
  catch (e) { await db.exec('ROLLBACK'); return { ok: false, msg: e.message }; }
};

log('=== 环境 ===');
log((await db.query('select version()')).rows[0].version);

log('\n=== A. 复现 0240/0241 的内联 REFERENCES 命名 ===');
await db.exec(DDL);
const before = await fks();
for (const r of before) log(`  ${r.tbl}.${r.col} -> ${r.reftbl}(${r.refcol})  name=${r.conname}  on_delete=${r.on_delete}/${r.on_update}`);
check(before.length === 4, '四条外键全部生成', `count=${before.length}`);
check(before.every((r) => r.conname.endsWith('_fkey')), 'PG 自动命名为 _fkey');
check(before.every((r) => r.on_delete === 'c' && r.on_update === 'a'), 'ON DELETE cascade / ON UPDATE no action');
const sigBefore = semantics(before);

log('\n=== A2. 标识符长度：snapshot 目标名是否可被 PostgreSQL 存储 ===');
{
  const rows = (await db.query(`
    select t.snap, octet_length(t.snap) as snap_len, octet_length(t.db) as db_len, left(t.snap, 63) as truncated
    from (values ${TARGETS.map(([, , , snap, db]) => `('${snap}','${db}')`).join(',')}) as t(snap, db)`)).rows;
  for (const r of rows) log(`  snapshot名长=${r.snap_len}  目标落库名长=${r.db_len}  ${r.snap_len > 63 ? '需截断' : '可原样存储'}`);
  check(rows.every((r) => Number(r.db_len) <= 63), '所有落库名 ≤ 63 字节');
  check(rows.every((r) => Number(r.snap_len) <= 63 || r.truncated === r.snap.substring(0, 63)), '超长 snapshot 名的落库形式=前 63 字节');
  const over = rows.filter((r) => Number(r.snap_len) > 63);
  check(over.length === 1, '恰好一条 snapshot 名超限', over.map((r) => `${r.snap_len}B`).join(','));
}

log('\n=== B. 目标名冲突时必须 fail loud（不得静默改名/跳过） ===');
{
  const [tbl, , , target] = TARGETS[0];
  await db.exec(`CREATE TABLE "zz_occupier" ("id" uuid primary key, "other" uuid);`);
  await db.exec(`ALTER TABLE "zz_occupier" ADD CONSTRAINT "${target}" FOREIGN KEY ("other") REFERENCES "qorg_messages"("id")`);
  const r = await runFix();
  check(!r.ok, '检测到目标名被占用并抛错', (r.msg || '').split('\n')[0]);
  check(/already used by/.test(r.msg || ''), '错误信息指明占用者', (r.msg || '').split('\n')[0]);
  const still = await names();
  check(still.every((n) => n.endsWith('_fkey') || n === target), '事务回滚，四条仍是原状（占用者那条为占位约束）',
    still.filter((n) => n !== target).join(','));
  await db.exec(`DROP TABLE "zz_occupier"`);
}

log('\n=== C. 正常修复：四名对齐 snapshot，语义不变 ===');
const fix1 = await runFix();
check(fix1.ok, '0242 执行成功', fix1.msg || '');
const afterNames = await names();
check(
  DB_NAMES.every((t) => afterNames.includes(t)),
  '四条外键均为目标落库名（含 1 条 63 字节截断形式）',
  afterNames.join(' , '),
);
const after = await fks();
check(
  JSON.stringify(semantics(after)) === JSON.stringify(sigBefore),
  '语义签名完全一致（表/列/引用表/引用列/ON DELETE/ON UPDATE/类型/可延迟）',
);
for (const r of after) log(`  ${r.tbl}.${r.col} -> ${r.reftbl}(${r.refcol})  name=${r.conname}  on_delete=${r.on_delete}/${r.on_update}`);

log('\n=== D. 幂等：重复执行是 no-op ===');
const fix2 = await runFix();
check(fix2.ok, '第二次执行成功（不报错）', fix2.msg || '');
check(JSON.stringify(await names()) === JSON.stringify(afterNames), '第二次执行后名称不变');
const fix3 = await runFix();
check(fix3.ok && JSON.stringify(await names()) === JSON.stringify(afterNames), '第三次执行仍然稳定');

log('\n=== E. 结构定位而非名字定位：被改成第三方名字也能纠正 ===');
{
  const [tbl, , , target] = TARGETS[1];
  const legacy = 'zz_legacy_arbitrary_name';
  await db.exec(`ALTER TABLE "public"."${tbl}" RENAME CONSTRAINT "${target}" TO "${legacy}"`);
  const r = await runFix();
  const now = await names();
  check(r.ok && now.includes(target) && !now.includes(legacy), '第三方旧名被纠正回目标名', now.join(' , '));
}

log('\n=== F. 结构缺失时必须 fail loud（不得当成"已修复"） ===');
{
  const [tbl, col, reftbl] = TARGETS[2];
  const [target] = [TARGETS[2][3]];
  await db.exec('BEGIN');
  await db.exec(`ALTER TABLE "public"."${tbl}" DROP CONSTRAINT "${target}"`);
  await db.exec('COMMIT');
  const r = await runFix();
  check(!r.ok, '缺少外键时抛错', (r.msg || '').split('\n')[0]);
  check(/0240\/0241 must be applied first/.test(r.msg || ''), '错误信息可定位原因', (r.msg || '').split('\n')[0]);
  // 复原
  await db.exec(`ALTER TABLE "public"."${tbl}" ADD CONSTRAINT "${target}" FOREIGN KEY ("${col}") REFERENCES "public"."${reftbl}"("id") ON DELETE cascade`);
  const restored = await runFix();
  check(restored.ok, '复原后再次执行恢复正常', restored.msg || '');
  check(JSON.stringify(await names()) === JSON.stringify(afterNames), '名称回到目标集合');
}

log('\n=== G. 回滚脚本：恢复 _fkey 默认名，语义不变 ===');
const down1 = await runDown();
check(down1.ok, 'down 脚本执行成功', down1.msg || '');
const downNames = await names();
check(downNames.every((n) => n.endsWith('_fkey')), '四条恢复为 _fkey', downNames.join(' , '));
check(JSON.stringify(semantics(await fks())) === JSON.stringify(sigBefore), '回滚后语义签名与初始一致');
const down2 = await runDown();
check(down2.ok && JSON.stringify(await names()) === JSON.stringify(downNames), 'down 重复执行幂等');

log('\n=== H. 再来一次上滚，证明可反复切换 ===');
const up2 = await runFix();
check(up2.ok && JSON.stringify(await names()) === JSON.stringify(afterNames), '再次上滚成功且命名稳定');

log(`\n=== 汇总：${pass} PASS / ${fail} FAIL ===`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
