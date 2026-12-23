-- A person's no to ads, kept past their erase (0239's erased_noes), recorded on a contact made again for their address
-- (seams-2's re-read, R-L1): its own source, 'kept', so the contact's card says where it came from; like a privacy
-- signal, it is only ever a no. Every reader of the permission honours it, and the person's own later yes replaces it as
-- any yes replaces a no.
ALTER TABLE ad_permission_events DROP CONSTRAINT ad_permission_events_source_check;
ALTER TABLE ad_permission_events ADD CONSTRAINT ad_permission_events_source_check CHECK (source IN ('form', 'preferences', 'member', 'fennec', 'tool', 'gpc', 'kept'));
ALTER TABLE ad_permission_events ADD CONSTRAINT ad_permission_events_kept_no CHECK (source <> 'kept' OR answer = 'no');
