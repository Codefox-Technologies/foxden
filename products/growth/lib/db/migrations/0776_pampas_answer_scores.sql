-- A Pampas survey's answer counts as one of Swift's own: its scale question's score and band are kept with it as it
-- arrives, and it becomes `survey_answer` activity a score rule, a journey and a group read.
--
-- Nothing here reads or fills the answers already kept: their score and band stay empty, and an answer without a band
-- is in no group by band and gives no points. So nobody's score moves, and no journey starts, because this was applied.
--
-- The one check that said a survey's activity names an email's answer now lets it name either kind. It is widened NOT
-- VALID, as 0510 did, so this file never reads the activity under its exclusive lock; 0777 validates it.

ALTER TABLE pampas_survey_answers ADD COLUMN score integer;
ALTER TABLE pampas_survey_answers ADD COLUMN band text CONSTRAINT pampas_survey_answers_band_check CHECK (band IN ('low', 'middle', 'high'));
ALTER TABLE pampas_survey_answers ADD CONSTRAINT pampas_survey_answers_score_band_check CHECK ((score IS NULL) = (band IS NULL));

ALTER TABLE contact_activity ADD COLUMN pampas_answer_id text REFERENCES pampas_survey_answers(id) ON DELETE CASCADE;
ALTER TABLE contact_activity DROP CONSTRAINT contact_activity_survey_ref;
ALTER TABLE contact_activity ADD CONSTRAINT contact_activity_survey_ref
  CHECK (num_nonnulls(survey_answer_id, pampas_answer_id) = CASE WHEN kind = 'survey_answer' THEN 1 ELSE 0 END) NOT VALID;
CREATE INDEX contact_activity_pampas_answer_idx ON contact_activity (pampas_answer_id) WHERE pampas_answer_id IS NOT NULL;
