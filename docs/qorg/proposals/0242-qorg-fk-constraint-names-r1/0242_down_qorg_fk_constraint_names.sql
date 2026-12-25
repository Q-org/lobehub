-- 0242_down_qorg_fk_constraint_names.sql  (ROLLBACK — 不进仓库，仅应急脚本)
--
-- 把四条外键恢复成 PostgreSQL 对内联 REFERENCES 的默认命名 `<table>_<column>_fkey`。
-- 与 0242 同构：按结构定位，幂等，fail loud。
-- 注意：drizzle 没有 down migration 概念，此脚本只在需要人工回滚 0242 时使用。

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
  taken_by     text;
BEGIN
  FOR m IN
    SELECT *
      FROM (VALUES
        ('qorg_message_deliveries',      'message_record_id', 'qorg_messages',             'id', 'qorg_message_deliveries_message_record_id_fkey'),
        ('qorg_message_receipts',        'delivery_id',       'qorg_message_deliveries',   'id', 'qorg_message_receipts_delivery_id_fkey'),
        ('agent_operation_completions',  'operation_id',      'agent_operations',          'id', 'agent_operation_completions_operation_id_fkey'),
        ('agent_operation_completion_effects', 'completion_id', 'agent_operation_completions', 'id', 'agent_operation_completion_effects_completion_id_fkey')
      ) AS t(tbl, col, reftbl, refcol, target_name)
  LOOP
    found_oid  := NULL;
    found_name := NULL;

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
       AND array_length(c.confkey, 1) = 1
       AND nsp.nspname = 'public' AND fnsp.nspname = 'public'
       AND rel.relname = m.tbl AND frel.relname = m.reftbl
       AND a.attname = m.col AND fa.attname = m.refcol;

    IF found_cnt <> 1 THEN
      RAISE EXCEPTION
        'qorg_fk_rollback: expected exactly one FK on %.% -> %.%, found %',
        m.tbl, m.col, m.reftbl, m.refcol, found_cnt;
    END IF;

    SELECT c.oid, c.conrelid, c.conname
      INTO found_oid, found_relid, found_name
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
       AND array_length(c.confkey, 1) = 1
       AND rel.relname = m.tbl AND frel.relname = m.reftbl
       AND a.attname = m.col AND fa.attname = m.refcol;

    IF found_oid IS NULL THEN
      RAISE EXCEPTION 'qorg_fk_rollback: no FK on %.% -> %.% found', m.tbl, m.col, m.reftbl, m.refcol;
    END IF;

    IF found_name = m.target_name THEN
      RAISE NOTICE 'qorg_fk_rollback: %.% already named %', m.tbl, m.col, m.target_name;
      CONTINUE;
    END IF;

    -- 目标名若已被别的约束占用：绝不覆盖，读出其定义并按「不同定义 / 重复定义」分别报错
    SELECT format('%s on %s (refs %s.%s, del=%s upd=%s)',
                  c.conrelid::regclass, c.conname, frel.relname, fa.attname,
                  c.confdeltype, c.confupdtype)
      INTO taken_by
      FROM pg_constraint c
      JOIN pg_class frel  ON frel.oid = c.confrelid
      JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
     WHERE c.conname = m.target_name
       AND c.conrelid = found_relid
       AND c.oid <> found_oid
     LIMIT 1;

    IF taken_by IS NOT NULL THEN
      RAISE EXCEPTION
        'qorg_fk_rollback: refusing to overwrite existing constraint % (not dropping/renaming another object)',
        taken_by;
    END IF;

    EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I',
                   m.tbl, found_name, m.target_name);

    RAISE NOTICE 'qorg_fk_rollback: %.% renamed % -> %', m.tbl, m.col, found_name, m.target_name;
  END LOOP;

  -- 复验：回滚后仍是 cascade / no action，引用表与引用列未变
  FOR m IN
    SELECT *
      FROM (VALUES
        ('qorg_message_deliveries',      'message_record_id', 'qorg_messages',             'id', 'qorg_message_deliveries_message_record_id_fkey'),
        ('qorg_message_receipts',        'delivery_id',       'qorg_message_deliveries',   'id', 'qorg_message_receipts_delivery_id_fkey'),
        ('agent_operation_completions',  'operation_id',      'agent_operations',          'id', 'agent_operation_completions_operation_id_fkey'),
        ('agent_operation_completion_effects', 'completion_id', 'agent_operation_completions', 'id', 'agent_operation_completion_effects_completion_id_fkey')
      ) AS t(tbl, col, reftbl, refcol, target_name)
  LOOP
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
       AND array_length(c.confkey, 1) = 1
       AND nsp.nspname = 'public'
       AND fnsp.nspname = 'public'
       AND rel.relname = m.tbl
       AND a.attname = m.col
       AND frel.relname = m.reftbl
       AND fa.attname = m.refcol;

    IF found_cnt <> 1 THEN
      RAISE EXCEPTION
        'qorg_fk_rollback: post-check expected exactly one FK for %.% -> %.%, found %',
        m.tbl, m.col, m.reftbl, m.refcol, found_cnt;
    END IF;

    SELECT c.conname, c.confdeltype, c.confupdtype, frel.relname, fa.attname
      INTO found_name, found_del, found_upd, found_reftbl, found_refcol
      FROM pg_constraint c
      JOIN pg_class rel      ON rel.oid  = c.conrelid
      JOIN pg_namespace nsp  ON nsp.oid  = rel.relnamespace
      JOIN pg_class frel     ON frel.oid = c.confrelid
      JOIN pg_attribute a    ON a.attrelid  = c.conrelid  AND a.attnum  = c.conkey[1]
      JOIN pg_attribute fa   ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
     WHERE c.contype = 'f'
       AND array_length(c.conkey, 1) = 1
       AND array_length(c.confkey, 1) = 1
       AND nsp.nspname = 'public'
       AND fnsp.nspname = 'public'
       AND rel.relname = m.tbl
       AND a.attname   = m.col
       AND frel.relname = m.reftbl
       AND fa.attname   = m.refcol;

    IF found_name IS DISTINCT FROM m.target_name
       OR found_reftbl IS DISTINCT FROM m.reftbl OR found_refcol IS DISTINCT FROM m.refcol
       OR found_del IS DISTINCT FROM 'c'::"char" OR found_upd IS DISTINCT FROM 'a'::"char" THEN
      RAISE EXCEPTION
        'qorg_fk_rollback: post-check failed for %.%: name=%, refs %.%, del=% upd=%',
        m.tbl, m.col, found_name, found_reftbl, found_refcol, found_del, found_upd;
    END IF;
  END LOOP;
END
$$;
