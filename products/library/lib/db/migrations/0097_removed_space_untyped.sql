-- Library, 0097: what is left of a space removed for good may name no type. One constraint, no row changed.
--
-- 0043's `spaces_typed` holds every space that is not personal to a type. 0094 keeps the row of a space removed for
-- good (unreadable, for its rooms' history), and that row still had to name a type, so an organisation's only space
-- type could not be deleted while such a row pointed at it: its administrator was told to add a type they did not want
-- in order to delete one. A removed space is no space any more (no screen or tool reads its type), so the rule is
-- asked only of rows that are not removed. Every row there is passes the new rule as it passed the old one.
ALTER TABLE spaces
  DROP CONSTRAINT spaces_typed,
  ADD CONSTRAINT spaces_typed CHECK (removed_at IS NOT NULL OR (kind = 'personal') = (type_id IS NULL));
