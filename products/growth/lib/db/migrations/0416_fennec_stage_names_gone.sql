-- Journeys and stages (round A, A4; review L6): a pipeline, deal stage or lead stage Fennec no longer lists is marked
-- gone when a deals page that carried the lists no longer has it, so Growth stops offering and accepting it. Its name is
-- kept, so a rule or a journey that named it still reads.
ALTER TABLE fennec_stage_names ADD COLUMN gone_at timestamptz;
