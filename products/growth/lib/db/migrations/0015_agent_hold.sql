-- A send an agent prepared waits for a person (lib/campaigns/release.ts, lib/campaigns/waiting.ts).
--
-- One workspace setting, a manager's, on by default: a campaign an agent asks to send (send_campaign,
-- schedule_campaign) moves to `waiting` instead of going, with what it asked (now, or a time), who asked, when, and its
-- note. Nothing is queued while it waits. A person who can manage Growth releases it, as asked or at another time, or
-- sends it back to draft with a reason the agent reads. Off, an agent's send goes as a manager's would, and the
-- campaign records that an agent released it.

ALTER TABLE instance_settings ADD COLUMN agent_send_hold boolean NOT NULL DEFAULT true;

ALTER TABLE campaigns DROP CONSTRAINT campaigns_state_check;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_state_check
  CHECK (state IN ('draft', 'waiting', 'scheduled', 'sending', 'paused', 'sent', 'cancelled'));

ALTER TABLE campaigns
  ADD COLUMN asked_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN asked_at timestamptz,
  -- The time the agent asked for; null asks for now.
  ADD COLUMN asked_for timestamptz,
  ADD COLUMN ask_note text,
  ADD COLUMN sent_back_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN sent_back_at timestamptz,
  ADD COLUMN sent_back_reason text,
  ADD COLUMN approved_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN released_by_agent boolean NOT NULL DEFAULT false;

CREATE INDEX campaigns_waiting_idx ON campaigns (asked_at) WHERE state = 'waiting';

-- A waiting campaign still uses its segment and topic: its audience is not settled yet.
DROP INDEX campaigns_live_segment_idx;
DROP INDEX campaigns_live_topic_idx;
CREATE INDEX campaigns_live_segment_idx ON campaigns (segment_id) WHERE state IN ('draft', 'waiting', 'scheduled', 'sending', 'paused');
CREATE INDEX campaigns_live_topic_idx ON campaigns (topic_id) WHERE state IN ('draft', 'waiting', 'scheduled', 'sending', 'paused');
