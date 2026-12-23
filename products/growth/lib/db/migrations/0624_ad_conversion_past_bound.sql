-- Send past events lets go exactly the events a person saw (review M7): each send it releases is marked, instead of
-- an open window back 90 days that took whatever the collector found later. An ask to send them keeps a digest of the
-- sends it counted, so its release is bound to that set.
ALTER TABLE ad_conversion_sends ADD COLUMN past_released_at timestamptz;
ALTER TABLE ad_conversions ADD COLUMN asked_digest text;
