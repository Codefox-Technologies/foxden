-- Revenue (lib/revenue/deals.ts): Fennec's deals as Growth reads them through the deals door, so each won deal can be
-- credited to the touches of its people. Every deal, open, won and lost, as Fennec answered it; a deal Fennec no longer
-- has is marked gone by the daily full read and removed 30 days later. Test records are kept and left out of every
-- figure. One state row: where the reader has got to, the full read, Fennec's default currency and business time zone,
-- and the trouble when the door fails.

CREATE TABLE fennec_deals (
  id text PRIMARY KEY CONSTRAINT fennec_deals_id_check CHECK (char_length(id) <= 120),
  title text NOT NULL CONSTRAINT fennec_deals_title_check CHECK (char_length(title) <= 300),
  company_id text CONSTRAINT fennec_deals_company_id_check CHECK (char_length(company_id) <= 120),
  company_name text CONSTRAINT fennec_deals_company_name_check CHECK (char_length(company_name) <= 300),
  status text NOT NULL CONSTRAINT fennec_deals_status_check CHECK (status IN ('open', 'won', 'lost')),
  value_minor bigint,
  currency text NOT NULL CONSTRAINT fennec_deals_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  opened_at timestamptz NOT NULL,
  won_at timestamptz,
  lost_at timestamptz,
  signed_at timestamptz,
  contact_fennec_ids text[] NOT NULL DEFAULT '{}' CONSTRAINT fennec_deals_contacts_check CHECK (cardinality(contact_fennec_ids) <= 50),
  url text NOT NULL CONSTRAINT fennec_deals_url_check CHECK (char_length(url) <= 2000 AND url ~ '^https?://'),
  is_test boolean NOT NULL DEFAULT false,
  fennec_updated_at timestamptz NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  gone_at timestamptz,
  CONSTRAINT fennec_deals_won_has_time CHECK (status <> 'won' OR won_at IS NOT NULL)
);
CREATE INDEX fennec_deals_won_idx ON fennec_deals (status, won_at);
CREATE INDEX fennec_deals_contacts_idx ON fennec_deals USING gin (contact_fennec_ids);

CREATE TABLE fennec_deals_state (
  id smallint PRIMARY KEY DEFAULT 1 CONSTRAINT fennec_deals_state_one_row CHECK (id = 1),
  cursor text,
  read_at timestamptz,
  full_cursor text,
  full_started_at timestamptz,
  full_read_at timestamptz,
  default_currency text CONSTRAINT fennec_deals_state_currency_check CHECK (default_currency ~ '^[A-Z]{3}$'),
  time_zone text CONSTRAINT fennec_deals_state_time_zone_check CHECK (char_length(time_zone) <= 64),
  trouble text CONSTRAINT fennec_deals_state_trouble_check CHECK (char_length(trouble) <= 300),
  trouble_since timestamptz,
  deals integer NOT NULL DEFAULT 0,
  won integer NOT NULL DEFAULT 0
);

-- The deals whose credit must be made again (lib/revenue/credit-jobs.ts works through it): a won deal the reader saw
-- change, one that left won or went, and (from 0266) one whose people gained or lost a touch.
CREATE TABLE deal_credit_due (
  deal_id text PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now()
);
