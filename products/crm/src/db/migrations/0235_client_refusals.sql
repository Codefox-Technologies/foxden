-- Fennec, 0235: a no said about one of Cape's clients, and a no that outlives the person's record.
--
--  1. `client_refusals`: "don't call me again" said on a call Cape made for one client stops calls for that client
--     only, so it is kept apart from the flags and numbers that stop everybody
--     (`contacts.do_not_call`, `do_not_call_numbers`). A row is about a number (whoever holds it, now or later) or about
--     a person (every line of theirs), never both. Never deleted while the person is here: allowing calls sets
--     `lifted_at`. What was refused for everybody before this stays so; nothing is lifted or moved here.
--  2. `do_not_call_numbers.source` also takes 'fennec': the number of a person marked Do Not Call whose record was
--     deleted. The check is widened, and every row it holds passes it.
CREATE TABLE client_refusals (
  id text PRIMARY KEY,
  -- Cape's entry, or `call:<Cape's call>` for the wrap-up of one.
  refusal_id text NOT NULL,
  client_id text NOT NULL,
  client_name text NOT NULL,
  e164 text CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  refused_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT client_refusals_one_subject CHECK (num_nonnulls(e164, contact_id) = 1)
);
CREATE UNIQUE INDEX client_refusals_once_uq ON client_refusals (refusal_id, (COALESCE(e164, contact_id)));
CREATE INDEX client_refusals_e164_idx ON client_refusals (e164) WHERE lifted_at IS NULL;
CREATE INDEX client_refusals_contact_idx ON client_refusals (contact_id) WHERE contact_id IS NOT NULL;

ALTER TABLE do_not_call_numbers DROP CONSTRAINT do_not_call_numbers_source_check;
ALTER TABLE do_not_call_numbers ADD CONSTRAINT do_not_call_numbers_source_check CHECK (source IN ('cape', 'fennec'));
