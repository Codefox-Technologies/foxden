-- The studio's drafts (lib/studio/drafts.ts): what the studio made, for one person.
--
-- A draft is saved the moment it is made and is seen only by the person it was made for (made_for), because it was
-- made from what that person may read; a manager does not see another's drafts. It becomes the team's only once used:
-- then the campaign or template it became is. It keeps the ids, titles, times and addresses of what it read, never
-- their text. `how` is 'ai' (drafted by the model) or 'quotes' (a skeleton of picked customer words, no AI); `made_via`
-- is how it was asked for: a person's click, a tool call (an agent's, or a person's own assistant's), or a routine.
CREATE TABLE studio_drafts (
  id text PRIMARY KEY,
  kind text NOT NULL DEFAULT 'email' CONSTRAINT studio_drafts_kind_check CHECK (kind IN ('email')),
  name text NOT NULL CONSTRAINT studio_drafts_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  made_for text NOT NULL REFERENCES users(id),
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  made_via text NOT NULL CONSTRAINT studio_drafts_made_via_check CHECK (made_via IN ('screen', 'tool', 'routine')),
  -- The routine that made it (its foreign key comes with the routines' table).
  routine_id text,
  how text NOT NULL CONSTRAINT studio_drafts_how_check CHECK (how IN ('ai', 'quotes')),
  brief text NOT NULL DEFAULT '' CONSTRAINT studio_drafts_brief_check CHECK (char_length(brief) <= 4000),
  -- { kind: 'campaign' | 'template', id } or NULL.
  start_from jsonb,
  -- An EmailDocument, read by checkDocument before it is stored.
  document jsonb NOT NULL,
  -- [{ subject, preview }], at most three.
  subjects jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The model's own words about what it made and why: plain text, at most 600 characters.
  explanation text NOT NULL DEFAULT '' CONSTRAINT studio_drafts_explanation_check CHECK (char_length(explanation) <= 600),
  -- Plain sentences Growth wrote (a link left out, a figure to check, an avoided word).
  notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{ material_id, kind, title, at, url }]: ids and titles only, never text.
  read jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{ material_id?, title?, why }]
  left_out jsonb NOT NULL DEFAULT '[]'::jsonb,
  voice_version integer,
  -- { model, tier, input_tokens, output_tokens, latency_ms, cost_micro_usd? }
  usage jsonb,
  -- The material and start it was drafted from, by id, so Draft again can ask the same.
  material_ids text[] NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'ready' CONSTRAINT studio_drafts_state_check CHECK (state IN ('ready', 'used', 'discarded')),
  -- { kind: 'campaign' | 'template', id }
  used_as jsonb,
  used_at timestamptz,
  discarded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT studio_drafts_used_check CHECK ((state = 'used') = (used_as IS NOT NULL))
);
CREATE INDEX studio_drafts_made_for_idx ON studio_drafts (made_for, state, created_at DESC);
CREATE INDEX studio_drafts_routine_idx ON studio_drafts (routine_id, created_at DESC) WHERE routine_id IS NOT NULL;
