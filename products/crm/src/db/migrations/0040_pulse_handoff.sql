-- 0040_pulse_handoff: record the Fennec → Pulse delivery handoff on the deal.
-- When a deal goes CLOSED-WON, the outbox worker POSTs it to Pulse (which
-- provisions the delivery organisation) and stores the resulting Pulse org id
-- + timestamp here. `pulse_org_id` set means "already handed off": the worker
-- won't re-emit, and the deal page shows the link into Pulse.
--
-- Additive, both nullable. Never edit an applied migration; add a new file.

ALTER TABLE deals
  ADD COLUMN pulse_org_id text,
  ADD COLUMN pulse_handoff_at timestamptz;
