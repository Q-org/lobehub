-- 0242_down_qorg_fk_constraint_names.sql  (ROLLBACK — 不进仓库，仅应急脚本)
--
-- 把四条外键恢复成 PostgreSQL 对内联 REFERENCES 的默认命名 `<table>_<column>_fkey`。
-- 与 0242 同构：按结构定位，幂等，fail loud。
-- 注意：drizzle 没有 down migration 概念，此脚本只在需要人工回滚 0242 时使用。

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  m          record;
  found_oid  oid;
  found_name text;
  taken_by   text;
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
       AND nsp.nspname = 'public' AND fnsp.nspname = 'public'
       AND rel.relname = m.tbl AND frel.relname = m.reftbl
       AND a.attname = m.col AND fa.attname = m.refcol;

    IF found_oid IS NULL THEN
      RAISE EXCEPTION 'qorg_fk_rollback: no FK on %.% -> %.% found', m.tbl, m.col, m.reftbl, m.refcol;
    END IF;

    IF found_name = m.target_name THEN
      RAISE NOTICE 'qorg_fk_rollback: %.% already named %', m.tbl, m.col, m.target_name;
      CONTINUE;
    END IF;

    SELECT format('%s on %s', c.conrelid::regclass, c.conname)
      INTO taken_by
      FROM pg_constraint c
     WHERE c.conname = m.target_name AND c.oid <> found_oid
     LIMIT 1;

    IF taken_by IS NOT NULL THEN
      RAISE EXCEPTION 'qorg_fk_rollback: target name % is already used by %', m.target_name, taken_by;
    END IF;

    EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I',
                   m.tbl, found_name, m.target_name);

    RAISE NOTICE 'qorg_fk_rollback: %.% renamed % -> %', m.tbl, m.col, found_name, m.target_name;
  END LOOP;
END
$$;
