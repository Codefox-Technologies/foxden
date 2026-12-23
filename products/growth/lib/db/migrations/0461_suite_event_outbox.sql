-- Growth's suite events (round B, B1, its migration B; Library's 0104 is the model): three of Growth's own events, ids
-- and enum facts only, written in the transaction of the act while Foxden Admin is connected, and posted to Admin's
-- router by the flush lane (`suite_events.flush`), signed with Growth's feed secret. A posted row is kept a day. The
-- catalogue is packages/shared/src/contracts/suite-events.ts; `event` is the whole envelope as it is posted.
CREATE TABLE suite_event_outbox (
  id          text PRIMARY KEY,
  event       jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  posted_at   timestamptz,
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text CONSTRAINT suite_event_outbox_last_error_check CHECK (char_length(last_error) <= 500)
);

CREATE INDEX suite_event_outbox_pending_idx ON suite_event_outbox (created_at) WHERE posted_at IS NULL;
