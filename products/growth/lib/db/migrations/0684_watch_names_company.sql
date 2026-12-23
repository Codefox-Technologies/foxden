-- What a watched site sees of the company that watches it (round C's C5, the lead's ruling on the review's M8): the
-- watcher's User-Agent names the software and a public page about it, never the company's own address, unless a
-- person who can manage Growth turns this on (Inbox, Watched pages), which adds the company's Growth address to it.
ALTER TABLE instance_settings
  ADD COLUMN watch_names_company boolean NOT NULL DEFAULT false;
