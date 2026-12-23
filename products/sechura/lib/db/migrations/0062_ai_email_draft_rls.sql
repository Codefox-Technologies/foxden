-- Sechura Work: 0062 (Join-P5, seam note 9): Phase 5 under the Phase 4 roles.
--
-- Phase 5's migrations (0047, 0050, 0051, 0056, 0057, 0059) were written before the roles (0039)
-- and carry no GRANT on purpose: wl_app gets SELECT, INSERT, UPDATE and DELETE on every new table
-- through 0039's default privileges for wl_owner, and wl_portal gets nothing (seam note 9; lane
-- LK's catalogue test, lib/portal/leak/privileges.int.test.ts, names each table).
--
-- What 0039 also does for every table that copies record content (comments, update history,
-- search, rendered documents...) is force row-level security with the app's permissive policy, so
-- a grant made by mistake to any other role still reads no row. Of Phase 5's tables one copies
-- record content: ai_email_draft, an AI step's drafted email (its subject and body are a model's
-- words over the record). The others hold ids, codes, counts, flags and a reported model name.
--
-- Runs as wl_owner, the table's owner.

ALTER TABLE ai_email_draft ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON ai_email_draft TO wl_app USING (true) WITH CHECK (true);
