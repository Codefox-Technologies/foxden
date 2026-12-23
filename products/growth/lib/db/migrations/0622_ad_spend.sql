-- Spend (the design's 0245, ZERNIO-STEPS step 13; lib/paid/spend.ts): what each ad account spent, campaign by campaign
-- and day by day, read through Zernio each morning in the platform's own figures, and the campaign joins the revenue
-- area reads (which utm_campaign values count for which platform campaign). Amounts stay in each account's own
-- currency, in millionths (Google's own unit; the others' decimals converted exactly), never converted or added
-- across accounts. LinkedIn's days are kept a year (its terms), the others' as long as the account.

CREATE TABLE ad_campaigns (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES ad_accounts(id) ON DELETE CASCADE,
  remote_id text NOT NULL,
  name text NOT NULL,
  status text,
  -- The utm_campaign values that count for it: Growth's own guess (its id, its name as a tag) until a person sets them.
  tags text[] NOT NULL DEFAULT '{}',
  tags_set_by text REFERENCES users(id) ON DELETE SET NULL,
  first_seen date NOT NULL,
  last_seen date NOT NULL,
  CONSTRAINT ad_campaigns_account_remote_key UNIQUE (account_id, remote_id)
);
CREATE INDEX ad_campaigns_tags_idx ON ad_campaigns USING gin (tags);

CREATE TABLE ad_spend_days (
  account_id text NOT NULL REFERENCES ad_accounts(id) ON DELETE CASCADE,
  campaign_remote_id text NOT NULL,
  -- In the account's own time zone, as the platform reports its days.
  day date NOT NULL,
  currency text NOT NULL,
  cost_micros bigint NOT NULL,
  impressions bigint,
  clicks bigint,
  read_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, campaign_remote_id, day)
);
CREATE INDEX ad_spend_days_day_idx ON ad_spend_days (day, account_id);

-- When an account's spend was last read, when a person last asked for it again (at most once an hour), and how far back
-- the first read reaches (a history Zernio is still importing is read again until it answers whole).
ALTER TABLE ad_accounts ADD COLUMN spend_read_at timestamptz;
ALTER TABLE ad_accounts ADD COLUMN spend_asked_at timestamptz;
ALTER TABLE ad_accounts ADD COLUMN spend_pending_from date;
