-- The language of the email a reader was sent (round C's languages, the review's L2): the translation that rode for
-- them, written when their copy is handed over; null for the campaign's own email, and for every send before. A test's
-- tallies leave out who got a translation (their copy was not the version they were counted in), and a reader's web
-- copy is drawn in the language they were sent, whatever their language says by then.
ALTER TABLE campaign_recipients ADD COLUMN language text CONSTRAINT campaign_recipients_language_check CHECK (language ~ '^[a-z]{2}$');
