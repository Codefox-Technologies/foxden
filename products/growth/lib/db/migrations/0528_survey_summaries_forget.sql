-- Round B's surveys and site capture (B4, the outside review's L4; lib/feedback/summary.ts): a stored summary keeps
-- the model's lines about the answers it read. When an answer a summary names (a theme's `answerIds`) is deleted, by an
-- erasure of the person or any other way, that summary is deleted too, so no line about removed words outlives them.
-- A summary of the survey still being written (`asked`: its answers read, the model not yet answered) goes too, as it may
-- have read the deleted answer; the writer stores only into an `asked` row, so it then stores nothing.

CREATE FUNCTION survey_summaries_forget_answer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM survey_summaries s
   WHERE s.survey_id = OLD.survey_id
     AND (s.state = 'asked'
       OR (s.themes IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.themes) t WHERE t->'answerIds' ? OLD.id)));
  RETURN OLD;
END
$$;
CREATE TRIGGER survey_answers_forget_summaries AFTER DELETE ON survey_answers FOR EACH ROW EXECUTE FUNCTION survey_summaries_forget_answer();
CREATE TRIGGER survey_web_answers_forget_summaries AFTER DELETE ON survey_web_answers FOR EACH ROW EXECUTE FUNCTION survey_summaries_forget_answer();
CREATE TRIGGER pampas_survey_answers_forget_summaries AFTER DELETE ON pampas_survey_answers FOR EACH ROW EXECUTE FUNCTION survey_summaries_forget_answer();
