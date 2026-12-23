-- Separate switches so changing the posting service cannot silently enable searches using a different allowance.
INSERT INTO listening_sources (id, label, is_on, every_minutes, sends_to_ai) VALUES
  ('posting_x', 'X through Zernio', false, 60, false),
  ('posting_threads', 'Threads through Upload-Post', false, 60, false);
