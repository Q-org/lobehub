-- 0242_qorg_fk_constraint_names.sql   (R1 PROPOSAL — 未执行任何数据库写入)
--
-- 目的：四条外键统一到 ADR-04 的显式命名，使 Schema / Snapshot / PostgreSQL 三处一致。
--
-- R1 与 R2 的差别：
--   R2 让数据库接受 PostgreSQL 的 63 字节截断名（不改 schema）；
--   R1 缩短 schema 中的约束名（改 schema + 重生成 snapshot），数据库存的就是短名。
--   本文件配合 schema-explicit-fk-names.patch 使用：前三条保持原 snapshot 名，
--   第四条改为 51 字节三段式短名，理由见下。
--
-- 第四条为什么是 3 段式：
--   四段式 `agent_operation_completion_effects_completion_id_<refTable>_id_fk`
--   = 34 + 14 + 1 + len(refTable) + 3 + 3 = 55 + len(refTable)，在 63 字节上限下要求
--   len(refTable) <= 8；实际引用表 `agent_operation_completions` 长 27，四段式共 82 字节。
--   故取 `<table>_<column>_fk` = 51 字节。
--
-- Director 实施条件（全部体现在本文件内）：
--   1. 旧约束名不靠拼接猜测：一律通过 (表, 列, 被引用表, 被引用列) 结构定位，读出真实 conname；
--   2. 旧约束不存在 → 抛异常（不当作"已修复"）；
--   3. 目标名已被占用 → 读出占用者的完整 FK 定义，与期望定义逐项比对：
--        定义不同 → 抛异常（名称冲突）；
--        定义相同 → 抛异常（重复约束，需人工处置）；两种情况都不静默放行；
--   4. RENAME 之后逐条复验：引用表 / 引用列 / ON DELETE / ON UPDATE 均未变化，否则抛异常；
--   5. 全文件幂等：已达标则 CONTINUE，可重复执行。
--
-- 锁：ALTER TABLE ... RENAME CONSTRAINT 取 ACCESS EXCLUSIVE（仅改 pg_constraint.conname）。
--     lock_timeout 只对当前事务生效（SET LOCAL），取锁超时立即失败退出，不无限等待。
--
-- ★ 注意：本文件 body 由人工编写，替换 drizzle-kit generate 生成的 DROP/ADD 结构。
--   原因：generate 会按 0241 snapshot 里那个 82 字节长名去 DROP，而数据库里真实名字是
--   `..._completion_id_fkey`（PG 自动命名），生成的 SQL 在已升级库上必然失败。
--   详见 PLAN-R1.md §5.3（Director 已批准该替换）。

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  m            record;
  found_oid    oid;
  found_relid  oid;
  found_cnt    integer;
  found_name   text;
  found_del    "char";
  found_upd    "char";
  found_reftbl text;
  found_refcol text;
  taken_oid    oid;
  taken_type   "char";
  taken_txt    text;
  taken_del    "char";
  taken_upd    "char";
  taken_reftbl text;
  taken_refcol text;
  taken_col    text;
  expect_del   constant "char" := 'c';   -- ON DELETE cascade
  expect_upd   constant "char" := 'a';   -- ON UPDATE no action
BEGIN
  FOR m IN
    SELECT *
      FROM (VALUES
        ('qorg_message_deliveries', 'message_record_id',
         'qorg_messages', 'id',
         'qorg_message_deliveries_message_record_id_qorg_messages_id_fk'),

        ('qorg_message_receipts', 'delivery_id',
         'qorg_message_deliveries', 'id',
         'qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk'),

        ('agent_operation_completions', 'operation_id',
         'agent_operations', 'id',
         'agent_operation_completions_operation_id_agent_operations_id_fk'),

        ('agent_operation_completion_effects', 'completion_id',
         'agent_operation_completions', 'id',
         'agent_operation_completion_effects_completion_id_fk')
      ) AS t(tbl, col, reftbl, refcol, target_name)
  LOOP
    IF octet_length(m.target_name) > 63 THEN
      RAISE EXCEPTION
        'qorg_fk_rename: target name for %.% is % bytes (> 63, PostgreSQL identifier limit)',
        m.tbl, m.col, octet_length(m.target_name);
    END IF;

    found_oid := NULL;

    -- 1a) 同一结构上出现多条外键 → 定义重复，拒绝猜测该改哪一条
    SELECT count(*) INTO found_cnt
      FROM pg_constraint c
      JOIN pg_class rel      ON rel.oid  = c.conrelid
      JOIN pg_namespace nsp  ON nsp.oid  = rel.relnamespace
      JOIN pg_class frel     ON frel.oid = c.confrelid
      JOIN pg_namespace fnsp ON fnsp.oid = frel.relnamespace
      JOIN pg_attribute a    ON a.attrelid  = c.conrelid  AND a.attnum  = c.conkey[1]
      JOIN pg_attribute fa   ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
     WHERE c.contype = 'f'
       AND array_length(c.conkey, 1) = 1
       AND nsp.nspname = 'public' AND fnsp.nspname = 'public'
       AND rel.relname = m.tbl AND frel.relname = m.reftbl
       AND a.attname = m.col AND fa.attname = m.refcol;

    IF found_cnt > 1 THEN
      RAISE EXCEPTION
        'qorg_fk_rename: % duplicate FKs on %.% -> %.% (manual resolution required)',
        found_cnt, m.tbl, m.col, m.reftbl, m.refcol;
    END IF;

    -- 1b) 按结构定位唯一外键（不按名字猜）
    SELECT c.oid, c.conrelid, c.conname, c.confdeltype, c.confupdtype,
           frel.relname, fa.attname
      INTO found_oid, found_relid, found_name, found_del, found_upd, found_reftbl, found_refcol
      FROM pg_constraint c
      JOIN pg_class rel      ON rel.oid  = c.conrelid
      JOIN pg_namespace nsp  ON nsp.oid  = rel.relnamespace
      JOIN pg_class frel     ON frel.oid = c.confrelid
      JOIN pg_namespace fnsp ON fnsp.oid = frel.relnamespace
      JOIN pg_attribute a    ON a.attrelid  = c.conrelid  AND a.attnum  = c.conkey[1]
      JOIN pg_attribute fa   ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
     WHERE c.contype = 'f'
       AND array_length(c.conkey, 1) = 1
       AND nsp.nspname = 'public'
       AND fnsp.nspname = 'public'
       AND rel.relname  = m.tbl
       AND frel.relname = m.reftbl
       AND a.attname    = m.col
       AND fa.attname   = m.refcol;

    IF found_oid IS NULL THEN
      RAISE EXCEPTION
        'qorg_fk_rename: no FK on %.% -> %.% found; 0240/0241 must be applied first',
        m.tbl, m.col, m.reftbl, m.refcol;
    END IF;

    -- 2) 已达标：名字对且语义对 → 幂等通过；名字对但语义不对 → 抛异常
    IF found_name = m.target_name THEN
      IF found_del <> expect_del OR found_upd <> expect_upd THEN
        RAISE EXCEPTION
          'qorg_fk_rename: %.% already named % but ON DELETE/UPDATE is %/% (expected c/a)',
          m.tbl, m.col, m.target_name, found_del, found_upd;
      END IF;
      RAISE NOTICE 'qorg_fk_rename: %.% already named %, no-op', m.tbl, m.col, m.target_name;
      CONTINUE;
    END IF;

    -- 3) 目标名被占用：读出占用者完整定义（含被约束列）并与期望逐项比对
    SELECT c.oid, c.contype, c.confdeltype, c.confupdtype,
           frel.relname, fa.attname, a.attname,
           format('%s constraint %I on %s: %s',
                  c.contype, c.conname, c.conrelid::regclass, pg_get_constraintdef(c.oid))
      INTO taken_oid, taken_type, taken_del, taken_upd,
           taken_reftbl, taken_refcol, taken_col, taken_txt
      FROM pg_constraint c
      LEFT JOIN pg_class frel ON frel.oid = c.confrelid
      LEFT JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      LEFT JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
     WHERE c.conname = m.target_name
       AND c.conrelid = found_relid
       AND c.oid <> found_oid
     LIMIT 1;

    IF taken_oid IS NOT NULL THEN
      IF taken_type <> 'f' THEN
        RAISE EXCEPTION
          'qorg_fk_rename: target name % on %.% is occupied by a non-FK constraint: %',
          m.target_name, m.tbl, m.col, taken_txt;
      ELSIF taken_del <> expect_del OR taken_upd <> expect_upd
         OR taken_reftbl <> m.reftbl OR taken_refcol <> m.refcol
         OR taken_col <> m.col THEN
        RAISE EXCEPTION
          'qorg_fk_rename: target name % on %.% exists with DIFFERENT definition: % (expected column % -> %.% del=c upd=a)',
          m.target_name, m.tbl, m.col, taken_txt, m.col, m.reftbl, m.refcol;
      ELSE
        RAISE EXCEPTION
          'qorg_fk_rename: target name % on %.% exists with IDENTICAL definition: % (duplicate FK, manual resolution required)',
          m.target_name, m.tbl, m.col, taken_txt;
      END IF;
    END IF;

    -- 4) 执行改名
    EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I',
                   m.tbl, found_name, m.target_name);
    RAISE NOTICE 'qorg_fk_rename: %.% renamed % -> %', m.tbl, m.col, found_name, m.target_name;
  END LOOP;

  -- 5) 全量复验：四条最终状态必须是「目标名 + 引用表/列不变 + del=c/upd=a」
  FOR m IN
    SELECT *
      FROM (VALUES
        ('qorg_message_deliveries', 'message_record_id', 'qorg_messages', 'id',
         'qorg_message_deliveries_message_record_id_qorg_messages_id_fk'),
        ('qorg_message_receipts', 'delivery_id', 'qorg_message_deliveries', 'id',
         'qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk'),
        ('agent_operation_completions', 'operation_id', 'agent_operations', 'id',
         'agent_operation_completions_operation_id_agent_operations_id_fk'),
        ('agent_operation_completion_effects', 'completion_id', 'agent_operation_completions', 'id',
         'agent_operation_completion_effects_completion_id_fk')
      ) AS t(tbl, col, reftbl, refcol, target_name)
  LOOP
    -- 5a) 复验必须按完整 FK 结构定位，且恰好命中一条；不能让同列上的其他 FK 被误选。
    SELECT count(*) INTO found_cnt
      FROM pg_constraint c
      JOIN pg_class rel      ON rel.oid  = c.conrelid
      JOIN pg_namespace nsp  ON nsp.oid  = rel.relnamespace
      JOIN pg_class frel     ON frel.oid = c.confrelid
      JOIN pg_namespace fnsp ON fnsp.oid = frel.relnamespace
      JOIN pg_attribute a    ON a.attrelid  = c.conrelid  AND a.attnum  = c.conkey[1]
      JOIN pg_attribute fa   ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
     WHERE c.contype = 'f'
       AND array_length(c.conkey, 1) = 1
       AND nsp.nspname = 'public'
       AND fnsp.nspname = 'public'
       AND rel.relname = m.tbl
       AND a.attname   = m.col
       AND frel.relname = m.reftbl
       AND fa.attname   = m.refcol;

    IF found_cnt <> 1 THEN
      RAISE EXCEPTION
        'qorg_fk_rename: post-check expected exactly one FK for %.% -> %.%, found %',
        m.tbl, m.col, m.reftbl, m.refcol, found_cnt;
    END IF;

    -- 5b) 在已唯一定位的完整结构上复验名称与 referential actions。
    SELECT c.conname, c.confdeltype, c.confupdtype, frel.relname, fa.attname
      INTO found_name, found_del, found_upd, found_reftbl, found_refcol
      FROM pg_constraint c
      JOIN pg_class rel      ON rel.oid  = c.conrelid
      JOIN pg_namespace nsp  ON nsp.oid  = rel.relnamespace
      JOIN pg_class frel     ON frel.oid = c.confrelid
      JOIN pg_namespace fnsp ON fnsp.oid = frel.relnamespace
      JOIN pg_attribute a    ON a.attrelid  = c.conrelid  AND a.attnum  = c.conkey[1]
      JOIN pg_attribute fa   ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
     WHERE c.contype = 'f'
       AND array_length(c.conkey, 1) = 1
       AND nsp.nspname = 'public'
       AND fnsp.nspname = 'public'
       AND rel.relname = m.tbl
       AND a.attname   = m.col
       AND frel.relname = m.reftbl
       AND fa.attname   = m.refcol;

    IF found_name IS DISTINCT FROM m.target_name
       OR found_reftbl IS DISTINCT FROM m.reftbl
       OR found_refcol IS DISTINCT FROM m.refcol
       OR found_del IS DISTINCT FROM expect_del
       OR found_upd IS DISTINCT FROM expect_upd THEN
      RAISE EXCEPTION
        'qorg_fk_rename: post-check failed for %.% -> %.%: name=%, refs %.%, del=% upd=%',
        m.tbl, m.col, m.reftbl, m.refcol,
        found_name, found_reftbl, found_refcol, found_del, found_upd;
    END IF;
  END LOOP;

  RAISE NOTICE 'qorg_fk_rename: 4 foreign keys verified';
END
$$;
