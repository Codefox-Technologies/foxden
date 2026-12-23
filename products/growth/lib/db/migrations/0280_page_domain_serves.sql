-- What an address of the company's own serves: its pages (every address until now), or the blog (the blog area,
-- lib/blog). An address serves one or the other, never both, so a page and a post never share a slug on it. The blog
-- marks an address for itself when a manager chooses it on Blog settings; nothing else changes this.
-- Round A's short links (0430) make the same column with IF NOT EXISTS and re-make its check with `links`, and either
-- may run first on a database: this one adds the column and its check only where neither is there yet.
ALTER TABLE page_domains ADD COLUMN IF NOT EXISTS serves text NOT NULL DEFAULT 'pages';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'page_domains_serves_check' AND conrelid = 'page_domains'::regclass) THEN
    ALTER TABLE page_domains ADD CONSTRAINT page_domains_serves_check CHECK (serves IN ('pages', 'blog'));
  END IF;
END $$;
