-- The rescue task for a missed inbound call points at the call it is chasing.
--
-- A task's existing links are contact / deal / partner, and a missed call from
-- an unrecognised number has none of them — that is the whole point of play C1.
-- Without a link of its own, "call this number back" would be a sentence in a
-- title with no recording behind it, no transcript, and no way to find the open
-- task again when the same person rings a second time.
--
-- Nullable, because every other task in the system has no call and never will.
-- Cascades, so deleting a call takes its chase task with it: the task exists to
-- return one specific call, and one that outlived it would name a row nobody
-- can open.
ALTER TABLE tasks ADD COLUMN call_id text REFERENCES calls(id) ON DELETE CASCADE;

-- Read by the escalation path ("is somebody already chasing this number?"),
-- which runs on every missed call. Partial: only a handful of tasks ever carry
-- one, and the index should be the size of that handful rather than the table.
CREATE INDEX tasks_call_idx ON tasks (call_id) WHERE call_id IS NOT NULL;
