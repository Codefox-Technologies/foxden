-- Revenue, the defaults pass (row T3): on a site that counts and remembers, a visitor in a region the company tells is
-- remembered from the first page (Mautic's anonymous history, joined at sign-up), and the card becomes a notice with an
-- equal No. Regions asked first still ask. Global Privacy Control (while the company's switch is on), a No on the card
-- and a No in Privacy choices stay a no. A site's own switch, Remember only after a yes, keeps the old way; a tool
-- turning it off waits for a person.
--
-- The notice's words are configuration like the card's (null is Growth's default), so Growth's default words are
-- `default-3` from here. A remembered browser that was told and never said yes has no `said_yes_at`; a later yes on
-- the same browser fills it.
--
-- Every existing row takes the capable default, as a new one does (the lead's ruling on the defaults review's L3):
-- Growth has shipped to no one, and the owner wants the capable default everywhere. A company that wants the old way
-- turns the switch on.

ALTER TABLE tracked_sites ADD COLUMN remember_after_yes boolean NOT NULL DEFAULT false;
ALTER TABLE revenue_settings ADD COLUMN notice_title text CONSTRAINT revenue_settings_notice_title_check CHECK (char_length(notice_title) BETWEEN 1 AND 80);
ALTER TABLE revenue_settings ADD COLUMN notice_body text CONSTRAINT revenue_settings_notice_body_check CHECK (char_length(notice_body) BETWEEN 1 AND 400);
ALTER TABLE revenue_settings ADD COLUMN yes_notice text CONSTRAINT revenue_settings_yes_notice_check CHECK (char_length(yes_notice) BETWEEN 1 AND 40);
ALTER TABLE revenue_settings ALTER COLUMN words_version SET DEFAULT 'default-3';
UPDATE revenue_settings SET words_version = 'default-3' WHERE id = 'default' AND words_version = 'default-2';
ALTER TABLE site_visitors ALTER COLUMN said_yes_at DROP NOT NULL;
