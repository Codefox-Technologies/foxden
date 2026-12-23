-- 0057_llm_kept_answers_asked: an answer is kept only when its caller asks, only for that person, and briefly.
--
-- 0055 kept every answer `/api/llm/complete` and `/api/llm/image` sent, for every app, to answer a repeat of the same
-- request id. Only Growth's studio ever repeats one (a draft, a subject line or a picture asked again after a timeout
-- or a second press), so every other app's answers (meeting and call summaries, Ask answers, support replies) were
-- copied here and never read. From now on an answer is kept only when the request asks for it (`keepForRepeat`, sent
-- by Growth's studio calls alone), only when it is final (a success or a refusal: never a timeout, an outage or a busy
-- vendor), and it answers a repeat only from the same app, request id and person:
--
-- `external_user_id`: the product's own user id the call was made for (null for a call that named none), matched
-- with the app and the request id before a kept answer is replayed (`modules/llm/kept-answers.ts`).
--
-- Every answer kept under 0055's rule is deleted here: none was asked for. Kept answers answer for 25 minutes and
-- Admin's own sweep deletes them every five, so none is held past 30 minutes.
--
-- Never edit an applied migration; add a new file instead.

ALTER TABLE llm_kept_answers ADD COLUMN IF NOT EXISTS external_user_id text;
DELETE FROM llm_kept_answers;
