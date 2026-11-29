-- Cape Calls — 0080: settings an operator needs that were stuck in code (the robustness sweep of 20 Oct 2026,
-- `docs/configuration-audit.md`).
--
--  1. South Africa's public holidays for 2028–2035. 0007 seeded 2026 and 2027 only, so from 1 Jan 2028 an SA calendar
--     would have stayed open on every public holiday, and every sales call would have been refused
--     `sales_holidays_unknown` (the SA sales profile refuses a year it holds no holidays for). The dates are the Public
--     Holidays Act's fixed days plus Good Friday and Family Day from Easter (Gregorian computus); a day declared ad hoc
--     (an election day) is in no list and is added on Admin → Hours as a closed date. Another country's set is rows in
--     this table under its own `holiday_set` id: Admin → Hours offers every set the table holds.
--  2. `tenants.voicemail_max_seconds`: the longest message a caller can leave (30–600 s, default 120 — what every
--     voicemail allowed until now). Each voicemail plan stamps the value it was built with, so the document the carrier
--     ran says what applied to that call. 600 is the plan's own bound (`lib/engine/plan/voicemail.ts`).
--  3. `tenants.wrapup_seconds`: the longest an agent stays in wrap-up after a call before Cape treats her as free again
--     — the staffed test (MW-2), the transfer picker's "busy", the power dialler's wait, the Team screen and Reports'
--     wrap time (30–1800 s, default 300, the value all of those used until now).

INSERT INTO public_holidays (holiday_set, date, name) VALUES
  ('za', '2028-01-01', 'New Year''s Day'),
  ('za', '2028-03-21', 'Human Rights Day'),
  ('za', '2028-04-14', 'Good Friday'),
  ('za', '2028-04-17', 'Family Day'),
  ('za', '2028-04-27', 'Freedom Day'),
  ('za', '2028-05-01', 'Workers'' Day'),
  ('za', '2028-06-16', 'Youth Day'),
  ('za', '2028-08-09', 'National Women''s Day'),
  ('za', '2028-09-24', 'Heritage Day'),
  ('za', '2028-12-16', 'Day of Reconciliation'),
  ('za', '2028-12-25', 'Christmas Day'),
  ('za', '2028-12-26', 'Day of Goodwill'),
  ('za', '2029-01-01', 'New Year''s Day'),
  ('za', '2029-03-21', 'Human Rights Day'),
  ('za', '2029-03-30', 'Good Friday'),
  ('za', '2029-04-02', 'Family Day'),
  ('za', '2029-04-27', 'Freedom Day'),
  ('za', '2029-05-01', 'Workers'' Day'),
  ('za', '2029-06-16', 'Youth Day'),
  ('za', '2029-08-09', 'National Women''s Day'),
  ('za', '2029-09-24', 'Heritage Day'),
  ('za', '2029-12-16', 'Day of Reconciliation'),
  ('za', '2029-12-25', 'Christmas Day'),
  ('za', '2029-12-26', 'Day of Goodwill'),
  ('za', '2030-01-01', 'New Year''s Day'),
  ('za', '2030-03-21', 'Human Rights Day'),
  ('za', '2030-04-19', 'Good Friday'),
  ('za', '2030-04-22', 'Family Day'),
  ('za', '2030-04-27', 'Freedom Day'),
  ('za', '2030-05-01', 'Workers'' Day'),
  ('za', '2030-06-16', 'Youth Day'),
  ('za', '2030-08-09', 'National Women''s Day'),
  ('za', '2030-09-24', 'Heritage Day'),
  ('za', '2030-12-16', 'Day of Reconciliation'),
  ('za', '2030-12-25', 'Christmas Day'),
  ('za', '2030-12-26', 'Day of Goodwill'),
  ('za', '2031-01-01', 'New Year''s Day'),
  ('za', '2031-03-21', 'Human Rights Day'),
  ('za', '2031-04-11', 'Good Friday'),
  ('za', '2031-04-14', 'Family Day'),
  ('za', '2031-04-27', 'Freedom Day'),
  ('za', '2031-05-01', 'Workers'' Day'),
  ('za', '2031-06-16', 'Youth Day'),
  ('za', '2031-08-09', 'National Women''s Day'),
  ('za', '2031-09-24', 'Heritage Day'),
  ('za', '2031-12-16', 'Day of Reconciliation'),
  ('za', '2031-12-25', 'Christmas Day'),
  ('za', '2031-12-26', 'Day of Goodwill'),
  ('za', '2032-01-01', 'New Year''s Day'),
  ('za', '2032-03-21', 'Human Rights Day'),
  ('za', '2032-03-26', 'Good Friday'),
  ('za', '2032-03-29', 'Family Day'),
  ('za', '2032-04-27', 'Freedom Day'),
  ('za', '2032-05-01', 'Workers'' Day'),
  ('za', '2032-06-16', 'Youth Day'),
  ('za', '2032-08-09', 'National Women''s Day'),
  ('za', '2032-09-24', 'Heritage Day'),
  ('za', '2032-12-16', 'Day of Reconciliation'),
  ('za', '2032-12-25', 'Christmas Day'),
  ('za', '2032-12-26', 'Day of Goodwill'),
  ('za', '2033-01-01', 'New Year''s Day'),
  ('za', '2033-03-21', 'Human Rights Day'),
  ('za', '2033-04-15', 'Good Friday'),
  ('za', '2033-04-18', 'Family Day'),
  ('za', '2033-04-27', 'Freedom Day'),
  ('za', '2033-05-01', 'Workers'' Day'),
  ('za', '2033-06-16', 'Youth Day'),
  ('za', '2033-08-09', 'National Women''s Day'),
  ('za', '2033-09-24', 'Heritage Day'),
  ('za', '2033-12-16', 'Day of Reconciliation'),
  ('za', '2033-12-25', 'Christmas Day'),
  ('za', '2033-12-26', 'Day of Goodwill'),
  ('za', '2034-01-01', 'New Year''s Day'),
  ('za', '2034-03-21', 'Human Rights Day'),
  ('za', '2034-04-07', 'Good Friday'),
  ('za', '2034-04-10', 'Family Day'),
  ('za', '2034-04-27', 'Freedom Day'),
  ('za', '2034-05-01', 'Workers'' Day'),
  ('za', '2034-06-16', 'Youth Day'),
  ('za', '2034-08-09', 'National Women''s Day'),
  ('za', '2034-09-24', 'Heritage Day'),
  ('za', '2034-12-16', 'Day of Reconciliation'),
  ('za', '2034-12-25', 'Christmas Day'),
  ('za', '2034-12-26', 'Day of Goodwill'),
  ('za', '2035-01-01', 'New Year''s Day'),
  ('za', '2035-03-21', 'Human Rights Day'),
  ('za', '2035-03-23', 'Good Friday'),
  ('za', '2035-03-26', 'Family Day'),
  ('za', '2035-04-27', 'Freedom Day'),
  ('za', '2035-05-01', 'Workers'' Day'),
  ('za', '2035-06-16', 'Youth Day'),
  ('za', '2035-08-09', 'National Women''s Day'),
  ('za', '2035-09-24', 'Heritage Day'),
  ('za', '2035-12-16', 'Day of Reconciliation'),
  ('za', '2035-12-25', 'Christmas Day'),
  ('za', '2035-12-26', 'Day of Goodwill')
ON CONFLICT (holiday_set, date) DO NOTHING;

ALTER TABLE tenants ADD COLUMN voicemail_max_seconds integer NOT NULL DEFAULT 120;
ALTER TABLE tenants ADD CONSTRAINT tenants_voicemail_max_seconds_range CHECK (voicemail_max_seconds BETWEEN 30 AND 600);
ALTER TABLE tenants ADD COLUMN wrapup_seconds integer NOT NULL DEFAULT 300;
ALTER TABLE tenants ADD CONSTRAINT tenants_wrapup_seconds_range CHECK (wrapup_seconds BETWEEN 30 AND 1800);
