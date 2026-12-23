-- Outreach's score reasons (B6 DESIGN 6.3, review M4): a cursor over score_crossings by (at, id), `outreach_score_reasons`,
-- moved past every crossing read whether it gave a reason or not, in place of a re-read of the day's crossings with no
-- reason yet. activity_cursors holds a few rows, so the check is restated whole (as 0502 did).
ALTER TABLE activity_cursors DROP CONSTRAINT activity_cursors_name_check;
ALTER TABLE activity_cursors ADD CONSTRAINT activity_cursors_name_check CHECK (name IN ('email_events', 'signups', 'guide_requests',
  'guide_downloads', 'survey_answers', 'unsubscribes', 'scoring', 'scoring_settled', 'outreach_score_reasons'));
