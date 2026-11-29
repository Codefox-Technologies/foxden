-- Library, 0048: two narrow indexes on `audit` for `page_history`'s sent record and `named_by` (release 1, 6 Nov
-- 2026; lib/history/sent.ts, lib/history/named-by.ts). Both read back rows Library already writes; no row changes.
--
--   audit_version_named_idx    a version's namings (`version.named`, its subject the version), newest first: who
--                              named it, and how (lib/write/versions.ts `auditName`).
--   audit_room_locked_cut_idx  the room publications that showed a page as an item's locked cut (`room.item_added`
--                              and `room.published`, whose detail names the locked page): room_publications keeps the
--                              locked cut's version but not its page, and an item's locked page can change.
--
-- page_history is polled per page, and audit only grows, so without these each call would read the organisation's
-- whole audit trail (audit_org_time_idx is its only index).

CREATE INDEX audit_version_named_idx ON audit (subject_id, created_at DESC) WHERE action = 'version.named';
CREATE INDEX audit_room_locked_cut_idx ON audit (organisation_id, (detail ->> 'lockedPageId')) WHERE action IN ('room.item_added', 'room.published');
