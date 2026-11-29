-- Cape Calls — 0084: words to expect (Admin → AI).
--
-- A tenant's short list of words and names its calls often hold — the company's own name, its products, its clients —
-- sent with every transcription request as the vocabulary hint (`@codefox/shared/ai` `AdminTranscribeRequest`), which
-- Codefox Admin hands the model so they are spelled as written. In production the model heard "Cape AI" as "KPI" and
-- "Codefox" as "Kodafox".
--
-- Empty by default: every existing policy row keeps transcribing exactly as before until an admin adds words. Stored as
-- saved after `capVocabulary` (trimmed, repeats dropped, at most 40 terms of 40 characters), so what Admin → AI shows
-- is what is sent.

ALTER TABLE ai_policies ADD COLUMN vocabulary text[] NOT NULL DEFAULT '{}';
