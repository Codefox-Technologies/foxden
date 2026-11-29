-- VoIP call log (CloudTalk). Additive only — nothing else is touched.
--
-- Every completed CloudTalk call auto-logs a row here (via the cloudtalk
-- webhook), alongside a mirrored `call` activity on the timeline that
-- `activity_id` back-links. This table is the metrics backbone for the Manager
-- "Call Activity" report. A call NEVER moves a lead/deal stage (team decision).
-- All links are ON DELETE SET NULL so removing a contact/deal never erases a
-- dial from the counts.

CREATE TYPE call_direction AS ENUM ('inbound', 'outbound');

CREATE TYPE call_outcome AS ENUM (
  'meeting_booked',
  'follow_up_required',
  'interested',
  'not_interested',
  'no_answer',
  'voicemail',
  'wrong_number',
  'disqualified'
);

CREATE TABLE calls (
  id text PRIMARY KEY,
  provider text NOT NULL DEFAULT 'cloudtalk',
  provider_call_id text NOT NULL,
  direction call_direction NOT NULL,
  external_number text,
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  activity_id text REFERENCES activities(id) ON DELETE SET NULL,
  outcome call_outcome,
  connected boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  talk_time_sec integer NOT NULL DEFAULT 0,
  ai_summary text,
  ai_notes text,
  recording_url text,
  transcript_url text,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Idempotency: one row per provider call.
CREATE UNIQUE INDEX calls_provider_call_uq ON calls(provider, provider_call_id);
-- Per-rep + date-range filters (Manager view).
CREATE INDEX calls_owner_started_idx ON calls(owner_id, started_at);
CREATE INDEX calls_started_idx ON calls(started_at);
CREATE INDEX calls_outcome_idx ON calls(outcome);
CREATE INDEX calls_contact_idx ON calls(contact_id);
