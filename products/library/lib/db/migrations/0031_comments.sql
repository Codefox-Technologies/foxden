-- Library, 0031: comments and mentions (design §6.8, §9, §16.4; products/library/docs/comments.md).
-- Self-contained: it references pages and users, and nothing another phase 3 stream adds.
--
-- 1. **`comment_threads`.** One row per thread, always on one page. Its anchor is one of four kinds:
--    - `text`: a passage of a doc, held as its quote (plain text of the codec's document,
--      lib/comments/quote.ts) with up to 32 characters of context each side, and, while the doc is live,
--      Yjs relative positions on the `default` fragment (`anchor_start`, `anchor_end`) with the purge
--      epoch they belong to (a purge drops them);
--    - `pdf-page`: one page of one file version of a PDF, for good (never carried over by page number);
--    - `page`: the page as a whole (any other file, an artifact, a mirrored doc);
--    - `proposal`: a thread on a suggested change, which WS3's `proposal_threads` (0036) points at.
--    `version` is the version the page was at when the thread was made; `state` and `anchored_version`
--    are where re-anchoring (lib/comments/anchor.ts) last found its quote. It never guesses: a quote found
--    once is anchored, found twice or gone is `detached`, and keeps the last version it was found in.
--    A move without its history (§8.1) can leave a thread with no version: the one it named did not move.
--    Resolving stamps who and when; `mcp_session_id` is the AI session that made it, if one did.
-- 2. **`comments`.** The thread's comments in order: author, body (markdown; a mention is the ordinary link
--    `[@Name](mailto:address)`), the AI session, whether its text holds a credential (§16.4: shown to people,
--    withheld from agent identities, export and mail), edited and deleted (a deleted comment keeps its row
--    with no text). A write is kept once per author and idempotency key, with the hash of what was asked.
-- 3. **`comment_mentions`.** Each person a comment names, and whether they were told or why not.
--
-- A trashed page hides its threads (every read goes through the page's access, which leaves a trashed page
-- out); its final removal deletes them with the page row.

CREATE TABLE comment_threads (
  id                  text PRIMARY KEY,                             -- thr_
  organisation_id     text NOT NULL,
  page_id             text NOT NULL,
  version             integer CHECK (version >= 1),
  anchor_kind         text NOT NULL CHECK (anchor_kind IN ('text','pdf-page','page','proposal')),
  quote               text CHECK (length(quote) >= 1),
  quote_before        text NOT NULL DEFAULT '' CHECK (length(quote_before) <= 32),
  quote_after         text NOT NULL DEFAULT '' CHECK (length(quote_after) <= 32),
  pdf_page            integer CHECK (pdf_page >= 1),
  anchor_start        text CHECK (length(anchor_start) BETWEEN 1 AND 200),
  anchor_end          text CHECK (length(anchor_end) BETWEEN 1 AND 200),
  anchor_epoch        integer,
  state               text NOT NULL DEFAULT 'anchored' CHECK (state IN ('anchored','detached')),
  anchored_version    integer CHECK (anchored_version >= 1),
  credential_flagged  boolean NOT NULL DEFAULT false,
  resolved_by         text,
  resolved_at         timestamptz,
  created_by          text NOT NULL,
  mcp_session_id      text CHECK (length(mcp_session_id) BETWEEN 1 AND 200),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, resolved_by) REFERENCES users (organisation_id, id),
  CONSTRAINT comment_threads_anchor_shape CHECK (CASE anchor_kind
    WHEN 'text'     THEN quote IS NOT NULL AND pdf_page IS NULL
    WHEN 'pdf-page' THEN pdf_page IS NOT NULL AND quote IS NULL AND anchor_start IS NULL
    ELSE quote IS NULL AND pdf_page IS NULL AND anchor_start IS NULL END),
  CONSTRAINT comment_threads_positions_together CHECK ((anchor_start IS NULL) = (anchor_end IS NULL) AND (anchor_start IS NULL) = (anchor_epoch IS NULL)),
  CONSTRAINT comment_threads_resolved_together CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);
CREATE INDEX comment_threads_page_idx ON comment_threads (page_id, created_at);
CREATE INDEX comment_threads_open_idx ON comment_threads (page_id) WHERE resolved_at IS NULL;

CREATE TABLE comments (
  id                  text PRIMARY KEY,                             -- cmt_
  organisation_id     text NOT NULL,
  thread_id           text NOT NULL,
  author_id           text NOT NULL,
  body                text NOT NULL,
  mcp_session_id      text CHECK (length(mcp_session_id) BETWEEN 1 AND 200),
  credential_flagged  boolean NOT NULL DEFAULT false,
  idempotency_key     text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  request_hash        text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at          timestamptz NOT NULL DEFAULT now(),
  edited_at           timestamptz,
  deleted_at          timestamptz,
  UNIQUE (organisation_id, id),
  UNIQUE (organisation_id, author_id, idempotency_key),
  FOREIGN KEY (organisation_id, thread_id) REFERENCES comment_threads (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, author_id) REFERENCES users (organisation_id, id),
  CONSTRAINT comments_deleted_holds_nothing CHECK (deleted_at IS NULL OR (body = '' AND NOT credential_flagged)),
  CONSTRAINT comments_body_written CHECK (deleted_at IS NOT NULL OR length(body) >= 1)
);
CREATE INDEX comments_thread_idx ON comments (thread_id, created_at);

CREATE TABLE comment_mentions (
  organisation_id     text NOT NULL,
  comment_id          text NOT NULL,
  user_id             text NOT NULL,
  outcome             text NOT NULL CHECK (outcome IN ('told','cannot-read','switched-off','agent','self')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id),
  FOREIGN KEY (organisation_id, comment_id) REFERENCES comments (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX comment_mentions_user_idx ON comment_mentions (organisation_id, user_id);
