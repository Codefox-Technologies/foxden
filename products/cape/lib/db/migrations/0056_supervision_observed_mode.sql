-- Cape Calls — 0056: stage 5e re-review (13 Oct 2026), N2. An observed mode is a fact.
--
-- 0055 put the one-coach index over the mode asked OR the mode the provider proved (`applied_mode`). But recording an
-- observation — a Barge Telnyx applied late, or a change Telnyx made on its own — must never be refused: when another
-- lead held the call's coaching place, the UPDATE to `applied_mode = 'barge'` violated the index, the decision rolled
-- back, and the lead was neither recorded nor muted. The index goes back to what Cape ASKS for; the engine's own rule
-- (`coachTaken`) still counts proven modes and changes still in flight before it allows a whisper or barge, and the
-- fail-safe mute that follows an observation restores the rule. 0055 is left as applied (it may be on dev databases).

DROP INDEX supervisions_one_coach_per_call_idx;
CREATE UNIQUE INDEX supervisions_one_coach_per_call_idx ON supervisions (interaction_id) WHERE ended_at IS NULL AND mode IN ('whisper', 'barge');
