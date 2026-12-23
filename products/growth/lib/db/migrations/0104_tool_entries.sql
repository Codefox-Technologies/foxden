-- People a tool adds wait to enter a live journey (lib/journeys/enter.ts). A person's release of a journey covers people
-- who arrive by themselves: a sign-up, a confirmation, a person's own change, an import where the journey says so.
-- Whoever enters because of a tool's change (an agent's, or a person's assistant's through a tool) is held for a
-- person while assistants wait for one, so each change records whether a tool made it:
--   consent_events.by_tool      a subscribe or confirm a tool made (a topic trigger reads it);
--   contacts.changed_by_tool    the latest change to the contact (its fields, tags, topics, archive) was a tool's (a
--                               condition or date trigger reads it; a person's later change clears it);
--   contact_changes.by_tool     a change to everyone a filter matches, run by its job, that a tool started;
--   imports.by_tool             an import a tool started, whose rows its job writes;
--   journey_enrolments.held_by_tool   a pass held because a tool's change brought it, not the daily limit.
-- Every row from before is a person's (false).
ALTER TABLE consent_events ADD COLUMN by_tool boolean NOT NULL DEFAULT false;
ALTER TABLE contacts ADD COLUMN changed_by_tool boolean NOT NULL DEFAULT false;
ALTER TABLE contact_changes ADD COLUMN by_tool boolean NOT NULL DEFAULT false;
ALTER TABLE imports ADD COLUMN by_tool boolean NOT NULL DEFAULT false;
ALTER TABLE journey_enrolments ADD COLUMN held_by_tool boolean NOT NULL DEFAULT false;
