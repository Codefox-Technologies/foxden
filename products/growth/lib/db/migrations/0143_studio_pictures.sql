-- Pictures the studio made (lib/studio/images.ts), kept in the image library beside uploads and stored exactly as an
-- upload is (drawn again by sharp, nothing the picture service sent kept as sent). The library marks them "Made with AI"
-- (made_by_ai), and keeps the person's description (ai_prompt, without the words Growth adds before it). An email that
-- carries one shows no mark.
ALTER TABLE images
  ADD COLUMN made_by_ai boolean NOT NULL DEFAULT false,
  ADD COLUMN ai_prompt text CONSTRAINT images_ai_prompt_check CHECK (ai_prompt IS NULL OR char_length(ai_prompt) <= 1000);
