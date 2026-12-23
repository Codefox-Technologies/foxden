-- Fennec, 0236: a data provider's "do not call", and who allowed calls all the same.
--
-- Lusha flags a number the person never said a word about to us. It stops calls until somebody who can manage Fennec
-- allows them. `contacts.do_not_call` cannot say who raised it, so the flag is kept here beside it:
-- one row a number, `allowed_at` once a manager allowed it, and never raised again for that number after that. `number`
-- is E.164, or `contact:<id>` where the provider flagged a person without naming the number.
CREATE TABLE provider_call_flags (
  number text PRIMARY KEY,
  provider text NOT NULL,
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  flagged_at timestamptz NOT NULL DEFAULT now(),
  allowed_at timestamptz,
  allowed_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT provider_call_flags_allowed CHECK (allowed_by IS NULL OR allowed_at IS NOT NULL)
);
CREATE INDEX provider_call_flags_contact_idx ON provider_call_flags (contact_id) WHERE contact_id IS NOT NULL;

-- The people Lusha flagged before this, where their timeline says so and they are still marked. Nobody is newly marked,
-- and nobody is allowed.
INSERT INTO provider_call_flags (number, provider, contact_id, flagged_at)
SELECT DISTINCT ON (1) COALESCE(c.normalized_phone, 'contact:' || c.id), 'Lusha', c.id, a.created_at
FROM contacts c JOIN activities a ON a.subject_type = 'contact' AND a.subject_id = c.id
WHERE c.do_not_call
  AND jsonb_path_exists(a.payload, '$.lusha.points[*] ? (@.field == "phone" && @.doNotCall == true && (@.type == "mobile" || @.type == "cell"))')
ORDER BY 1, a.created_at DESC;
