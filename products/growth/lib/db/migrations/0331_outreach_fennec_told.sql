-- Growth, 0331 (B6 outreach, lane B): what outreach told Fennec's timeline, once per ref.
--
-- Outreach's entries on a person's timeline in Fennec (an email or WhatsApp message that went, a reply, a LinkedIn
-- touch, a stop, a reason) are read from the rows that already say they happened (enrolment steps, the replies read,
-- stopped enrolments, prospect reasons), and this ledger keeps which of them Fennec has taken, by Growth's ref
-- (`enrolment:step:kind`, `reason:<id>`), so each is sent once however often the minute runs. Ids only.
CREATE TABLE outreach_fennec_told (
  ref text PRIMARY KEY CONSTRAINT outreach_fennec_told_ref_check CHECK (char_length(ref) BETWEEN 3 AND 200),
  kind text NOT NULL CONSTRAINT outreach_fennec_told_kind_check CHECK (kind IN ('outreach_sent', 'outreach_replied', 'outreach_linkedin', 'outreach_stopped', 'outreach_reason')),
  told_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outreach_fennec_told_at_idx ON outreach_fennec_told (told_at);
