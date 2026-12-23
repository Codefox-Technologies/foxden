-- Journeys and stages (round A, A4 DESIGN 7 and 10.4): what Fennec says of its stages, kept so Growth's segments,
-- journeys and the deal-stage trigger can read them.
--
-- contacts.fennec_lead_stage is the stage key of a mirrored contact's newest lead in Fennec (null with none, and for a
-- contact Fennec does not manage). fennec_deals (revenue's mirror) gains each deal's pipeline, stage and when it
-- entered it. fennec_stage_names holds the names Fennec gives its pipelines, deal stages and lead stages (an archived
-- one keeps its name and is marked). fennec_deal_stage_entries is one row each time a deal is seen at a stage it
-- entered at a moment Growth had not seen (Fennec's stage_entered_at), written by revenue's deals read; the deal-stage
-- trigger and "moved to a stage in the last N days" read it. Entries are kept 13 months (journeys' housekeeping).
ALTER TABLE contacts ADD COLUMN fennec_lead_stage text;

ALTER TABLE fennec_deals
  ADD COLUMN pipeline_id text,
  ADD COLUMN stage_id text,
  ADD COLUMN stage_entered_at timestamptz;
CREATE INDEX fennec_deals_open_stage_idx ON fennec_deals (stage_id) WHERE status = 'open';

CREATE TABLE fennec_stage_names (
  kind text NOT NULL CONSTRAINT fennec_stage_names_kind_check CHECK (kind IN ('pipeline', 'deal_stage', 'lead_stage')),
  -- Fennec's id, or a lead stage's key.
  id text NOT NULL,
  pipeline_id text,
  name text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  won boolean NOT NULL DEFAULT false,
  lost boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  seen_at timestamptz NOT NULL,
  PRIMARY KEY (kind, id)
);

CREATE TABLE fennec_deal_stage_entries (
  id text PRIMARY KEY,
  deal_id text NOT NULL,
  pipeline_id text,
  stage_id text NOT NULL,
  entered_at timestamptz NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fennec_deal_stage_entries_once UNIQUE (deal_id, stage_id, entered_at)
);
CREATE INDEX fennec_deal_stage_entries_scan_idx ON fennec_deal_stage_entries (stage_id, seen_at);
CREATE INDEX fennec_deal_stage_entries_seen_idx ON fennec_deal_stage_entries (seen_at);
