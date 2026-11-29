-- 0007_lifecycle_guards: a document (and a recipient) has at most one terminal
-- outcome. The completion path takes SELECT ... FOR UPDATE and re-reads under
-- the lock; decline/void did not, so a sign-and-decline (or sign-and-void)
-- race could set two terminal timestamps at once — and deriveStatus would then
-- rank the loser's status over the real one, sealing a completed contract with
-- a DECLINED/VOIDED banner. The application now locks those paths too, but the
-- lock is a convention; these constraints make the torn state unrepresentable.
--
-- num_nonnulls(...) counts the non-null arguments (Postgres builtin).
ALTER TABLE documents
  ADD CONSTRAINT documents_single_terminal
  CHECK (num_nonnulls(completed_at, declined_at, voided_at) <= 1);

ALTER TABLE recipients
  ADD CONSTRAINT recipients_single_terminal
  CHECK (num_nonnulls(completed_at, declined_at) <= 1);
