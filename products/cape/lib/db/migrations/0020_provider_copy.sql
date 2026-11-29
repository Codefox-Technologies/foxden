-- Cape Calls — 0020: the provider's copy of a recording (Telnyx slice 7; DR §6 question 8).
--
-- Telnyx keeps every recording for a year by default; Cape keeps its own,
-- imported and verified copy under its own retention (0014). With
-- CAPE_PROVIDER_RECORDING_DELETE=after-import (off by default, pending the
-- founder's ruling) the worker deletes the provider's copy once ours is
-- verified, and records it here. NULL = the provider still holds it (or never
-- did); the time = the provider answered the delete (204) or no longer had it
-- (404). Nothing else changes: the segment's own row, hash and audio are untouched.

ALTER TABLE recording_segments ADD COLUMN provider_deleted_at timestamptz;
