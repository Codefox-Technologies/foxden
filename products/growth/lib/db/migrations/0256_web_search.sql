INSERT INTO listening_sources (id, label, is_on, every_minutes, sends_to_ai)
VALUES ('web_search', 'Web search', false, 60, false)
ON CONFLICT (id) DO NOTHING;
