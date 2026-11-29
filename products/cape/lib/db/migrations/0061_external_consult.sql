-- Cape Calls — 0061: consult an outside number (plan 04 Phase 5, stage 5f).
--
-- A consult's target may now be an allowlisted destination (`target_kind = 'external'`, which 0041 already allowed and
-- gave no path). Its leg is dialled into the caller's room by the same origination as an anchored external transfer
-- (0018), while the agent stays in it. An outside party has no agent session, so:
--  1. `consults_accepted_has_session` holds for colleagues only. An outside consult goes holding → offered (dialled;
--     `alerted_at` = its endpoint ringing) → connected (answered) → conferenced, never `accepted`.
--  2. `transfers.consult_id`: Hand over (or the agent leaving a three-way) makes today's `external-anchored` transfer,
--     completed at once, over the leg the consult dialled — so TX-1, TX-2's rescue and the destination's cap apply to
--     it unchanged. The column names the consult it came from; such a transfer dialled nothing of its own, so the
--     day's origination count (`recentExternalSql`) counts the consult instead, never both.

ALTER TABLE consults DROP CONSTRAINT consults_accepted_has_session;
ALTER TABLE consults ADD CONSTRAINT consults_accepted_has_session CHECK (target_kind = 'external'
  OR state IN ('holding', 'offered', 'failed', 'cancelled') OR target_agent_session_id IS NOT NULL);
ALTER TABLE consults ADD CONSTRAINT consults_external_never_accepted CHECK (target_kind = 'agent' OR state <> 'accepted');

ALTER TABLE transfers ADD COLUMN consult_id text REFERENCES consults(id) ON DELETE RESTRICT;
ALTER TABLE transfers ADD CONSTRAINT transfers_consult_only_external CHECK (consult_id IS NULL OR kind = 'external-anchored');
CREATE UNIQUE INDEX transfers_consult_idx ON transfers (consult_id) WHERE consult_id IS NOT NULL;
CREATE INDEX consults_external_client_idx ON consults (client_id, initiated_at) WHERE target_kind = 'external';
