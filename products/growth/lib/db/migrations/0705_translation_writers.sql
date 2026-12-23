-- Who last wrote a campaign's translation (round C's languages, the review's H1): a person, or a tool on someone's
-- behalf. A person marks a translation ready in its own editor, reading its words and who wrote them last, and only for
-- the words as they were when the editor was drawn (lib/campaigns/translations.ts, taken again under the row's lock).
ALTER TABLE campaign_translations ADD COLUMN updated_by text REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE campaign_translations ADD COLUMN updated_by_tool boolean NOT NULL DEFAULT false;
UPDATE campaign_translations SET updated_by = made_by, updated_by_tool = made_by_tool;
