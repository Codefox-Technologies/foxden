-- Cape Calls — 0073: the inbox's own retention (full review: database M6, the founder's ruling of 16 Oct 2026 that raw
-- webhook bodies are erased after 30 days; security I2's sweep for refused deliveries).
--
-- Every provider webhook body was kept for good — callers' and callees' numbers included — and nothing ever set
-- `raw_payloads.erased_at` (0005), which five readers already honour. `sweepInboxRetention` (`lib/inbox/retention.ts`,
-- on the engine's retention pass) now erases a webhook body 30 days after it arrived: the bytes and the headers go, a
-- sha256 of the bytes stays, the rest of the envelope (verification, URL, disposition) stays. A body whose receipt is
-- still pending keeps its bytes until it is applied, quarantined or refused. A refused unverified delivery (evidence
-- only since security I2) is deleted outright after the same 30 days, inbox row and payload together.
--
-- `observations` (the normalised facts) are engine state and are not touched here.

CREATE INDEX raw_payloads_unerased_webhook_idx ON raw_payloads (created_at) WHERE erased_at IS NULL AND kind = 'webhook';
CREATE INDEX observation_inbox_pending_raw_idx ON observation_inbox (raw_payload_ref) WHERE state = 'pending';
CREATE INDEX observation_inbox_unverified_age_idx ON observation_inbox (received_at) WHERE signature_verified = 'no';
