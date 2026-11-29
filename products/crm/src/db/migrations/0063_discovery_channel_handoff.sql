-- Pulse qualification now creates a pre-delivery Discovery channel. Preserve
-- every existing handoff identifier under its accurate name. (An internal
-- tenant data repair that followed is omitted from the public distribution;
-- the rename is a schema change every installation needs.)
ALTER TABLE "deals"
  RENAME COLUMN "pulse_workstream_id" TO "pulse_discovery_channel_id";
