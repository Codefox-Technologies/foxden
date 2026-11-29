-- 0032_seed_audio_llm_routing: route the two audio tiers to the models the
-- products pinned, now that the products no longer name them.
--
-- Since 21 Oct 2026 `/api/llm/transcribe` and `/api/llm/speak` (contract v2)
-- carry no model: Admin resolves `(app, 'transcribe')` and `(app, 'speak')`
-- through this table (`modules/llm/audio-routing.ts`), as `/complete` does for
-- the chat tiers, and the console's Usage page edits them. These rows keep
-- production exactly where it was:
--
--  - cape   transcribe -> whisper-large-v3-turbo        (Cape's TRANSCRIBE_MODEL)
--  - cape   speak      -> canopylabs/orpheus-v1-english (Cape's TTS_MODEL)
--  - fennec transcribe -> whisper-large-v3-turbo        (Fennec's CALL_STT_MODEL default)
--
-- Every other app falls back to `defaultAudioRouting`, which names the same two
-- models — the only transcription and speech models pricing.ts prices — so a
-- row is needed only where a product's behaviour must survive a later change
-- to that default.
--
-- `max_output_tokens` is NOT NULL and unused by an audio tier (billed by audio
-- length or characters): 1, as `AUDIO_ROUTE_MAX_OUTPUT_TOKENS`. The `transcribe`
-- and `speak` labels exist since 0029 / 0030, each committed in its own
-- transaction before this one runs.
--
-- ON CONFLICT DO NOTHING on (app, tier): an operator's choice made in the
-- console before this runs wins. Data-only, additive, idempotent. Never edit
-- an applied migration.

INSERT INTO llm_routing_policy (id, app, tier, model, max_output_tokens) VALUES
  ('lrp_seed_cape_transcribe',   'cape',   'transcribe', 'whisper-large-v3-turbo',        1),
  ('lrp_seed_cape_speak',        'cape',   'speak',      'canopylabs/orpheus-v1-english', 1),
  ('lrp_seed_fennec_transcribe', 'fennec', 'transcribe', 'whisper-large-v3-turbo',        1)
ON CONFLICT (app, tier) DO NOTHING;
