-- Claude prediction history per opportunity (brief §10). APPEND-ONLY: every
-- prediction is a new row (never an UPDATE of the probability), so forecast
-- accuracy and model improvement can be measured over time. The latest
-- prediction for a deal is ORDER BY created_at DESC LIMIT 1. Stored separately
-- from the fixed stage probability, which it never overwrites.
CREATE TABLE deal_predictions (
  id text PRIMARY KEY,
  deal_id text NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  -- Claude close probability, 0-100 (percent). AI-Weighted Deal Value =
  -- value_centimes * close_probability / 100 (brief §8), derived at query time.
  close_probability integer NOT NULL,
  predicted_close date,
  risk_level text NOT NULL,        -- low | medium | high
  confidence text NOT NULL,        -- low | moderate | high
  top_positive_factors jsonb NOT NULL DEFAULT '[]'::jsonb,
  top_risk_factors jsonb NOT NULL DEFAULT '[]'::jsonb,
  recommended_action text,
  -- Provenance so a stored prediction stays interpretable as prompts/models move.
  model_version text,
  prompt_version text,
  -- Backfilled when the deal closes (won/lost), for forecast-accuracy scoring.
  actual_outcome text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deal_predictions_probability_range CHECK (close_probability BETWEEN 0 AND 100)
);

CREATE INDEX deal_predictions_deal_created_idx ON deal_predictions (deal_id, created_at DESC);
