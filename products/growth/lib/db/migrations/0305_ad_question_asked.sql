-- New words for the ads question asked through a tool (review 1, M6): they are public words on every form that asks and
-- on the preferences page, so with the hold on they wait for a person who can manage Growth, as a held change to a live
-- form's consent wording does. '' asks for the default words back. Null: nothing waits.
ALTER TABLE ad_settings ADD COLUMN question_asked text;
ALTER TABLE ad_settings ADD COLUMN question_asked_by text REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ad_settings ADD COLUMN question_asked_at timestamptz;
