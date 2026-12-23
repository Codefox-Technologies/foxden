-- Growth, 0013: two subject lines, tested. A draft may carry a second subject and how to test it (`subject_test`: the
-- subject, the share of the audience the test goes to, how long to wait, and whether Growth picks the better subject
-- by people who clicked or a person picks). When the send starts it is frozen with the rest (`frozen.subjectTest`).
--
-- The fan-out's last page splits the mailable recipients: a test share, half on each subject (`in_test`, `variant`),
-- and the rest, who wait. The campaign's `test_phase` says where the test stands: `testing` (the two halves go),
-- `waiting` (both have gone; the wait runs, or a person is to pick), `rest` (the better subject was chosen, `test_winner`,
-- and goes to everyone else, each of whose rows then records it as their variant). Pause and cancel work in every phase.
--
-- The rules over these columns are written once, in lib/campaigns/subject-test.ts.

ALTER TABLE campaigns
  ADD COLUMN subject_test jsonb,
  ADD COLUMN test_phase text CONSTRAINT campaigns_test_phase_check CHECK (test_phase IN ('testing', 'waiting', 'rest')),
  -- When the wait ends: the better subject is chosen then (or a person is asked to choose).
  ADD COLUMN test_decide_at timestamptz,
  ADD COLUMN test_winner text CONSTRAINT campaigns_test_winner_check CHECK (test_winner IN ('a', 'b')),
  ADD COLUMN test_decided_at timestamptz,
  -- A person who picked it; null when Growth chose by its rule.
  ADD COLUMN test_decided_by text REFERENCES users(id) ON DELETE SET NULL,
  -- How it was chosen: more people clicked it, a tie (subject A), no clicks at all (subject A), or a person.
  ADD COLUMN test_decision text CONSTRAINT campaigns_test_decision_check CHECK (test_decision IN ('clicks', 'tie', 'no_clicks', 'person'));

ALTER TABLE campaign_recipients
  -- The subject this recipient was sent: `a` (the campaign's own) or `b` (the second). Null for a campaign with one.
  ADD COLUMN variant text CONSTRAINT campaign_recipients_variant_check CHECK (variant IN ('a', 'b')),
  -- One of the test share, sent before the winner was known.
  ADD COLUMN in_test boolean NOT NULL DEFAULT false;
