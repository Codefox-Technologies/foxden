-- Cape, 0097: what the agent's browser measured of a call's sound (CC-44).
--
-- Bastian, 17 Nov 2026: he hears callees faintly and late, and everything measured at Twilio is clean (no loss, the
-- callee's voice reaching his browser at a normal level). What is left is his PC, and nothing recorded it. At a call's
-- end the console files one report here (`POST /api/agent/audio-report`, built by `app/console/softphone/quality.ts`):
-- the microphone and sound output it used, the received audio's level, jitter buffer and playout delay, the sent level,
-- and the network path. One row per console that was on the call (a re-attach files another); the route refuses a
-- report over 16 KB. Additive: one new table.
CREATE TABLE IF NOT EXISTS call_audio_reports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS call_audio_reports_call ON call_audio_reports (interaction_id, created_at DESC);
