-- Sechura Work, 0059: calls refused before they are sent are counted (O-75, O-92 as refined by
-- O-117; Merge-P5-1).
--
-- A call refused before anything is sent (AI off on this server, switched off, another destination,
-- the feature off, a cap reached, a turn's calls spent) adds 1 to one row per workspace, UTC day,
-- feature and reason (lib/ai/ledger.ts countRefusal). It writes no ai_call row: ai_call keeps one
-- row per call that reached a provider, exactly as 0047 made it. A 10,000-record backfill over a
-- 2,000 cap would otherwise write 8,000 near-empty ledger rows a day; a refused call sent nothing,
-- so a count loses nothing that matters.
--
-- After the Phase 4 roles (0039, lane PJ) this table gets wl_app's grants through its default
-- privileges and wl_portal none (SEAM-report note 9). Kept as long as the ledger (400 days, O-75),
-- by the same purge once it lands (lane AC, Merge-P5-2).
--
-- Postgres NULL trap (spine §2): every column is NOT NULL, so no CHECK can evaluate to NULL.

CREATE TABLE ai_refusal_count (
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  day           date NOT NULL,  -- UTC
  feature       text NOT NULL CHECK (feature IN ('column', 'step', 'assistant')),
  reason        text NOT NULL CHECK (reason IN ('ai_off', 'ai_disabled', 'ai_destination_changed', 'feature_disabled', 'rate_limited')),
  refused       integer NOT NULL CHECK (refused >= 1),
  last_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, day, feature, reason)
);
CREATE INDEX ai_refusal_count_day_idx ON ai_refusal_count (day);
