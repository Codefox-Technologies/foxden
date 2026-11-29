-- Cape Calls — 0007: the business-hours calendar (`02` v4 §4.8, `00` §2.4).
-- M1 has ONE calendar, per tenant; per-client calendars are M4. A calendar has
-- a time zone, weekly intervals, dated days (exceptions and ad-hoc declared
-- days), and a public-holiday set. The SA rule that a Sunday holiday is
-- observed on the Monday is applied when the calendar is evaluated
-- (`lib/routing/calendar.ts`), not stored: the gazetted date is the fact, the
-- observance is the rule.

CREATE TABLE calendars (
  id text PRIMARY KEY, -- cal_
  tenant_id text NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE RESTRICT,
  name text NOT NULL,
  -- An IANA zone; evaluated with the platform's tz database.
  time_zone text NOT NULL,
  -- [{ "day": 1..7 (ISO, Monday = 1), "open": "HH:MM", "close": "HH:MM" }]
  -- An interval is [open, close): 17:00 closing means 16:59:59.999 is open and
  -- 17:00:00 is not.
  weekly jsonb NOT NULL,
  holiday_set text,
  -- `sunday-to-monday`: a public holiday on a Sunday is observed on the Monday
  -- (Public Holidays Act 36 of 1994, s 2(1)). `none`: no observance rule.
  holiday_rule text NOT NULL DEFAULT 'none',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendars_weekly_is_array CHECK (jsonb_typeof(weekly) = 'array'),
  CONSTRAINT calendars_holiday_rule_check CHECK (holiday_rule IN ('none', 'sunday-to-monday'))
);

-- Dated days in the calendar's own zone. Precedence when evaluating a date:
-- a dated day here > a public holiday (or its observance) > the weekly
-- intervals. `closed` is an ad-hoc declared closed day or an exception;
-- `open` is open for the whole local day (the override a test or an operator
-- uses to force "open"); `hours` replaces the weekly intervals for that date.
CREATE TABLE calendar_days (
  id text PRIMARY KEY,
  calendar_id text NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  date date NOT NULL,
  kind text NOT NULL,
  intervals jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_days_kind_check CHECK (kind IN ('closed', 'open', 'hours')),
  CONSTRAINT calendar_days_hours_have_intervals CHECK (
    (kind = 'hours') = (intervals IS NOT NULL AND jsonb_typeof(intervals) = 'array')
  ),
  CONSTRAINT calendar_days_one_per_date UNIQUE (calendar_id, date)
);

-- A named public-holiday set, by gazetted date.
CREATE TABLE public_holidays (
  holiday_set text NOT NULL,
  date date NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (holiday_set, date)
);

INSERT INTO public_holidays (holiday_set, date, name) VALUES
  ('za', '2026-01-01', 'New Year''s Day'),
  ('za', '2026-03-21', 'Human Rights Day'),
  ('za', '2026-04-03', 'Good Friday'),
  ('za', '2026-04-06', 'Family Day'),
  ('za', '2026-04-27', 'Freedom Day'),
  ('za', '2026-05-01', 'Workers'' Day'),
  ('za', '2026-06-16', 'Youth Day'),
  ('za', '2026-08-09', 'National Women''s Day'),
  ('za', '2026-09-24', 'Heritage Day'),
  ('za', '2026-12-16', 'Day of Reconciliation'),
  ('za', '2026-12-25', 'Christmas Day'),
  ('za', '2026-12-26', 'Day of Goodwill'),
  ('za', '2027-01-01', 'New Year''s Day'),
  ('za', '2027-03-21', 'Human Rights Day'),
  ('za', '2027-03-26', 'Good Friday'),
  ('za', '2027-03-29', 'Family Day'),
  ('za', '2027-04-27', 'Freedom Day'),
  ('za', '2027-05-01', 'Workers'' Day'),
  ('za', '2027-06-16', 'Youth Day'),
  ('za', '2027-08-09', 'National Women''s Day'),
  ('za', '2027-09-24', 'Heritage Day'),
  ('za', '2027-12-16', 'Day of Reconciliation'),
  ('za', '2027-12-25', 'Christmas Day'),
  ('za', '2027-12-26', 'Day of Goodwill');

-- The Codefox default for every tenant that exists when this runs (M1 is the
-- one Codefox tenant): Africa/Johannesburg, Mon–Fri 08:00–17:00, SA holidays.
-- A tenant created later has no calendar until one is added, and a tenant
-- without a calendar is treated as always open (the pre-M1 behaviour).
INSERT INTO calendars (id, tenant_id, name, time_zone, weekly, holiday_set, holiday_rule)
SELECT 'cal_' || substr(md5(t.id), 1, 16), t.id, 'Codefox business hours', 'Africa/Johannesburg',
  '[{"day":1,"open":"08:00","close":"17:00"},{"day":2,"open":"08:00","close":"17:00"},{"day":3,"open":"08:00","close":"17:00"},{"day":4,"open":"08:00","close":"17:00"},{"day":5,"open":"08:00","close":"17:00"}]'::jsonb,
  'za', 'sunday-to-monday'
FROM tenants t
ON CONFLICT (tenant_id) DO NOTHING;
