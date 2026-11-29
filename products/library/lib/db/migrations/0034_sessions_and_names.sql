-- Library, 0034: AI sessions, their reverts, and one name per version of a page (phase 3, WS5;
-- products/library/docs/ai-sessions.md). Self-contained: it references users, pages and versions.
--
-- 1. **`ai_sessions`**: every AI session /api/mcp hands out (design §6.4, §8.3; question 5 of phase 3).
--    - `named`: the `mcs_` session `initialize` named, with its person, the credential it was named for
--      (`key_ref`: the key's row id, or `codefox_gateway`) and its client (the OAuth client's name, or the
--      key's label). A call that sends back another credential's `mcs_` id is treated as sending none.
--    - `idle`: an `ais_` run of one credential's writes with no session, ended by a gap longer than
--      `LIBRARY_AI_SESSION_IDLE_MINUTES` without a write (the `codefox` gateway sends none). A run with no
--      write yet is reused, whatever its age, so reading alone never piles rows up.
--    A version names its session in `versions.mcp_session_id`, as before. Versions written before 0034
--    under a key's id or `codefox:<person>` have no row here: they are grouped by the same gap when read
--    (lib/ai-sessions/segment.ts). Any other id a writer passes (a later brain run's `brn_`) is honoured
--    and read from its versions alone.
-- 2. **`session_reverts`** and **`session_revert_pages`**: reverting a session in one action, page by page
--    in ascending page id, each page in its own transaction with its outcome. A revert is its reverter's,
--    keyed by their idempotency key, so a retry, or a "carry on" past `LIBRARY_REVERT_PAGES_PER_CALL`,
--    resumes after `after_page_id` and applies nothing twice. Its pages go with their pages.
-- 3. **A version's name is unique on its page, ignoring case**, so a room or a share link pins a named
--    version by a name that means one thing, and `read_page`'s `version_name` is unambiguous (§6.4).
--    Existing duplicates are renamed first: on each page, of the versions sharing a name, the newest keeps
--    it (it is the one `version_name` already answered with) and each older one, newest first, takes the
--    next free " (2)", " (3)"... Each rename is audited (`version.renamed`, by nobody: the system). Only a
--    label changes; what a room or share pins is a version's id, which nothing here touches. The
--    versions trigger already lets a name change.

CREATE TABLE ai_sessions (
  id               text PRIMARY KEY CHECK (id ~ '^(mcs|ais)_[0-9A-Za-z]{16}$'),
  organisation_id  text NOT NULL,
  user_id          text NOT NULL,
  key_ref          text NOT NULL CHECK (length(key_ref) BETWEEN 1 AND 80),
  client           text NOT NULL CHECK (length(client) BETWEEN 1 AND 200),
  kind             text NOT NULL CHECK (kind IN ('named','idle')),
  started_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  CONSTRAINT ai_sessions_kind_prefix CHECK ((kind = 'named') = (id LIKE 'mcs\_%'))
);
CREATE INDEX ai_sessions_credential_idx ON ai_sessions (organisation_id, user_id, key_ref, started_at DESC) WHERE kind = 'idle';
CREATE INDEX ai_sessions_user_idx ON ai_sessions (organisation_id, user_id, started_at DESC);

CREATE TABLE session_reverts (
  id               text PRIMARY KEY CHECK (id ~ '^srv_[0-9A-Za-z]{16}$'),
  organisation_id  text NOT NULL,
  session_id       text NOT NULL CHECK (length(session_id) BETWEEN 1 AND 200),
  by_id            text NOT NULL,
  idempotency_key  text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  after_page_id    text,
  finished_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  UNIQUE (organisation_id, by_id, idempotency_key),
  FOREIGN KEY (organisation_id, by_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX session_reverts_session_idx ON session_reverts (organisation_id, session_id, created_at DESC);

CREATE TABLE session_revert_pages (
  revert_id        text NOT NULL,
  organisation_id  text NOT NULL,
  page_id          text NOT NULL,
  outcome          text NOT NULL CHECK (outcome IN ('reverted','merged','trashed','unchanged','conflict','clash','read-only','purged','in-trash','no-earlier')),
  version          integer,
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (revert_id, page_id),
  FOREIGN KEY (organisation_id, revert_id) REFERENCES session_reverts (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE
);

DO $$
DECLARE
  dup record;
  n integer;
  candidate text;
BEGIN
  FOR dup IN
    SELECT v.id, v.organisation_id, v.page_id, v.number, v.name
      FROM (SELECT id, organisation_id, page_id, number, name,
                   row_number() OVER (PARTITION BY page_id, lower(name) ORDER BY number DESC) AS rank
              FROM versions WHERE name IS NOT NULL) v
     WHERE v.rank > 1
     ORDER BY v.page_id, lower(v.name), v.number DESC
  LOOP
    n := 2;
    LOOP
      candidate := dup.name || ' (' || n || ')';
      EXIT WHEN NOT EXISTS (SELECT 1 FROM versions WHERE page_id = dup.page_id AND lower(name) = lower(candidate));
      n := n + 1;
    END LOOP;
    UPDATE versions SET name = candidate WHERE id = dup.id;
    INSERT INTO audit (id, organisation_id, actor_id, action, subject_kind, subject_id, reason, detail)
    VALUES ('aud_' || substr(md5(dup.id || ':0034'), 1, 16), dup.organisation_id, NULL, 'version.renamed', 'version', dup.id,
            'A newer version of the page has the same name (0034: one name per version of a page)',
            jsonb_build_object('pageId', dup.page_id, 'version', dup.number, 'from', dup.name, 'to', candidate));
  END LOOP;
END $$;

CREATE UNIQUE INDEX versions_page_name_unique ON versions (page_id, lower(name)) WHERE name IS NOT NULL;
