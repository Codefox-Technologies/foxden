-- Library, 0033: notifications, watching and email (phase 3, WS4; products/library/docs/notifications.md).
-- Self-contained: it changes notification_choices and notifications, makes five tables, and marks the
-- write path's waiting events done. It references users, organisations, pages and spaces only.
--
-- 1. **Choices for every topic** (design §9): phase 2 stored room activity's only. A choice's email is now
--    `now`, `digest` or `off` (`email_when`); phase 2's boolean becomes `now` (on) or `off`, and goes.
-- 2. **What an inbox entry still owes the digest**: `email_state` is `digest` while it waits for its
--    person's next digest and `mailed` once one carried it; `digest_on` is that digest's local date.
--    `in_inbox` is false for an entry kept only for the digest (a person who wants a topic by digest and
--    not in their inbox). `detail` is a coalesced entry's tally: one entry per watched page per digest
--    period, rewritten in place with who and how many, never one per version.
-- 3. **A person's notice settings** (`notice_settings`): their digest (`daily`, `weekdays` or `off`), its
--    hour and time zone (NULL: their organisation's), "watch what I create or edit" (on), and whether a
--    mention made by an AI comes like any mention or in the digest.
-- 4. **An organisation's defaults** (`notice_defaults`, `notice_default_choices`), its admins' to set:
--    the digest hour and time zone (NULL: the operator's `LIBRARY_DIGEST_HOUR` and
--    `LIBRARY_DEFAULT_TIME_ZONE`), and each topic's inbox and email. Until set, §9's defaults stand.
-- 5. **Watching** (§9): `watches` is a person's page, alone (`page`) or with everything inside it
--    (`branch`), or an explicit Stop watching (`stopped`), which wins over a later edit's own watch;
--    `space_watches` is a whole space. `how` says whether they chose it or it came from writing.
-- 6. **The digests sent** (`digests`), one per person per local date: the lane's key, so a retried or
--    racing digest is one mail.
-- 7. **Nothing old is announced.** The write path's events (`library.version.created`,
--    `library.clash.opened`, `library.clash.unsaved`, `library.credential.flagged`) waited in job_outbox
--    with no consumer; the delivery lane consumes them from now on, so every one already waiting is
--    marked done here, and starting the consumer tells nobody about past changes.

ALTER TABLE notification_choices DROP CONSTRAINT notification_choices_topic_check;
ALTER TABLE notification_choices
  ADD CONSTRAINT notification_choices_topic_check CHECK (topic IN ('mention','reply','proposal','watch','clash','share','credential','room')),
  ADD COLUMN email_when text NOT NULL DEFAULT 'now' CHECK (email_when IN ('now','digest','off'));
UPDATE notification_choices SET email_when = CASE WHEN email THEN 'now' ELSE 'off' END;
ALTER TABLE notification_choices DROP COLUMN email;

ALTER TABLE notifications
  ADD COLUMN in_inbox boolean NOT NULL DEFAULT true,
  ADD COLUMN email_state text CHECK (email_state IN ('digest','mailed')),
  ADD COLUMN digest_on date,
  ADD COLUMN detail jsonb,
  ADD CONSTRAINT notifications_digest_on_mailed CHECK (digest_on IS NULL OR email_state IS NOT NULL);
CREATE INDEX notifications_digest_idx ON notifications (user_id, created_at) WHERE email_state = 'digest';
CREATE INDEX notifications_created_idx ON notifications (created_at);

CREATE TABLE notice_settings (
  organisation_id     text NOT NULL,
  user_id             text NOT NULL,
  digest              text NOT NULL DEFAULT 'daily' CHECK (digest IN ('daily','weekdays','off')),
  digest_hour         smallint CHECK (digest_hour BETWEEN 0 AND 23),
  time_zone           text CHECK (length(time_zone) BETWEEN 1 AND 64),
  watch_own           boolean NOT NULL DEFAULT true,
  ai_mentions         text NOT NULL DEFAULT 'mention' CHECK (ai_mentions IN ('mention','digest')),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, user_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE
);

CREATE TABLE notice_defaults (
  organisation_id     text PRIMARY KEY REFERENCES organisations (id) ON DELETE CASCADE,
  digest_hour         smallint CHECK (digest_hour BETWEEN 0 AND 23),
  time_zone           text CHECK (length(time_zone) BETWEEN 1 AND 64),
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notice_default_choices (
  organisation_id     text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  topic               text NOT NULL CHECK (topic IN ('mention','reply','proposal','watch','clash','share','credential','room')),
  inbox               boolean NOT NULL,
  email_when          text NOT NULL CHECK (email_when IN ('now','digest','off')),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, topic)
);

CREATE TABLE watches (
  organisation_id     text NOT NULL,
  user_id             text NOT NULL,
  page_id             text NOT NULL,
  mode                text NOT NULL CHECK (mode IN ('page','branch','stopped')),
  how                 text NOT NULL CHECK (how IN ('chosen','authored')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, user_id, page_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX watches_page_idx ON watches (page_id);

CREATE TABLE space_watches (
  organisation_id     text NOT NULL,
  user_id             text NOT NULL,
  space_id            text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, user_id, space_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX space_watches_space_idx ON space_watches (space_id);

CREATE TABLE digests (
  organisation_id     text NOT NULL,
  user_id             text NOT NULL,
  local_date          date NOT NULL,
  entries             integer NOT NULL CHECK (entries >= 0),
  state               text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','sent','empty')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  PRIMARY KEY (organisation_id, user_id, local_date),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX digests_sent_idx ON digests (sent_at) WHERE sent_at IS NOT NULL;

UPDATE job_outbox SET status = 'done', done_at = now(), locked_by = NULL, locked_at = NULL, lease_expires_at = NULL
 WHERE kind IN ('library.version.created','library.clash.opened','library.clash.unsaved','library.credential.flagged')
   AND status IN ('pending','failed','running');
