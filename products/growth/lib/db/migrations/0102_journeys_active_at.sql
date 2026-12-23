-- When a pass was first in the journey: entered at once, or let in past the daily limit. A pass only ever held (left out,
-- removed or archived while it waited) has none: it never entered, never counts as entered or as leaving, and never
-- uses a day's entry limit. Passes written before this column are read from what they did.
ALTER TABLE journey_enrolments ADD COLUMN active_at timestamptz;
UPDATE journey_enrolments e SET active_at = e.entered_at
WHERE e.state IN ('active', 'done')
   OR (e.state = 'left' AND e.exit_reason IS DISTINCT FROM 'matched_before_start' AND e.exit_reason IS DISTINCT FROM 'left_out'
       AND (e.step_id IS NOT NULL OR EXISTS (SELECT 1 FROM journey_step_runs r WHERE r.enrolment_id = e.id)));
