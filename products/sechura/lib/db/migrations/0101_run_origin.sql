-- Sechura Work, 0101: what was made from a record in another app.
--
-- A run started by a suite event keeps the record it came from (`automation_run.event->'origin'`, lib/suite-events).
-- Fennec's deal page asks which records those runs made from one deal (`/api/integrations/fennec/deal-work`,
-- lib/fennec/work.ts), so the runs are found by that record's id.
--
-- Cost: one partial index over the runs a suite event started; every other run is outside it.

CREATE INDEX automation_run_origin_idx ON automation_run ((event->'origin'->>'id'))
  WHERE event->'origin'->>'id' IS NOT NULL;
