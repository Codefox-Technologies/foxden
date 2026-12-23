-- Sites, the defaults pass (row T4, the blog's half): a site shows its forms and guides before the privacy notice's
-- address is set (their fine print then leaves out the link to it, and Growth advises adding it). A site's own switch,
-- Refuse to show forms and guides without a privacy notice, keeps the old way; it is never held (on is the stricter
-- side). Named as revenue's own switch on tracked sites (0275).

ALTER TABLE sites ADD COLUMN needs_privacy_notice boolean NOT NULL DEFAULT false;
