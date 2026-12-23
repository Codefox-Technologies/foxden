-- Credentials and terms acceptance are required before either reader can start.
INSERT INTO listening_sources (id, label, is_on, every_minutes, sends_to_ai)
VALUES ('social_search', 'Social search', false, 60, false),
       ('external_reviews', 'External reviews', false, 360, false)
ON CONFLICT (id) DO NOTHING;
