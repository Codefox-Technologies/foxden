-- Fennec, 0240 (its second file): the accounts already here are noted once, so Library is told who works on each. Its
-- own transaction, after the triggers of 0240_library_accounts.sql are in place: it only reads companies and deals, so
-- nobody's work waits for it, and a change made meanwhile is noted by its trigger. A company noted twice is said once.
SET LOCAL lock_timeout = '5s';

INSERT INTO library_account_changes (company_id)
  SELECT id FROM companies WHERE account_owner_id IS NOT NULL
  UNION SELECT company_id FROM deals WHERE company_id IS NOT NULL AND owner_id IS NOT NULL AND status <> 'lost';
