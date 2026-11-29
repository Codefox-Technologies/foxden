-- Library, 0001: identity, spaces and the page tree, versions and files, the live doc log, and the
-- tables every write records into (docs/2026-10-30-library-design.md §5.2, phases 0 and 1).
--
-- This file is normative: the drizzle tables in lib/db/schema/ mirror its columns. Constraints,
-- foreign keys, partial indexes and triggers live here only. No pg enum types: text columns with
-- CHECKs, so a word added later is a one-line migration.
--
-- The organisation scope is a database fact, not a convention. Every row a reader's query touches
-- carries organisation_id (`visibility.ts` leaves org scoping to the product's query), and every
-- reference to a parent row goes through a composite foreign key on (organisation_id, id), so no row
-- can point across organisations and the query's org filter is the whole truth.
--
-- Postgres NULL trap: every CHECK over a nullable column is written so it can never be NULL.

-- ---------------------------------------------------------------------------------------------
-- Identity: shaped like the shared tenancy model (packages/shared/src/tenancy/domains.ts: `Org`,
-- `OrgUser`), so a `TenancyStore` over these tables is a straight read. One organisation per user,
-- with the suite's role; the sign-in work adds what its doors need (SSO subjects, invitations,
-- keys) in its own migrations.

CREATE TABLE organisations (
  id          text PRIMARY KEY,                                  -- org_<domain>: orgIdForDomain, or an explicit mapping
  domain      text NOT NULL UNIQUE CHECK (domain = lower(domain)),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A person or an agent (docs/access-model.md §5b). An agent never signs in and is member-level
-- only: the CHECK holds the second rule and the password half of the first.
CREATE TABLE users (
  id               text PRIMARY KEY,                             -- usr_
  organisation_id  text NOT NULL REFERENCES organisations(id),
  kind             text NOT NULL DEFAULT 'person' CHECK (kind IN ('person','agent')),
  email            text NOT NULL UNIQUE CHECK (email = lower(email)),
  name             text NOT NULL,
  image            text,
  role             text NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  password_hash    text,                                         -- NULL for anyone who signs in through Codefox, Google or Microsoft
  deactivated_at   timestamptz,                                  -- NULL = active; a user is switched off, never deleted
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  CONSTRAINT users_agent_is_member CHECK (kind = 'person' OR (role = 'member' AND password_hash IS NULL))
);

-- packages/shared/src/auth/db-session.ts: the cookie holds the token, this row only its digest, and
-- expires_at is the sole validity authority.
CREATE TABLE sessions (
  id          text PRIMARY KEY,                                  -- sessionDigest(token): sha256 hex
  user_id     text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip          text,
  user_agent  text,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- ---------------------------------------------------------------------------------------------
-- Spaces and the page tree (§7.1, §8).

-- `visibility` is the suite's sharing ladder (packages/shared/src/access/visibility.ts), and
-- `private` excludes admins as it does everywhere. A personal space is its owner's alone.
CREATE TABLE spaces (
  id               text PRIMARY KEY,                             -- spc_
  organisation_id  text NOT NULL REFERENCES organisations(id),
  kind             text NOT NULL CHECK (kind IN ('personal','team','company','mirrored')),
  slug             text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name             text NOT NULL,
  visibility       text NOT NULL CHECK (visibility IN ('org','admins','private')),
  owner_id         text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  UNIQUE (organisation_id, slug),
  FOREIGN KEY (organisation_id, owner_id) REFERENCES users (organisation_id, id),
  CONSTRAINT spaces_personal_has_owner CHECK ((kind = 'personal') = (owner_id IS NOT NULL)),
  CONSTRAINT spaces_personal_is_private CHECK (kind <> 'personal' OR visibility = 'private')
);
CREATE UNIQUE INDEX spaces_one_personal_idx ON spaces (organisation_id, owner_id) WHERE kind = 'personal';

-- What a member may do in a space (§8.2). The words are the suite's, defined once in
-- packages/shared/src/access/ (`SPACE_RIGHTS`); the column is not called `right`, which is a
-- reserved word in SQL.
CREATE TABLE space_members (
  organisation_id  text NOT NULL,
  space_id         text NOT NULL,
  user_id          text NOT NULL,
  space_right      text NOT NULL CHECK (space_right IN ('read','edit','manage')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, user_id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX space_members_user_idx ON space_members (organisation_id, user_id);

-- A page's parent is in the same space (the composite key below). Siblings are ordered by
-- `sort_key`, a fractional index compared byte by byte (COLLATE "C"), so a drag rewrites one row.
-- `aliases` are old titles that still resolve (§7.3). Trashing hides a page and keeps its versions.
CREATE TABLE pages (
  id               text PRIMARY KEY,                             -- pge_
  organisation_id  text NOT NULL,
  space_id         text NOT NULL,
  parent_id        text,
  sort_key         text COLLATE "C" NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('doc','artifact','file')),
  title            text NOT NULL,
  aliases          text[] NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  trashed_at       timestamptz,
  UNIQUE (organisation_id, id),
  UNIQUE (organisation_id, space_id, id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id),
  FOREIGN KEY (organisation_id, space_id, parent_id) REFERENCES pages (organisation_id, space_id, id),
  CONSTRAINT pages_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX pages_tree_idx ON pages (space_id, parent_id, sort_key);
CREATE INDEX pages_title_idx ON pages (organisation_id, space_id, lower(title)) WHERE trashed_at IS NULL;

-- ---------------------------------------------------------------------------------------------
-- Files (§5.1, §5.4, §15.3). The store is content-addressed: bytes once per SHA-256, whoever uses
-- them. A blob row carries no organisation because nobody reads it directly: every reader reaches a
-- hash through an org-scoped referrer (a version, below).

-- `unreferenced_since` starts set (a blob written ahead of its referrer is collectable), is cleared
-- by a new reference in the same transaction, and is set again when the last one goes (the
-- triggers on blob_refs). The sweeper deletes only past the retention period, and re-checks under a
-- row lock: two transactions racing to add and drop references can leave the mark set on a blob
-- that is referenced, never the reverse. The foreign keys on versions and blob_refs refuse to
-- delete a referenced row in any case, so the sweeper deletes the row first and the bytes after.
CREATE TABLE blobs (
  hash                text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),  -- sha256 of the bytes, hex
  size                bigint NOT NULL CHECK (size >= 0),
  content_type        text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  unreferenced_since  timestamptz DEFAULT now()
);
CREATE INDEX blobs_unreferenced_idx ON blobs (unreferenced_since) WHERE unreferenced_since IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- Versions (§5.3, §6.3, §6.4): one saved state of a page, immutable once made. A doc's version
-- holds its full markdown; a file's (and, until §10 decides otherwise, an artifact's) holds the hash
-- of its bytes. Exactly one of the two. `author_ids` is everyone whose edits it carries.
CREATE TABLE versions (
  id                  text PRIMARY KEY,                          -- ver_
  organisation_id     text NOT NULL,
  page_id             text NOT NULL,
  number              integer NOT NULL CHECK (number >= 1),
  markdown            text,
  blob_hash           text REFERENCES blobs(hash),
  author_ids          text[] NOT NULL CHECK (cardinality(author_ids) >= 1),
  channel             text NOT NULL CHECK (channel IN ('editor','mcp','import','sync','restore','proposal')),
  mcp_session_id      text,                                      -- an MCP write's session, so the session reverts as one (§6.4)
  note                text,
  name                text,                                      -- a named version ("Sent to Apex, v2"), what rooms and links pin
  credential_flagged  boolean NOT NULL DEFAULT false,            -- §16.4: saved and flagged, blocked at the outward boundaries
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  UNIQUE (page_id, number),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id),
  CONSTRAINT versions_text_or_blob CHECK ((markdown IS NULL) <> (blob_hash IS NULL))
);
CREATE INDEX versions_mcp_session_idx ON versions (organisation_id, mcp_session_id) WHERE mcp_session_id IS NOT NULL;

-- "A version is never edited" (§5.3) as a database fact. After a version is made only its name and
-- its credential flag change. A purge is the one exception: inside a transaction that has run
-- `SET LOCAL library.purge = 'on'` (the purge itself, recorded in `audit`, and the trash's final
-- removal, §7.1), the content may be rewritten and a version deleted. Nothing else ever changes.
CREATE FUNCTION versions_immutable() RETURNS trigger AS $$
DECLARE
  purging boolean := current_setting('library.purge', true) IS NOT DISTINCT FROM 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF purging THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'versions are never deleted outside a purge (version %)', OLD.id;
  END IF;
  IF ROW(NEW.id, NEW.organisation_id, NEW.page_id, NEW.number, NEW.author_ids, NEW.channel,
         NEW.mcp_session_id, NEW.note, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.organisation_id, OLD.page_id, OLD.number, OLD.author_ids, OLD.channel,
         OLD.mcp_session_id, OLD.note, OLD.created_at) THEN
    RAISE EXCEPTION 'versions are immutable: only the name and the credential flag change (version %)', OLD.id;
  END IF;
  IF NOT purging AND ROW(NEW.markdown, NEW.blob_hash) IS DISTINCT FROM ROW(OLD.markdown, OLD.blob_hash) THEN
    RAISE EXCEPTION 'a version''s content changes only in a purge (version %)', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER versions_immutable_trg BEFORE UPDATE OR DELETE ON versions
  FOR EACH ROW EXECUTE FUNCTION versions_immutable();

-- Every reference to a hash, written in the transaction that writes its referrer (§15.3 rule 1):
-- a file version's own bytes, and the images and assets a doc or artifact version uses. Only
-- versions refer for now; previews and room items add their own columns when they arrive.
CREATE TABLE blob_refs (
  hash             text NOT NULL REFERENCES blobs(hash),
  organisation_id  text NOT NULL,
  version_id       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (version_id, hash),
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX blob_refs_hash_idx ON blob_refs (hash);

CREATE FUNCTION blob_refs_track() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE blobs SET unreferenced_since = NULL WHERE hash = NEW.hash AND unreferenced_since IS NOT NULL;
    RETURN NEW;
  END IF;
  UPDATE blobs SET unreferenced_since = now()
   WHERE hash = OLD.hash AND unreferenced_since IS NULL
     AND NOT EXISTS (SELECT 1 FROM blob_refs WHERE hash = OLD.hash);
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER blob_refs_track_trg AFTER INSERT OR DELETE ON blob_refs
  FOR EACH ROW EXECUTE FUNCTION blob_refs_track();

-- ---------------------------------------------------------------------------------------------
-- The live doc (§6.2, §6.5, §6.6). lib/doc/log.ts is the only writer of these two tables' log
-- columns; its header states the contract.

-- One row per doc that has ever been live, and the lock every writer of that page takes
-- (`withPageLock`). `snapshot` is a Yjs update holding everything up to `snapshot_seq`; the log
-- holds what came after. `base_version` is the version the live session started from.
CREATE TABLE doc_state (
  page_id          text PRIMARY KEY,
  organisation_id  text NOT NULL,
  state            text NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','live','clash')),
  base_version     integer,
  last_seq         bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  snapshot         bytea,
  snapshot_seq     bigint NOT NULL DEFAULT 0 CHECK (snapshot_seq >= 0),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, page_id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id),
  FOREIGN KEY (page_id, base_version) REFERENCES versions (page_id, number),
  CONSTRAINT doc_state_snapshot_within_log CHECK (snapshot_seq <= last_seq),
  CONSTRAINT doc_state_snapshot_has_bytes CHECK ((snapshot_seq = 0) = (snapshot IS NULL))
);

-- The update log: append-only until compaction folds a prefix of it into the snapshot.
CREATE TABLE doc_updates (
  page_id          text NOT NULL,
  organisation_id  text NOT NULL,
  seq              bigint NOT NULL CHECK (seq >= 1),
  bytes            bytea NOT NULL,                               -- one Yjs update
  author_id        text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, seq),
  FOREIGN KEY (organisation_id, page_id) REFERENCES doc_state (organisation_id, page_id),
  FOREIGN KEY (organisation_id, author_id) REFERENCES users (organisation_id, id)
);

-- A passage where an outside write and unsaved live edits disagree (§6.6), held until a person
-- resolves it. Both sides are already safe: the incoming side is a version, the live side is in
-- the update log. `ranges` is the clashing passages, block by block, as the write path records them.
CREATE TABLE clashes (
  id                text PRIMARY KEY,                            -- clh_
  organisation_id   text NOT NULL,
  page_id           text NOT NULL,
  base_version      integer NOT NULL,                            -- the session's base when the write arrived
  incoming_version  integer NOT NULL,                            -- the outside write, already a version
  ranges            jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolved_by       text,
  resolved_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id),
  FOREIGN KEY (page_id, base_version) REFERENCES versions (page_id, number),
  FOREIGN KEY (page_id, incoming_version) REFERENCES versions (page_id, number),
  FOREIGN KEY (organisation_id, resolved_by) REFERENCES users (organisation_id, id),
  CONSTRAINT clashes_resolved_iff_stamped CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);
CREATE INDEX clashes_open_idx ON clashes (page_id) WHERE status = 'open';

-- ---------------------------------------------------------------------------------------------
-- Links (§7.3, §7.4): rewritten from each new version of the page that holds them. `target` is
-- the link as written (`Page`, `space-slug:Page`, `Page#Heading`, `fennec:Apex Rigging`);
-- `to_page_id` is what it resolved to, NULL while unresolved or outside Library. A typed link
-- carries its frontmatter property's name. `context` and `heading` are what an agent reads to see
-- why two pages are linked before opening either.
CREATE TABLE links (
  organisation_id  text NOT NULL,
  from_page_id     text NOT NULL,
  ordinal          integer NOT NULL CHECK (ordinal >= 0),        -- its place in the text
  from_version     integer NOT NULL,
  target           text NOT NULL,
  to_page_id       text,
  link_type        text,
  context          text NOT NULL DEFAULT '',
  heading          text,
  PRIMARY KEY (from_page_id, ordinal),
  FOREIGN KEY (organisation_id, from_page_id) REFERENCES pages (organisation_id, id),
  FOREIGN KEY (from_page_id, from_version) REFERENCES versions (page_id, number),
  FOREIGN KEY (organisation_id, to_page_id) REFERENCES pages (organisation_id, id)
);
CREATE INDEX links_backlinks_idx ON links (organisation_id, to_page_id) WHERE to_page_id IS NOT NULL;
CREATE INDEX links_unresolved_idx ON links (organisation_id, lower(target)) WHERE to_page_id IS NULL;

-- ---------------------------------------------------------------------------------------------
-- The outbox (§5.2, §6.5 point 3): events enqueued in the transaction that causes them and
-- delivered after it commits. Named and shaped for the suite's job queue
-- (packages/shared/src/jobs/outbox.ts leases from `job_outbox` by name), as Cape's and Corsac's
-- are. Workers read it, readers never do; an event's organisation travels in its payload.
CREATE TABLE job_outbox (
  id                text PRIMARY KEY,                            -- job_
  kind              text NOT NULL,
  payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_at            timestamptz NOT NULL DEFAULT now(),
  status            text NOT NULL DEFAULT 'pending',             -- pending | running | done | failed | dead
  attempts          integer NOT NULL DEFAULT 0,
  max_attempts      integer NOT NULL DEFAULT 5,
  idempotency_key   text UNIQUE,
  last_error        text,
  locked_at         timestamptz,
  locked_by         text,
  lease_generation  integer NOT NULL DEFAULT 0,
  lease_expires_at  timestamptz,
  done_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_outbox_poll_idx ON job_outbox (status, run_at);
CREATE INDEX job_outbox_running_lease_idx ON job_outbox (lease_expires_at);

-- ---------------------------------------------------------------------------------------------
-- The audit trail (§5.2, §5.3): purges, releases of a flagged version, permission changes and
-- AI-session reverts, each with who, why and what. Append-only as a database fact.
CREATE TABLE audit (
  id               text PRIMARY KEY,                             -- aud_
  organisation_id  text NOT NULL REFERENCES organisations(id),
  actor_id         text,                                         -- NULL when the system acted
  action           text NOT NULL,
  subject_kind     text NOT NULL,
  subject_id       text NOT NULL,
  reason           text,
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, actor_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX audit_org_time_idx ON audit (organisation_id, created_at DESC);

CREATE FUNCTION audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit is append-only (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_append_only_trg BEFORE UPDATE OR DELETE ON audit
  FOR EACH ROW EXECUTE FUNCTION audit_append_only();
