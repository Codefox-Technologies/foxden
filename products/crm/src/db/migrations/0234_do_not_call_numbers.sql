-- Fennec, 0234: numbers nobody here may ring, whoever holds them.
--
-- `contacts.do_not_call` is one person's no. A refusal Cape recorded is a number's: a switchboard is many people's
-- (`contacts.phone_hq`), and marking all of them would stop their own mobiles for good over one line. So the number is
-- kept here, every dial Fennec offers or places reads it (`modules/calls/blocked-numbers.ts`), and it holds for a person
-- added with that number later. One row per number, never deleted: allowing calls again sets `lifted_at`, and a new
-- refusal clears it. Cape's refusals only, so far (`source_ref` is its entry).
CREATE TABLE do_not_call_numbers (
  e164 text PRIMARY KEY CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  source text NOT NULL CHECK (source IN ('cape')),
  source_ref text NOT NULL,
  reason text,
  blocked_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by text REFERENCES users(id) ON DELETE SET NULL
);
