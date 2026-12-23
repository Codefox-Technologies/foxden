-- What an application took from what was kept (round B, B7; the outside review's M5): a keeping row that shortens what
-- is held now (listening's keeping clamps each mention's expiry in the applying transaction) records each item's prior
-- value here, so Undo puts it back. Ids and times only, never what was written. Gone with its application, and swept
-- once Undo is no longer offered.
CREATE TABLE compliance_kept (
  application_id text NOT NULL REFERENCES compliance_applications(id) ON DELETE CASCADE,
  switch text NOT NULL CHECK (char_length(switch) <= 80),
  scope_id text,
  item_id text NOT NULL,
  kept jsonb NOT NULL,
  PRIMARY KEY (application_id, switch, item_id)
);
