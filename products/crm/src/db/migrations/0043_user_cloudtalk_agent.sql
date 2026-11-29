-- Click-to-call (CloudTalk): map each CRM user to their CloudTalk agent id, so a
-- click on a phone number rings THAT rep's CloudTalk phone (the Make Call API
-- rings the agent first, then dials the client). Nullable — a rep with no id set
-- falls back to the ct+tel: desktop-app link. Additive only.
ALTER TABLE users ADD COLUMN cloudtalk_agent_id text;
