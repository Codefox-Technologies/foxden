-- Referral invitations, after the defaults review's re-read (N4): a referrer's invite checks the do-not-mail list and
-- the contacts by mailbox (`mailboxSql` in lib/feedback/referral-count.ts: a +tag dropped, Gmail's dots and its two
-- domains as one). These indexes hold that expression, so the check reads them instead of every row on each post and
-- each send. The expression is the function's, word for word.

CREATE INDEX contacts_mailbox_idx ON contacts ((CASE WHEN split_part(normalized_email, '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(normalized_email, '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(normalized_email, '@', 1), '+', 1) || '@' || split_part(normalized_email, '@', 2) END));
CREATE INDEX suppressions_mailbox_idx ON suppressions ((CASE WHEN split_part(normalized_email, '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(normalized_email, '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(normalized_email, '@', 1), '+', 1) || '@' || split_part(normalized_email, '@', 2) END)) WHERE removed_at IS NULL;
