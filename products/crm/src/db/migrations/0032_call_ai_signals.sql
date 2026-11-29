-- Structured signals extracted from a connected call's transcript — the AI
-- layer's "also use the transcripts" half (summaries are already used directly).
-- JSONB, nullable: populated by the outbox worker (job `call.extract_signals`)
-- only when CALL_SIGNAL_EXTRACTION is enabled, null on every call otherwise.
-- Fed into deal predictions as the latest call's signals.
ALTER TABLE calls ADD COLUMN ai_signals jsonb;
