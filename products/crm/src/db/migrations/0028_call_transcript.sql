-- CloudTalk AI Conversation Intelligence transcripts. The webhook carries a
-- `transcript_url` (already stored on transcript_url); the outbox worker fetches
-- the text from it best-effort (job `call.fetch_transcript`) and stores it here.
-- Kept separate from ai_notes/ai_summary (those are the short feed body; this is
-- the full transcript, surfaced as an expandable block, not in the timeline).
ALTER TABLE calls ADD COLUMN IF NOT EXISTS transcript text;
