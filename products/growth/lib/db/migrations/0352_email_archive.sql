-- The public archive (round A, A1 DESIGN 10): a topic's sent campaigns on a public page of their own, opted into per
-- topic by a person who can manage Growth and per campaign by whoever writes it. Nothing personal is kept here: an
-- entry is drawn from the campaign's frozen design with no reader, as the page is asked for.
CREATE TABLE email_archives (
  topic_id        text PRIMARY KEY REFERENCES topics(id),
  slug            text NOT NULL CONSTRAINT email_archives_slug_check CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
  is_on           boolean NOT NULL DEFAULT false,
  search_engines  boolean NOT NULL DEFAULT false,
  show_new        boolean NOT NULL DEFAULT true,
  form_id         text REFERENCES forms(id),
  turned_on_at    timestamptz,
  updated_by      text REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX email_archives_slug_key ON email_archives (slug);

-- Whether a campaign shows in its topic's archive once it has gone: 'show', 'hide', or null for the topic's default.
-- Frozen into the send when it starts (frozen.archive), so the release that sends it releases this too.
ALTER TABLE campaigns ADD COLUMN archive_choice text CONSTRAINT campaigns_archive_choice_check CHECK (archive_choice IN ('show', 'hide'));

CREATE TABLE archive_entries (
  campaign_id       text PRIMARY KEY REFERENCES campaigns(id),
  topic_id          text NOT NULL REFERENCES topics(id),
  slug              text NOT NULL CONSTRAINT archive_entries_slug_check CHECK (slug ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[a-z0-9-]{1,60})?$'),
  state             text NOT NULL CONSTRAINT archive_entries_state_check CHECK (state IN ('shown', 'waiting', 'hidden')),
  hidden_why        text CONSTRAINT archive_entries_hidden_why_check CHECK (hidden_why IN ('person', 'words', 'sent_back')),
  asked_by          text REFERENCES users(id) ON DELETE SET NULL,
  asked_at          timestamptz,
  ask_note          text CONSTRAINT archive_entries_ask_note_check CHECK (char_length(ask_note) <= 500),
  sent_back_by      text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at      timestamptz,
  sent_back_reason  text CONSTRAINT archive_entries_sent_back_reason_check CHECK (char_length(sent_back_reason) <= 500),
  shown_by          text REFERENCES users(id) ON DELETE SET NULL,
  shown_at          timestamptz,
  hidden_by         text REFERENCES users(id) ON DELETE SET NULL,
  hidden_at         timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT archive_entries_slug_key UNIQUE (topic_id, slug),
  CONSTRAINT archive_entries_waiting CHECK (state <> 'waiting' OR asked_at IS NOT NULL),
  -- A shown entry has the moment it was shown: the index orders by it.
  CONSTRAINT archive_entries_shown CHECK (state <> 'shown' OR shown_at IS NOT NULL)
);
CREATE INDEX archive_entries_shown_idx ON archive_entries (topic_id, shown_at DESC) WHERE state = 'shown';
CREATE INDEX archive_entries_waiting_idx ON archive_entries (asked_at) WHERE state = 'waiting';
