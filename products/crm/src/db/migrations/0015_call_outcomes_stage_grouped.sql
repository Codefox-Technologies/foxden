-- Bastian's stage-grouped call outcomes (2026-07-29). Recreate the call_outcome
-- enum (house rule: never ALTER TYPE ADD VALUE — rename + swap). The 4 overlapping
-- values keep their meaning; the 4 dropped ones remap to the nearest new value.
-- The calls table has no production data yet, so the CASE is a safety net.

ALTER TYPE call_outcome RENAME TO call_outcome_old;

CREATE TYPE call_outcome AS ENUM (
  'call_connected',
  'busy',
  'no_answer',
  'meeting_booked',
  'do_not_contact',
  'wrong_number',
  'qualified_opportunity',
  'disqualified',
  'nurture',
  'no_next_step_ghosted'
);

ALTER TABLE calls
  ALTER COLUMN outcome TYPE call_outcome
  USING (
    CASE outcome::text
      WHEN 'follow_up_required' THEN 'nurture'
      WHEN 'interested' THEN 'qualified_opportunity'
      WHEN 'not_interested' THEN 'no_next_step_ghosted'
      WHEN 'voicemail' THEN 'no_answer'
      ELSE outcome::text
    END::call_outcome
  );

DROP TYPE call_outcome_old;
