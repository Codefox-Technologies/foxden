-- Arctic — Postgres schema.
--
-- One JSON document per meeting (`data jsonb`), plus promoted columns for
-- indexing and webhook lookups. Transcript segments live in their own table so
-- appends are atomic + idempotent (`on conflict do nothing` by
-- (meeting_id, seg_id)).
--
-- Applied on every boot by scripts/migrate.mjs, so every statement here is
-- idempotent: `create ... if not exists`, `add column if not exists`,
-- `create or replace function`. A column added later goes in its table's
-- `create table` AND as an `alter table ... add column if not exists` below it,
-- so a database created by an older build grows it.
--
-- Timestamps are ISO-8601 TEXT ('2026-09-28T10:00:00.000Z'), not timestamptz.
-- That is the format the app has always written and compared as strings (the
-- stuck-meeting sweep, the dispatch reaper, every `started_at` range), and the
-- SQLite era's rows arrive in it verbatim. arctic_now() produces exactly it.
--
-- The meetings, chat and transcript search indexes are columns on their own
-- rows (generated tsvectors and the blind-index term array), not side tables:
-- a delete removes the row and its index entry together.

create or replace function arctic_now() returns text
  language sql stable
  as $$ select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

-- A JSON value if it is an array, else the empty array. Every read that walks
-- a list inside `meetings.data` goes through this, so a missing or malformed
-- field reads as "no entries" rather than raising.
create or replace function arctic_arr(v jsonb) returns jsonb
  language sql immutable
  as $$ select case when jsonb_typeof(v) = 'array' then v else '[]'::jsonb end $$;

-- What the meetings full-text index sees: title, tl;dr, topics, notes,
-- participants and invited attendees' names/emails. Kept as prose (for
-- ts_headline's snippet); arctic_search_tokens() below is what gets indexed.
-- pg_restore clears search_path. A parsed SQL body binds the helper at
-- definition time and records its dependency, including in non-public schemas.
create or replace function arctic_meeting_search_text(d jsonb) returns text
  language sql immutable
  begin atomic
    select concat_ws(' ',
      d->>'title',
      d->'summary'->>'tldr',
      (select string_agg(e #>> '{}', ' ') from jsonb_array_elements(arctic_arr(d->'summary'->'topics')) e
        where jsonb_typeof(e) in ('string', 'number')),
      d->>'rawNotes',
      d->>'enhancedNotes',
      (select string_agg(e #>> '{}', ' ') from jsonb_array_elements(arctic_arr(d->'participants')) e
        where jsonb_typeof(e) in ('string', 'number')),
      (select string_agg(coalesce(a->>'displayName', a->>'email', ''), ' ')
         from jsonb_array_elements(arctic_arr(d->'invitedAttendees')) a
        where jsonb_typeof(a) = 'object'));
  end;

-- Punctuation becomes a word break before indexing, so "jane@acme.com" is
-- searchable as `jane`, `acme` and `com` (Postgres' parser would otherwise keep
-- an email or a URL as one token). The `simple` configuration does no stemming,
-- matching the SQLite index this replaced: the index holds whole words.
create or replace function arctic_search_tokens(t text) returns tsvector
  language sql immutable
  as $$ select to_tsvector('simple', regexp_replace(lower(coalesce(t, '')), '[^[:alnum:]]+', ' ', 'g')) $$;

-- A search box's words as a query over arctic_search_tokens: the same word
-- breaks, every word required, each word a prefix ("pric" finds "pricing";
-- "price" still does not, as there is no stemming). Every word reaches
-- to_tsquery as a quoted literal of letters and digits only, so nothing a
-- person types can change the query's shape. A query with no words (or only
-- words over 200 characters) is the empty query, which matches nothing.
-- Changing this needs no reindex: the stored tsvectors are untouched.
create or replace function arctic_search_query(q text) returns tsquery
  language sql immutable
  as $$
    select coalesce(
      (select to_tsquery('simple', string_agg(quote_literal(w) || ':*', ' & '))
         from regexp_split_to_table(regexp_replace(lower(coalesce(q, '')), '[^[:alnum:]]+', ' ', 'g'), ' ') w
        where w <> '' and length(w) <= 200),
      plainto_tsquery('simple', ''))
  $$;

create table if not exists meetings (
  id                 text primary key,
  bot_id             text unique,
  status             text not null,
  started_at         text not null default arctic_now(),
  org_id             text,
  created_by         text,
  visibility         text not null default 'org',
  calendar_event_id  text,
  join_slot          text,
  -- Why a failed meeting failed, as a countable value (lib/types.ts
  -- MeetingFailureCode). Mirrors `data.failureCode`; promoted so "the last 50
  -- failures, by reason" is a query. NULL on every row that did not fail, and
  -- on rows that failed before the taxonomy existed.
  failure_code       text,
  -- The bot whose "done" has started the end-of-meeting work (the extensions'
  -- final pass, the title, the notes), claimed by one conditional UPDATE
  -- (lib/db.ts claimFinishByBotId) so a redelivered "done" runs it once. A
  -- column, not a key in `data`: upsertMeeting rewrites the whole doc, and a
  -- writer holding an older copy would put the claim back to unset.
  finished_bot_id    text,
  data               jsonb not null,
  search_tsv         tsvector generated always as (arctic_search_tokens(arctic_meeting_search_text(data))) stored,
  -- A PRIVATE ("Only you") meeting's written content (title, notes, summary,
  -- people's names; lib/meeting-seal.ts decides which fields), moved out of
  -- `data` into one AES-256-GCM blob, with the id of the key that sealed it and
  -- the blind-index terms of its words (the transcript's scheme,
  -- lib/sealed-content.ts). All three NULL for a meeting that is not private,
  -- and for a private one written before this existed until the boot sweep
  -- (lib/db.ts sealMeetingBatch) seals it. `search_tsv` above is generated from
  -- `data`, so it sees no content of a sealed row. A reader merges the blob under
  -- `data`, and a content key present in `data` wins: it is the later write.
  sealed             text,
  sealed_key_id      text,
  bi_terms           text[]
);
alter table meetings add column if not exists finished_bot_id text;
alter table meetings add column if not exists sealed text;
alter table meetings add column if not exists sealed_key_id text;
alter table meetings add column if not exists bi_terms text[];
-- Where Library filed this call's notes, as Library's answer to the push last said (lib/library-filed.ts): a short
-- list of page ids, each with the Fennec company whose client space holds it, or NULL while nothing is filed. Ids
-- only, never content. A column, not a key of `data`: the outbox writes it, and a save of the meeting never does.
alter table meetings add column if not exists library_filed jsonb;
create index if not exists meetings_started_at_idx on meetings (started_at desc);
create index if not exists meetings_org_started_idx on meetings (org_id, started_at desc);
create index if not exists meetings_failure_code_idx
  on meetings (failure_code, started_at desc)
  where failure_code is not null;
create index if not exists meetings_search_idx on meetings using gin (search_tsv);
create index if not exists meetings_bi_idx on meetings using gin (bi_terms);

-- One-bot-per-calendar-instance dedup, org-wide (partial unique index).
-- The join-slot key buckets the start into 120s windows so the same instance
-- dedups while next week's recurring instance (different bucket) does not.
create unique index if not exists meetings_cal_event_idx
  on meetings (created_by, calendar_event_id)
  where calendar_event_id is not null;
create unique index if not exists meetings_join_slot_idx
  on meetings (join_slot)
  where calendar_event_id is not null and join_slot is not null;
-- A cancelled meeting holds no slot (lib/db.ts upsertMeeting); rows cancelled before that rule let go of theirs here.
update meetings set join_slot = null where status = 'cancelled' and join_slot is not null;

-- Link sharing for meetings: "anyone with the link can view" (Corsac 0019 parity).
-- One live link per meeting, keyed by meeting_id. The token is a plaintext bearer
-- capability — the panel must be able to re-show the URL, and holding it IS the
-- entitlement. Revoke = delete the row; rotate = replace the token; expiry is
-- optional (ISO text, null = never). Per-person shares live in
-- meetings.data.sharedWith, folded into the same visibility predicate.
create table if not exists meeting_share_links (
  meeting_id  text primary key references meetings(id) on delete cascade,
  token       text unique not null,
  expires_at  text,
  created_by  text,
  created_at  text not null default arctic_now()
);
-- The owner also shows it to the invited people from outside, on the client door Library keeps
-- (lib/client-door.ts). Off until they tick it: a link may have been made for somebody else.
alter table meeting_share_links add column if not exists for_clients boolean not null default false;

-- Transcript segments. Appends are atomic + idempotent via `on conflict do
-- nothing` keyed by (meeting_id, seg_id), so concurrent webhooks can't clobber
-- each other and a redelivered segment is a no-op.
--
-- `seq` is the live transcript's cursor (lib/db.ts listTranscriptAfter): the
-- insertion order, which neither `t` (arrives out of order on retries) nor
-- `created_at` (ties at millisecond resolution) gives. An identity value is
-- taken at insert time, not at commit, so two concurrent inserts for one
-- meeting could become visible out of order and a client could step over the
-- lower one for good. appendTranscriptSegment therefore takes a per-meeting
-- transaction lock before inserting; the cursor is only ever read per meeting.
-- Rows imported from SQLite keep their rowid as `seq`, so an open client's
-- cursor stays meaningful across the cutover.
create table if not exists transcript_segments (
  seq         bigint generated by default as identity,
  meeting_id  text not null references meetings(id) on delete cascade,
  seg_id      text not null,
  t           double precision not null default 0,
  -- Measured end of the segment's audio, seconds from the start of recording.
  -- NULL on legacy rows and untimed backends (readers estimate one chunk).
  t_end       double precision,
  speaker     text,
  speaker_id  text,
  text        text not null,
  created_at  text not null default arctic_now(),
  -- Which key sealed `text` (lib/transcript-crypto.ts): NULL = written before
  -- encryption, plaintext; 'plain' = no key configured, plaintext; otherwise a
  -- key fingerprint and `text` is ciphertext. The boot sweep brings every row
  -- to the current key.
  key_id      text,
  -- Transcript search is a BLIND index: transcript text is encrypted at rest,
  -- so what is indexed is the sorted, de-duplicated set of keyed hashes of the
  -- segment's words (lib/transcript-crypto.ts transcriptIndexTerms). Nothing in
  -- it spells a word or keeps word order. NULL = not indexed yet; the boot
  -- sweep fills it (rows imported from SQLite arrive NULL, because the SQLite
  -- index was contentless and cannot be read back).
  bi_terms    text[],
  primary key (meeting_id, seg_id)
);
-- Where the words came from when it was not Arctic's own transcription:
-- 'meet_captions' = Google Meet's live captions, 'stt_tab' = the
-- sound of a meeting tab, sent by the page of the person who started it. NULL = transcribed from
-- the bot's audio (every row written before this column existed).
alter table transcript_segments add column if not exists source text;
create unique index if not exists transcript_segments_seq_key on transcript_segments (seq);
create index if not exists transcript_segments_meeting_idx
  on transcript_segments (meeting_id, t, created_at);
create index if not exists transcript_segments_meeting_seq_idx
  on transcript_segments (meeting_id, seq);
create index if not exists transcript_segments_bi_idx
  on transcript_segments using gin (bi_terms);

-- Transcript lines the meeting's owner removed (the beta "remove this part").
-- Ids only, never text: its one job is to stop a late redelivery from the bot
-- (callbacks are at-least-once) re-inserting a line that was deliberately
-- removed, which `on conflict do nothing` on the segment key alone would allow.
-- t / t_end: the removed line's span in the recording (ARC-165). The
-- re-transcribe pass re-reads the same audio and would hand the removed words
-- back under a fresh segment id, which no id tombstone stops: the swap drops
-- any new line overlapping a recorded span instead. NULL on tombstones written
-- before the columns existed (id protection only), and on rows whose line had
-- no measured end (t_end, like transcript_segments).
create table if not exists transcript_redactions (
  meeting_id  text not null references meetings(id) on delete cascade,
  seg_id      text not null,
  t           double precision,
  t_end       double precision,
  primary key (meeting_id, seg_id)
);
alter table transcript_redactions add column if not exists t double precision;
alter table transcript_redactions add column if not exists t_end double precision;

-- Post-meeting corrections layer (lib/corrections-*.ts, ARC-162): the names,
-- products and acronyms a local LLM pass says the STT misheard, one row per
-- distinct (segment, original, replacement). The stored transcript keeps what
-- was heard, exactly as the org glossary's view-time pass promises
-- (lib/glossary.ts); these rows are a second, undoable view of the same text,
-- applied at read time and never written into transcript_segments.
--
-- Anchoring is seg_id + the match text (`original`), deliberately not character
-- offsets: segment text is encrypted at rest and never rewritten, but offsets
-- would drift silently if that ever changed, while a text anchor validates
-- itself at read time (no match, inert). One row covers every whole-word
-- occurrence of `original` in that segment, which also makes a re-run
-- idempotent: the unique key collides, `on conflict do nothing` keeps the row,
-- and an undone correction stays undone (undo is the user's word; a later pass
-- never resurrects it). `source` records who proposed it (llm | glossary);
-- `status` applied | undone.
create table if not exists transcript_corrections (
  id          text primary key,
  meeting_id  text not null references meetings(id) on delete cascade,
  seg_id      text not null,
  original    text not null,
  replacement text not null,
  term        text not null,
  source      text not null default 'llm',
  reason      text,
  status      text not null default 'applied',
  created_at  text not null default arctic_now(),
  undone_at   text,
  unique (meeting_id, seg_id, original, replacement)
);
create index if not exists transcript_corrections_meeting_idx
  on transcript_corrections (meeting_id, status);

-- Post-meeting corrections layer (lib/corrections-*.ts, ARC-162): the names,
-- products and acronyms a local LLM pass says the STT misheard, one row per
-- distinct (segment, original, replacement). The stored transcript keeps what
-- was heard, exactly as the org glossary's view-time pass promises
-- (lib/glossary.ts); these rows are a second, undoable view of the same text,
-- applied at read time and never written into transcript_segments.
--
-- Anchoring is seg_id + the match text (`original`), deliberately not character
-- offsets: segment text is encrypted at rest and never rewritten, but offsets
-- would drift silently if that ever changed, while a text anchor validates
-- itself at read time (no match, inert). One row covers every whole-word
-- occurrence of `original` in that segment, which also makes a re-run
-- idempotent: the unique key collides, `on conflict do nothing` keeps the row,
-- and an undone correction stays undone (undo is the user's word; a later pass
-- never resurrects it). `source` records who proposed it (llm | glossary);
-- `status` applied | undone.
create table if not exists transcript_corrections (
  id          text primary key,
  meeting_id  text not null references meetings(id) on delete cascade,
  seg_id      text not null,
  original    text not null,
  replacement text not null,
  term        text not null,
  source      text not null default 'llm',
  reason      text,
  status      text not null default 'applied',
  created_at  text not null default arctic_now(),
  undone_at   text,
  unique (meeting_id, seg_id, original, replacement)
);
create index if not exists transcript_corrections_meeting_idx
  on transcript_corrections (meeting_id, status);

-- In-call chat messages (#502) — what participants typed into the meeting's
-- chat panel, captured by the bot. Same idempotency contract as
-- transcript_segments, keyed by (meeting_id, msg_id). `t` is seconds from the
-- meeting's start (derived from `at` minus started_at at insert); `at` keeps
-- the bot-clock ISO as ground truth. `sender` is the display name when the bot
-- could attribute the line, else null.
--
-- `text` is encrypted at rest for EVERY meeting, whatever its visibility
-- (lib/sealed-content.ts, scope 'chat'), exactly as transcript text is: `key_id`
-- NULL = written before encryption, plaintext; 'plain' = no key configured,
-- plaintext; otherwise a key fingerprint and `text` is ciphertext, bound to the
-- meeting and message id. Search is a blind index, `bi_terms` (keyed hashes of
-- the message's words, no positions). The boot sweep (lib/db.ts sealChatBatch)
-- brings every row to the current key.
create table if not exists meeting_chat_messages (
  meeting_id  text not null references meetings(id) on delete cascade,
  msg_id      text not null,
  t           double precision not null default 0,
  at          text,
  sender      text,
  text        text not null,
  created_at  text not null default arctic_now(),
  key_id      text,
  bi_terms    text[],
  -- Retired. This was a generated tsvector of `text`, a plaintext index of
  -- sealed content. A database made by an older build still has the generated
  -- column; the ALTER below turns it into a plain one (so a build from before
  -- this change still inserts, and its chat search simply finds nothing), and
  -- the sweep sets it to NULL on every row. Nothing reads it.
  search_tsv  tsvector,
  primary key (meeting_id, msg_id)
);
alter table meeting_chat_messages add column if not exists key_id text;
alter table meeting_chat_messages add column if not exists bi_terms text[];
alter table meeting_chat_messages alter column search_tsv drop expression if exists;
drop index if exists meeting_chat_messages_search_idx;
create index if not exists meeting_chat_messages_meeting_idx
  on meeting_chat_messages (meeting_id, t, created_at);
create index if not exists meeting_chat_messages_bi_idx
  on meeting_chat_messages using gin (bi_terms);

-- What each bot's meeting cost the bot-service box: its own cgroup's cpu and
-- memory (bot-service worker/usage.ts), reported once at teardown. Keyed by
-- the bot, so a redelivered report is a no-op (`on conflict do nothing`).
-- `meeting_id` and `platform` are read off the meeting carrying the bot when
-- the report lands, and are null when none does. Numbers only: nothing here
-- says what was said or who said it. MB are MiB; a null peak is a reading
-- that never succeeded.
create table if not exists bot_usage (
  bot_id             text primary key,
  meeting_id         text,
  platform           text,
  wall_sec           double precision not null,
  cpu_sec            double precision not null,
  avg_cores          double precision not null,
  peak_window_cores  double precision,
  peak_mem_mb        integer,
  peak_anon_mb       integer,
  samples            integer not null,
  created_at         text not null default arctic_now()
);

-- Tenancy.
create table if not exists organizations (
  id          text primary key,
  domain      text unique not null,
  name        text not null,
  created_at  text not null default arctic_now()
);

-- `deactivated_at` is the account off-switch. Soft only: a user who owns a
-- meeting or a calendar connection cannot be deleted without taking the
-- history naming them with it. Null means active. Deactivating also deletes
-- the user's rows from any session store.
create table if not exists users (
  id              text primary key,
  email           text unique not null,
  name            text,
  image           text,
  org_id          text not null references organizations(id),
  role            text not null default 'member',
  created_at      text not null default arctic_now(),
  last_login      text,
  deactivated_at  text,
  recap_email     boolean not null default false,
  password_hash   text,
  password_set_at text
);
create index if not exists users_org_idx on users (org_id, email);
-- "Email me a recap of meetings I own" (lib/recap-email.ts). Off unless
-- the person turns it on: nobody is opted into mail by an upgrade.
alter table users add column if not exists recap_email boolean not null default false;
-- Retired 10 Nov 2026 and no longer read: it was the invitee's default-on
-- missed-meeting summary. An invitee is passive now; the owner decides
-- (recap_invitees below). Kept, undropped, so an older build still boots.
alter table users add column if not exists missed_summary_email boolean not null default true;
-- The meeting owner's choice: also email their meetings' recap to the
-- workspace members they invited (lib/recap-email.ts). Off unless the owner
-- turns it on; an invitee has no switch of their own.
alter table users add column if not exists recap_invitees boolean not null default false;
-- 'person' or 'agent'. An agent's row is made by Codefox Admin's member
-- invitation (`provisionAgent` in lib/members.ts), never by a sign-in, and no
-- sign-in may land on it (`admitIdentity`). Every existing row is a person.
alter table users add column if not exists kind text not null default 'person';

-- Built-in email + password sign-in (lib/password-accounts.ts). Null means the
-- account has no password: it signs in through SSO, or not at all until an
-- admin hands it a reset link. The hash is argon2id
-- (lib/password.ts), never the password.
alter table users add column if not exists password_hash text;
alter table users add column if not exists password_set_at text;

-- One-time password-reset links an admin generates on the People page. Like
-- invitations, the token is stored hashed, so a dump yields no usable link.
-- Single use (`used_at`), and dead after `expires_at` (24 hours).
create table if not exists password_resets (
  id          text primary key,
  user_id     text not null references users(id),
  token_hash  text unique not null,
  created_by  text,
  expires_at  text not null,
  used_at     text,
  created_at  text not null default arctic_now()
);
create index if not exists password_resets_user_idx on password_resets (user_id);

-- Outstanding invitations. An invite is a *pending row about an email address*,
-- not a user: the account does not exist until the person signs in. The token
-- is stored hashed, never raw, so a database dump never yields a usable
-- invitation link. A row past `expires_at` is dead and drops out of the
-- pending list rather than being swept.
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
  created_at  text not null default arctic_now()
);
-- One live invitation per address per org. Partial, so a used or revoked
-- invitation does not block re-inviting somebody who never accepted the first.
create unique index if not exists user_invites_live_idx
  on user_invites (org_id, lower(email))
  where used_at is null and revoked_at is null;
create index if not exists user_invites_org_idx on user_invites (org_id, expires_at);

-- Org-level defaults an admin sets once. No foreign key: the single-tenant
-- install resolves an org id without ever writing an `organizations` row.
create table if not exists org_settings (
  org_id            text primary key,
  default_sharing   text not null default 'org',
  updated_at        text not null default arctic_now(),
  updated_by        text
);

-- Per-user calendar connection for bot auto-join. Refresh/access tokens are
-- AES-256-GCM at rest (lib/crypto.ts); key_version records which key encrypted
-- the row so a rotation can decrypt old rows during the overlap.
-- granted_scopes is the OAuth scopes the user consented to, as a JSON array
-- string.
create table if not exists calendar_connections (
  user_id         text primary key references users(id),
  org_id          text not null references organizations(id),
  -- google | microsoft. The default is the backfill: every row that predates
  -- the column is a Google connection.
  provider        text not null default 'google',
  -- The connected account's address. Named for Google because it predates the
  -- provider column; on a provider='microsoft' row it holds the Microsoft 365
  -- address.
  google_email    text not null,
  refresh_token   text not null,
  access_token    text,
  token_expiry    text,
  auto_join       integer not null default 0,   -- legacy boolean, dual-written alongside auto_join_rule
  auto_join_rule  text not null default 'none', -- all | organizer_only | none (legacy external/internal read as none)
  -- internal | all | none — which calendar imports are shared with the org as
  -- they land. NULLABLE with NO default, deliberately: NULL means "this user has
  -- never answered", which every rule evaluation reads as 'none' and the
  -- first-run card keys off. A default would answer on the user's behalf.
  auto_share_rule text,
  key_version     integer not null default 1,
  granted_scopes  text not null default '[]',
  last_synced_at  text,
  -- When the provider refused the refresh token for good (revoked, expired,
  -- MFA required). NULL means healthy. Set by the first failed refresh, cleared
  -- by the next successful refresh or a reconnect; while set, the sync sweep
  -- skips the row and the app asks the user to reconnect.
  needs_reconnect_at text,
  created_at      text not null default arctic_now(),
  updated_at      text not null default arctic_now()
);
alter table calendar_connections add column if not exists needs_reconnect_at text;
-- A connection nobody chose a rule for never records anyone. Defaults only; stored rows keep their rule.
alter table calendar_connections alter column auto_join set default 0;
alter table calendar_connections alter column auto_join_rule set default 'none';

-- What the sync keeps of each connection (lib/calendar-changes.ts, lib/calendar-push.ts): the provider's change token,
-- so a minute with nothing new reads nothing, and the push channel, so a change is heard of at once. All of it can be
-- lost: the next sync reads the calendar whole and asks for a new channel. It goes when a person connects again.
create table if not exists calendar_watches (
  user_id       text primary key references calendar_connections(user_id) on delete cascade,
  change_token  text,
  token_made_at timestamptz,
  -- The last whole read, and whether another is due although nothing changed here (a teammate's meeting made room).
  read_at       timestamptz,
  read_due      boolean not null default true,
  channel_id    text unique,
  -- Google's resource id, or the Graph subscription's.
  channel_ref   text,
  channel_until timestamptz,
  -- When the provider last refused a channel: asked again hours later, not every minute.
  push_refused_at timestamptz
);

-- Each person's own calendar as the sync last read it (lib/calendar-events.ts): every event, call or not, 90 days back
-- and 60 ahead. Theirs alone: every read is by user_id, with no manager or Owner path, and a meeting (one per call for
-- the whole org) is a separate row that this neither makes nor shows to anybody. What it says is sealed as tokens are;
-- the times are not, so a window can be read.
create table if not exists calendar_events (
  user_id     text not null references calendar_connections(user_id) on delete cascade,
  event_id    text not null,
  -- UTC ISO, or a date alone for an all-day event.
  starts_at   text not null,
  ends_at     text not null,
  sealed      text not null,
  key_version integer not null,
  -- The provider's own last change, so an older read never undoes a newer one; and when the read that wrote it began.
  changed_at  text,
  read_at     timestamptz not null,
  primary key (user_id, event_id)
);
create index if not exists calendar_events_when_idx on calendar_events (user_id, starts_at);

-- Whose calendar is not to be copied from Fennec (lib/calendar-copy.ts): it was once, or they disconnected theirs here.
create table if not exists calendar_copies (
  user_id text primary key references users(id) on delete cascade,
  at      timestamptz not null default now()
);

-- The Google Drive grant behind the recording import (lib/import/drive.ts).
-- Its own table, not calendar_connections: that row is one per person, may be
-- Microsoft, and connecting it starts a calendar sync. Tokens are encrypted
-- exactly as calendar_connections' are (lib/crypto.ts), key_version mirrors it.
create table if not exists drive_connections (
  user_id            text primary key references users(id),
  org_id             text not null references organizations(id),
  google_email       text not null,
  refresh_token      text not null,
  access_token       text,
  token_expiry       text,
  key_version        integer not null default 1,
  granted_scopes     text not null default '[]',
  needs_reconnect_at text,
  created_at         text not null default arctic_now(),
  updated_at         text not null default arctic_now()
);

-- One recording, one meeting per person (lib/import/handlers.ts): a second
-- import of the same source key hits this index and returns the first.
create unique index if not exists meetings_import_source_idx
  on meetings (created_by, ((data->'import'->>'sourceKey')))
  where data->'import'->>'sourceKey' is not null;
-- A person's recent imports, newest request first (listImportsForUser).
create index if not exists meetings_import_requested_idx
  on meetings (created_by, ((data->'import'->>'requestedAt')) desc)
  where data ? 'import';

-- Calendar events whose meeting the owner deleted. Ids, a start and a hash
-- only, never the title, the guests or the link: its one job is to stop the
-- calendar sync (lib/sync-plan.ts) importing the same event again, which its
-- 90-day look-behind otherwise does on the next tick. event_id is the
-- provider's event id, the part of meetings.calendar_event_id before the first
-- ':'. started_at and finished describe the deleted row: a finished one stays
-- deleted at its own slot, anything else wherever the instance moves (planner
-- rule 7). join_slot_hash is a SHA-256 of the row's meetings.join_slot, so a
-- teammate's sync, which dedupes org-wide on that slot, does not import the
-- call either. deleteMeeting writes it and prunes rows older than 120 days, by
-- when the event has left the sync's window.
create table if not exists deleted_calendar_events (
  owner_user_id  text not null,
  event_id       text not null,
  org_id         text not null,
  started_at     text not null,
  finished       boolean not null,
  join_slot_hash text not null,
  deleted_at     text not null default arctic_now(),
  primary key (owner_user_id, event_id)
);
create index if not exists deleted_calendar_events_org_idx on deleted_calendar_events (org_id);

-- App-level secrets that must survive restarts. Values are AES-256-GCM at rest
-- via lib/crypto.ts; key_version mirrors calendar_connections.
create table if not exists app_secrets (
  key          text primary key,
  value        text not null,
  key_version  integer not null default 1,
  updated_at   text not null default arctic_now()
);

-- People-image cache (lib/people-images.ts). Org-scoped so a photo stored
-- under one tenant never surfaces for a viewer in another.
create table if not exists people_images (
  org_id      text not null,
  email       text not null,
  image_url   text not null,
  source      text not null,
  fetched_at  text not null default arctic_now(),
  primary key (org_id, email)
);

-- When each org's people-image cache was last refreshed from the People API,
-- whether or not the refresh found a photo. The weekly cron gate reads this,
-- not min(people_images.fetched_at): an org whose directory has no photos
-- keeps an empty cache, and an empty cache read as "never imported" re-ran the
-- refresh every minute.
create table if not exists people_images_refreshes (
  org_id        text primary key,
  refreshed_at  text not null default arctic_now()
);

-- ---- Meeting reminders ("bring this up next time") -------------------------
-- Posted into the chat of the next call the bot joins for the user. `match`
-- narrows it to meetings whose title contains that text. Delivery is one-shot.
create table if not exists meeting_reminders (
  id text primary key,
  org_id text not null,
  user_id text not null,
  text text not null,
  match text,
  created_at text not null default arctic_now(),
  delivered_at text,
  delivered_meeting_id text
);
create index if not exists meeting_reminders_pending_idx
  on meeting_reminders (user_id, delivered_at);

-- ---- Per-org identity (multi-tenant white-label) ----------------------------
-- What THIS org is called and what it looks like. Env stays the install-wide
-- default; a row here overrides it for one tenant. Every column is nullable
-- and NULL means "use the install default". Images are `data:` URLs because
-- the bytes travel inline in the bot dispatch payload (lib/bot.ts). No org_id
-- foreign key: single-tenant installs never write an `organizations` row.
-- `byline`: NULL inherits, the literal 'none' hides it, anything else replaces.
create table if not exists org_branding (
  org_id        text primary key,
  bot_name      text,
  bot_image     text,
  product_name  text,
  mark_image    text,
  byline        text,
  updated_at    text not null default arctic_now(),
  updated_by    text
);

-- ---- Meeting glossary (lib/glossary.ts, lib/glossary-store.ts) -------------
-- The org's names and terms, spelled the way the org spells them, with the
-- ways speech recognition mishears each one. Admins write it, members read
-- it; the notes prompt and the spelling pass both use it. One row per term,
-- `position` keeps the admin's order. `sounds_like` is a JSON array of
-- strings. No org_id foreign key, for the same reason as org_branding.
create table if not exists org_glossary_terms (
  org_id       text not null,
  term         text not null,
  sounds_like  jsonb not null default '[]'::jsonb,
  note         text,
  position     integer not null default 0,
  updated_at   text not null default arctic_now(),
  updated_by   text,
  primary key (org_id, term)
);
create unique index if not exists org_glossary_terms_lower_idx on org_glossary_terms (org_id, lower(term));

-- ---- Glossary learning (lib/glossary-learn.ts, lib/glossary-scan.ts) ------
-- After a meeting is written up, a scan counts where each term (and each
-- pending suggestion) was said, and asks the AI gateway for names and jargon
-- the glossary is missing. Nothing it finds is written to org_glossary_terms:
-- it lands here as a suggestion an admin accepts or dismisses.
--
-- One row per (term, meeting): `term_key` is lower(term) of the entry or
-- suggestion the hits were counted for, `hits` how often it or one of its
-- "sounds like" forms was said. Kept apart from org_glossary_terms because the
-- settings page replaces that list whole, and a save must not lose history.
create table if not exists org_glossary_sightings (
  org_id      text not null,
  term_key    text not null,
  meeting_id  text not null,
  hits        integer not null,
  seen_at     text not null,
  primary key (org_id, term_key, meeting_id)
);
create index if not exists org_glossary_sightings_meeting_idx on org_glossary_sightings (meeting_id);

-- A proposed term. `kind` 'new' is a term the glossary lacks; 'variants'
-- proposes more "sounds like" forms for the existing term named in `term`.
-- `status` pending | accepted | dismissed. Decided rows stay, so a scan never
-- proposes again what someone already turned down (or took and later removed).
create table if not exists org_glossary_suggestions (
  id           text primary key,
  org_id       text not null,
  term         text not null,
  kind         text not null default 'new',
  category     text,
  sounds_like  jsonb not null default '[]'::jsonb,
  note         text,
  status       text not null default 'pending',
  created_at   text not null default arctic_now(),
  updated_at   text not null default arctic_now(),
  decided_at   text,
  decided_by   text
);
create unique index if not exists org_glossary_suggestions_term_idx
  on org_glossary_suggestions (org_id, lower(term));
create index if not exists org_glossary_suggestions_status_idx
  on org_glossary_suggestions (org_id, status);

-- The scan ledger: one row per meeting, so a scan runs once per meeting
-- however many times the write-up is re-run, and a restart picks up the ones
-- left queued or running. `state` queued | running | done | failed.
create table if not exists glossary_scans (
  meeting_id  text primary key,
  org_id      text not null,
  state       text not null,
  ai          boolean not null default false,
  proposed    integer not null default 0,
  error       text,
  updated_at  text not null default arctic_now()
);
create index if not exists glossary_scans_state_idx on glossary_scans (state);

-- ---- Fleet-wide MCP audit rail (producer half) -----------------------------
-- One row per MCP tool call into `mcp_call_out`, transactional with the call;
-- a periodic flush POSTs pending batches to admin's `/api/mcp/events`. The
-- shared producer contract lives in `@codefox/shared/contracts/mcp-events-client`.
-- Timestamps here are integer epoch seconds (machine-only table).
create table if not exists mcp_call_out (
  -- Insertion order: `created_at` is whole seconds, so it ties within a
  -- second, and the flush must stay first-in first-out.
  seq         bigint generated by default as identity,
  id          text primary key,
  payload     text not null,                    -- JSON.stringify(McpCallEvent)
  created_at  bigint not null,
  posted_at   bigint,
  attempts    integer not null default 0,
  last_error  text
);
create index if not exists mcp_call_out_flush_idx on mcp_call_out (posted_at, created_at, seq);

-- ---- Suite event feed (producer half) -------------------------------------
-- One row per suite event ("a meeting ended"), written in the same statement
-- scope as the thing that happened; a periodic flush POSTs pending rows to
-- admin's `/api/events`. Contract: `@codefox/shared/contracts/suite-events`.
-- Nothing is written unless Codefox Admin is connected (lib/suite-events.ts).
create table if not exists suite_event_outbox (
  id          text primary key,                 -- soe_ + random
  event       jsonb not null,                   -- SuiteEvent
  created_at  timestamptz not null default now(),
  posted_at   timestamptz,
  attempts    integer not null default 0,
  last_error  text
);
create index if not exists suite_event_outbox_pending_idx
  on suite_event_outbox (created_at) where posted_at is null;
-- One row per event id, so a transition that runs twice announces once.
create unique index if not exists suite_event_outbox_event_id_idx
  on suite_event_outbox ((event->>'id'));

-- Directive stream cursor. One row. Sentinel matches `MCP_DIRECTIVE_CURSOR_START`.
create table if not exists mcp_directive_cursor (
  id          text primary key default 'singleton',
  cursor      text not null default '00000000000000000000',
  updated_at  bigint
);
insert into mcp_directive_cursor (id, cursor) values ('singleton', '00000000000000000000')
  on conflict (id) do nothing;

-- Disabled sets. One row per disabled subject; `enable` deletes the row. These
-- (the retired OAuth grants' own switch went with them; the refusal check reads these).
create table if not exists mcp_disabled_connections (
  key_ref     text primary key,
  reason      text,
  applied_at  bigint not null
);
create table if not exists mcp_disabled_identities (
  identity_ref text primary key,
  reason       text,
  applied_at   bigint not null
);
create table if not exists mcp_disabled_tools (
  tool        text primary key,
  reason      text,
  applied_at  bigint not null
);

-- Per-tool ceiling: NULL calls_per_day means "unset" (uncapped).
create table if not exists mcp_tool_call_limits (
  tool           text primary key,
  calls_per_day  integer,
  applied_at     bigint not null
);

-- ---- CRM bridge outbox (lib/crm-outbox.ts) ---------------------------------
-- What the CRM (CRM_WEBHOOK_URL) still has to hear about a meeting, retried
-- with backoff until it answers. One row per meeting, the latest intent: a new
-- one replaces `kind` and `emitted_at` and starts the attempts again, which
-- also keeps one meeting's events in order. Ids, codes and times only, never
-- the event: transcripts are encrypted at rest, so the event is rebuilt from
-- the meeting at send time with `emitted_at` as its emittedAt (a retry is the
-- same event to the receiver). No foreign key: a `deleted` row outlives its
-- meeting. `failed_at` set = gave up; the backfill route re-queues it.
create table if not exists crm_outbox (
  meeting_id       text primary key,
  org_id           text not null,
  kind             text not null check (kind in ('enhanced', 'deleted')),
  emitted_at       text not null,
  attempts         integer not null default 0,
  next_attempt_at  text not null default arctic_now(),
  last_error       text,
  failed_at        text,
  created_at       text not null default arctic_now(),
  updated_at       text not null default arctic_now()
);
create index if not exists crm_outbox_due_idx on crm_outbox (next_attempt_at) where failed_at is null;

-- The same outbox, for Library (its brain files a call shared with the org as
-- a page in the client's space): one row per meeting, the latest intent wins,
-- ids and times only, never content (lib/crm-outbox.ts, the "library" lane).
-- Its own table so a Library outage never holds the CRM's pushes back, nor the
-- reverse; written only while Library is paired (lib/crm-notify.ts).
create table if not exists library_outbox (
  meeting_id       text primary key,
  org_id           text not null,
  kind             text not null check (kind in ('enhanced', 'deleted')),
  emitted_at       text not null,
  attempts         integer not null default 0,
  next_attempt_at  text not null default arctic_now(),
  last_error       text,
  failed_at        text,
  created_at       text not null default arctic_now(),
  updated_at       text not null default arctic_now()
);
-- How many times a delivered push was kept to be sent again, to ask where the call was filed: Library files after
-- it answers, so the first answer names no page (lib/crm-outbox.ts, LIBRARY_LOOK_DELAYS_MS).
alter table library_outbox add column if not exists looks integer not null default 0;
create index if not exists library_outbox_due_idx on library_outbox (next_attempt_at) where failed_at is null;

-- Which calls Library asked for, per org (lib/library-pairing.ts): `shared`,
-- the calls shared with the whole org (what the lane sent before Library could
-- ask, and what it sends for an org with no row), or `matched`, every call
-- with notes and someone from outside on it. Library's admin's choice, told by
-- Library and written only by its signed message; `set_at` is when they made
-- it: the newest wins, except that a narrowing to `shared` always holds. No
-- row is ever written while Library is unpaired, and none is ever deleted, so
-- no row means Library never asked (nothing of a private call is sent).
create table if not exists library_wants (
  org_id      text primary key,
  calls       text not null check (calls in ('shared', 'matched')),
  set_at      text not null,
  updated_at  text not null default arctic_now()
);

-- One row per (meeting, person) a recap email was attempted for
-- (lib/recap-email.ts). The primary key is the idempotency key: a claim is an
-- insert-or-reclaim that only succeeds while `sent_at` is null and no live
-- claim holds the row, so a retried or concurrent notes-done never sends one
-- person the same meeting twice. Ids, times and a provider error only, never
-- content. No foreign key: the row is a ledger and may outlive its meeting.
create table if not exists meeting_recap_sends (
  meeting_id   text not null,
  user_id      text not null,
  org_id       text not null,
  claimed_at   text,
  sent_at      text,
  provider_id  text,
  attempts     integer not null default 0,
  last_error   text,
  created_at   text not null default arctic_now(),
  updated_at   text not null default arctic_now(),
  primary key (meeting_id, user_id)
);

-- The playground's daily AI allowance (lib/playground-limits.ts): model calls
-- per personal workspace per UTC day (`day` is YYYY-MM-DD). A count only,
-- never content. Written only while PLAYGROUND_MODE=on; the retention sweep
-- drops days long gone.
create table if not exists playground_ai_calls (
  org_id  text not null,
  day     text not null,
  calls   integer not null default 0,
  primary key (org_id, day)
);

-- Which schema documents were applied, and the one-shot jobs that ran
-- (scripts/migrate.mjs). a `sqlite-import` row marks a database filled
-- from an earlier build's SQLite file by the retired importer.
create table if not exists schema_migrations (
  version     text primary key,
  applied_at  text not null default arctic_now()
);

-- Booking links (lib/booking.ts): a kind of meeting a person offers ("Intro
-- call, 30 minutes") at a public address, /b/<slug>. The slug is unique across
-- the install because the address carries nothing else. `hours` is the weekly
-- pattern as JSON, each day a list of ["09:00","17:00"] stretches read in
-- `time_zone`. `crm_lead` is the owner's choice to tell the CRM about each
-- booking (off unless turned on; it does nothing while no CRM is paired).
create table if not exists booking_types (
  id            text primary key,
  user_id       text not null references users(id),
  org_id        text not null,
  slug          text not null unique,
  title         text not null,
  description   text not null default '',
  duration_min  integer not null,
  time_zone     text not null,
  hours         jsonb not null,
  buffer_min    integer not null default 0,
  notice_min    integer not null default 240,
  horizon_days  integer not null default 30,
  crm_lead      boolean not null default false,
  active        boolean not null default true,
  created_at    text not null default arctic_now(),
  updated_at    text not null default arctic_now()
);
create index if not exists booking_types_user_idx on booking_types (user_id, created_at);

-- One row per time somebody booked. `held` is a booking being written to the
-- host's calendar: it keeps the time from a second guest for a few minutes and
-- becomes `confirmed` with the event's id, or is deleted when the calendar
-- refused it. The guest's cancel link is a token stored hashed, so a dump
-- yields no usable link. The `crm_*` columns are the retry state of the one
-- message the CRM is owed, when the type asked for it. `type_id` is nulled when
-- the type is deleted; the row keeps the title it was booked under.
-- `calendar_account` is the calendar the event was written into
-- ("google:hana@acme.test"): a person who later connects a different one still
-- has these meetings in the old calendar, and nothing read from the new one
-- says anything about them.
create table if not exists bookings (
  id                   text primary key,
  type_id              text references booking_types(id) on delete set null,
  user_id              text not null references users(id),
  org_id               text not null,
  title                text not null,
  starts_at            text not null,
  ends_at              text not null,
  guest_name           text not null,
  guest_email          text not null,
  guest_note           text not null default '',
  guest_time_zone      text,
  status               text not null check (status in ('held', 'confirmed', 'cancelled')),
  event_id             text,
  calendar_account     text,
  meeting_url          text,
  cancel_token_hash    text not null unique,
  cancelled_at         text,
  cancelled_by         text check (cancelled_by in ('guest', 'host')),
  crm_state            text not null default 'none' check (crm_state in ('none', 'pending', 'sent', 'failed')),
  crm_attempts         integer not null default 0,
  crm_next_attempt_at  text,
  crm_last_error       text,
  created_at           text not null default arctic_now(),
  updated_at           text not null default arctic_now()
);
alter table bookings add column if not exists calendar_account text;
-- The reference a booking link carried (`?ref=`, another product's own, such as a signed outreach reference): opaque
-- here, kept with the booking and said to the suite in `arctic.meeting.booked`.
alter table bookings add column if not exists ref text check (ref is null or char_length(ref) between 1 and 200);
-- When Fennec is owed this booking as it stands now (lib/booking-fennec.ts), null for nothing owed.
alter table bookings add column if not exists fennec_due_at text;
alter table bookings add column if not exists fennec_attempts integer not null default 0;
create index if not exists bookings_fennec_due_idx on bookings (fennec_due_at) where fennec_due_at is not null;
create index if not exists bookings_user_starts_idx on bookings (user_id, starts_at);
create index if not exists bookings_guest_idx on bookings (user_id, guest_email, ends_at);
create index if not exists bookings_crm_due_idx on bookings (crm_next_attempt_at) where crm_state = 'pending';
-- Two guests can never hold the same start with the same person, whatever the
-- application checked first.
create unique index if not exists bookings_live_start_idx
  on bookings (user_id, starts_at)
  where status in ('held', 'confirmed');

-- The bell's notices (lib/notifications.ts), in the suite's one inbox
-- (`@codefox/shared/notifications/inbox`, the `inbox@1` chassis fragment, copied as is): a notice is
-- written already rendered, its sentence and the meeting's page, for the person
-- it is for; their choice per topic is `inbox_choices`. Read, settled and swept
-- after 30 days through the inbox's verbs. Rows go only to active members
-- (users rows), so no foreign key is needed to keep a guest out.
-- The old bell's feed and preference tables are dropped, not carried over: its
-- notices were a month of passing news. The drops are idempotent, like the rest.
drop table if exists notifications;
drop table if exists notification_preferences;
-- Arctic's MCP OAuth server went on 9 Nov 2026 (the gateway is the only door); its three tables go with the tool
-- endpoint move of 9 Dec 2026. Children first; the drops are idempotent, like the rest.
drop table if exists oauth_tokens;
drop table if exists oauth_codes;
drop table if exists oauth_clients;
CREATE TABLE IF NOT EXISTS inbox_notices (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  topic text NOT NULL,
  title text NOT NULL,
  body text,
  href text,
  actor_name text,
  tone text,
  group_key text,
  count integer NOT NULL DEFAULT 1,
  in_inbox boolean NOT NULL DEFAULT true,
  emailed_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inbox_notices_user_idx ON inbox_notices (user_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS inbox_notices_group_uq ON inbox_notices (user_id, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS inbox_choices (
  user_id text NOT NULL,
  topic text NOT NULL,
  inbox boolean NOT NULL,
  email_when text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic)
);

-- ---- Activity log (lib/activity.ts) ---------------------------------------
-- Who changed what in a workspace: a person's level, an invitation, the
-- company's defaults, the brand, a deleted meeting. One row per act, written
-- by the route that did it. Ids and the action key only, never what a record
-- said (no names, no addresses, no before and after), so a row travels to
-- Codefox Admin's one Activity log (GET /api/admin/activity) as it is. Read by
-- the managers on Settings, Activity log. `timestamptz` because the position
-- Admin reads after is (time, id) to the microsecond.
create table if not exists activity_log (
  id            text primary key,                 -- act_ + random
  org_id        text not null,
  at            timestamptz not null default now(),
  actor_kind    text not null,                    -- person | agent | system | key
  actor_id      text,                             -- users.id; null for the product itself
  action        text not null,                    -- member.role_changed, meeting.deleted, ...
  subject_type  text,
  subject_id    text
);
create index if not exists activity_log_org_idx on activity_log (org_id, at desc, id desc);
create index if not exists activity_log_at_idx on activity_log (at, id);

-- ---- Suite sign-out (app/api/auth/codefox/backchannel-logout) ---------------
-- Arctic's sessions are JWTs with no row to delete, so a suite sign-out is
-- recorded here instead: Codefox Admin names the browser's suite session
-- (`sid`) in each sign-in, which the session carries, and again in the logout
-- token it POSTs when that browser signs out anywhere. The `jwt` callback
-- (lib/session-refresh.ts) refuses a session whose `sid` is listed. A row is
-- needed only as long as a session can live (30 days); the route sweeps older.
create table if not exists codefox_signed_out (
  sid            text primary key,
  signed_out_at  timestamptz not null default now()
);
create index if not exists codefox_signed_out_at_idx on codefox_signed_out (signed_out_at);

-- Who Admin has removed, remembered across a restart: the last access list read, one row per Admin, so an Arctic that
-- comes up while Admin is not answering still refuses them. Ids, roles and dates only. The suite's access_fold@1
-- (packages/shared/src/db/chassis.mjs), used by packages/shared/src/contracts/access-fold.ts.
create table if not exists access_fold (
  origin      text primary key,
  cursor      text not null,
  entries     jsonb not null,
  updated_at  timestamptz not null default now()
);

-- ---- Secret meetings (lib/secret/) --------------------------------------------
-- A meeting transcribed, sealed and opened in its owner's browser only. These
-- two tables hold ciphertext the server has no key for: the vault key is made
-- in the browser and stored here only wrapped (by a passkey's WebAuthn PRF
-- output, and by a recovery code shown once), and every meeting is sealed with
-- it. Nothing on the server can read a title, a word or a note, so no search,
-- notes, CRM, Library, MCP tool or activity entry ever touches them. What the
-- server can see: that a person has a vault, how many secret meetings, when
-- each was saved and how big it is. Deleting a row is the end of it; a copy in
-- a backup stays ciphertext.
create table if not exists secret_vaults (
  user_id     text primary key,
  org_id      text not null,
  record      jsonb not null,                    -- lib/secret/vault.ts VaultRecord
  updated_at  timestamptz not null default now()
);
create table if not exists secret_meetings (
  id          text primary key,                  -- sec_ + 32 hex, made by the browser
  user_id     text not null,
  org_id      text not null,
  head        text not null,                     -- sealed { title, startedAt, durationSec }
  body        text not null,                     -- sealed { lines, notes }
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists secret_meetings_user_idx on secret_meetings (user_id, created_at desc);

-- ---- Action items on a work board ----------------------------------------------
-- What a meeting agreed, put on a board in the suite's work app by a person. Ids and
-- the item's address there only: what was agreed stays on the meeting, sealed as it
-- is. `carried` says the board holds the item's owner and day too, so the Today page
-- shows it from there and not twice.
create table if not exists meeting_work (
  meeting_id  text not null references meetings(id) on delete cascade,
  item_id     text not null,                    -- the action item (lib/action-items.ts)
  record_id   text not null,
  url         text not null,
  made_by     text not null,                    -- users.id
  carried     boolean not null default false,
  made_at     timestamptz not null default now(),
  primary key (meeting_id, item_id)
);
create index if not exists meeting_work_record_idx on meeting_work (record_id);
