-- One line per table (rows, and a hash of every row) and one per kind of schema
-- object, so two databases can be compared with diff. Extensions own their
-- objects, so those are left out.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' '
SET TimeZone = 'UTC';
SET DateStyle = 'ISO, MDY';
SET IntervalStyle = 'postgres';
SET extra_float_digits = 1;
SET bytea_output = 'hex';
SET search_path = pg_catalog;

SELECT format('SELECT %L, count(*), coalesce(sum(hashtextextended(t::text, 0)), 0) FROM ONLY %I.%I AS t',
              'table ' || n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND c.relpersistence <> 't'
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  AND NOT EXISTS (SELECT 1 FROM pg_depend AS d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
\gexec

WITH spaces AS (
  SELECT oid, nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
), objects AS (
  SELECT 'pg_class'::regclass AS classid, c.oid, 'relations ' || c.relkind::text AS kind
  FROM pg_class AS c JOIN spaces ON spaces.oid = c.relnamespace
  UNION ALL
  SELECT 'pg_proc'::regclass, p.oid, 'functions' FROM pg_proc AS p JOIN spaces ON spaces.oid = p.pronamespace
  UNION ALL
  SELECT 'pg_constraint'::regclass, k.oid, 'constraints' FROM pg_constraint AS k JOIN spaces ON spaces.oid = k.connamespace
  UNION ALL
  SELECT 'pg_trigger'::regclass, g.oid, 'triggers' FROM pg_trigger AS g WHERE NOT g.tgisinternal
)
SELECT kind, count(*) FROM objects AS o
WHERE NOT EXISTS (SELECT 1 FROM pg_depend AS d WHERE d.classid = o.classid AND d.objid = o.oid AND d.deptype = 'e')
GROUP BY kind ORDER BY kind COLLATE "C";
