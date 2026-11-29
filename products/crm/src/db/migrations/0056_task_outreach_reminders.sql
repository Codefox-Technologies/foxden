-- Bastian's outreach-task feature: human-logged call/email tasks on lead,
-- contact and partner profiles, plus reminder pop-ups (web-push).
--
-- kind          — 'call' | 'email' outreach type chosen by the human; NULL for
--                 system/SLA tasks (mirrors the free-text `sla_kind` convention).
-- partner_id    — tasks whose subject is a Partner. The FK + cascade lives here
--                 in SQL (not in the Drizzle schema) so the `crm` schema module
--                 never has to import the `partners` module — that would be a
--                 circular import. Query code just reads the column.
-- reminders_sent — which reminder windows ('due_1h','due_15m','due_now') have
--                 already been pushed for this task, so each fires exactly once.

ALTER TABLE tasks ADD COLUMN kind text;
ALTER TABLE tasks ADD COLUMN partner_id text;
ALTER TABLE tasks ADD COLUMN reminders_sent text[] NOT NULL DEFAULT '{}';

ALTER TABLE tasks
  ADD CONSTRAINT tasks_partner_id_fkey
  FOREIGN KEY (partner_id) REFERENCES partners (id) ON DELETE CASCADE;

CREATE INDEX tasks_partner_idx ON tasks (partner_id);
