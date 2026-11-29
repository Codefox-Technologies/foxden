-- Cape, 0098: the console's "Test my headset" files the same sound report as a call, with no call behind it.
--
-- Bastian, 18 Nov 2026: calls are clear on the recording and bad as he hears them live, so the fault sits between Twilio
-- and his ears (his browser, a USB hub, the headset). The console now runs a 20-second echo test with his real
-- microphone and the speaker he picked, and files what his browser measured, so each device he tries leaves a record.
-- A test has no interaction: `kind` says which a row is, and only a call has one. Additive: existing rows are calls.
ALTER TABLE call_audio_reports ALTER COLUMN interaction_id DROP NOT NULL;
ALTER TABLE call_audio_reports ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'call';
ALTER TABLE call_audio_reports DROP CONSTRAINT IF EXISTS call_audio_reports_kind_check;
ALTER TABLE call_audio_reports ADD CONSTRAINT call_audio_reports_kind_check
  CHECK ((kind = 'call' AND interaction_id IS NOT NULL) OR (kind = 'echo' AND interaction_id IS NULL));
