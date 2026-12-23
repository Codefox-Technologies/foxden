-- A testimonial's evidence becomes a history nobody rewrites (the review of the feedback area, finding 4; the owner's
-- ruling 4): each agreement (a click today, a signed release later) and each withdrawal is appended, with its wording,
-- its time and the request's details, and the newest is read for the state. Nothing is ever cleared: a re-save never
-- clears a withdrawal, and a second kind of agreement sits beside a click, not in its place.
ALTER TABLE testimonials ADD COLUMN evidence jsonb NOT NULL DEFAULT '[]'::jsonb
  CONSTRAINT testimonials_evidence_list CHECK (jsonb_typeof(evidence) = 'array');
UPDATE testimonials SET evidence =
  (CASE WHEN agreement IS NOT NULL THEN jsonb_build_array(agreement) ELSE '[]'::jsonb END)
  || (CASE WHEN withdrawal IS NOT NULL THEN jsonb_build_array(withdrawal || '{"kind": "withdrawal"}'::jsonb) ELSE '[]'::jsonb END);
ALTER TABLE testimonials DROP COLUMN agreement, DROP COLUMN withdrawal;
