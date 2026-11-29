-- Cape Calls — 0025: caller history can tell "not looked up yet" from "never called" (plan 02 P1).
--
-- A presented caller number is found by its keyed hash (`number_key`, 0023),
-- which no migration can compute: the worker fills missing keys beside the
-- engine after a deploy (`lib/calls/rekey.ts`). Until it has, an earlier call
-- from the number is invisible to the lookup, and history would wrongly say
-- "first call from this number". `callerHistory` asks whether any of the
-- client's presented numbers is still unkeyed and says the history may be
-- incomplete. This index keeps that question cheap at any table size: it
-- holds only the rows still waiting for a key, so it is empty in steady state.
CREATE INDEX caller_numbers_unkeyed_idx ON caller_numbers (client_id)
  WHERE number_class = 'presented' AND number_key IS NULL;
