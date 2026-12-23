-- A post's title (the posting services, 6 Dec 2026): YouTube and Reddit need one, Pinterest and a TikTok photo post
-- take one beside the words. One title for every network that takes one; each network's limit is checked in the
-- composer (lib/social/render.ts). Empty: none.
ALTER TABLE posts ADD COLUMN title text NOT NULL DEFAULT '';
