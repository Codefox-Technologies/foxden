-- Whether a tool made the contact (an agent, or a person's assistant through a tool; an import a tool started). A
-- journey whose date is the day the contact was added holds them for a person only when a tool set that date
-- (lib/journeys/enter.ts); every other trigger reads what a tool changed by other marks (0104). Every contact from
-- before is a person's (false).
ALTER TABLE contacts ADD COLUMN made_by_tool boolean NOT NULL DEFAULT false;
