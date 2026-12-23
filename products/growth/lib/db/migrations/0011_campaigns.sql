-- Growth, 0011: campaigns, the step where Growth sends mail to an audience. A campaign is a design (copied from a
-- template or written fresh), a subject, a sender, a topic and who on it (a segment, or everyone on the topic). When it
-- starts, what it sends is frozen onto it (`frozen`: the design, the sender, the topic, the audience's rules, the
-- footer), so a later edit to a template, a segment or the company changes nothing in a send under way. Its fan-out
-- pages the audience into `campaign_recipients`, one row a contact, keyed (campaign, contact): the proof of who was
-- sent what and why anyone was left out, and what makes a retry safe (the provider's retry key is
-- `<campaign>:<contact>`). The worker's own bookkeeping sits beside it: the fan-out's cursor, the send chain's number,
-- the time an allowance wait ends, the counts the lists read.
--
-- The instance gains how fast Growth may hand mail to the provider and the two rates past which a send pauses itself.
-- A reader can now put their own address on the do-not-mail list ("unsubscribe from everything"): source `contact`.
--
-- The rules over these tables are written once, in lib/campaigns/.

ALTER TABLE instance_settings
  ADD COLUMN send_rate_per_second integer NOT NULL DEFAULT 8
    CONSTRAINT instance_settings_send_rate_check CHECK (send_rate_per_second BETWEEN 1 AND 1000),
  -- Basis points of the messages sent since the send started or was resumed: 500 is 5%, 30 is 0.3%.
  ADD COLUMN pause_bounce_bp integer NOT NULL DEFAULT 500
    CONSTRAINT instance_settings_pause_bounce_check CHECK (pause_bounce_bp BETWEEN 1 AND 10000),
  ADD COLUMN pause_complaint_bp integer NOT NULL DEFAULT 30
    CONSTRAINT instance_settings_pause_complaint_check CHECK (pause_complaint_bp BETWEEN 1 AND 10000);

ALTER TABLE suppressions DROP CONSTRAINT suppressions_source_check;
ALTER TABLE suppressions ADD CONSTRAINT suppressions_source_check
  CHECK (source IN ('member', 'agent', 'import', 'erase', 'provider', 'fennec', 'contact'));

CREATE TABLE campaigns (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT campaigns_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  subject text NOT NULL DEFAULT '' CONSTRAINT campaigns_subject_check CHECK (char_length(subject) <= 200),
  -- The email document, copied whole: a template it began from may change or be archived and this does not.
  document jsonb NOT NULL,
  template_id text REFERENCES templates(id) ON DELETE SET NULL,
  sender_id text REFERENCES senders(id),
  topic_id text REFERENCES topics(id),
  -- `topic`: everyone on the topic; `segment`: the segment's contacts, each read against the topic. Null: not chosen.
  audience text CONSTRAINT campaigns_audience_check CHECK (audience IN ('topic', 'segment')),
  segment_id text REFERENCES segments(id),
  state text NOT NULL DEFAULT 'draft'
    CONSTRAINT campaigns_state_check CHECK (state IN ('draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled')),
  -- Where the person writing it left off: New campaign opens there again.
  stage text NOT NULL DEFAULT 'write' CONSTRAINT campaigns_stage_check CHECK (stage IN ('write', 'audience', 'check', 'send')),
  scheduled_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  paused_at timestamptz,
  -- Why it is paused: a person, or what made it pause itself (lib/campaigns/words.ts says each in words).
  pause_reason text CONSTRAINT campaigns_pause_reason_check
    CHECK (pause_reason IN ('person', 'bounces', 'complaints', 'provider', 'domain', 'mail_off', 'blocked')),
  -- The sentence or the provider's own words behind it: never a key or a secret.
  pause_detail text,
  paused_by text REFERENCES users(id) ON DELETE SET NULL,
  -- The self-pause reads the messages sent since this moment: the start, or the last resume.
  watch_from timestamptz,
  -- While today's daily limit is used up: when the rest may go.
  waiting_until timestamptz,
  -- What it sends, frozen when it starts (lib/campaigns/freeze.ts `Frozen`).
  frozen jsonb,
  -- The fan-out's cursor: the last contact id it wrote a row for; done once the audience is read to its end.
  fanout_after text,
  fanout_done boolean NOT NULL DEFAULT false,
  -- The send jobs' chain: a resume starts a new one, and a job of an older chain stops.
  send_chain integer NOT NULL DEFAULT 0,
  -- The lists' counts by state and by reason, refreshed as it sends (lib/campaigns/counts.ts).
  counts jsonb NOT NULL DEFAULT '{}',
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  -- An agent identity wrote or changed it (the later agent step holds such a send for a person).
  prepared_by_agent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX campaigns_list_idx ON campaigns (updated_at DESC, id DESC);
CREATE INDEX campaigns_due_idx ON campaigns (scheduled_at) WHERE state = 'scheduled';
CREATE INDEX campaigns_live_segment_idx ON campaigns (segment_id) WHERE state IN ('draft', 'scheduled', 'sending', 'paused');
CREATE INDEX campaigns_live_topic_idx ON campaigns (topic_id) WHERE state IN ('draft', 'scheduled', 'sending', 'paused');

CREATE TABLE campaign_recipients (
  campaign_id text NOT NULL REFERENCES campaigns(id),
  -- No foreign key: an erased contact's row stays, as a count, without its address.
  contact_id text NOT NULL,
  -- The address it went to (or would have); blank once the contact is erased.
  email text NOT NULL,
  -- queued: not handed to the provider. sending: handed over, or being handed over, and not yet answered for (a retry
  -- carries the same retry key). sent onwards: the provider took it, then what it reported.
  state text NOT NULL CONSTRAINT campaign_recipients_state_check
    CHECK (state IN ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'skipped', 'failed')),
  skip_reason text CONSTRAINT campaign_recipients_skip_reason_check
    CHECK (skip_reason IN ('unsubscribed', 'not_subscribed', 'basis', 'pending', 'suppressed', 'archived', 'topic_archived', 'no_address', 'erased', 'cancelled')),
  -- The do-not-mail reason, for a contact skipped because their address is on the list.
  suppression text,
  -- Why it failed, in the provider's words or Growth's: short, never a secret.
  failure text,
  bounce text CONSTRAINT campaign_recipients_bounce_check CHECK (bounce IN ('hard', 'soft')),
  provider_message_id text,
  attempts integer NOT NULL DEFAULT 0,
  -- Counted against the daily limit once, at its first hand-over, however often it is retried.
  allowance_taken boolean NOT NULL DEFAULT false,
  -- queued: not before (a retry's wait); sending: the hand-over's lease, after which a worker may take it again.
  next_attempt_at timestamptz,
  first_attempt_at timestamptz,
  queued_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  delivered_at timestamptz,
  bounced_at timestamptz,
  complained_at timestamptz,
  -- The provider's clock of the latest report applied.
  report_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, contact_id)
);
CREATE INDEX campaign_recipients_state_idx ON campaign_recipients (campaign_id, state, contact_id);
CREATE INDEX campaign_recipients_message_idx ON campaign_recipients (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX campaign_recipients_contact_idx ON campaign_recipients (contact_id);
