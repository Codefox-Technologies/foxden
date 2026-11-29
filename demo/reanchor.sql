-- Demo only. scripts/demo.sh runs this against the Fennec, Pampas, Culpeo, Arctic, Library and Cape
-- databases each time the demo starts, before the apps do, so the seeded story stays dated relative to the current
-- day: what the seeds wrote as "yesterday" is yesterday again on a later start, and "this week" still
-- holds this week's records.
--
-- The first run only records the day (the seeds then write relative to it). A later run moves every
-- date and timestamp column forward by the whole days since then, so each record keeps its time of
-- day, and records the new day. Left alone: queues (a job's run time is not part of the story) and
-- any column a uniform move would make collide with itself, which is named and skipped. Corsac is
-- not moved at all: its signing evidence is a hash chain over its own timestamps. A record made on
-- the first day later in the day than the clock now reads stays that many hours ahead until it passes.
SET session_replication_role = replica; -- no trigger fires for a move that changes no fact
-- Its own schema, beside the product's: not one named like the role ("demo"), which search_path's
-- "$user" would make the schema every product migration then writes into.
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS foxden_demo;
CREATE TABLE IF NOT EXISTS foxden_demo.anchor (day date NOT NULL);
RESET client_min_messages;
DO $$
DECLARE
  days integer;
  col record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM foxden_demo.anchor) THEN
    INSERT INTO foxden_demo.anchor VALUES (current_date);
    RETURN;
  END IF;
  SELECT current_date - day INTO days FROM foxden_demo.anchor;
  IF days <= 0 THEN
    RETURN;
  END IF;
  FOR col IN
    SELECT c.table_schema, c.table_name, c.column_name, c.data_type
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE t.table_type = 'BASE TABLE'
      AND c.table_schema NOT IN ('pg_catalog', 'information_schema', 'foxden_demo')
      AND c.data_type IN ('date', 'timestamp with time zone', 'timestamp without time zone')
      AND c.is_generated = 'NEVER'
      AND c.table_name NOT LIKE '%outbox%'
  LOOP
    BEGIN
      EXECUTE format(
        'UPDATE %I.%I SET %I = %I + %s WHERE %I IS NOT NULL',
        col.table_schema, col.table_name, col.column_name, col.column_name,
        CASE WHEN col.data_type = 'date' THEN days::text ELSE format('make_interval(days => %s)', days) END,
        col.column_name
      );
    EXCEPTION WHEN unique_violation OR exclusion_violation OR check_violation THEN
      RAISE NOTICE 'left %.%.% where it was (%)', col.table_schema, col.table_name, col.column_name, SQLERRM;
    END;
  END LOOP;
  -- Arctic writes its times as ISO text, which the loop above does not see. What dates its story is
  -- when each meeting was held: the started_at column, and the same field in the meeting's document.
  IF to_regclass('public.transcript_segments') IS NOT NULL THEN
    UPDATE public.meetings m
       SET started_at = s.at, data = jsonb_set(m.data, '{startedAt}', to_jsonb(s.at))
      FROM (SELECT id, to_char((started_at::timestamptz + days * interval '1 day') AT TIME ZONE 'utc',
                               'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
              FROM public.meetings
             WHERE started_at ~ '^\d{4}-\d{2}-\d{2}T') s
     WHERE m.id = s.id;
  END IF;
  UPDATE foxden_demo.anchor SET day = current_date;
  RAISE NOTICE 'moved the demo % days forward', days;
END $$;
