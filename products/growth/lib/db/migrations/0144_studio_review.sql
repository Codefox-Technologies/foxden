-- The studio review's fixes (findings 8, 9 and 13): a draft or a picture is never made, or billed, twice for one ask,
-- and each person's drafting, subject lines and pictures are capped by what is stored, not by what one process counts.
--
-- request_id: the caller's own id for one ask (a screen's attempt, a tool's request_id, a routine's run), kept so the
-- same ask sent again (after a timeout, or a second press) finds what the first made instead of making another. The
-- same id goes to Foxden Admin's gateway, which answers a repeat from what it already did.
ALTER TABLE studio_drafts ADD COLUMN request_id text CONSTRAINT studio_drafts_request_id_check CHECK (request_id IS NULL OR char_length(request_id) BETWEEN 1 AND 120);
CREATE UNIQUE INDEX studio_drafts_request_idx ON studio_drafts (made_for, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE images ADD COLUMN ai_request_id text CONSTRAINT images_ai_request_id_check CHECK (ai_request_id IS NULL OR char_length(ai_request_id) BETWEEN 1 AND 120);
CREATE UNIQUE INDEX images_ai_request_idx ON images (created_by, ai_request_id) WHERE ai_request_id IS NOT NULL;

-- One row per call the studio asks of a model for a person (or an agent, or a routine's owner): what the caps count.
-- An ask sent again with its request id counts once. Kept two days (housekeeping), long enough for the day's cap.
CREATE TABLE studio_ai_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  person_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT studio_ai_calls_kind_check CHECK (kind IN ('draft', 'subjects', 'picture')),
  request_id text CONSTRAINT studio_ai_calls_request_id_check CHECK (request_id IS NULL OR char_length(request_id) BETWEEN 1 AND 120),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX studio_ai_calls_person_idx ON studio_ai_calls (person_id, kind, at DESC);
CREATE UNIQUE INDEX studio_ai_calls_request_idx ON studio_ai_calls (person_id, kind, request_id) WHERE request_id IS NOT NULL;
