-- Each person's own send hour (round C's C5, DESIGN 6 and 10): a campaign goes all at once (as always) or across the
-- hours its people open, inside a window after the release. The choice is the draft's, frozen with the release; each
-- recipient's row is given the moment it may go (send_at), and whether that was their own hour or the audience's.
-- Release 1's tables, one column each: nothing else of the send changes.
ALTER TABLE campaigns
  ADD COLUMN send_timing text NOT NULL DEFAULT 'at_once' CONSTRAINT campaigns_send_timing_check CHECK (send_timing IN ('at_once', 'person_hour')),
  ADD COLUMN send_window_hours smallint NOT NULL DEFAULT 24 CONSTRAINT campaigns_send_window_hours_check CHECK (send_window_hours IN (6, 12, 24));

-- The batch claim takes a row only once its send_at has passed; null goes at once.
ALTER TABLE campaign_recipients
  ADD COLUMN send_at timestamptz,
  ADD COLUMN own_hour boolean;
CREATE INDEX campaign_recipients_send_at_idx ON campaign_recipients (campaign_id, state, send_at) WHERE send_at IS NOT NULL;
