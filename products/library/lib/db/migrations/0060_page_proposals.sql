-- Library, 0060: proposed pages (build phase release 3, item 6; design §6.7, §8.3; lib/proposals/new-page.ts). Where a
-- space's type lets AI only suggest, an AI's new doc waits here as a proposed page until a person accepts it into the
-- tree, or declines it. Self-contained: one new table, referencing spaces and users; nothing existing changes.
--
-- A proposed page is not a page: it is in no tree, no search, no graph and no link until it is accepted, so nothing
-- that reads pages has to learn to leave it out. Accepting makes the page and its first version at once, the version
-- carrying the proposer's MCP session (`mcp_session_id`), so reverting that session trashes the page as it would one
-- the AI made itself. Declining makes nothing.
--
-- - Its place: the space, the page it is to go under (`parent_id`, checked again when it is accepted; a parent gone by
--   then puts it at the top of the space, so it has no foreign key) and its title.
-- - `page_key`: the key the page is to have (0047's rule). It reserves nothing: a live page may take the key meanwhile,
--   and accepting then makes the page without it. The proposer's next keyed save of the same key in the same space,
--   while this one waits, supersedes it (`superseded`), so a reviewer sees only the newest.
-- - Its text exists exactly while it waits: accepting moves it into the page's first version, and declining,
--   withdrawing or superseding drops it, so a closed one holds no text.
-- - An AI's idempotency key and request hash: a retry answers the first proposal, and the same key on another request
--   is refused.

CREATE TABLE page_proposals (
  id                  text PRIMARY KEY,                                   -- ppr_
  organisation_id     text NOT NULL,
  space_id            text NOT NULL,
  parent_id           text,
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  page_key            text CHECK (page_key IS NULL OR page_key ~ '^[a-z0-9._:/-]{1,100}$'),
  markdown            text,
  note                text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
  proposer_id         text NOT NULL,
  mcp_session_id      text CHECK (mcp_session_id IS NULL OR length(mcp_session_id) BETWEEN 1 AND 200),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected','withdrawn','superseded')),
  credential_flagged  boolean NOT NULL DEFAULT false,
  idempotency_key     text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  request_hash        text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  decided_by          text,
  decided_at          timestamptz,
  -- The page accepting made: an id, kept after the page is gone for good, so no foreign key.
  page_id             text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, proposer_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, decided_by) REFERENCES users (organisation_id, id),
  -- Each is written for NULL on purpose: status is never NULL, so each side is true or false.
  CONSTRAINT page_proposals_closed_when CHECK ((status = 'open') = (decided_at IS NULL)),
  CONSTRAINT page_proposals_text_while_open CHECK ((status = 'open') = (markdown IS NOT NULL)),
  CONSTRAINT page_proposals_accepted_page CHECK ((status = 'accepted') = (page_id IS NOT NULL))
);
CREATE UNIQUE INDEX page_proposals_key_idx ON page_proposals (organisation_id, proposer_id, idempotency_key);
-- What a space's screen lists, and what a keyed save supersedes.
CREATE INDEX page_proposals_open_idx ON page_proposals (space_id, created_at) WHERE status = 'open';
CREATE INDEX page_proposals_open_key_idx ON page_proposals (space_id, proposer_id, page_key) WHERE status = 'open' AND page_key IS NOT NULL;
