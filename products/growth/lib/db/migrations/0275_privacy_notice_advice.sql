-- Revenue, the defaults pass (row T4): a site may remember visitors before the privacy notice's address is set (the
-- card then leaves out its "How we use this" link, and Growth advises adding it). A site's own switch, Refuse to
-- remember without a privacy notice, keeps the old way; it is never held (on is the stricter side, and off collects
-- nothing more than the mode already does).

ALTER TABLE tracked_sites ADD COLUMN needs_privacy_notice boolean NOT NULL DEFAULT false;
