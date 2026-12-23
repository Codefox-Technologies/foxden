-- 0055_llm_kept_answers: a picture or a draft is never billed twice, and pictures have their own off switch.
--
-- 1. `llm_kept_answers`. A product that asks the gateway again for the same work (a retry, or a caller that waited
-- out its own timeout) sends the same request id. Until now Admin refused the repeat with 409 `duplicate_request`
-- while the first call went on, finished and was billed, so the caller asked again under a new id and paid twice.
-- `/api/llm/complete` and `/api/llm/image` now keep the answer they sent (the JSON body as sent: a completion's
-- text, or a picture's PNG as base64, or the failure's code) with the HTTP status it went with, and answer a repeat
-- of the same `(app, request_id)` with it, with no second vendor call and no second `llm_usage` row.
--
-- An answer is kept 30 minutes only to answer a repeat of the same request, and is then deleted: every write deletes
-- the rows older than that, and a read never answers from one. It is never read for anything else, never shown, never
-- logged, and holds no prompt. The primary key is `(app, request_id)`, the same scope as `llm_usage`'s unique index
-- (0005), so one app can never be answered another app's work.
--
-- 2. `llm_app_limits.images_enabled`. Pictures are switched on and off per app on their own, beside the app's AI
-- switch (`enabled`): off refuses `/api/llm/image` with 403 `images_disabled` and leaves the app's chat alone. On by
-- default, so no app changes on the day this runs; an app with no row is on, as `limits.ts` resolves it.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE IF NOT EXISTS llm_kept_answers (
  app app_id NOT NULL,
  request_id text NOT NULL,
  status integer NOT NULL,
  answer text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, request_id)
);
CREATE INDEX IF NOT EXISTS llm_kept_answers_created_idx ON llm_kept_answers (created_at);

ALTER TABLE llm_app_limits ADD COLUMN IF NOT EXISTS images_enabled boolean NOT NULL DEFAULT true;
