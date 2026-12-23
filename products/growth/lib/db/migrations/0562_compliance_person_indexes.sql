-- A person's record reads these tables by mailbox (`byMailbox` in lib/compliance/people/kit.ts: the address lower-cased,
-- a +tag dropped, Gmail's dots and its two domains as one) and listening's by handle, two or three times for each page
-- the person is shown on. These indexes hold those expressions, word for word, so a record, a file and an erase read
-- them instead of every row (the outside review of B7, L10). The mailbox indexes of 0192 hold the expression without
-- lower() and only live Do not mail entries; a person's record reads every entry, removed ones too.

CREATE INDEX suppressions_person_mailbox_idx ON suppressions ((CASE WHEN split_part(lower(normalized_email), '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(lower(normalized_email), '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(lower(normalized_email), '@', 1), '+', 1) || '@' || split_part(lower(normalized_email), '@', 2) END));

CREATE INDEX testimonials_speaker_mailbox_idx ON testimonials ((CASE WHEN split_part(lower(speaker_email), '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(lower(speaker_email), '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(lower(speaker_email), '@', 1), '+', 1) || '@' || split_part(lower(speaker_email), '@', 2) END)) WHERE speaker_email IS NOT NULL;

CREATE INDEX referral_invites_mailbox_idx ON referral_invites ((CASE WHEN split_part(lower(email), '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(lower(email), '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(lower(email), '@', 1), '+', 1) || '@' || split_part(lower(email), '@', 2) END)) WHERE email IS NOT NULL;

-- Every row: signer_email is never null (0145), so Postgres drops the query's own IS NOT NULL and a partial index
-- would never be proven to cover it.
CREATE INDEX testimonial_releases_signer_mailbox_idx ON testimonial_releases ((CASE WHEN split_part(lower(signer_email), '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(lower(signer_email), '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(lower(signer_email), '@', 1), '+', 1) || '@' || split_part(lower(signer_email), '@', 2) END));

CREATE INDEX import_problems_mailbox_idx ON import_problems ((CASE WHEN split_part(lower(normalized_email), '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(lower(normalized_email), '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(lower(normalized_email), '@', 1), '+', 1) || '@' || split_part(lower(normalized_email), '@', 2) END));

CREATE INDEX bounce_reports_mailbox_idx ON bounce_reports ((CASE WHEN split_part(lower(address), '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(lower(address), '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(lower(address), '@', 1), '+', 1) || '@' || split_part(lower(address), '@', 2) END));
-- A bounce report is the person's by its address or by their contact: both sides of the OR read an index.
CREATE INDEX bounce_reports_contact_idx ON bounce_reports (contact_id);

CREATE INDEX address_health_mailbox_idx ON address_health ((CASE WHEN split_part(lower(normalized_email), '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(lower(normalized_email), '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(lower(normalized_email), '@', 1), '+', 1) || '@' || split_part(lower(normalized_email), '@', 2) END));

-- Listening's by handle (`byHandles` in lib/listening/person.ts): the network, or the source for a network's own source,
-- and the handle in lower case with no leading @.
CREATE INDEX mentions_handle_idx ON mentions ((coalesce(network, source)), (lower(ltrim(author_handle, '@'))));
