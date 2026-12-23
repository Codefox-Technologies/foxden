-- Support and marketing hand people to each other, with Culpeo (the growth->communications pair).
-- A mention handed to support keeps the conversation it opened in Culpeo: ids and addresses only, never a name.
ALTER TABLE mentions ADD COLUMN support jsonb CHECK (support IS NULL OR jsonb_typeof(support) = 'object');
-- Outreach waits for support: while a person has a conversation in Culpeo that is not resolved, their next outreach
-- email waits. On unless a person who can manage the app turns it off on Settings, Outreach.
ALTER TABLE instance_settings ADD COLUMN outreach_wait_for_support boolean NOT NULL DEFAULT true;
