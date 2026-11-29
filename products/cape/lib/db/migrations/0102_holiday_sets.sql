-- Cape Calls, 0102: public-holiday sets beyond South Africa's (26 Nov 2026).
--
-- Settings > Hours offers every set `public_holidays` holds (0080), and until now it held only `za`. These are three more,
-- as data: each set's name, observance rule and suggesting time zones are in `lib/routing/holiday-sets.ts`. Every row is
-- the day the line closes, so all three carry the rule "none" (no Sunday-to-Monday shift on top).
--
--  1. `gb-eng`, England and Wales bank holidays 2026-2028, as gov.uk publishes them (https://www.gov.uk/bank-holidays.json,
--     read 25 Nov 2026), substitute days included.
--  2. `us`, US federal holidays 2026-2028 on their OBSERVED dates, as OPM lists them
--     (https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/): a Saturday holiday is observed on the
--     Friday, a Sunday one on the Monday. So New Year's Day 2028 (a Saturday) closes Friday 31 Dec 2027. A one-off day
--     (an Inauguration Day, a day the President grants) is in no list and is a closed date on Settings > Hours.
--  3. `ae`, UAE private-sector public holidays 2026 and 2027 (Cabinet Decision 27/2024 on Official Holidays). 2026 is
--     as announced by MoHRE and the Government Media Office: Eid al-Fitr 19-22 Mar (Ramadan ran 30 days, so its 30th day
--     is a holiday too), Arafat Day 26 May, Eid al-Adha 27-29 May, Islamic New Year moved to Mon 15 Jun, the Prophet's
--     Birthday moved to Fri 28 Aug, National Day 2-3 Dec. The 2027 Islamic holidays are EXPECTED dates only (the
--     astronomical dates the UAE press published in Aug 2026), named "(expected)": they move with the moon sighting, and
--     the Cabinet may move a non-festive holiday to the start or end of a week. A manager corrects a moved day with a
--     closed date (and, if needed, an open date) on Settings > Hours. If Ramadan 1448 runs 30 days, Eid al-Fitr shifts
--     to 10-12 Mar and 9 Mar stays a holiday: add 12 Mar as a closed date.

INSERT INTO public_holidays (holiday_set, date, name) VALUES
  ('gb-eng', '2026-01-01', 'New Year''s Day'),
  ('gb-eng', '2026-04-03', 'Good Friday'),
  ('gb-eng', '2026-04-06', 'Easter Monday'),
  ('gb-eng', '2026-05-04', 'Early May bank holiday'),
  ('gb-eng', '2026-05-25', 'Spring bank holiday'),
  ('gb-eng', '2026-08-31', 'Summer bank holiday'),
  ('gb-eng', '2026-12-25', 'Christmas Day'),
  ('gb-eng', '2026-12-28', 'Boxing Day (substitute day)'),
  ('gb-eng', '2027-01-01', 'New Year''s Day'),
  ('gb-eng', '2027-03-26', 'Good Friday'),
  ('gb-eng', '2027-03-29', 'Easter Monday'),
  ('gb-eng', '2027-05-03', 'Early May bank holiday'),
  ('gb-eng', '2027-05-31', 'Spring bank holiday'),
  ('gb-eng', '2027-08-30', 'Summer bank holiday'),
  ('gb-eng', '2027-12-27', 'Christmas Day (substitute day)'),
  ('gb-eng', '2027-12-28', 'Boxing Day (substitute day)'),
  ('gb-eng', '2028-01-03', 'New Year''s Day (substitute day)'),
  ('gb-eng', '2028-04-14', 'Good Friday'),
  ('gb-eng', '2028-04-17', 'Easter Monday'),
  ('gb-eng', '2028-05-01', 'Early May bank holiday'),
  ('gb-eng', '2028-05-29', 'Spring bank holiday'),
  ('gb-eng', '2028-08-28', 'Summer bank holiday'),
  ('gb-eng', '2028-12-25', 'Christmas Day'),
  ('gb-eng', '2028-12-26', 'Boxing Day'),

  ('us', '2026-01-01', 'New Year''s Day'),
  ('us', '2026-01-19', 'Birthday of Martin Luther King, Jr.'),
  ('us', '2026-02-16', 'Washington''s Birthday'),
  ('us', '2026-05-25', 'Memorial Day'),
  ('us', '2026-06-19', 'Juneteenth National Independence Day'),
  ('us', '2026-07-03', 'Independence Day (observed)'),
  ('us', '2026-09-07', 'Labor Day'),
  ('us', '2026-10-12', 'Columbus Day'),
  ('us', '2026-11-11', 'Veterans Day'),
  ('us', '2026-11-26', 'Thanksgiving Day'),
  ('us', '2026-12-25', 'Christmas Day'),
  ('us', '2027-01-01', 'New Year''s Day'),
  ('us', '2027-01-18', 'Birthday of Martin Luther King, Jr.'),
  ('us', '2027-02-15', 'Washington''s Birthday'),
  ('us', '2027-05-31', 'Memorial Day'),
  ('us', '2027-06-18', 'Juneteenth National Independence Day (observed)'),
  ('us', '2027-07-05', 'Independence Day (observed)'),
  ('us', '2027-09-06', 'Labor Day'),
  ('us', '2027-10-11', 'Columbus Day'),
  ('us', '2027-11-11', 'Veterans Day'),
  ('us', '2027-11-25', 'Thanksgiving Day'),
  ('us', '2027-12-24', 'Christmas Day (observed)'),
  ('us', '2027-12-31', 'New Year''s Day 2028 (observed)'),
  ('us', '2028-01-17', 'Birthday of Martin Luther King, Jr.'),
  ('us', '2028-02-21', 'Washington''s Birthday'),
  ('us', '2028-05-29', 'Memorial Day'),
  ('us', '2028-06-19', 'Juneteenth National Independence Day'),
  ('us', '2028-07-04', 'Independence Day'),
  ('us', '2028-09-04', 'Labor Day'),
  ('us', '2028-10-09', 'Columbus Day'),
  ('us', '2028-11-10', 'Veterans Day (observed)'),
  ('us', '2028-11-23', 'Thanksgiving Day'),
  ('us', '2028-12-25', 'Christmas Day'),

  ('ae', '2026-01-01', 'New Year''s Day'),
  ('ae', '2026-03-19', 'Eid al-Fitr (30 Ramadan)'),
  ('ae', '2026-03-20', 'Eid al-Fitr'),
  ('ae', '2026-03-21', 'Eid al-Fitr'),
  ('ae', '2026-03-22', 'Eid al-Fitr'),
  ('ae', '2026-05-26', 'Arafat Day'),
  ('ae', '2026-05-27', 'Eid al-Adha'),
  ('ae', '2026-05-28', 'Eid al-Adha'),
  ('ae', '2026-05-29', 'Eid al-Adha'),
  ('ae', '2026-06-15', 'Islamic New Year'),
  ('ae', '2026-08-28', 'Prophet Muhammad''s Birthday'),
  ('ae', '2026-12-02', 'National Day'),
  ('ae', '2026-12-03', 'National Day'),
  ('ae', '2027-01-01', 'New Year''s Day'),
  ('ae', '2027-03-09', 'Eid al-Fitr (expected)'),
  ('ae', '2027-03-10', 'Eid al-Fitr (expected)'),
  ('ae', '2027-03-11', 'Eid al-Fitr (expected)'),
  ('ae', '2027-05-15', 'Arafat Day (expected)'),
  ('ae', '2027-05-16', 'Eid al-Adha (expected)'),
  ('ae', '2027-05-17', 'Eid al-Adha (expected)'),
  ('ae', '2027-05-18', 'Eid al-Adha (expected)'),
  ('ae', '2027-06-06', 'Islamic New Year (expected)'),
  ('ae', '2027-08-14', 'Prophet Muhammad''s Birthday (expected)'),
  ('ae', '2027-12-02', 'National Day'),
  ('ae', '2027-12-03', 'National Day')
ON CONFLICT (holiday_set, date) DO NOTHING;
