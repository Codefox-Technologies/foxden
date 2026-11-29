-- Cape Calls — 0024: visit exits on our own clock (stage 2a review, I1 and I2).
--
-- 0023 timed an answered wait to when the engine APPLIED the agent's join, so
-- our own pipeline delay — and the whole of any engine outage — was counted
-- as the caller's wait; and abandoned/unknown visits kept the interaction's
-- close as their exit, which is the provider's clock (CL-7; BK-4 buckets a
-- visit where it left). The engine now times both to our clock
-- (`markVisitAnswered`, `classifyInteraction`). This corrects the rows already
-- written, where the stored facts make the correction exact:
--
--  1. An answered visit whose `queue.left` names the observation that caused it
--     (the join's own callback): exit = that observation's `received_at`, wait
--     = exit − entry, still `observed`. One the log ties to no observation was
--     found by the engine (`bounded`) and keeps its decision-time exit.
--  2. An abandoned visit with a bounded wait: exit = entry + wait, which is
--     exactly when the hang-up reached us (0023's rule).
--  3. Any other abandoned or unknown visit: exit = when the engine recorded its
--     `queue.left` (`call_events.recorded_at`, our clock at that decision).
--
-- The log is not rewritten: a `queue.left` from before this migration keeps
-- the waitMs it was written with. The row is authoritative for those visits
-- (plan 02 P3's projector re-derives them by these rules).

WITH first_left AS (
  SELECT DISTINCT ON (payload->>'visitId') payload->>'visitId' AS visit_id, caused_by_observation_id, recorded_at
  FROM call_events WHERE type = 'queue.left' AND payload ? 'visitId'
  ORDER BY payload->>'visitId', log_position)
UPDATE queue_visits v SET exited_at = o.received_at,
  wait_ms = GREATEST(0, round(extract(epoch FROM o.received_at - v.entered_at) * 1000))::bigint
FROM first_left e JOIN observations o ON o.id = e.caused_by_observation_id
WHERE e.visit_id = v.id AND v.state = 'left' AND v.exit_reason = 'answered' AND v.wait_completeness = 'observed';

UPDATE queue_visits SET exited_at = entered_at + wait_ms * interval '1 millisecond'
WHERE state = 'left' AND exit_reason = 'abandoned' AND wait_completeness = 'bounded';

WITH first_left AS (
  SELECT DISTINCT ON (payload->>'visitId') payload->>'visitId' AS visit_id, recorded_at
  FROM call_events WHERE type = 'queue.left' AND payload ? 'visitId'
  ORDER BY payload->>'visitId', log_position)
UPDATE queue_visits v SET exited_at = e.recorded_at
FROM first_left e
WHERE e.visit_id = v.id AND v.state = 'left' AND v.exit_reason IN ('abandoned', 'unknown') AND v.wait_completeness = 'unknown';
