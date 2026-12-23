-- A guide request's downloads from the link a page offers at once (delivery `both`), on a counter of their own (the
-- re-read's N7): whoever typed the address holds that link, so it has five of its own and never uses the emailed
-- link's fifty (`downloads`), which are the person's.

ALTER TABLE guide_requests ADD COLUMN page_downloads integer NOT NULL DEFAULT 0
  CONSTRAINT guide_requests_page_downloads_check CHECK (page_downloads >= 0);
