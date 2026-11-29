-- Cape Calls — 0058: Groq Whisper is the live speech-to-text route (founder, 14 Oct 2026: D17 dropped).
--
-- Call audio may now go to Groq in the US for transcripts. A policy saved from here on pins Groq unless a route is
-- named; ElevenLabs (EU) stays available as a route a tenant can be pinned to. A tenant with transcription off was
-- pinned to ElevenLabs only because it was the default, and has nothing queued on that pin, so it moves to Groq. A
-- tenant transcribing today keeps its pin: a route is never changed under a running policy.

ALTER TABLE ai_policies ALTER COLUMN stt_route SET DEFAULT 'groq-whisper-large-v3-turbo';

UPDATE ai_policies SET stt_route = 'groq-whisper-large-v3-turbo' WHERE stt_route = 'elevenlabs-scribe-v2' AND NOT transcribe;
