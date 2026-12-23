-- Tests of up to three versions (round A, A1 DESIGN 8): one thing tested at a time (the subject, the email itself or
-- who it comes from) in two or three versions. A third version is 'c', for the winner and for each reader's row.
ALTER TABLE campaigns DROP CONSTRAINT campaigns_test_winner_check,
  ADD CONSTRAINT campaigns_test_winner_check CHECK (test_winner IN ('a', 'b', 'c'));
ALTER TABLE campaign_recipients DROP CONSTRAINT campaign_recipients_variant_check,
  ADD CONSTRAINT campaign_recipients_variant_check CHECK (variant IN ('a', 'b', 'c'));

-- A test of the email itself: versions B and C while the campaign is a draft (version A is the campaign's own
-- document). Frozen whole into the send when it starts (frozen.versions), so list pages never read them.
CREATE TABLE campaign_versions (
  campaign_id text NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  version text NOT NULL CONSTRAINT campaign_versions_version_check CHECK (version IN ('b', 'c')),
  document jsonb NOT NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, version)
);
