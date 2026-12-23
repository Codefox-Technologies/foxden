-- When a tool last made the contact mailable again: lifted a do-not-mail entry, subscribed them, or restored them from
-- the archive (an agent, or a person's assistant through a tool). A "goes quiet" journey reads it (lib/journeys/enter.ts):
-- someone quiet only because a tool let them be mailed again within its window waits for a person; one quiet from time
-- passing does not. A person's own lift, subscribe or restore clears it. Null for every contact from before.
ALTER TABLE contacts ADD COLUMN mailable_by_tool_at timestamptz;
