-- Revenue (lib/revenue/costs.ts): what marketing cost, so Results can say what a new customer cost and what came back
-- per 1 spent. An amount in a currency's minor units for a span of days (a month by hand), for a channel and
-- optionally a campaign name or a thing, with a note. People who can manage enter them by hand (`manual`); the paid
-- area writes one row per ad account, campaign and day (`paid`, its key in external_ref) and a person never changes
-- those here. Removing keeps the row (removed_at), so a figure already read can be explained.

CREATE TABLE marketing_costs (
  id text PRIMARY KEY,
  from_day date NOT NULL,
  to_day date NOT NULL,
  amount_minor bigint NOT NULL CONSTRAINT marketing_costs_amount_check CHECK (amount_minor > 0),
  currency text NOT NULL CONSTRAINT marketing_costs_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  channel_id text NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  campaign_slug text CONSTRAINT marketing_costs_campaign_check CHECK (char_length(campaign_slug) <= 100),
  object_kind text CONSTRAINT marketing_costs_object_kind_check CHECK (object_kind IN ('campaign', 'journey', 'page', 'form', 'post', 'short_link')),
  object_id text CONSTRAINT marketing_costs_object_id_check CHECK (char_length(object_id) <= 120),
  note text CONSTRAINT marketing_costs_note_check CHECK (char_length(note) <= 300),
  source text NOT NULL DEFAULT 'manual' CONSTRAINT marketing_costs_source_check CHECK (source IN ('manual', 'paid')),
  external_ref text CONSTRAINT marketing_costs_external_ref_check CHECK (char_length(external_ref) <= 200),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CONSTRAINT marketing_costs_span_check CHECK (to_day >= from_day AND to_day - from_day <= 366),
  CONSTRAINT marketing_costs_object_pair CHECK ((object_kind IS NULL) = (object_id IS NULL)),
  CONSTRAINT marketing_costs_paid_ref CHECK (source = 'manual' OR external_ref IS NOT NULL)
);
CREATE UNIQUE INDEX marketing_costs_external_ref_key ON marketing_costs (external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX marketing_costs_span_idx ON marketing_costs (from_day, to_day) WHERE removed_at IS NULL;
