-- Listening's step 11 (listening's DESIGN 6.7, STEPS step 11): an answer the studio suggests.
--
-- The studio's caps gain the kind 'reply' (20 an hour, 100 a day per person, lib/studio/words.ts): a suggested answer
-- is one model call the asker is metered for, as a draft or a picture is.
-- The check names every kind the round's studio counts, 'helper' (0149, studio everywhere) among them, so it is right
-- before and after the round's branches meet: redefining it without one would refuse that kind's every call.
ALTER TABLE studio_ai_calls DROP CONSTRAINT studio_ai_calls_kind_check;
ALTER TABLE studio_ai_calls ADD CONSTRAINT studio_ai_calls_kind_check CHECK (kind IN ('draft', 'subjects', 'picture', 'helper', 'reply'));

-- request_id: the caller's own id for one ask (a screen's press, a tool's request_id), so the same ask sent again finds
-- the answer the first made instead of asking the model, and billing, twice.
-- ai_notes: what the studio's guard took out of the suggestion and why ("A sentence with a web address ... was taken
-- out"), said beside it until a person sends or deletes it. Never the author's words or name.
ALTER TABLE replies ADD COLUMN request_id text CONSTRAINT replies_request_id_check CHECK (request_id IS NULL OR char_length(request_id) BETWEEN 1 AND 120);
ALTER TABLE replies ADD COLUMN ai_notes text[] NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX replies_request_idx ON replies (created_by, request_id) WHERE request_id IS NOT NULL;
