-- Library, 0032: proposals (phase 3; design §6.7; products/library/docs/proposals.md). A suggested change
-- to a doc, held apart from the live doc: its own base version and its own text, reviewed change by change.
-- Self-contained: it references pages, versions' numbers (never their rows: a move without its history
-- deletes versions, and supersedes the proposals on them) and users.
--
-- 1. **`proposals`.** One row per suggestion:
--    - its page, the version it was made on (`base_version`), who made it, and where from: `suggest` (a
--      person's draft in the editor's suggest mode, revised as they type, one open draft per person per page)
--      or `mcp` (a whole doc an AI proposed, never revised; its MCP session kept beside it);
--    - its status: `open`, then `accepted`, `partly-accepted` or `rejected` once every change is decided,
--      `withdrawn` by its proposer, or `superseded` (a move without its history left its base behind);
--    - its text (the whole proposed doc) and note, and whether the text holds a credential (§16.4);
--    - who closed it and when, and the last version an acceptance made;
--    - an MCP proposal's idempotency key and request hash: a retry answers the first proposal.
--    With `LIBRARY_CLOSED_PROPOSAL_DAYS` set, a closed proposal's text is removed (`text_removed_at`) and its
--    record kept.
-- 2. **`proposal_changes`.** Each change is a run of the base's top-level blocks (`base_from` to `base_to`,
--    empty for an insertion) and what the proposal puts there, as markdown on both sides, with the SHA-256 of
--    what a reviewer is shown (`hash`): a change revised after a reviewer looked no longer has the hash they
--    accepted. Where it sits in a live doc is found by fingerprints of its base blocks and their neighbours
--    (`prints`, `before_print`, `after_print`; lib/proposals/place.ts), never by a guess, and `preview` is the
--    short word diff drawn beside it. Each is decided once: accepted (with how a conflict was settled), or
--    rejected, by a page's editor.

CREATE TABLE proposals (
  id                  text PRIMARY KEY,                                   -- prp_
  organisation_id     text NOT NULL,
  page_id             text NOT NULL,
  base_version        integer NOT NULL CHECK (base_version >= 1),
  proposer_id         text NOT NULL,
  source              text NOT NULL CHECK (source IN ('suggest','mcp')),
  mcp_session_id      text CHECK (length(mcp_session_id) BETWEEN 1 AND 200),
  status              text NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open','accepted','partly-accepted','rejected','withdrawn','superseded')),
  markdown            text,
  note                text CHECK (length(note) BETWEEN 1 AND 2000),
  credential_flagged  boolean NOT NULL DEFAULT false,
  decided_by          text,
  decided_at          timestamptz,
  decided_version     integer CHECK (decided_version >= 1),
  idempotency_key     text CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  request_hash        text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  text_removed_at     timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, proposer_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, decided_by) REFERENCES users (organisation_id, id),
  CONSTRAINT proposals_closed_when CHECK ((status = 'open') = (decided_at IS NULL)),
  CONSTRAINT proposals_text_or_removed CHECK ((markdown IS NULL) = (text_removed_at IS NOT NULL)),
  CONSTRAINT proposals_text_removed_closed CHECK (text_removed_at IS NULL OR status <> 'open'),
  CONSTRAINT proposals_key_and_hash CHECK ((idempotency_key IS NULL) = (request_hash IS NULL)),
  CONSTRAINT proposals_mcp_keyed CHECK (source <> 'mcp' OR idempotency_key IS NOT NULL)
);
CREATE INDEX proposals_page_idx ON proposals (organisation_id, page_id, status);
CREATE UNIQUE INDEX proposals_key_idx ON proposals (organisation_id, proposer_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
-- One draft per person per page: a person's open suggestion from the editor.
CREATE UNIQUE INDEX proposals_one_draft_idx ON proposals (page_id, proposer_id) WHERE source = 'suggest' AND status = 'open';
-- What the closed-text sweep reads.
CREATE INDEX proposals_closed_idx ON proposals (decided_at) WHERE status <> 'open' AND text_removed_at IS NULL;

CREATE TABLE proposal_changes (
  organisation_id     text NOT NULL,
  proposal_id         text NOT NULL,
  number              integer NOT NULL CHECK (number >= 1),
  base_from           integer NOT NULL CHECK (base_from >= 0),
  base_to             integer NOT NULL,
  base_markdown       text,
  proposed_markdown   text,
  hash                text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  prints              text[] NOT NULL DEFAULT '{}',
  before_print        text,
  after_print         text,
  preview             jsonb,
  decision            text CHECK (decision IN ('accepted','rejected')),
  resolution          text CHECK (resolution IN ('suggestion','page','edit')),
  decided_by          text,
  decided_at          timestamptz,
  applied_version     integer CHECK (applied_version >= 1),
  PRIMARY KEY (proposal_id, number),
  FOREIGN KEY (organisation_id, proposal_id) REFERENCES proposals (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, decided_by) REFERENCES users (organisation_id, id),
  CONSTRAINT proposal_changes_range CHECK (base_to >= base_from),
  CONSTRAINT proposal_changes_decided_when CHECK ((decision IS NULL) = (decided_at IS NULL) AND (decision IS NULL) = (decided_by IS NULL)),
  CONSTRAINT proposal_changes_resolution_decided CHECK (resolution IS NULL OR decision IS NOT NULL),
  CONSTRAINT proposal_changes_applied_accepted CHECK (applied_version IS NULL OR decision = 'accepted')
);
