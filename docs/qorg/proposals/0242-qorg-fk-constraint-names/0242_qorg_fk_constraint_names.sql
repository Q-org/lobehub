-- 0242_qorg_fk_constraint_names.sql  (PROPOSAL v2 — 未执行任何数据库写入)
--
-- 目的：把 0240/0241 中以「内联 REFERENCES」创建、由 PostgreSQL 自动命名的四条外键，
--       重命名为 ADR-04 记录的 `<table>_<column>_<reftable>_<refcolumn>_fk` 形式。
--
-- ★ 关键事实（PGlite / PostgreSQL 17.5 实测，见 fk-rename-experiment.log）：
--   PostgreSQL 标识符上限是 NAMEDATALEN-1 = 63 字节，超长名会被**静默截断**。
--   snapshot 为 agent_operation_completion_effects 记录的目标名长 80 字节，
--   PostgreSQL 无法存储，实际落库为前 63 字节：
--     agent_operation_completion_effects_completion_id_agent_operatio
--   因此本迁移以「实际可存储的名字」（db_name）为准，并在 snapshot 名与之不同时
--   发 NOTICE，供审计区分「ADR 目标名」与「数据库实际名」。
--
-- 设计要点：
--  1. 不改 0240/0241（已推送的历史迁移不可改写）。
--  2. 幂等：按结构定位（表 + 列 + 被引用表 + 被引用列），从不按旧名猜测；
--     比较的是 db_name，所以重复执行是 no-op（v1 用 80 字节名比较会二次报错）。
--  3. fail loud：结构缺失 / 目标名被别的约束占用 / db_name 本身超 63 字节 → 抛异常。
--  4. RENAME CONSTRAINT 只改 pg_constraint.conname：不动数据、不重建索引、
--     不改变引用列 / ON DELETE / ON UPDATE / 可延迟性。
--  5. 锁：ALTER TABLE ... RENAME CONSTRAINT 取 ACCESS EXCLUSIVE（PG 对该子命令的默认级别）。
--     瞬时持锁但会阻塞并发读写并排队；设 lock_timeout，宁可失败重试也不压住线上。

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  m            record;
  found_oid    oid;
  found_name   text;
  taken_by     text;
  effective    text;
BEGIN
  FOR m IN
    SELECT *
      FROM (VALUES
        -- snapshot_name（审计口径，可能超 63 字节）, table, column, ref_table, ref_column, db_name（实际落库名）
        ('qorg_message_deliveries_message_record_id_qorg_messages_id_fk',
         'qorg_message_deliveries', 'message_record_id', 'qorg_messages', 'id',
         'qorg_message_deliveries_message_record_id_qorg_messages_id_fk'),

        ('qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk',
         'qorg_message_receipts', 'delivery_id', 'qorg_message_deliveries', 'id',
         'qorg_message_receipts_delivery_id_qorg_message_deliveries_id_fk'),

        ('agent_operation_completions_operation_id_agent_operations_id_fk',
         'agent_operation_completions', 'operation_id', 'agent_operations', 'id',
         'agent_operation_completions_operation_id_agent_operations_id_fk'),

        ('agent_operation_completion_effects_completion_id_agent_operation_completions_id_fk',
         'agent_operation_completion_effects', 'completion_id', 'agent_operation_completions', 'id',
         'agent_operation_completion_effects_completion_id_agent_operatio')
      ) AS t(snapshot_name, tbl, col, reftbl, refcol, db_name)
  LOOP
    effective := m.db_name;

    IF octet_length(effective) > 63 THEN
      RAISE EXCEPTION
        'qorg_fk_rename: db_name for %.% is % bytes (>63) and would be truncated silently',
        m.tbl, m.col, octet_length(effective);
    END IF;

    IF m.snapshot_name <> effective THEN
      RAISE NOTICE
        'qorg_fk_rename: %.% snapshot records % (% bytes) but PostgreSQL holds only % (identifier limit 63)',
        m.tbl, m.col, m.snapshot_name, octet_length(m.snapshot_name), effective;
    END IF;

    found_oid  := NULL;
    found_name := NULL;

    SELECT c.oid, c.conname
      INTO found_oid, found_name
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

    -- 已叫实际名：结构已正确，跳过（幂等的核心分支）
    IF found_name = effective THEN
      RAISE NOTICE 'qorg_fk_rename: %.% already named %', m.tbl, m.col, effective;
      CONTINUE;
    END IF;

    -- 实际名被其它约束占用：不能盲目重命名
    SELECT format('%s on %s', c.conrelid::regclass, c.conname)
      INTO taken_by
      FROM pg_constraint c
     WHERE c.conname = effective
       AND c.oid <> found_oid
     LIMIT 1;

    IF taken_by IS NOT NULL THEN
      RAISE EXCEPTION
        'qorg_fk_rename: target name % is already used by %', effective, taken_by;
    END IF;

    EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I',
                   m.tbl, found_name, effective);

    RAISE NOTICE 'qorg_fk_rename: %.% renamed % -> %', m.tbl, m.col, found_name, effective;
  END LOOP;
END
$$;
