-- A feed whose rights line forbids reuse makes nothing more (the read of step 9's feeds, F1): `rights_forbid` holds the
-- feed's own words while they forbid it (null while they allow it); no digest, Make a draft or read now drafts from it.
-- An item no longer offered says why: its link is not https, the feed's rights forbid reuse, or the blog post is no
-- longer live.
ALTER TABLE email_feeds ADD COLUMN rights_forbid text CONSTRAINT email_feeds_rights_forbid_length CHECK (char_length(rights_forbid) <= 2000);
ALTER TABLE email_feed_items ADD COLUMN unusable_why text CONSTRAINT email_feed_items_unusable_why_check CHECK (unusable_why IN ('not_https', 'rights', 'not_live'));
