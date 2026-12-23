-- A watched site's own pace (round C's C5, DESIGN 4.2): the crawl-delay its robots.txt sets for the watcher, in
-- seconds, kept on each of its watches with the verdict (null: none). Reads of the site come no closer together than
-- it, nor than the watcher's own 15 seconds.
ALTER TABLE page_watches
  ADD COLUMN crawl_delay_s integer CONSTRAINT page_watches_crawl_delay_s_check CHECK (crawl_delay_s BETWEEN 0 AND 86400);
