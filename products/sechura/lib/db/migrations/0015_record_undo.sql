-- Sechura — 0015: record undo/redo (C15, PRD §9.5).
--
-- One row per undoable user action: every record event one person wrote from
-- the UI in ONE transaction (a cell edit, a stage move, an archive, a link, a
-- bulk edit). The values themselves are not copied here: an undo reads them
-- from record_event_field, and runs compensating commands, so history is only
-- ever appended to. `events` keeps what the history does not: each event's
-- link delta (edges added and removed), which a link field's history row
-- doesn't carry.
--
-- state 'done' rows are the undo stack (newest id on top); 'undone' rows are
-- the redo stack (oldest id on top). A new action clears the redo stack.

CREATE TABLE undo_entry (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  txid          xid8 NOT NULL,
  -- [{"e": event id, "r": record id, "k": kind, "d": {"added": [...], "removed": [...]}}]
  events        jsonb NOT NULL CHECK (jsonb_typeof(events) = 'array'),
  state         text NOT NULL DEFAULT 'done' CHECK (state IN ('done','undone')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (principal_id, txid)
);
CREATE INDEX undo_entry_stack_idx ON undo_entry (principal_id, state, id);
