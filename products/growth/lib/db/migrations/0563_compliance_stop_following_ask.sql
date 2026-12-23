-- Stopping following a preset through a tool waits for a person (the outside review of B7, L12): new scopes would
-- start at the app's own positions, looser than the preset's, so it is an ask like any loosening a tool asks for.
ALTER TABLE compliance_asks DROP CONSTRAINT compliance_asks_kind_check;
ALTER TABLE compliance_asks ADD CONSTRAINT compliance_asks_kind_check CHECK (kind IN ('change', 'erase', 'stop_following'));
