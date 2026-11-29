-- Library, 0003: the write path (docs/2026-10-30-library-design.md §5.3, §6.5, §6.6, §12).
--
-- 1. `doc_state.epoch`: bumped when a purge rewrites a doc's log (§5.3). The collab service holds it
--    with each client's copy, and a client on an older epoch discards its copy and reloads, because
--    the text it holds may be text the purge removed.
-- 2. `write_receipts`: one row per outside write that was applied, keyed by who wrote it and the
--    idempotency key they sent (§12), so a retried call replays its first answer and never applies
--    twice. `request_hash` is the request it answered: the same key on a different request is
--    refused rather than answered with another write's result. Refusals are not stored, so a
--    retryable refusal (an unresolved clash) can succeed when retried.
-- 3. `clashes.resolution`: which side a person kept when they resolved a clash. `edited` is text of
--    their own, or the passage typed into agreement in the editor. `clashes.base_version` may be
--    NULL: a session opened on a page with no version yet has no base, and a write can still clash
--    with what was typed into it.

ALTER TABLE doc_state ADD COLUMN epoch integer NOT NULL DEFAULT 0 CHECK (epoch >= 0);

CREATE TABLE write_receipts (
  organisation_id  text NOT NULL,
  actor_id         text NOT NULL,
  idempotency_key  text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  page_id          text NOT NULL,
  request_hash     text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  result           jsonb NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, actor_id, idempotency_key),
  FOREIGN KEY (organisation_id, actor_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id)
);

ALTER TABLE clashes ALTER COLUMN base_version DROP NOT NULL;
ALTER TABLE clashes ADD COLUMN resolution text;
ALTER TABLE clashes
  ADD CONSTRAINT clashes_resolution_check CHECK (resolution IN ('live','incoming','edited')),
  ADD CONSTRAINT clashes_resolved_iff_resolution CHECK ((status = 'resolved') = (resolution IS NOT NULL));
