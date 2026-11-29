-- Library, 0102: which agents may read the brain's daily report (product owner, 17 Nov 2026: one read-only report of
-- what the brain did, counts and the names of spaces only, for an agent a manager names; an agent is never made a
-- manager for it). Additive: one new table and one partial index; no row there is is rewritten, and no agent is
-- granted anything by this migration.
--
-- - `brain_report_readers`: one row for each agent a manager chose under Settings, Brain, Daily report
--   (lib/brain/report-readers.ts). The agent is `users.kind = 'agent'`, checked by the code where it is granted (a
--   CHECK cannot read another table); `granted_by` is the manager, a person. Removing the row takes the report away
--   at the agent's next call. Each grant and removal is audited (`brain.report_reader`).
-- - `audit_brain_switch_idx`: the report says when each part of the brain was last switched on or off, read from the
--   organisation's `brain.switch` audit rows (append-only), a few among all its audit rows, so they are indexed as
--   0088 indexed `brain.identity`.

CREATE TABLE brain_report_readers (
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  user_id          text NOT NULL,
  granted_by       text NOT NULL,
  granted_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, user_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, granted_by) REFERENCES users (organisation_id, id)
);

CREATE INDEX audit_brain_switch_idx ON audit (organisation_id, created_at) WHERE action = 'brain.switch';
