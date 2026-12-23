-- Growth, 0012: what an email did. Each followable link of a campaign, as it was when the send started, is a row of
-- `campaign_links` (the destination a click is sent to is read from here, never from the request), and a reader's
-- click on one, or an open of the email's one-pixel image, is a row of `email_events`. Events are kept for a period
-- the instance sets (24 months unless changed) and swept daily; what a campaign's results say is kept apart from
-- them, on each recipient's row and each link's row, so a sweep or an erase never changes a campaign's totals.
--
-- `campaign_recipients` gains each reader's outcome: opens and clicks counted, the first and last of each, which
-- links they clicked, how many of their clicks came so soon after the message went that a mail scanner, not a person,
-- most likely made them, and when they unsubscribed from this email's link (from the consent events that name the
-- campaign, kept here too so an erase leaves the count). The instance gains the workspace's switch, "Track opens and
-- clicks", on by default.
--
-- The rules over these tables are written once, in lib/tracking/ and lib/campaigns/results.ts.

ALTER TABLE instance_settings
  ADD COLUMN track_opens_clicks boolean NOT NULL DEFAULT true,
  ADD COLUMN email_events_keep_months integer NOT NULL DEFAULT 24
    CONSTRAINT instance_settings_events_keep_check CHECK (email_events_keep_months BETWEEN 1 AND 120);

CREATE TABLE campaign_links (
  id text PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES campaigns(id),
  -- Its place among the email's links, from the top: 1, 2, ...
  position integer NOT NULL,
  block_id text NOT NULL,
  kind text NOT NULL CONSTRAINT campaign_links_kind_check CHECK (kind IN ('text', 'image', 'button', 'quote')),
  destination text NOT NULL,
  -- The words on it as a reader sees them (an image's alt text), for the links table.
  words text NOT NULL DEFAULT '',
  -- Null: a click goes through Growth and is counted. Else why it was left as written: `address` (its words are a web
  -- address, which must be the address it opens) or `mail` (a mail or telephone link).
  untracked text CONSTRAINT campaign_links_untracked_check CHECK (untracked IN ('address', 'mail')),
  clicks integer NOT NULL DEFAULT 0,
  -- How many recipients clicked it at least once.
  people integer NOT NULL DEFAULT 0,
  CONSTRAINT campaign_links_position_key UNIQUE (campaign_id, position)
);

ALTER TABLE campaign_recipients
  ADD COLUMN opens integer NOT NULL DEFAULT 0,
  ADD COLUMN clicks integer NOT NULL DEFAULT 0,
  -- Of the clicks, those within a minute of the message being handed to the mail service: likely a mail scanner.
  ADD COLUMN auto_clicks integer NOT NULL DEFAULT 0,
  ADD COLUMN first_opened_at timestamptz,
  ADD COLUMN last_opened_at timestamptz,
  ADD COLUMN first_clicked_at timestamptz,
  ADD COLUMN last_clicked_at timestamptz,
  -- The campaign_links ids this recipient clicked at least once.
  ADD COLUMN clicked_links text[] NOT NULL DEFAULT '{}',
  -- They left a topic, or everything, from this email's own unsubscribe or preferences link.
  ADD COLUMN unsubscribed_at timestamptz;

UPDATE campaign_recipients r SET unsubscribed_at = e.at
FROM (
  SELECT evidence ->> 'campaign_id' AS campaign_id, contact_id, min(at) AS at
  FROM consent_events
  WHERE kind = 'unsubscribed' AND source = 'contact' AND evidence ? 'campaign_id'
  GROUP BY 1, 2
) e
WHERE r.campaign_id = e.campaign_id AND r.contact_id = e.contact_id;

-- "Clicked any link in the last N days": a contact's latest click, across campaigns.
CREATE INDEX campaign_recipients_clicked_idx ON campaign_recipients (contact_id, last_clicked_at) WHERE last_clicked_at IS NOT NULL;

CREATE TABLE email_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id text NOT NULL,
  contact_id text NOT NULL,
  type text NOT NULL CONSTRAINT email_events_type_check CHECK (type IN ('open', 'click')),
  link_id text REFERENCES campaign_links(id),
  at timestamptz NOT NULL DEFAULT now(),
  -- What fetched it, read from its user agent only: a mail service's image proxy, a browser, or something else.
  client text CONSTRAINT email_events_client_check CHECK (client IN ('mail_proxy', 'browser', 'other')),
  automatic boolean NOT NULL DEFAULT false,
  CONSTRAINT email_events_recipient_fkey FOREIGN KEY (campaign_id, contact_id) REFERENCES campaign_recipients (campaign_id, contact_id),
  CONSTRAINT email_events_link_check CHECK ((type = 'click') = (link_id IS NOT NULL))
);
CREATE INDEX email_events_campaign_idx ON email_events (campaign_id, type, at);
CREATE INDEX email_events_contact_idx ON email_events (contact_id, at);
CREATE INDEX email_events_at_idx ON email_events (at);
