-- Outreach (round B, B6, DESIGN 5.4, 6 Dec 2026), migration D: sequences and their versions (journeys' shape: one
-- draft or waiting, one live, older ones retired), enrolments (one person's pass through one sequence, with what was
-- frozen at release), the ledger of steps each person reached (unique per enrolment and step: a step is sent at most
-- once), the messages that went and came back, and the opens and clicks of tracked emails.

CREATE TABLE sequences (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT sequences_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CONSTRAINT sequences_description_check CHECK (char_length(description) <= 500),
  state text NOT NULL DEFAULT 'draft' CONSTRAINT sequences_state_check CHECK (state IN ('draft', 'live', 'paused', 'archived')),
  -- Who it is about, shown; each person's mail comes from their mailbox's owner.
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  -- For a country with several zones (the United States) and for people whose country is not known.
  time_zone text NOT NULL,
  -- People whose first step starts, per UTC day, from every door.
  daily_new integer NOT NULL DEFAULT 25 CONSTRAINT sequences_daily_new_check CHECK (daily_new BETWEEN 1 AND 200),
  -- A Fennec automation rule or a journey's step may add people, within daily_new.
  rule_entries boolean NOT NULL DEFAULT true,
  -- The Fennec sequence it took over.
  fennec_sequence_id text,
  paused_by text REFERENCES users(id) ON DELETE SET NULL,
  paused_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX sequences_list_idx ON sequences (updated_at DESC, id DESC);
CREATE UNIQUE INDEX sequences_fennec_key ON sequences (fennec_sequence_id) WHERE fennec_sequence_id IS NOT NULL;

CREATE TABLE sequence_versions (
  id text PRIMARY KEY,
  sequence_id text NOT NULL REFERENCES sequences(id),
  number integer NOT NULL CONSTRAINT sequence_versions_number_check CHECK (number >= 1),
  state text NOT NULL CONSTRAINT sequence_versions_state_check CHECK (state IN ('draft', 'waiting', 'live', 'retired')),
  -- The sequence's steps, mailboxes, window and tracking (`lib/outbound/definition.ts`).
  definition jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  -- The version print (DESIGN 9.1), recomputed on every save.
  fingerprint text NOT NULL,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT sequence_versions_ask_note_check CHECK (char_length(ask_note) <= 500),
  asked_print text,
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  released_print text,
  sent_back_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at timestamptz,
  sent_back_note text CONSTRAINT sequence_versions_sent_back_note_check CHECK (char_length(sent_back_note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sequence_versions_number_key UNIQUE (sequence_id, number)
);
CREATE UNIQUE INDEX sequence_versions_one_live ON sequence_versions (sequence_id) WHERE state = 'live';
CREATE UNIQUE INDEX sequence_versions_one_draft ON sequence_versions (sequence_id) WHERE state IN ('draft', 'waiting');

CREATE TABLE enrolments (
  id text PRIMARY KEY,
  sequence_id text NOT NULL REFERENCES sequences(id),
  version_id text NOT NULL REFERENCES sequence_versions(id),
  -- Null once erased: the counts stay, the person does not.
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  prospect_id text REFERENCES prospects(id) ON DELETE SET NULL,
  -- Fixed at release: one voice per thread.
  mailbox_id text REFERENCES outreach_mailboxes(id),
  state text NOT NULL CONSTRAINT enrolments_state_check CHECK (state IN ('waiting', 'active', 'paused', 'finished', 'stopped')),
  -- While waiting: a tool asked; its daily limit; a rule change; the sequence is not live yet; the handover.
  held_by text CONSTRAINT enrolments_held_by_check CHECK (held_by IN ('ask', 'daily_limit', 'rule_change', 'start', 'handover')),
  -- Why it stopped (`STOP_REASON_WORDS` in `lib/outbound/words.ts`): the design's reasons, a person's stop on a screen or
  -- through a tool (`person`), and a call in Cape that reached them (`talked`).
  stop_reason text CONSTRAINT enrolments_stop_reason_check CHECK (stop_reason IN (
    'replied', 'booked', 'opted_out', 'suppressed', 'bounced', 'company_replied', 'in_deal', 'removed', 'left_out',
    'fennec_gone', 'mailbox_removed', 'asked_once_no_answer', 'rule', 'person', 'talked')),
  stopped_at timestamptz,
  stopped_by text REFERENCES users(id) ON DELETE SET NULL,
  stopped_via text CONSTRAINT enrolments_stopped_via_check CHECK (stopped_via IN ('screen', 'tool', 'system')),
  -- Where they stand: a step id of the definition, and when it falls due.
  step_id text,
  next_at timestamptz,
  -- An out-of-office reply's return date.
  paused_until timestamptz,
  basis text NOT NULL CONSTRAINT enrolments_basis_check CHECK (basis IN ('cold', 'customer', 'enquired', 'consented')),
  -- '*' when not known.
  region text NOT NULL CONSTRAINT enrolments_region_check CHECK (region ~ '^([A-Z]{2}|\*)$'),
  rule_version_id text NOT NULL REFERENCES outreach_rule_versions(id),
  address_kind text NOT NULL CONSTRAINT enrolments_address_kind_check CHECK (address_kind IN ('named', 'role', 'personal')),
  subscriber text NOT NULL CONSTRAINT enrolments_subscriber_check CHECK (subscriber IN ('corporate', 'individual', 'unknown')),
  -- The address as released, lower case (null once erased).
  address text CONSTRAINT enrolments_address_check CHECK (address = lower(address)),
  reason_id text REFERENCES prospect_reasons(id) ON DELETE SET NULL,
  -- What was frozen at release (DESIGN 9.2): the reason's words, the lines, the variant per step, the booking link, the
  -- signature, the sender's name and the foot's lines with the rule version they came from.
  frozen jsonb NOT NULL DEFAULT '{}',
  lines_by text CONSTRAINT enrolments_lines_by_check CHECK (lines_by IN ('person', 'agent', 'studio')),
  -- { message_id, provider_thread, subject } of the first email.
  thread jsonb,
  -- The enrolment print of what is waiting, recomputed on every change (DESIGN 9.2).
  print text,
  entered_by text REFERENCES users(id) ON DELETE SET NULL,
  entered_via text NOT NULL CONSTRAINT enrolments_entered_via_check CHECK (entered_via IN ('screen', 'tool', 'rule', 'journey', 'handover')),
  asked_at timestamptz,
  ask_note text CONSTRAINT enrolments_ask_note_check CHECK (char_length(ask_note) <= 500),
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  released_print text,
  sent_back_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at timestamptz,
  sent_back_note text CONSTRAINT enrolments_sent_back_note_check CHECK (char_length(sent_back_note) <= 500),
  fennec_enrolment_id text,
  journey_enrolment_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT enrolments_stopped_check CHECK (state <> 'stopped' OR (stop_reason IS NOT NULL AND stopped_at IS NOT NULL)),
  CONSTRAINT enrolments_held_check CHECK ((state = 'waiting') = (held_by IS NOT NULL))
);
-- A person is in a sequence at most once at a time.
CREATE UNIQUE INDEX enrolments_one_live_per_sequence ON enrolments (sequence_id, contact_id) WHERE state IN ('waiting', 'active', 'paused');
CREATE INDEX enrolments_due ON enrolments (next_at) WHERE state = 'active';
CREATE INDEX enrolments_waiting ON enrolments (sequence_id, held_by) WHERE state = 'waiting';
CREATE INDEX enrolments_contact_live ON enrolments (contact_id) WHERE state IN ('waiting', 'active', 'paused');
CREATE INDEX enrolments_address_live ON enrolments (address) WHERE state IN ('waiting', 'active', 'paused');
CREATE INDEX enrolments_sequence_idx ON enrolments (sequence_id, created_at DESC, id DESC);

-- The ledger: one row per step a person reached. Its id is the left part of the email's Message-ID.
CREATE TABLE enrolment_steps (
  id text PRIMARY KEY,
  enrolment_id text NOT NULL REFERENCES enrolments(id),
  step_id text NOT NULL,
  kind text NOT NULL CONSTRAINT enrolment_steps_kind_check CHECK (kind IN ('email', 'call', 'linkedin', 'whatsapp', 'task')),
  -- 'a', 'b' or 'c' for an email step with versions to try.
  variant text CONSTRAINT enrolment_steps_variant_check CHECK (variant IN ('a', 'b', 'c')),
  state text NOT NULL CONSTRAINT enrolment_steps_state_check CHECK (state IN ('due', 'claimed', 'sent', 'in_doubt', 'failed', 'skipped', 'open', 'done', 'withdrawn')),
  due_at timestamptz NOT NULL,
  claimed_until timestamptz,
  attempt integer NOT NULL DEFAULT 0,
  -- <esr_....N@outreach-domain>
  message_id text,
  -- Gmail's id, Graph's id, Culpeo's WhatsApp message id, Cape's lead reference.
  provider_id text,
  -- What went: the email's body with its foot, the LinkedIn note, the template's filled words.
  text text,
  -- Tracked emails only: the addresses as written, by position (DESIGN 8.1.6).
  links text[],
  tracked boolean NOT NULL DEFAULT false,
  opened_at timestamptz,
  clicked_at timestamptz,
  skip_reason text,
  -- A call's outcome, a task's answer.
  outcome jsonb,
  done_by text REFERENCES users(id) ON DELETE SET NULL,
  done_via text CONSTRAINT enrolment_steps_done_via_check CHECK (done_via IN ('screen', 'tool', 'system')),
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT enrolment_steps_step_key UNIQUE (enrolment_id, step_id)
);
CREATE INDEX enrolment_steps_open ON enrolment_steps (kind, state) WHERE state IN ('due', 'claimed', 'open', 'in_doubt');
CREATE UNIQUE INDEX enrolment_steps_message_key ON enrolment_steps (message_id) WHERE message_id IS NOT NULL;

CREATE TABLE outreach_messages (
  id text PRIMARY KEY,
  mailbox_id text REFERENCES outreach_mailboxes(id),
  enrolment_id text REFERENCES enrolments(id),
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  step_row_id text REFERENCES enrolment_steps(id),
  direction text NOT NULL CONSTRAINT outreach_messages_direction_check CHECK (direction IN ('out', 'in')),
  channel text NOT NULL DEFAULT 'email' CONSTRAINT outreach_messages_channel_check CHECK (channel IN ('email', 'whatsapp')),
  message_id text,
  in_reply_to text,
  provider_id text,
  provider_thread text,
  from_address text,
  to_address text,
  subject text,
  -- At most 20 KB. An incoming message's text is cleared only when the company set a keeping period.
  text text CONSTRAINT outreach_messages_text_check CHECK (octet_length(text) <= 20480),
  kind text CONSTRAINT outreach_messages_kind_check CHECK (kind IN ('reply', 'auto_reply', 'out_of_office', 'bounce_hard', 'bounce_soft', 'blocked', 'stop_request', 'unmatched', 'member_reply')),
  label text CONSTRAINT outreach_messages_label_check CHECK (label IN ('interested', 'not_now', 'wrong_person', 'left_alone', 'other')),
  -- 'rule', 'studio', or a member's id.
  labelled_by text,
  -- The Inbox's who: the mailbox's owner by default.
  assigned_to text REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open' CONSTRAINT outreach_messages_status_check CHECK (status IN ('open', 'done')),
  handled_by text REFERENCES users(id) ON DELETE SET NULL,
  handled_at timestamptz,
  -- A member's answer being written or waiting: { text, print, asked_by, asked_at, note, state }.
  draft jsonb,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- A message read from a mailbox is stored once, however often it is read.
CREATE UNIQUE INDEX outreach_messages_in_key ON outreach_messages (mailbox_id, provider_id) WHERE direction = 'in';
CREATE INDEX outreach_messages_waiting ON outreach_messages (at) WHERE direction = 'in' AND status = 'open' AND kind IN ('reply', 'stop_request', 'unmatched');
CREATE INDEX outreach_messages_enrolment_idx ON outreach_messages (enrolment_id, at) WHERE enrolment_id IS NOT NULL;
CREATE INDEX outreach_messages_contact_idx ON outreach_messages (contact_id, at) WHERE contact_id IS NOT NULL;
CREATE INDEX outreach_messages_message_id_idx ON outreach_messages (message_id) WHERE message_id IS NOT NULL;

-- Tracked opens and clicks (only for emails of a sequence that counts them).
CREATE TABLE outreach_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  step_row_id text NOT NULL REFERENCES enrolment_steps(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT outreach_events_kind_check CHECK (kind IN ('open', 'click')),
  -- Clicks: the link's position in enrolment_steps.links.
  link_index integer,
  at timestamptz NOT NULL,
  client text NOT NULL,
  automatic boolean NOT NULL DEFAULT false
);
CREATE INDEX outreach_events_step ON outreach_events (step_row_id, kind);

-- Release 1's do-not-mail list learns where an outreach opt-out came from (a no to outreach is a no to all marketing
-- mail). Every value any block added is restated (0011's list, and outreach's).
ALTER TABLE suppressions DROP CONSTRAINT suppressions_source_check;
ALTER TABLE suppressions ADD CONSTRAINT suppressions_source_check
  CHECK (source IN ('member', 'agent', 'import', 'erase', 'provider', 'fennec', 'contact', 'outreach'));
