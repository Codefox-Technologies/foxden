-- Round B's surveys and site capture (B4, DESIGN 16 A; lib/feedback/): two more kinds Growth draws itself, a choice (2 to
-- 8 options, one or several, an optional "Other" with words) and an open question, asked on a website or by a survey's
-- link, and a third whose questions are a Pampas form's. A follow-up and a thank-you by answer (by band for a score, by
-- option for a choice), the starter a survey was made from, and the destinations its low scores are posted in.
--
-- The scale columns stay NOT NULL: a choice, an open question and a Pampas survey keep 0, 0 and no bands. Every column a
-- CHECK below reads is NOT NULL, so none of them can pass by evaluating to NULL.

ALTER TABLE surveys DROP CONSTRAINT surveys_kind_check;
ALTER TABLE surveys ADD CONSTRAINT surveys_kind_check CHECK (kind IN ('recommend', 'rating', 'choice', 'words', 'pampas'));

ALTER TABLE surveys DROP CONSTRAINT surveys_scale_check;
ALTER TABLE surveys ADD CONSTRAINT surveys_scale_check CHECK (
  (kind = 'recommend' AND scale_min = 0 AND scale_max = 10 AND low_up_to = 6 AND high_from = 9)
  OR (kind = 'rating' AND scale_min = 1 AND scale_max IN (3, 4, 5, 7, 10)
      AND low_up_to >= scale_min AND high_from <= scale_max AND low_up_to < high_from)
  OR (kind IN ('choice', 'words', 'pampas') AND scale_min = 0 AND scale_max = 0 AND low_up_to = 0 AND high_from = 0)
);

ALTER TABLE surveys
  -- [{ id, label }]: 2 to 8 for a choice, none for every other kind.
  ADD COLUMN choices jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN multiple boolean NOT NULL DEFAULT false,
  ADD COLUMN other_label text NOT NULL DEFAULT '' CONSTRAINT surveys_other_label_check CHECK (char_length(other_label) <= 40),
  -- { low?, middle?, high? } for a score, { <option id>: words } for a choice: the follow-up and the thanks by answer.
  ADD COLUMN follow_up_by jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN thanks_by jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN starter text CONSTRAINT surveys_starter_check CHECK (starter IN ('product_fit', 'heard', 'stopped', 'helpful', 'ease', 'satisfaction')),
  ADD COLUMN low_score_destination_ids text[] NOT NULL DEFAULT '{}';

ALTER TABLE surveys ADD CONSTRAINT surveys_choices_check CHECK (
  jsonb_typeof(choices) = 'array'
  AND CASE WHEN kind = 'choice' THEN jsonb_array_length(choices) BETWEEN 2 AND 8 ELSE choices = '[]'::jsonb END
);
ALTER TABLE surveys ADD CONSTRAINT surveys_by_answer_check CHECK (jsonb_typeof(follow_up_by) = 'object' AND jsonb_typeof(thanks_by) = 'object');
