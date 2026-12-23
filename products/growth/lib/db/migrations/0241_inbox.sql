-- Listening and the one inbox, step 4 (listening's DESIGN 4.2): a team's notes on an inbox item, and the company's answers
-- to mentions. Replies are inert until the replies part arrives (step 6): nothing writes a row before then.

-- A team's note on an item: inside the company only, never sent.
CREATE TABLE inbox_notes (
  id          text PRIMARY KEY,                       -- inn_...
  mention_id  text NOT NULL REFERENCES mentions(id) ON DELETE CASCADE,
  body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  by_id       text REFERENCES users(id) ON DELETE SET NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inbox_notes_mention_idx ON inbox_notes (mention_id, at);

-- The company's answer to a mention: the proof of what went where, and what makes a retry safe (6.5).
CREATE TABLE replies (
  id                 text PRIMARY KEY,                -- rpl_...
  mention_id         text NOT NULL REFERENCES mentions(id) ON DELETE CASCADE,
  account_id         text NOT NULL REFERENCES social_accounts(id),
  route              text,                            -- the account's route at the first attempt: direct | service | fake
  text               text NOT NULL DEFAULT '',
  version            integer NOT NULL DEFAULT 1,      -- bumped on every change to the text or the account
  state              text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'waiting', 'queued', 'sending', 'sent', 'failed', 'unknown')),
  key                text,                            -- minted at release: a Bluesky TID, a Mastodon Idempotency-Key, Zernio's key
  stage              jsonb NOT NULL DEFAULT '{}',
  attempts           smallint NOT NULL DEFAULT 0,
  first_attempt_at   timestamptz,
  lease_until        timestamptz,
  next_attempt_at    timestamptz,
  remote_id          text,
  remote_url         text,
  sent_at            timestamptz,
  failure            text,                            -- a code from lib/social/words.ts, reused
  failure_detail     text,                            -- the network's words, trimmed, never a token
  created_by         text REFERENCES users(id) ON DELETE SET NULL,
  prepared_by_agent  boolean NOT NULL DEFAULT false,
  suggested_by_ai    boolean NOT NULL DEFAULT false,  -- the studio drafted its first words (6.7)
  asked_by           text REFERENCES users(id) ON DELETE SET NULL,
  asked_at           timestamptz,
  ask_note           text,
  asked_version      integer,
  sent_back_by       text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at       timestamptz,
  sent_back_reason   text,
  released_by        text REFERENCES users(id) ON DELETE SET NULL,
  released_at        timestamptz,
  released_via       text CHECK (released_via IN ('screen', 'tool')),
  resolved_by        text REFERENCES users(id) ON DELETE SET NULL,   -- "it is there" / "it is not there" on an unknown one
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX replies_mention_idx ON replies (mention_id, created_at);
CREATE INDEX replies_waiting_idx ON replies (asked_at) WHERE state = 'waiting';
CREATE INDEX replies_due_idx ON replies (next_attempt_at) WHERE state IN ('queued', 'sending');
-- At most one reply in flight per item: a second Reply while one is waiting or going is refused, never doubled.
CREATE UNIQUE INDEX replies_one_live ON replies (mention_id) WHERE state IN ('waiting', 'queued', 'sending');
