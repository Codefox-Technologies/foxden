-- Posts (lib/social/): what a person writes once, adapted per network, and where it went.
--
-- A post is the company's (owner_id NULL) or one person's own (owner_id set), never both: a post on a person's own
-- account is only ever published by that person. While a draft it names the accounts ticked; at release each becomes
-- a target, one row per account, which is the proof of what went where and what makes a retry safe: its own retry key,
-- the progress of a multi-step publish (`stage`), its state, the network's id and link, and its figures.
--
-- `version` is bumped on every change to what goes out or where (never on a draft's planned time), so a release from a
-- screen, or of an ask, goes only as it was seen. `frozen` holds the renditions as released.

CREATE TABLE posts (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  -- NULL: a company post; set: that person's own post.
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  text text NOT NULL DEFAULT '',
  -- { "<network>": { "text": "..." } }: a network's own version of the text.
  versions jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- { url, title, description, card_image, fetched_at, fetch: 'ok' | 'failed' }, or NULL.
  link jsonb,
  -- [{ image_id, alt }], in order: rows of the image library, never copies.
  media jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The ticked accounts while a draft; targets are made at release.
  account_ids text[] NOT NULL DEFAULT '{}',
  -- A draft's planned time; a scheduled post's time.
  publish_at timestamptz,
  state text NOT NULL DEFAULT 'draft' CONSTRAINT posts_state_check CHECK (state IN ('draft', 'waiting', 'scheduled', 'publishing', 'published', 'partly_published', 'failed')),
  version integer NOT NULL DEFAULT 1,
  -- The renditions per target, written at release.
  frozen jsonb,
  frozen_version integer,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  prepared_by_agent boolean NOT NULL DEFAULT false,
  -- An ask through a tool, waiting for a person: who, when, the time asked for (NULL: now), the note, the version.
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  asked_for timestamptz,
  ask_note text,
  asked_version integer,
  -- What the ask was before it (a draft, or a post published in part asking to publish again).
  asked_from text,
  sent_back_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at timestamptz,
  sent_back_reason text,
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  released_via text CONSTRAINT posts_released_via_check CHECK (released_via IN ('screen', 'tool')),
  released_by_agent boolean NOT NULL DEFAULT false,
  approved_by text REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  finished_at timestamptz,
  -- The last time a person asked for figures now (Read again: once every ten minutes per post).
  figures_asked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX posts_list_idx ON posts (updated_at DESC, id DESC);
CREATE INDEX posts_calendar_idx ON posts (publish_at) WHERE publish_at IS NOT NULL;
CREATE INDEX posts_due_idx ON posts (publish_at) WHERE state = 'scheduled';
CREATE INDEX posts_waiting_idx ON posts (asked_at) WHERE state = 'waiting';

-- One post going to one account.
CREATE TABLE post_targets (
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES social_accounts(id),
  position smallint NOT NULL,
  network text NOT NULL,
  -- The route of the first attempt: a retry under another route is blind.
  route text,
  state text NOT NULL DEFAULT 'queued' CONSTRAINT post_targets_state_check CHECK (state IN ('queued', 'publishing', 'published', 'failed', 'unknown', 'skipped')),
  -- The target's own retry key, minted at release.
  key text NOT NULL,
  -- A multi-step publish's progress: uploaded pictures, a container id.
  stage jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts smallint NOT NULL DEFAULT 0,
  first_attempt_at timestamptz,
  lease_until timestamptz,
  next_attempt_at timestamptz,
  -- Whether the last attempt's outcome was proven (false: sent, answer lost; ask the network before anything again).
  in_doubt boolean NOT NULL DEFAULT false,
  remote_id text,
  remote_url text,
  published_at timestamptz,
  -- A code from lib/social/words.ts, and the network's own words, trimmed, never a token.
  failure text,
  failure_detail text,
  resolved_by text REFERENCES users(id) ON DELETE SET NULL,
  figures jsonb,
  figures_read_at timestamptz,
  figures_next_at timestamptz,
  figures_error text,
  figures_error_at timestamptz,
  PRIMARY KEY (post_id, account_id)
);
CREATE INDEX post_targets_due_idx ON post_targets (next_attempt_at) WHERE state IN ('queued', 'publishing');
CREATE INDEX post_targets_account_published_idx ON post_targets (account_id, published_at) WHERE state = 'published';
CREATE INDEX post_targets_figures_idx ON post_targets (figures_next_at) WHERE state = 'published';

-- Instagram's pictures at a public address Meta can fetch, for 48 hours (lib/social/pictures.ts): the name is random.
CREATE TABLE social_renditions (
  name text PRIMARY KEY,
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES social_accounts(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX social_renditions_created_idx ON social_renditions (created_at);
