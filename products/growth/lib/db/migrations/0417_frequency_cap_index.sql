-- Journeys and stages (round A, A4; review L9): the frequency cap counts each batch's people's handed-over copies by
-- when they went. Until now only (contact_id) served it, so every batch read every row those people ever had; this
-- index holds only counted rows, by person and time, so a count reads just the window.
-- A plain index build (review L10): the runner runs each file in a transaction, where CREATE INDEX CONCURRENTLY cannot
-- run, so writes to campaign_recipients wait while it builds. Growth has shipped to no one, so no table is large yet; on
-- a large one, the build holds sends for its length.
CREATE INDEX campaign_recipients_cap_idx ON campaign_recipients (contact_id, (coalesce(first_attempt_at, updated_at)))
  WHERE allowance_taken AND state IN ('sending', 'sent', 'delivered', 'bounced', 'complained');
