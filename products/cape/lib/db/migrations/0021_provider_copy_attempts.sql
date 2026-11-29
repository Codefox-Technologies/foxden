-- Cape Calls — 0021: provider-copy deletion attempts (review EA B3/B5; Telnyx slice 7's 0020).
--
-- The deletion pass (CAPE_PROVIDER_RECORDING_DELETE=after-import, off by
-- default) took the oldest 20 undeleted segments every minute and marked
-- nothing on one it kept or failed, so 20 it could never delete (our file
-- gone, a provider 4xx that is not a 404) starved every newer one for good.
-- Each attempt is now recorded BEFORE the provider is asked — it is also the
-- in-flight marker a legal-hold writer can see — and a segment is retried only
-- after a back-off of 2^attempts minutes (at most a day).

ALTER TABLE recording_segments ADD COLUMN provider_delete_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE recording_segments ADD COLUMN provider_delete_attempted_at timestamptz;
ALTER TABLE recording_segments ADD CONSTRAINT recording_segments_provider_delete_attempts_check CHECK (provider_delete_attempts >= 0);
