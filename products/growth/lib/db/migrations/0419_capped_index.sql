-- Journeys and stages (round A, A4; review N7): Settings, Sending's "held back in the last 30 days", by when a row was
-- held back. Built here rather than in 0412, so the build's read of every row of campaign_recipients is not done under
-- 0412's exclusive lock. A plain build (the runner's transaction rules out CONCURRENTLY): writes to the table wait while
-- it builds, reads go on. Growth has shipped to no one, so no table is large yet.
CREATE INDEX campaign_recipients_capped_idx ON campaign_recipients (capped_at) WHERE capped_at IS NOT NULL;
