-- Cape Calls — 0016: a lead's forced offline is queued while the agent is busy
-- (founder decision, 28 Sep 2026; `03` §2.7 "queued status changes").
--
-- A lead who forces offline an agent on a call no longer gets a refusal: the
-- request is recorded on the agent's console session, and the engine ends that
-- session once the agent is no longer busy — their call, its wrap-up, and any
-- transfer or return reservation behind it. The request belongs to the session
-- it was made against: a session that ends any other way takes it with it.

ALTER TABLE agent_sessions ADD COLUMN pending_offline_at timestamptz;
ALTER TABLE agent_sessions ADD COLUMN pending_offline_reason text;
ALTER TABLE agent_sessions ADD COLUMN pending_offline_by text REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_pending_offline_whole
  CHECK ((pending_offline_at IS NULL) = (pending_offline_reason IS NULL) AND (pending_offline_at IS NULL) = (pending_offline_by IS NULL));
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_pending_offline_reason_bounded
  CHECK (pending_offline_reason IS NULL OR char_length(btrim(pending_offline_reason)) BETWEEN 1 AND 200);
