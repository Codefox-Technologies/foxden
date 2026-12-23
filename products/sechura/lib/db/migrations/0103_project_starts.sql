-- config_proposal.kind gains 'project': the change set the New project sheet composes on the server
-- (lib/core/projects/start.ts). A member who may create boards applies their own with nobody approving it.
--
-- Cost: one validated check, a scan of config_proposal.
ALTER TABLE config_proposal DROP CONSTRAINT config_proposal_kind_check;
ALTER TABLE config_proposal ADD CONSTRAINT config_proposal_kind_check CHECK (kind IN ('change_set','rollback','template','project'));
