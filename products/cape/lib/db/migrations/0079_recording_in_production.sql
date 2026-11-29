-- Cape Calls — 0079: conversation recording in production, and the recording notice.
--
-- Until now a conversation was recorded only under E4's experiment switch (`CAPE_M0_RECORDING_EXPERIMENT=b`), which a
-- production box may never set — so no production call was ever recorded, whatever Admin → Recording said (the first
-- live call, 20 Oct 2026, int_hXfZwh7UXmCYFrqz: no recording, no transcript, no summary). RP-1 (`05` v3 §5): a
-- recording profile with no `evidence_ref` is `unknown`, `unknown` behaves as `no`, and nothing is recorded under it.
-- This records gate G4's evidence on profile B — the customer's own call leg on two channels — per driver and per
-- topology (RP-4: at least 30 real calls a cell, the customer on channel 1 on every one), and from now on the engine
-- records a call iff the recording policy says so (`lib/recording/capture.ts`, which declares the same rows).
--
--  1. `twilio-b-customer-leg`, inbound-main-customer: 61/61 in the M0 gate verdicts (28 Sep 2026) and 39/39 in the
--     Twilio-parity harness runs (14–15 Oct); outbound-main-customer: 9/9 in the Twilio-parity harness (14 Oct) — fewer
--     than RP-4's 30, accepted for Twilio outbound by the founder's ruling of 20 Oct 2026.
--  2. `telnyx-b-customer-leg`, inbound-main-customer (296/296, 7–17 Oct) and outbound-main-customer (36/36, 10–16 Oct).
--     The rows are inserted where the experiment never ran (every production database) and given their evidence where
--     it did (the spike's, which declared them with none). Every other column of an existing row is left as it is.
--
--  3. The recording notice comes back as a setting (0015 dropped it under the founder's ruling of 28 Sep 2026, which
--     was about outbound sales calls): `notice`, on by default, speaks `notice_text` (null = the product's default
--     wording) to an inbound caller just before the queue join, while the call will be recorded. Outbound calls carry
--     none.

INSERT INTO recording_profiles (id, driver, label, topologies, declared_channels, channel_identity, captures_hold,
  pausable, stoppable, capture_stop_mechanism, start_boundary, processing_region, evidence_ref)
VALUES
  ('twilio-b-customer-leg', 'twilio', 'B — customer-leg two-channel', ARRAY['inbound-main-customer', 'outbound-main-customer'], 2, 'guaranteed', 'unknown',
   'yes', 'yes', 'stop', 'join', 'us1',
   'inbound-main-customer: customer on channel 1 in 100/100 real Twilio calls — M0 gate G4, 28 Sep 2026 (61/61; harness runs/2026-09-28.jsonl, scripts/m0-gates.ts) and harness 14–15 Oct 2026 (39/39, e.g. int_yQ7mVmNrJInXblbL); outbound-main-customer: 9/9, tw-parity harness 14 Oct 2026 (8 E4 customer-on-channel-1, e.g. dial-answer int_3AhQQMUpUu9JfHHx; 1 dial-machine with the agent on channel 2 only) — founder ruling 2026-10-20: 9/9 accepted for Twilio outbound.'),
  ('telnyx-b-customer-leg', 'telnyx', 'B — customer-leg two-channel (TeXML)', ARRAY['inbound-main-customer', 'outbound-main-customer'], 2, 'guaranteed', 'unknown',
   'yes', 'yes', 'stop', 'join', NULL,
   'inbound-main-customer: customer on channel 1 in 296/296 real Telnyx calls, harness 7–17 Oct 2026 (E8, runs/2026-10-07.jsonl, e.g. int_TLsl42bmY0NxVgez); outbound-main-customer: 36/36, harness 10–16 Oct 2026 (29 E4 customer-on-channel-1, e.g. dial-answer int_QmqIzYeKLOFMTWkd; 7 dial-machine with the agent on channel 2 only).')
ON CONFLICT (id) DO UPDATE SET topologies = EXCLUDED.topologies, evidence_ref = EXCLUDED.evidence_ref;

ALTER TABLE recording_policies ADD COLUMN notice boolean NOT NULL DEFAULT true;
ALTER TABLE recording_policies ADD COLUMN notice_text text;
ALTER TABLE recording_policies ADD CONSTRAINT recording_policies_notice_text_bounded
  CHECK (notice_text IS NULL OR char_length(notice_text) BETWEEN 1 AND 400);
