-- Addresses for short links (round A, the small wins, step 1). An address of the company's own serves one thing: its
-- pages, the blog (the blog area's), or short links, where a code answers at the root (l.larkmoor-supply.com/open-day)
-- and the bare address goes where its front door, one live short link, goes. `serves` is the blog area's column
-- (0280); written here with IF NOT EXISTS so this file runs with or without it, and its check re-made with `links`.
ALTER TABLE page_domains ADD COLUMN IF NOT EXISTS serves text NOT NULL DEFAULT 'pages';
ALTER TABLE page_domains DROP CONSTRAINT IF EXISTS page_domains_serves_check;
ALTER TABLE page_domains ADD CONSTRAINT page_domains_serves_check CHECK (serves IN ('pages', 'blog', 'links'));

-- The short link an address that serves short links answers at its root; null: the not-found card.
ALTER TABLE page_domains ADD COLUMN front_door_link_id text;

-- The address a link is shown, copied and printed on (null: Growth's own). It never decides where the code answers:
-- one code space, every address.
ALTER TABLE short_links ADD COLUMN domain_id text REFERENCES page_domains(id);

ALTER TABLE page_domains ADD CONSTRAINT page_domains_front_door_fkey
  FOREIGN KEY (front_door_link_id) REFERENCES short_links(id) ON DELETE SET NULL;
ALTER TABLE page_domains ADD CONSTRAINT page_domains_front_door_links CHECK (front_door_link_id IS NULL OR serves = 'links');
CREATE INDEX short_links_domain_idx ON short_links (domain_id) WHERE domain_id IS NOT NULL;
