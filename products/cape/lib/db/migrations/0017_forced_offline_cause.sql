-- Cape Calls — 0017: a session a lead forced offline says so.
--
-- Until now a session ended by a lead's forced offline (at once, or queued
-- behind a call by 0016) looked exactly like one replaced by a newer console,
-- so the agent's console could only say "replaced by a newer one". The ended
-- session now keeps the reason and the lead who asked, and the console's next
-- request is answered `forced_offline` with them. Both or neither, and only on
-- an ended session: it is why that session ended, never a request still to act.

ALTER TABLE agent_sessions ADD COLUMN forced_offline_reason text;
ALTER TABLE agent_sessions ADD COLUMN forced_offline_by text REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_forced_offline_whole
  CHECK ((forced_offline_reason IS NULL) = (forced_offline_by IS NULL));
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_forced_offline_ended
  CHECK (forced_offline_reason IS NULL OR state = 'ended');
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_forced_offline_reason_bounded
  CHECK (forced_offline_reason IS NULL OR char_length(btrim(forced_offline_reason)) BETWEEN 1 AND 200);
