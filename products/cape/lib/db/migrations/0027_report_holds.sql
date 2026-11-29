-- Cape Calls — 0027: Reports — a late change is held per call, not per slot;
-- a call that keeps failing backs off, is alerted once and can be quarantined
-- (stage 4a review fixes I1, I3, M2).
--
--  1. LF-3 moves from the slot to the derivation. 0026 held a *slot* whose
--     late change arrived more than 48 h after it ended, but the same call's
--     new facts were already stored and its other slots recomputed — so a
--     visit moved out of a held slot was counted twice (review 4a I1). Now
--     the whole call's change is held: its facts stay as published, its dirty
--     row carries `held_since` and the slots the change would touch
--     (`held_slots`), and nothing moves until an explicit restatement run
--     sets `release`. Facts and buckets always agree.
--  2. A call whose derivation fails retries with backoff (`next_attempt_at`),
--     is alerted once (`alerted_at`), and an operator can quarantine it
--     (`quarantined_at`, `scripts/reports-projector.ts`, access-logged). A
--     slot that fails to recompute backs off and is alerted the same way.
--     `report_cursor.alerted_at` limits the projector to one alert decision a
--     minute however many items fail (review 4a I3).
--  3. `report_slots.held_since` / `restate_run` go: nothing holds a slot now.
--     (Dropping `held_since` drops the CHECK and the partial index that named
--     it; the stale index comes back without it.) A slot held under 0026 —
--     none on any instance at the time of writing — becomes plainly stale and
--     is recomputed.

ALTER TABLE report_dirty
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN alerted_at timestamptz,
  ADD COLUMN held_since timestamptz,
  ADD COLUMN held_slots timestamptz[],
  ADD COLUMN release boolean NOT NULL DEFAULT false,
  ADD COLUMN quarantined_at timestamptz,
  ADD COLUMN quarantine_reason text,
  -- Explicit IS [NOT] NULL on both sides: a CHECK that evaluates to NULL passes.
  ADD CONSTRAINT report_dirty_held_slots CHECK ((held_since IS NULL) = (held_slots IS NULL)),
  ADD CONSTRAINT report_dirty_held_not_released CHECK (held_since IS NULL OR NOT release),
  ADD CONSTRAINT report_dirty_quarantine_reason CHECK ((quarantined_at IS NULL) = (quarantine_reason IS NULL));
-- Review 4a M2: the held count is read on every report; never a scan.
CREATE INDEX report_dirty_held_idx ON report_dirty (held_since) WHERE held_since IS NOT NULL;

ALTER TABLE report_slots
  DROP COLUMN held_since,
  DROP COLUMN restate_run,
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN last_error text,
  ADD COLUMN alerted_at timestamptz;
CREATE INDEX report_slots_stale_idx ON report_slots (slot_start) WHERE stale;

ALTER TABLE report_cursor ADD COLUMN alerted_at timestamptz;
