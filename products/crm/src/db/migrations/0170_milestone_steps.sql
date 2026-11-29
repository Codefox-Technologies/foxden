-- Milestones are per pipeline (PROC-08, DEAL-07; the configuration plan of 22
-- Oct, Day 4 PR 1). The steps a person marks by hand on an opportunity were
-- five constants in code, Codefox's sales cycle: an NDA sent and signed, a
-- scoping call, an audit findings meeting and a commercial discussion. They
-- become the options of one list per pipeline, `milestone_step:<pipelineId>`,
-- edited with "Edit list…" on an opportunity's Milestones box or
-- set_milestone_step. A step's role says what fills it in: reaching
-- negotiation, won or lost (modules/milestones/steps.ts). A pipeline made from
-- now on starts with no steps.
--
-- Codefox keeps exactly its five, written here where this is Codefox's
-- instance: a brand exists and the codefox-services pipeline exists (Decision
-- 10). The commercial discussion takes the negotiation role, which is today's
-- rule: reaching negotiation fills it in, and it stands on the main funnel
-- just before negotiation. The rest are route steps, as they were.
-- pipeline_milestones.step stays free text, so no row of history changes.
--
-- Two CHECKs swapped on a table of a few dozen rows, and at most five rows
-- inserted, ON CONFLICT DO NOTHING. To undo on a test database: DELETE FROM
-- option_list_items WHERE list LIKE 'milestone_step:%', then put back 0143's
-- two CHECKs; production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items
  DROP CONSTRAINT option_list_items_list_check,
  ADD CONSTRAINT option_list_items_list_check
    CHECK (list IN ('call_outcome', 'disqualify_reason', 'lost_reason', 'document_kind', 'decision_topic', 'lead_stage')
      OR list LIKE 'milestone\_step:%'),
  DROP CONSTRAINT option_list_items_role_check,
  ADD CONSTRAINT option_list_items_role_check
    CHECK (role IS NULL
      OR (list = 'decision_topic' AND role = 'cumulative')
      OR (list = 'lead_stage' AND role IN ('start', 'attempted', 'reached', 'meeting_booked', 'meeting_held', 'converted', 'parked', 'disqualified'))
      OR (list LIKE 'milestone\_step:%' AND role IN ('negotiation', 'won', 'lost')));

INSERT INTO option_list_items (list, key, label, position, role)
SELECT 'milestone_step:' || p.id, s.key, s.label, s.position, s.role
FROM pipelines p
CROSS JOIN (VALUES
  ('nda_sent', 'NDA sent', 1, NULL),
  ('nda_signed', 'NDA signed', 2, NULL),
  ('scoping_call_held', 'Scoping call held', 3, NULL),
  ('audit_findings_held', 'Audit findings meeting held', 4, NULL),
  ('commercial_discussion_held', 'Commercial discussion held', 5, 'negotiation')
) AS s (key, label, position, role)
WHERE p.slug = 'codefox-services' AND EXISTS (SELECT 1 FROM brands)
ON CONFLICT (list, key) DO NOTHING;
