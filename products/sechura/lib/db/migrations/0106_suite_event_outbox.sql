-- 0106: what Sechura tells the rest of the suite, waiting to be posted to Foxden Admin.
--
-- An item done and an item late (lib/suite-events), as ids only, written in the transaction of the thing that happened
-- while Admin is connected, and posted signed by the worker. A posted row is kept a week, so a late item is told once.
-- Additive only.
\chassis suite_event_outbox@1
