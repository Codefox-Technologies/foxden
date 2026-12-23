-- Analytics G (DESIGN 5.9): an AI assistants channel, its one rule a referring host of a chat assistant, placed before
-- Referral, and its rule before the search referrers (so gemini.google.com is not read as Google). Only when the
-- company's channels and rules are still exactly the ones 0260 seeded (their fingerprints below); otherwise nothing,
-- and Settings, Results offers it as a suggestion with Add it, so nothing a company set is moved.
DO $$
BEGIN
  IF (SELECT md5(string_agg(id || '|' || name || '|' || position || '|' || coalesce(fixed, '') || '|' || (archived_at IS NULL)::text, ',' ORDER BY id)) FROM channels) = '4a5b09c218ff38855a9fc855ba5eb841'
     AND (SELECT md5(string_agg(id || '|' || position || '|' || channel_id || '|' || conditions::text, ',' ORDER BY id)) FROM channel_rules) = 'af9e9d4839e611942082e7beb0466beb' THEN
    UPDATE channels SET position = position + 1 WHERE position >= 6;
    INSERT INTO channels (id, name, position) VALUES ('chn_ai_assistants', 'AI assistants', 6);
    UPDATE channel_rules SET position = position + 1 WHERE position >= 14;
    INSERT INTO channel_rules (id, position, channel_id, conditions) VALUES
      ('chr_ai_assistants_referrer', 14, 'chn_ai_assistants', '[{"field":"referrer","op":"ends","values":["chatgpt.com","chat.openai.com","perplexity.ai","claude.ai","gemini.google.com","copilot.microsoft.com","you.com"]}]');
  END IF;
END $$;
