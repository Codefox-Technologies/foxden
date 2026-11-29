-- 0020_notifications: an in-app feed for document-lifecycle events.
--
-- The estate already tells the outside world about a lifecycle event two ways
-- — a transactional email (spec §7) and a signed customer webhook (spec §8).
-- Neither reaches the person sitting in the dashboard: an admin watching the
-- Documents list learns that a recipient signed only by refreshing or reading
-- their inbox. This table is the third channel, the one that lives inside the
-- app.
--
-- One row per (recipient user, event). The fan-out is computed at write time —
-- the document's owner plus every active admin — so the feed is a plain
-- keyset scan of one user's rows, no joins, no per-view access decision. That
-- also means a notification is a SNAPSHOT: `document_title` and `actor_name`
-- are copied in, so the row still reads correctly after the document is
-- renamed or tombstoned (spec §10 soft-delete). `document_id` keeps a live
-- reference for the "open the document" link and is nulled if the row is ever
-- hard-deleted.
--
-- Deliberately NOT part of the hash-linked evidence chain: who saw a dashboard
-- toast is derived convenience, not part of the signing ceremony — the same
-- reasoning visibility (0015), shares (0018) and view links (0019) used to
-- stay out of the document's events.
--
-- No per-user preference column yet: every eligible user is notified, and the
-- feed is read-only-until-read. A preferences table (mute a document, choose
-- channels, opt into "completions only") is the intended follow-up and lands
-- as its own migration when it does.
CREATE TABLE notifications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event text NOT NULL, -- 'recipient.signed' | 'document.completed' | 'recipient.declined'
  document_id text REFERENCES documents(id) ON DELETE SET NULL,
  document_title text NOT NULL, -- snapshot: survives a later rename/tombstone
  actor_name text, -- the recipient who signed/declined; null for document-level events
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The feed query: one user's rows, newest first.
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

-- The unread badge: count/scan only the rows that still matter. Partial, so it
-- stays small as read rows accumulate.
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;
