-- The last SQLite schema Arctic shipped (lib/schema.sqlite.sql and the three
-- features' schema.sqlite.sql, as of the move to Postgres), frozen as the
-- source format scripts/sqlite-import.mjs reads. Test fixture only.

-- Codefox Recall — SQLite schema (better-sqlite3).
-- Ported from the Postgres schema. Kept intentionally simple: one JSON document
-- per meeting (data TEXT, JSON.stringify'd), plus promoted columns for indexing
-- and webhook lookups. Transcript segments live in their own table so appends
-- are atomic + idempotent (INSERT OR IGNORE by (meeting_id, seg_id)).
--
-- Pragmas (journal_mode = WAL, foreign_keys = ON, synchronous = NORMAL) live in
-- the code that opens the connection (lib/db.ts, scripts/migrate.mjs) — a WAL
-- pragma can't run inside a transaction, so keeping it out of the schema file
-- keeps the migration transactional.

create table if not exists meetings (
  id                 text primary key,
  bot_id             text unique,
  status             text not null,
  started_at         text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  org_id             text,
  created_by         text,
  visibility         text not null default 'org',
  calendar_event_id  text,
  join_slot          text,
  -- Why a failed meeting failed, as a countable value (lib/types.ts
  -- MeetingFailureCode). Mirrors `data.$.failureCode`; promoted so "the last 50
  -- failures, by reason" is a query. NULL on every row that did not fail, and
  -- on rows that failed before the taxonomy existed.
  failure_code       text,
  data               text not null
);
create index if not exists meetings_started_at_idx on meetings (started_at desc);
create index if not exists meetings_bot_id_idx on meetings (bot_id);
create index if not exists meetings_org_started_idx on meetings (org_id, started_at desc);
create index if not exists meetings_failure_code_idx
  on meetings (failure_code, started_at desc)
  where failure_code is not null;

-- One-bot-per-calendar-instance dedup, org-wide (partial unique index).
-- The join-slot key buckets the start into 120s windows so the same instance
-- dedups while next week's recurring instance (different bucket) does not.
create unique index if not exists meetings_cal_event_idx
  on meetings (created_by, calendar_event_id)
  where calendar_event_id is not null;
create unique index if not exists meetings_join_slot_idx
  on meetings (join_slot)
  where calendar_event_id is not null and join_slot is not null;

-- Link sharing for meetings: "anyone with the link can view" (Corsac 0019 parity).
-- One live link per meeting, keyed by meeting_id. The token is a plaintext bearer
-- capability — like Corsac's link_token and Arctic's own nature of a reusable
-- view URL (NOT a one-time invite, so NOT hashed like user_invites): the panel
-- must be able to re-show the URL, and holding it IS the entitlement. Revoke =
-- delete the row; rotate = replace the token; expiry is optional (text ISO, null
-- = never). Per-person shares are NOT here — they live in meetings.data.$.sharedWith
-- alongside invitedAttendees, folded into the same visibility predicate.
create table if not exists meeting_share_links (
  meeting_id  text primary key references meetings(id) on delete cascade,
  token       text unique not null,
  expires_at  text,
  created_by  text,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Transcript segments. Appends are atomic + idempotent via INSERT OR IGNORE
-- keyed by (meeting_id, seg_id), so concurrent webhooks can't clobber each
-- other and a redelivered segment is a no-op.
create table if not exists transcript_segments (
  meeting_id  text not null references meetings(id) on delete cascade,
  seg_id      text not null,
  t           real not null default 0,
  -- Measured end of the segment's audio, seconds from the start of recording.
  -- NULL on legacy rows and untimed backends (readers estimate one chunk).
  t_end       real,
  speaker     text,
  speaker_id  text,
  text        text not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- Which key sealed `text` (lib/transcript-crypto.ts): NULL = written before
  -- encryption, plaintext; 'plain' = no key configured, plaintext; otherwise a
  -- key fingerprint and `text` is ciphertext. Added to older files by
  -- scripts/migrate.mjs; the boot sweep brings every row to the current key.
  key_id      text,
  primary key (meeting_id, seg_id)
);
create index if not exists transcript_segments_meeting_idx
  on transcript_segments (meeting_id, t, created_at);
-- Cursor index for the incremental delta read (lib/db.ts listTranscriptAfter):
-- `where meeting_id = ? and rowid > ? order by rowid`. rowid is the only safe
-- cursor here — `t` is the offset inside the call (arrives out of order on
-- retries) and `created_at` ties at millisecond resolution. This is an ordinary
-- rowid table (no `without rowid`), so rowid is monotonic per insert.
--
-- Indexed on (meeting_id) ALONE, deliberately: SQLite rejects `rowid` as an
-- explicit index column ("no such column: rowid") because every index on a
-- rowid table already appends the rowid as its trailing key. So this IS the
-- (meeting_id, rowid) index — entries sort by (meeting_id, rowid), letting the
-- planner seek straight to the cursor and scan forward in seq order with no
-- sort step. Distinct from transcript_segments_meeting_idx above, whose leading
-- (meeting_id, t, ...) order can't serve `order by rowid`.
create index if not exists transcript_segments_seq_idx
  on transcript_segments (meeting_id);

-- In-call chat messages (#502) — what participants typed into the meeting's
-- chat panel, captured by the bot. Same shape and idempotency contract as
-- transcript_segments: INSERT OR IGNORE keyed by (meeting_id, msg_id), so the
-- bot-service's at-least-once callbacks can't double-store a message. `t` is
-- seconds from the meeting's start (derived from `at` minus started_at at
-- insert); `at` keeps the bot-clock ISO as ground truth. `sender` is the
-- display name when the bot could attribute the line, else null. Commands and
-- the bot's own posts are filtered bot-side and never stored.
-- Transcript lines the meeting's owner removed (the beta "remove this part").
-- Ids only, never text: its one job is to stop a late redelivery from the bot
-- (callbacks are at-least-once) re-inserting a line that was deliberately
-- removed, which `insert or ignore` on the segment key alone would allow.
create table if not exists transcript_redactions (
  meeting_id  text not null references meetings(id) on delete cascade,
  seg_id      text not null,
  primary key (meeting_id, seg_id)
);

create table if not exists meeting_chat_messages (
  meeting_id  text not null references meetings(id) on delete cascade,
  msg_id      text not null,
  t           real not null default 0,
  at          text,
  sender      text,
  text        text not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (meeting_id, msg_id)
);
create index if not exists meeting_chat_messages_meeting_idx
  on meeting_chat_messages (meeting_id, t, created_at);

-- Tenancy.
create table if not exists organizations (
  id          text primary key,
  domain      text unique not null,
  name        text not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- `deactivated_at` is the account off-switch. Soft only: a user who owns a
-- meeting or a calendar connection cannot be deleted without taking the
-- history naming them with it, and Corsac's `users` table reached the same
-- conclusion independently. Null means active. Deactivating also deletes the
-- user's rows from any session store — the flag alone would leave a browser
-- session opened before the switch still working after a re-activation.
--
-- Pre-existing databases do not grow this column from `create table if not
-- exists`; `ensureColumn` in lib/db.ts adds it on boot, the same device
-- scripts/migrate.mjs already uses for calendar_connections.
create table if not exists users (
  id              text primary key,
  email           text unique not null,
  name            text,
  image           text,
  org_id          text not null references organizations(id),
  role            text not null default 'member',
  created_at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_login      text,
  deactivated_at  text
);
create index if not exists users_org_idx on users (org_id, email);

-- Outstanding invitations. An invite is a *pending row about an email address*,
-- not a user: the account does not exist until the person signs in, and
-- creating one early would put a member in the org who has never agreed to be
-- there and cannot be told apart from a real one.
--
-- The token is stored hashed, never raw — the same rule Corsac's userInvites
-- and Fennec's auth_sessions both apply, so a database dump never yields a
-- usable invitation link. `expires_at` is set by the caller; a row past it is
-- dead and simply drops out of the pending list rather than being swept.
create table if not exists user_invites (
  id          text primary key,
  org_id      text not null,
  email       text not null,
  role        text not null default 'member',
  token_hash  text unique not null,
  invited_by  text,
  expires_at  text not null,
  used_at     text,
  revoked_at  text,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- One live invitation per address per org. Partial, so a used or revoked
-- invitation does not block re-inviting somebody who never accepted the first.
create unique index if not exists user_invites_live_idx
  on user_invites (org_id, lower(email))
  where used_at is null and revoked_at is null;
create index if not exists user_invites_org_idx on user_invites (org_id, expires_at);

-- Org-level defaults an admin sets once. Separate from `organizations` (which
-- is identity: id, domain, name) because these are policy, and because the
-- single-tenant install resolves an org id without ever writing an
-- `organizations` row — so no foreign key, matching `org_branding` above.
create table if not exists org_settings (
  org_id            text primary key,
  default_sharing   text not null default 'org',
  updated_at        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by        text
);

-- Per-user calendar connection for bot auto-join. Refresh/access tokens
-- are AES-256-GCM at rest (lib/crypto.ts). key_version records which key
-- encrypted the row so a rotation can decrypt old rows during the overlap.
-- granted_scopes stores the OAuth scopes the user actually consented to (JSON
-- array string — SQLite has no arrays). Older rows without directory scope will
-- default to '[]' and the caller re-prompts for consent on demand.
create table if not exists calendar_connections (
  user_id         text primary key references users(id),
  org_id          text not null references organizations(id),
  -- google | microsoft — which identity provider this connection authenticates
  -- against. The default IS the backfill: every row that predates this column
  -- is a Google connection, so no `update` statement exists anywhere for it.
  provider        text not null default 'google',
  -- The connected account's address. Named for Google because it predates the
  -- provider column and a rename would touch 20 production call sites; on a
  -- provider='microsoft' row this holds the Microsoft 365 address.
  google_email    text not null,
  refresh_token   text not null,
  access_token    text,
  token_expiry    text,
  auto_join       integer not null default 1,   -- legacy boolean, kept for rollback safety (dual-written alongside auto_join_rule)
  auto_join_rule  text not null default 'all',  -- all | external | internal | organizer_only | none
  -- internal | all | none — which calendar imports are shared with the org as
  -- they land. NULLABLE with NO default, deliberately: NULL is a real third
  -- state meaning "this user has never answered", and it is what a genuinely
  -- fresh connect stores (upsertCalendarConnection omits the column from its
  -- insert list). Every rule evaluation reads NULL as 'none', so nobody is ever
  -- opted into org-visibility silently; the first-run card keys off `is null`
  -- to know the question is still open. A column default would collapse
  -- "answered none" into "never asked" — and would let delete-and-reconnect
  -- answer on the user's behalf.
  auto_share_rule text,
  key_version     integer not null default 1,
  granted_scopes  text not null default '[]',
  last_synced_at  text,                          -- ISO; set after each successful sync of this connection
  created_at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- App-level secrets that must survive restarts. Values are AES-256-GCM at
-- rest via lib/crypto.ts; key_version mirrors calendar_connections so key
-- rotation can decrypt old rows during the overlap.
create table if not exists app_secrets (
  key          text primary key,
  value        text not null,
  key_version  integer not null default 1,
  updated_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ---------------------------------------------------------------------------
-- People + search additions (PR #2, ported to SQLite / FTS5)
-- ---------------------------------------------------------------------------

-- People-image cache. Filled by the Google People API importer and cascade
-- resolver (lib/people-images.ts). Org-scoped so a photo stored under one
-- tenant never surfaces for a viewer in another.
create table if not exists people_images (
  org_id      text not null,
  email       text not null,
  image_url   text not null,
  source      text not null,
  fetched_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (org_id, email)
);
create index if not exists people_images_org_idx on people_images(org_id);

-- FTS5 index over meetings — title + tldr + topics + notes + participants +
-- invitedAttendees display names/emails. STORED content (no `content=''`) so
-- snippet()/highlight() can rebuild the match preview — contentless FTS5 has
-- position info but no original text and would only support bm25 + MATCH.
-- The rowid mirrors meetings.rowid so `join meetings_fts on rowid = m.rowid`
-- lines rows up. Legacy Postgres used a `tsvector` generated column; SQLite
-- has no functional generated columns over JSON, so we materialise the flat
-- text via triggers.
create virtual table if not exists meetings_fts using fts5(
  title, tldr, topics, notes, participants, attendees,
  tokenize = 'unicode61 remove_diacritics 2'
);

-- Transcript search: a BLIND index. Transcript text is encrypted at rest, so
-- the old stored-content `transcript_segments_fts` (a plaintext copy of every
-- line) is dropped below. Each row here is the sorted, de-duplicated set of
-- keyed hashes of one segment's words (lib/transcript-crypto.ts), rowid =
-- transcript_segments.rowid. Contentless and position-free on purpose: nothing
-- in it spells a word or keeps word order. Written by lib/db.ts in the same
-- transaction as the sealed text; removed by the delete trigger below.
create virtual table if not exists transcript_segments_bi using fts5(
  terms,
  content = '',
  contentless_delete = 1,
  detail = none,
  tokenize = 'ascii'
);

-- FTS5 index over in-call chat messages — stored content (plaintext; chat is
-- not encrypted at rest, unlike transcript text), rowid maps 1:1 to
-- meeting_chat_messages.rowid.
create virtual table if not exists meeting_chat_messages_fts using fts5(
  text,
  tokenize = 'unicode61 remove_diacritics 2'
);

-- ---- Meetings → FTS sync triggers ----------------------------------------
-- The FTS5 tables store content (no `content=''`), so deletion is a plain
-- `delete from …_fts where rowid = old.rowid` — FTS5 has the original text and
-- removes the entry itself. The external-content `('delete', rowid, …)` command
-- is the WRONG idiom here: it re-tokenises the column values you pass to locate
-- the posting-list entries, so passing empty strings on a stored-content table
-- fails with `SQLITE_ERROR: SQL logic error` and every UPDATE/DELETE throws.
-- Insert triggers extract the searchable JSON fields from `data`;
-- `coalesce(...,'')` everywhere so missing sub-fields never yield a NULL that
-- FTS5 rejects. The delete/update triggers `drop … if exists` first so an older
-- database carrying the broken definitions self-heals on the next boot.

create trigger if not exists meetings_ai after insert on meetings begin
  insert into meetings_fts(rowid, title, tldr, topics, notes, participants, attendees)
  values (
    new.rowid,
    coalesce(json_extract(new.data, '$.title'), ''),
    coalesce(json_extract(new.data, '$.summary.tldr'), ''),
    coalesce(
      (select group_concat(value, ' ')
         from json_each(
           case when json_type(new.data, '$.summary.topics') = 'array'
                then json_extract(new.data, '$.summary.topics')
                else '[]' end
         )),
      ''
    ),
    coalesce(json_extract(new.data, '$.rawNotes'), '') || ' ' ||
    coalesce(json_extract(new.data, '$.enhancedNotes'), ''),
    coalesce(
      (select group_concat(value, ' ')
         from json_each(
           case when json_type(new.data, '$.participants') = 'array'
                then json_extract(new.data, '$.participants')
                else '[]' end
         )),
      ''
    ),
    coalesce(
      (select group_concat(
          coalesce(json_extract(value, '$.displayName'),
                   json_extract(value, '$.email'), ''),
          ' ')
         from json_each(
           case when json_type(new.data, '$.invitedAttendees') = 'array'
                then json_extract(new.data, '$.invitedAttendees')
                else '[]' end
         )),
      ''
    )
  );
end;

drop trigger if exists meetings_ad;
create trigger meetings_ad after delete on meetings begin
  delete from meetings_fts where rowid = old.rowid;
end;

-- Update = delete-then-insert: drop the old FTS row by rowid, then re-index the
-- new content. Plain `delete` (not the external-content 'delete' command) —
-- meetings_fts stores its content, so rowid alone is enough to remove it.
drop trigger if exists meetings_au;
create trigger meetings_au after update on meetings begin
  delete from meetings_fts where rowid = old.rowid;
  insert into meetings_fts(rowid, title, tldr, topics, notes, participants, attendees)
  values (
    new.rowid,
    coalesce(json_extract(new.data, '$.title'), ''),
    coalesce(json_extract(new.data, '$.summary.tldr'), ''),
    coalesce(
      (select group_concat(value, ' ')
         from json_each(
           case when json_type(new.data, '$.summary.topics') = 'array'
                then json_extract(new.data, '$.summary.topics')
                else '[]' end
         )),
      ''
    ),
    coalesce(json_extract(new.data, '$.rawNotes'), '') || ' ' ||
    coalesce(json_extract(new.data, '$.enhancedNotes'), ''),
    coalesce(
      (select group_concat(value, ' ')
         from json_each(
           case when json_type(new.data, '$.participants') = 'array'
                then json_extract(new.data, '$.participants')
                else '[]' end
         )),
      ''
    ),
    coalesce(
      (select group_concat(
          coalesce(json_extract(value, '$.displayName'),
                   json_extract(value, '$.email'), ''),
          ' ')
         from json_each(
           case when json_type(new.data, '$.invitedAttendees') = 'array'
                then json_extract(new.data, '$.invitedAttendees')
                else '[]' end
         )),
      ''
    )
  );
end;

-- ---- Transcript segments → blind index ----------------------------------
-- The plaintext index and its triggers go on the first boot of this schema.
-- Rows not yet in the blind index are added (sealed) by the app's boot sweep,
-- so transcript search misses older meetings only until that sweep has run
-- (it starts a minute after boot and takes seconds).
drop trigger if exists transcript_segments_ai;
drop trigger if exists transcript_segments_au;
drop trigger if exists transcript_segments_ad;
drop table if exists transcript_segments_fts;
create trigger if not exists transcript_segments_bi_ad after delete on transcript_segments begin
  delete from transcript_segments_bi where rowid = old.rowid;
end;

-- ---- Chat messages → FTS sync triggers ------------------------------------
-- Same idiom as the transcript triggers above (stored-content FTS5, plain
-- delete by rowid — see the meetings-trigger comment for why not the
-- external-content 'delete' command).
create trigger if not exists meeting_chat_messages_ai after insert on meeting_chat_messages begin
  insert into meeting_chat_messages_fts(rowid, text) values (new.rowid, new.text);
end;
drop trigger if exists meeting_chat_messages_ad;
create trigger meeting_chat_messages_ad after delete on meeting_chat_messages begin
  delete from meeting_chat_messages_fts where rowid = old.rowid;
end;
drop trigger if exists meeting_chat_messages_au;
create trigger meeting_chat_messages_au after update on meeting_chat_messages begin
  delete from meeting_chat_messages_fts where rowid = old.rowid;
  insert into meeting_chat_messages_fts(rowid, text) values (new.rowid, new.text);
end;

-- ---- One-time backfills ---------------------------------------------------
-- Triggers only fire on future writes; a database with existing rows needs an
-- explicit fill. INSERT OR IGNORE keeps re-runs cheap: the rowid is the FTS5
-- primary key, so a second run is a no-op.

insert or ignore into meetings_fts(rowid, title, tldr, topics, notes, participants, attendees)
select
  m.rowid,
  coalesce(json_extract(m.data, '$.title'), ''),
  coalesce(json_extract(m.data, '$.summary.tldr'), ''),
  coalesce(
    (select group_concat(value, ' ')
       from json_each(
         case when json_type(m.data, '$.summary.topics') = 'array'
              then json_extract(m.data, '$.summary.topics')
              else '[]' end
       )),
    ''
  ),
  coalesce(json_extract(m.data, '$.rawNotes'), '') || ' ' ||
  coalesce(json_extract(m.data, '$.enhancedNotes'), ''),
  coalesce(
    (select group_concat(value, ' ')
       from json_each(
         case when json_type(m.data, '$.participants') = 'array'
              then json_extract(m.data, '$.participants')
              else '[]' end
       )),
    ''
  ),
  coalesce(
    (select group_concat(
        coalesce(json_extract(value, '$.displayName'),
                 json_extract(value, '$.email'), ''),
        ' ')
       from json_each(
         case when json_type(m.data, '$.invitedAttendees') = 'array'
              then json_extract(m.data, '$.invitedAttendees')
              else '[]' end
       )),
    ''
  )
from meetings m
where not exists (select 1 from meetings_fts f where f.rowid = m.rowid);

insert or ignore into meeting_chat_messages_fts(rowid, text)
select rowid, text
from meeting_chat_messages c
where not exists (select 1 from meeting_chat_messages_fts f where f.rowid = c.rowid);

-- A delete removes the words from the search indexes too, at once. FTS5
-- otherwise leaves a deleted row's terms in its segment b-trees until the next
-- merge, so a deleted meeting (or a removed transcript line) could still be
-- read back out of the index. Stored in each index's config table, so running
-- this on every boot is a no-op after the first. Needs SQLite 3.44+.
insert into meetings_fts(meetings_fts, rank) values ('secure-delete', 1);
insert into transcript_segments_bi(transcript_segments_bi, rank) values ('secure-delete', 1);
insert into meeting_chat_messages_fts(meeting_chat_messages_fts, rank) values ('secure-delete', 1);

-- ---- MCP access OAuth provider --------------------------------------------
-- Recall is the OAuth 2.1 authorization server for its own MCP endpoint
-- (/api/mcp). Clients (claude.ai, Claude Code, Claude Desktop) register via
-- dynamic client registration, users approve on a session-gated consent page,
-- and the resulting bearer token scopes every MCP tool call to that user's
-- org + visibility — the same guards the web session uses. Tokens and codes
-- are stored as SHA-256 hashes only; the plaintext leaves the process once,
-- in the token-endpoint response.

create table if not exists oauth_clients (
  id text primary key,
  name text not null,
  redirect_uris text not null,          -- JSON array, validated at registration
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- sha256 hex of `mcps_…`, set only for a client an admin created by hand as
  -- confidential (claude.ai's "Use your own OAuth client" with a secret).
  -- NULL is a public client: DCR, CIMD, or hand-made without a secret.
  client_secret_hash text,
  -- 1 for a client created by hand in Settings → MCP access, which is the
  -- only kind that list shows and the only kind it may delete.
  manual integer not null default 0
);

create table if not exists oauth_codes (
  code_hash text primary key,
  client_id text not null references oauth_clients(id) on delete cascade,
  user_id text not null,
  org_id text not null,
  email text not null,
  role text not null default 'member',
  redirect_uri text not null,
  code_challenge text not null,         -- PKCE S256 challenge (base64url sha256)
  expires_at text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One row per grant. Refresh rotation updates both hashes in place, so a
-- revoke (or an org offboarding sweep) has exactly one row to kill.
create table if not exists oauth_tokens (
  id text primary key,
  token_hash text not null unique,
  refresh_hash text not null unique,
  client_id text not null references oauth_clients(id) on delete cascade,
  client_name text not null,            -- denormalized for the Settings list
  user_id text not null,
  org_id text not null,
  email text not null,
  role text not null default 'member',
  scope text not null default 'read',
  access_expires_at text not null,
  refresh_expires_at text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at text,
  revoked_at text,
  -- Local half of the MCP "key" off-switch (admin's `key.disable` directive and
  -- the Settings revoke UI both write here). Integer epoch seconds; NULL means
  -- enabled. Added by ensureColumn in lib/db.ts for pre-existing databases.
  disabled_at integer
);

create index if not exists oauth_tokens_user_idx on oauth_tokens (user_id);

-- ---- Meeting reminders ("bring this up next time") -------------------------
-- Something you thought of between calls, handed to Recall (usually through the
-- MCP tools) and posted into the chat of the next call the bot joins for you.
-- `match` narrows it to meetings whose title contains that text ("daily"), so a
-- note meant for standup doesn't land in the first client call of the morning.
-- Delivery is one-shot: `delivered_at` is stamped once the dispatch that
-- carried it succeeded, and the row is kept as the record of where it went.

create table if not exists meeting_reminders (
  id text primary key,
  org_id text not null,
  user_id text not null,
  text text not null,
  match text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  delivered_at text,
  delivered_meeting_id text
);

create index if not exists meeting_reminders_pending_idx
  on meeting_reminders (user_id, delivered_at);

-- ---- Per-org identity (multi-tenant white-label) ----------------------------
-- What THIS org is called and what it looks like: the bot's name and camera
-- tile in a call, plus the workspace's own name, logo and attribution in the
-- app chrome and the share email. Env (BRAND_NAME, BOT_NAME, BRAND_MARK_URL,
-- BRAND_BYLINE, BOT_BRAND_TILE_DIR) stays the install-wide default; a row here
-- overrides it for one tenant only. Every column is nullable and independently
-- so: an org may rename the bot without supplying art, or take a logo without
-- renaming anything, and NULL means "use the install default" rather than
-- "blank".
--
-- The image is stored as a `data:` URL rather than a path, because the bytes
-- have to reach a bot-service container that shares no filesystem with the app
-- and is dispatched to over HTTP — the dispatch payload carries them inline
-- (lib/bot.ts). Capped at ORG_BOT_IMAGE_MAX_BYTES on the way in (lib/org-brand.ts).
-- No org_id foreign key on purpose: single-tenant/no-auth installs resolve a
-- default org id without ever writing an `organizations` row.
--
-- `byline` carries the same three states as BRAND_BYLINE: NULL inherits the
-- install's attribution, the literal 'none' hides it, anything else replaces
-- it. One rule for the env layer and the org layer rather than two.
--
-- The workspace columns were added after the notetaker ones; `ensureColumn`
-- in lib/db.ts grows an existing database, since `create table if not exists`
-- cannot.
create table if not exists org_branding (
  org_id        text primary key,
  bot_name      text,
  bot_image     text,
  product_name  text,
  mark_image    text,
  byline        text,
  updated_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by    text
);

-- ---- Fleet-wide MCP audit rail (producer half) -----------------------------
-- Arctic emits one row per MCP tool call into `mcp_call_out`, transactional
-- with the call itself; a periodic flush POSTs pending batches to admin's
-- `/api/mcp/events` (idempotent by `(app, request_id)` on the receiver). The
-- shared producer contract lives in
-- `@codefox/shared/contracts/mcp-events-client` — this file is the storage.
--
-- All timestamps are integer epoch seconds (SQLite has no native datetime; the
-- rest of Arctic uses ISO TEXT for human readability, but this table is
-- machine-only and cheaper to compare/sort as an integer).
--
-- Arctic uses OAuth, not bearer keys, so the producer's `keyRef` is the OAuth
-- connection id (oauth_tokens.id / McpAuthCtx.tokenId). That is the id admin
-- disables when it issues a `key.disable` directive, and the id Arctic honours
-- alongside the local `disabled_at` marker below.
create table if not exists mcp_call_out (
  id          text primary key,
  payload     text not null,                    -- JSON.stringify(McpCallEvent)
  created_at  integer not null,
  posted_at   integer,
  attempts    integer not null default 0,
  last_error  text
);
-- Pending rows first (posted_at is null), then FIFO by created_at. A partial
-- index is temping but the mixed order matters — the flush reader scans
-- posted_at IS NULL then orders by created_at, which this covering key serves.
create index if not exists mcp_call_out_flush_idx on mcp_call_out (posted_at, created_at);

-- Directive stream cursor. One row: the applier pulls it, POSTs `?since=` to
-- admin, folds the returned page and writes the highest cursor back. Sentinel
-- `00000000000000000000` matches `MCP_DIRECTIVE_CURSOR_START`.
create table if not exists mcp_directive_cursor (
  id          text primary key default 'singleton',
  cursor      text not null default '00000000000000000000',
  updated_at  integer
);
insert or ignore into mcp_directive_cursor (id, cursor) values ('singleton', '00000000000000000000');

-- Disabled sets. One row per disabled subject; `enable` deletes the row.
-- These sit alongside oauth_tokens.disabled_at rather than replacing it — the
-- column is the local off-switch (revoke UI can flip it without hearing from
-- admin), the row is what a directive-driven disable writes, and the refusal
-- check reads both. Belt and braces on a security-sensitive lever.
create table if not exists mcp_disabled_connections (
  key_ref     text primary key,
  reason      text,
  applied_at  integer not null
);
create table if not exists mcp_disabled_identities (
  identity_ref text primary key,
  reason       text,
  applied_at   integer not null
);
create table if not exists mcp_disabled_tools (
  tool        text primary key,
  reason      text,
  applied_at  integer not null
);

-- Per-tool ceiling: NULL calls_per_day means "unset" (uncapped) — same
-- nullability contract as `app.limit.set` directive's `callsPerDay: null`.
create table if not exists mcp_tool_call_limits (
  tool           text primary key,
  calls_per_day  integer,
  applied_at     integer not null
);

-- Arctic Sidecar's live operator state. This deliberately lives outside the
-- meeting JSON document: observer jobs finish asynchronously and must never
-- overwrite a concurrent title, note, visibility, or status edit. `org_id` is
-- duplicated from the parent row so every Sidecar predicate can remain
-- tenant-scoped even if a caller already holds a meeting id. The state JSON is
-- schema-validated on every read/write; the promoted columns are the durable
-- queue cursor and boot-recovery index.
create table if not exists sidecar_sessions (
  meeting_id          text primary key references meetings(id) on delete cascade,
  org_id               text not null,
  enabled              integer not null default 0 check (enabled in (0, 1)),
  status               text not null default 'idle'
                         check (status in ('idle', 'queued', 'analyzing', 'ready', 'paused', 'failed')),
  last_analyzed_seq    integer not null default 0,
  input_hash           text,
  run_count            integer not null default 0,
  last_run_ms           integer,
  last_error_code       text,
  state                 text not null,
  created_at            text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at            text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index if not exists sidecar_sessions_org_idx
  on sidecar_sessions (org_id, meeting_id);
create index if not exists sidecar_sessions_recovery_idx
  on sidecar_sessions (enabled, status);

-- Sidecar Agent Assist: per-call arming state and the card audit/measurement
-- trail. Separate from sidecar_sessions so the capability stays removable and
-- the observer's CAS document is never contended by fast-lane writes.
create table if not exists sidecar_agent_assist_sessions (
  meeting_id      text primary key references meetings(id) on delete cascade,
  org_id          text not null,
  armed           integer not null default 0 check (armed in (0, 1)),
  run_count       integer not null default 0,
  last_run_ms     integer,
  last_error_code text,
  created_at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index if not exists sidecar_agent_assist_sessions_org_idx
  on sidecar_agent_assist_sessions (org_id, meeting_id);

-- One row per card ever shown. Audit trail and latency instrument in one:
-- trigger_at is when the triggering segment persisted (the pump stamps it at
-- the hook), latency_ms is insert-time minus trigger_at.
create table if not exists sidecar_agent_assist_cards (
  id           text primary key,
  meeting_id   text not null references meetings(id) on delete cascade,
  org_id       text not null,
  fact_id      text not null,
  headline     text not null,
  evidence     text,
  -- Which key sealed headline + evidence (lib/transcript-crypto.ts), exactly
  -- like transcript_segments.key_id: NULL/'plain' = plaintext. Pre-existing
  -- tables gain it through ensureColumn (scripts/migrate.mjs, lib/db.ts).
  key_id       text,
  trigger_seq  integer not null,
  trigger_at   text not null,
  latency_ms   integer not null,
  status       text not null default 'active'
                 check (status in ('active', 'replaced', 'dismissed', 'useful')),
  acted_by     text,
  acted_at     text,
  created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index if not exists sidecar_agent_assist_cards_meeting_idx
  on sidecar_agent_assist_cards (org_id, meeting_id, created_at);
create index if not exists sidecar_agent_assist_cards_dedupe_idx
  on sidecar_agent_assist_cards (meeting_id, fact_id, created_at);

-- At most one active card per meeting. Before the index, demote all but the
-- newest active card of any meeting that has several (a no-op on every
-- well-formed database, and idempotent), so creating the index can never fail
-- a boot on a database written by an earlier build.
update sidecar_agent_assist_cards
   set status = 'replaced'
 where status = 'active'
   and rowid not in (
     select max(rowid) from sidecar_agent_assist_cards
      where status = 'active'
      group by meeting_id
   );
create unique index if not exists sidecar_agent_assist_cards_one_active_idx
  on sidecar_agent_assist_cards (meeting_id) where status = 'active';

-- The brand moment's durable state: one row per meeting, holding the composed
-- clip and everything needed to say where it came from.
--
-- Its own table, deliberately NOT a field on the Sidecar session document. The
-- live observer rewrites that document whenever transcript arrives, and a
-- composition finishing at the same moment would either lose its result or
-- clobber an observation. Two writers, two rows.
--
-- `org_id` is duplicated from the parent meeting so every predicate in
-- server/store.ts can be tenant-scoped even when the caller already holds a
-- meeting id — an opaque id must never become a cross-tenant capability.
create table if not exists sidecar_brand_moments (
  meeting_id        text primary key references meetings(id) on delete cascade,
  org_id            text not null,
  status            text not null default 'idle'
                      check (status in ('idle', 'composing', 'ready', 'failed')),

  -- Provenance of the source material, so a preview can always say what it was
  -- built from. Never the asset bytes themselves and never anything from the
  -- meeting: no transcript, no notes, no attendee identity.
  source_label      text,
  source_domain     text,
  source_origin     text check (source_origin in ('manual', 'brand-kit')),
  accent            text,
  -- Content hash of the exact inputs. Two identical requests are the same
  -- artifact, which is what makes a duplicate press cost nothing.
  input_hash        text,

  -- The composed clip. A BLOB rather than a path because it is small (seconds
  -- of 720p VP9), because retention then means DELETE rather than a filesystem
  -- sweep that can drift from the row, and because `on delete cascade` above
  -- makes a deleted meeting take its client's branded frames with it.
  asset_id          text,
  media             blob,
  media_bytes       integer,
  duration_ms       integer,
  width             integer,
  height            integer,
  codec             text,

  -- What made it. `template_version` is the server-owned motion template; the
  -- provider columns stay null until a model is involved (Phase 3) and exist so
  -- that a paid render can record what it cost and which task produced it.
  template_version  text,
  provider          text,
  provider_model    text,
  provider_task_id  text,
  provider_cost_usd real,

  attempts          integer not null default 0,
  -- Presentation is counted, never inferred: "was this shown in a call, and
  -- when" is an audit question, and the answer may not depend on a log level.
  present_count     integer not null default 0,
  presented_at      text,
  -- A CODE, never a provider's free text or a raw error message.
  last_error_code   text,

  created_at        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index if not exists sidecar_brand_moments_org_idx
  on sidecar_brand_moments (org_id, meeting_id);
-- The retention sweep's index: find what has aged out without scanning blobs.
create index if not exists sidecar_brand_moments_age_idx
  on sidecar_brand_moments (updated_at);
create table if not exists schema_migrations (version text primary key, applied_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
