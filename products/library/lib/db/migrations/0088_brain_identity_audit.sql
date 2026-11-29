-- Library, 0088: every agent the brain has acted as, read by id (the hardening pass; lib/brain/identity.ts
-- `brainAgentIds`). Additive: one partial index, no row rewritten and no setting written.
--
-- The `brain.identity` audit rows (append-only, one for each agent the brain was named to act as) are how Library
-- recognises what the brain wrote after an admin names another agent: accepting the brain's proposal on an overview
-- page, and forgetting or redacting a call. Those reads ask for the organisation's few such rows among all its audit
-- rows, and accepting a proposal is a person's request, so they are indexed.

CREATE INDEX audit_brain_identity_idx ON audit (organisation_id) WHERE action = 'brain.identity';
