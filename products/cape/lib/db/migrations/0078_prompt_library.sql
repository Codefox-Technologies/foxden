-- Cape Calls — 0078: caller prompts as a per-tenant library, and what each prompt sounds like (20 Oct 2026).
--
-- Until now every spoken thing was text on the number (`closed_message`, `no_agents_message`, `timeout_message`, the
-- menu's `prompt` and the open/closed template's `openMessage` in `menu_settings`), read by the carrier's own TTS.
-- A prompt is now a row of its own, so one prompt can serve several numbers and a later call-flow builder can point at
-- the same ids with no data migration:
--
--  - `prompts`: a name, the words (always kept: they are what the carrier says when there is no audio to play, so a
--    call is never silent), a source — `carrier` (the carrier's TTS of the words), `ai` (the words in a chosen AI voice)
--    or `upload` (an operator's recording) — the AI voice, and the audio each non-carrier source plays. The AI and the
--    upload audio are kept in separate columns, so switching source and back loses nothing.
--  - `prompt_audio`: one stored file (in STORAGE_DIR, content-addressed and never rewritten). AI audio carries its
--    cache key — the model, voice and words hashed — so the same words in the same voice are generated once per tenant.
--  - `number_prompts`: which prompt a number plays in each of its slots. A slot without a row falls back to the number's
--    old text columns and then to the product's default wording (`lib/prompts/spoken.ts`), so those columns keep
--    working and nothing here is needed for a call to be answered.
--
-- Existing text is copied into the library below: each number's non-blank message becomes a `carrier` prompt (what it
-- already was) linked to that number's slot. The ids are derived from the number and slot, so the copy is stable.
-- Nothing is deleted or rewritten on `numbers`.

CREATE TABLE prompt_audio (
  id text PRIMARY KEY, -- pau_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  cache_key text,
  model text,
  voice text,
  sha256 text NOT NULL,
  storage_key text NOT NULL,
  content_type text NOT NULL,
  bytes integer NOT NULL,
  duration_ms integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prompt_audio_kind_known CHECK (kind IN ('ai', 'upload')),
  CONSTRAINT prompt_audio_ai_keyed CHECK ((kind = 'ai') = (cache_key IS NOT NULL AND model IS NOT NULL AND voice IS NOT NULL)),
  CONSTRAINT prompt_audio_sha256_shape CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT prompt_audio_storage_key_shape CHECK (storage_key ~ '^prompts/[0-9a-f]{64}\.(wav|mp3)$'),
  CONSTRAINT prompt_audio_content_type_known CHECK (content_type IN ('audio/wav', 'audio/mpeg')),
  CONSTRAINT prompt_audio_bytes_bounded CHECK (bytes BETWEEN 1 AND 10000000),
  CONSTRAINT prompt_audio_duration_bounded CHECK (duration_ms BETWEEN 1 AND 60000)
);
CREATE UNIQUE INDEX prompt_audio_cache_idx ON prompt_audio (tenant_id, cache_key) WHERE cache_key IS NOT NULL;

CREATE TABLE prompts (
  id text PRIMARY KEY, -- prm_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name text NOT NULL,
  text text NOT NULL,
  source text NOT NULL DEFAULT 'carrier',
  voice text,
  ai_audio_id text REFERENCES prompt_audio(id) ON DELETE RESTRICT,
  upload_audio_id text REFERENCES prompt_audio(id) ON DELETE RESTRICT,
  -- Why the AI audio for the current words and voice could not be made (a code, never a vendor body); null otherwise.
  ai_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prompts_name_bounded CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT prompts_text_bounded CHECK (char_length(btrim(text)) BETWEEN 1 AND 400),
  CONSTRAINT prompts_source_known CHECK (source IN ('carrier', 'ai', 'upload')),
  CONSTRAINT prompts_voice_shape CHECK (voice IS NULL OR voice ~ '^[a-z]{1,40}$'),
  CONSTRAINT prompts_ai_has_voice CHECK (source <> 'ai' OR voice IS NOT NULL),
  CONSTRAINT prompts_ai_error_bounded CHECK (ai_error IS NULL OR char_length(ai_error) BETWEEN 1 AND 80)
);
CREATE INDEX prompts_tenant_idx ON prompts (tenant_id, name);

CREATE TABLE number_prompts (
  number_id text NOT NULL REFERENCES numbers(id) ON DELETE CASCADE,
  slot text NOT NULL,
  prompt_id text NOT NULL REFERENCES prompts(id) ON DELETE RESTRICT,
  PRIMARY KEY (number_id, slot),
  CONSTRAINT number_prompts_slot_known CHECK (slot IN ('welcome', 'menu', 'closed', 'no_agents', 'timeout', 'voicemail'))
);
CREATE INDEX number_prompts_prompt_idx ON number_prompts (prompt_id);

-- The copy: one carrier prompt per non-blank message, named after the number's label and the slot.
WITH texts AS (
  SELECT n.id AS number_id, n.tenant_id, n.label, s.slot, s.title, left(btrim(s.body), 400) AS body
  FROM numbers n
  CROSS JOIN LATERAL (VALUES
    ('closed', 'closed', n.closed_message),
    ('no_agents', 'nobody available', n.no_agents_message),
    ('timeout', 'long wait', n.timeout_message),
    ('menu', 'menu', CASE WHEN n.menu_template = 'menu' THEN n.menu_settings->>'prompt' END),
    ('welcome', 'welcome', CASE WHEN n.menu_template = 'open-closed' THEN n.menu_settings->>'openMessage' END)
  ) AS s(slot, title, body)
  WHERE s.body IS NOT NULL AND btrim(s.body) <> ''
), copied AS (
  INSERT INTO prompts (id, tenant_id, name, text, source)
  SELECT 'prm_' || substr(md5(number_id || ':' || slot), 1, 16), tenant_id, left(btrim(label), 60) || ': ' || title, body, 'carrier'
  FROM texts
  RETURNING id
)
INSERT INTO number_prompts (number_id, slot, prompt_id)
SELECT t.number_id, t.slot, 'prm_' || substr(md5(t.number_id || ':' || t.slot), 1, 16)
FROM texts t JOIN copied c ON c.id = 'prm_' || substr(md5(t.number_id || ':' || t.slot), 1, 16);
