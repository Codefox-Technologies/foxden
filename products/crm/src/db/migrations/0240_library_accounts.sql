-- Fennec, 0240: Vulpes Library is told who works on each account, whoever changes it.
--
-- The person who owns a company here, and those who own a deal with it that is not lost, edit the client's space in
-- Library (`fennec.account.people`, @codefox/shared/contracts/library-fennec). Owners change in many places (a record
-- page, a bulk change, an import, an automation, a merge, a person switched off), so the database notes the company
-- each time and the worker says who works on it as it is then (modules/library/accounts.ts). A note is only the
-- company's id; the worker removes the ones it has said, and while no Library takes them it keeps one per company, so
-- pairing one later tells it everything.
--
-- The triggers write only when what they look at changed: a company's owner; a deal's owner, company or status; a
-- person's address or whether they are switched off. The accounts already here are noted by the second file,
-- 0240_library_accounts_noted.sql, in a transaction of its own: this one holds writes to the three tables back only
-- for the moment the triggers take, however many rows they hold.
--
-- To undo on a test database:
--   DROP TRIGGER companies_note_account ON companies; DROP TRIGGER deals_note_account ON deals; DROP TRIGGER users_note_accounts ON users;
--   DROP FUNCTION companies_note_account(); DROP FUNCTION deals_note_account(); DROP FUNCTION users_note_accounts();
--   DROP TABLE library_account_changes;
--   DELETE FROM schema_migrations WHERE name LIKE '0240_library_accounts%';
SET LOCAL lock_timeout = '5s';

CREATE TABLE library_account_changes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  text NOT NULL
);

CREATE FUNCTION companies_note_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.account_owner_id IS NOT NULL AND (TG_OP = 'DELETE' OR NEW.account_owner_id IS DISTINCT FROM OLD.account_owner_id) THEN
    INSERT INTO library_account_changes (company_id) VALUES (OLD.id);
  ELSIF TG_OP <> 'DELETE' AND NEW.account_owner_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.account_owner_id IS NULL) THEN
    INSERT INTO library_account_changes (company_id) VALUES (NEW.id);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER companies_note_account
  AFTER INSERT OR DELETE OR UPDATE OF account_owner_id ON companies
  FOR EACH ROW EXECUTE FUNCTION companies_note_account();

-- The company a deal is with now, and the one it left.
CREATE FUNCTION deals_note_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW.owner_id, NEW.company_id, NEW.status) IS NOT DISTINCT FROM ROW(OLD.owner_id, OLD.company_id, OLD.status) THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.company_id IS NOT NULL THEN
    INSERT INTO library_account_changes (company_id) VALUES (OLD.company_id);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.company_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.company_id IS DISTINCT FROM OLD.company_id) THEN
    INSERT INTO library_account_changes (company_id) VALUES (NEW.company_id);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER deals_note_account
  AFTER INSERT OR DELETE OR UPDATE OF owner_id, company_id, status ON deals
  FOR EACH ROW EXECUTE FUNCTION deals_note_account();

-- Somebody switched off, back on, or known by another address: every account they work on.
CREATE FUNCTION users_note_accounts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email OR (NEW.disabled_at IS NULL) <> (OLD.disabled_at IS NULL) THEN
    INSERT INTO library_account_changes (company_id)
      SELECT id FROM companies WHERE account_owner_id = NEW.id
      UNION SELECT company_id FROM deals WHERE owner_id = NEW.id AND company_id IS NOT NULL;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER users_note_accounts
  AFTER UPDATE OF email, disabled_at ON users
  FOR EACH ROW EXECUTE FUNCTION users_note_accounts();
