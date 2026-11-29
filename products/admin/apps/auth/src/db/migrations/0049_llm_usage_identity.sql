-- 0049_llm_usage_identity: whose AI call a usage row is, so a person can see their own usage on /profile.
--
-- `llm_usage` already resolved a call's `externalUserId` (the product's own user id, through `app_identities`) to an
-- org and threw the person away. This keeps the person too. Admin's own calls (the palette, Ask Codefox: app
-- `management`) name the identity itself. Rows from before this migration stay NULL: nothing recorded who they were.
--
-- `ON DELETE SET NULL`, like `org_id`: usage history outlives the person.
--
-- Additive only. Never edit an applied migration; add a new file instead.

ALTER TABLE llm_usage ADD COLUMN identity_id text REFERENCES identities(id) ON DELETE SET NULL;
CREATE INDEX llm_usage_identity_started_idx ON llm_usage (identity_id, started_at) WHERE identity_id IS NOT NULL;
