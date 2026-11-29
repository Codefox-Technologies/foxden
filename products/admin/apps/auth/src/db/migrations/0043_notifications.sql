-- 0043_notifications: the console's bell.
--
-- The suite's rule is one bell, one panel and one settings modal in every product's sidebar; Admin had none. The
-- bell reads this person's feed (`GET /api/notifications`), and its settings modal reads and writes their choice per
-- topic (`/api/notifications/preferences`). Who is told: people who can use this console (a live `management`
-- grant, an active person, never an agent). Code: `src/modules/notifications/`.
--
-- Schema of record: `src/db/schema/notifications.ts`. The short version:
--
--  - `notifications`: one row per reader, a snapshot of the sentence and the console page it opens, bound to the
--    suite's store (`@codefox/shared/notifications/store.ts`). Rows older than 30 days are swept hourly.
--  - `notification_preferences`: one row per person per topic they changed (`@codefox/shared/notifications/
--    preferences.ts`). A topic nobody touched is its default (in the bell). Admin sends no notification mail, so
--    `email_when` stays `off`.
--  - `notification_watch`: the last state each watched thing was seen in (a product's setup, a product's AI
--    readiness, an event subscription's deliveries), so a notice is written when it changes, never on every look.
--
-- Additive only: three new tables, nothing existing touched. Never edit an applied migration; add a new file instead.

CREATE TABLE notifications (
  id          text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  topic       text NOT NULL,
  kind        text NOT NULL,
  title       text NOT NULL,
  body        text,
  href        text,
  actor_name  text,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),

  -- A console path, never an absolute URL: the bell routes it with the console's own router.
  CONSTRAINT notifications_href_ck CHECK (href IS NULL OR (href LIKE '/%' AND href NOT LIKE '//%'))
);

CREATE INDEX notifications_identity_idx ON notifications (identity_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (identity_id) WHERE read_at IS NULL;
CREATE INDEX notifications_created_idx ON notifications (created_at);

CREATE TABLE notification_preferences (
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  topic       text NOT NULL,
  inbox       boolean NOT NULL DEFAULT true,
  email_when  text NOT NULL DEFAULT 'off',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (identity_id, topic),

  CONSTRAINT notification_preferences_email_ck CHECK (email_when IN ('now', 'digest', 'off'))
);

CREATE TABLE notification_watch (
  key        text PRIMARY KEY,
  state      text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
