-- Sechura Work — 0034 (Merge-P3-6, ruling 21 R-c): the public link access log keeps 90 days.
--
-- public_link_access stays append-only for everyone (0033), except the retention job: inside its
-- own transaction it sets `sechura.public_link_purge = 'on'` (SET LOCAL), and then may delete rows
-- older than 90 days, and nothing else. UPDATE and TRUNCATE stay refused.

CREATE OR REPLACE FUNCTION public_link_access_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW'
     AND current_setting('sechura.public_link_purge', true) = 'on'
     AND OLD.at < now() - interval '90 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'public_link_access is append-only';
END $$;

CREATE INDEX public_link_access_at_idx ON public_link_access (at);
