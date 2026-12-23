-- Scoring (DESIGN 14.3 at 50,000 people): the scoring pass's settled mark, `scoring_settled`, beside its cursor: when
-- the last scoring of the past began, so the pass's overlap never reads again what that scoring read (a first publish's
-- back-fill of a million rows among it). activity_cursors holds a few rows, so the check is restated whole.
ALTER TABLE activity_cursors DROP CONSTRAINT activity_cursors_name_check;
ALTER TABLE activity_cursors ADD CONSTRAINT activity_cursors_name_check CHECK (name IN ('email_events', 'signups', 'guide_requests',
  'guide_downloads', 'survey_answers', 'unsubscribes', 'scoring', 'scoring_settled'));
