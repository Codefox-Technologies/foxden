-- Round B's foundation: the studio's caps count three more kinds of model call, each a round B area's (lib/studio/words.ts,
-- STUDIO_CAPS): a survey's summary (B4, 20 a day a person), an outreach email's first line (B6, 300 an hour and 1,000 a
-- day) and the sorting of an outreach reply (B6, 500 a day). Widened once here, so neither area redefines this check.
-- It names every kind the studio counts, 'helper' (0149) and 'reply' (0248) among them: a later file that must change
-- it restates every value below (`lib/areas/migrations.ts`).
ALTER TABLE studio_ai_calls DROP CONSTRAINT studio_ai_calls_kind_check;
ALTER TABLE studio_ai_calls
  ADD CONSTRAINT studio_ai_calls_kind_check CHECK (kind IN ('draft', 'subjects', 'picture', 'helper', 'reply', 'summary', 'outreach_line', 'reply_sort'));
