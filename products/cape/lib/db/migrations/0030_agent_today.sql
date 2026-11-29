-- Cape Calls — 0030: the console's Today strip (design pass Phase 3, `GET /api/agent/today`).
--
-- "My day" reads one user's agent legs since local midnight and the worklist items they cleared. Neither had an
-- index to start from: `legs` is indexed only by interaction, so finding a user's legs scanned every leg ever made
-- (45 ms on a year at 400 calls a day, growing with the log), and `worklist_items` only by tenant and state. Both
-- become a range probe. Read-only otherwise: no table changes.

CREATE INDEX legs_agent_session_idx ON legs (agent_session_id, started_at) WHERE agent_session_id IS NOT NULL;
CREATE INDEX worklist_items_done_by_idx ON worklist_items (done_by, done_at) WHERE done_by IS NOT NULL;
