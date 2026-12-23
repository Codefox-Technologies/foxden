INSERT INTO listening_sources (id, label, is_on, every_minutes, sends_to_ai) VALUES
  ('github', 'GitHub', false, 60, false),
  ('stack_exchange', 'Stack Overflow', false, 60, false)
ON CONFLICT (id) DO NOTHING;
