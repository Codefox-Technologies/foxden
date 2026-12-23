-- A Pampas form's responses become records on a board (lib/pampas, the pampas->sechura pair).
--
-- `pampas_response_record` is the one thing that keeps a response from making two records: the row for a
-- (form destination, response) is written in the transaction that makes the record, under an advisory lock on
-- that pair, so a retry or a replay from Pampas finds it and answers the record made before.
--
-- It also remembers what arrived afterwards, so a retry does nothing twice: `files` (Pampas file id to
-- `attached` or `skipped`) and `notes` (the deliveries that already wrote "the response was edited" or "was
-- deleted" on the record). `response_deleted_at` is when Pampas said the response was deleted there.
--
-- No answer, name or address of whoever filled the form in is stored here: those are on the record itself,
-- where the team sees and removes them. The row goes with its record (ON DELETE CASCADE).
--
-- Cost: one new, empty table.

CREATE TABLE pampas_response_record (
  workspace_id         uuid NOT NULL REFERENCES workspace(id),
  destination_id       text NOT NULL CHECK (destination_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  response_id          text NOT NULL CHECK (response_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  record_id            uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  form_id              text NOT NULL,
  files                jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes                text[] NOT NULL DEFAULT '{}',
  response_deleted_at  timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, destination_id, response_id)
);
CREATE INDEX pampas_response_record_record ON pampas_response_record (record_id);
ALTER TABLE pampas_response_record ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON pampas_response_record TO wl_app USING (true) WITH CHECK (true);
