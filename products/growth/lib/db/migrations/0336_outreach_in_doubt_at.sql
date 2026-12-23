-- Outreach (round B, B6, the engine's review fixes, 7 Dec 2026): when an email went into doubt. The engine looks in the
-- mailbox's Sent folder for 23 hours from then, never from when the step's row was made (a follow-up that waited days
-- for its mailbox's room would otherwise be offered for "Send it again" without ever being looked for), and People
-- offers the person's choice only after those 23 hours.
ALTER TABLE enrolment_steps ADD COLUMN in_doubt_at timestamptz;
UPDATE enrolment_steps SET in_doubt_at = coalesce(claimed_until - interval '1 minute', created_at) WHERE state = 'in_doubt';
ALTER TABLE enrolment_steps
  ADD CONSTRAINT enrolment_steps_in_doubt_at_check CHECK (state <> 'in_doubt' OR in_doubt_at IS NOT NULL);
-- And the UTC day whose place in its mailbox's day the claim took, so a settle that finds it never went gives the place
-- back to that day, never to the day it settles on.
ALTER TABLE enrolment_steps ADD COLUMN claimed_on date;
