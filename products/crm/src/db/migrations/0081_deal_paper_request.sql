-- Two columns the adversarial review of play 17 showed the paper record needs.
--
-- `request` is the exact body Fennec sent Corsac for this attempt, frozen the
-- first time it is sent. Corsac's Idempotency-Key compares the whole body, and
-- a retry that rebuilt it — a new effective date after midnight, a contact
-- corrected while the card said "preparing" — was refused as a different
-- request, failing the paper and orphaning the draft the first try had made.
-- A retry now resends these bytes, so the replay returns that draft.
--
-- `subject_override` is the purpose (or scope) line a rep rewrote on the deal
-- page. Corsac has no way to edit a box on a draft, so the line is changed by
-- drawing the draft again; `subject` keeps what was drawn, which is how "edited
-- before sending" stays measurable.
ALTER TABLE deal_papers
  ADD COLUMN request jsonb,
  ADD COLUMN subject_override text;
