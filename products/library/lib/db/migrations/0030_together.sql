-- Library, 0030: the groundwork for working together (phase 3; products/library/docs/together.md).
-- Self-contained: it changes spaces and notifications, and references pages and shares.
--
-- 1. **A space's collaboration settings** (design §6.7, §6.8), its managers' to change on its settings
--    screen (lib/spaces/write.ts `setSpaceCollaboration`, audited):
--    - `comments_from`: who may comment on its pages, `readers` (everyone who reads the space, as a Google
--      Docs commenter can) or `editors`;
--    - `suggestions_from`: who may suggest changes (a proposal), `readers` or `editors`;
--    - `review_asks`: who is asked to review a suggestion, `watchers` (the page's editors who watch it, else
--      the space's managers, so none goes unseen), `editors` or `managers`.
--    Every space, old and new, starts on the founder's defaults (2 Nov 2026): readers, readers, watchers.
-- 2. **What an inbox entry is about** (§9, §7.5), so the inbox can hide one its person may no longer read,
--    and a purge can reach one that quotes purged text:
--    - `page_id`: the page, going with it;
--    - `share_id`: the share a colleague reaches the page through (§8.4), going with it: such a person is
--      not in the page's space, so the page alone would hide the entry from them;
--    - `subject`: the thread, comment or proposal it is about, for its links and to tell one apart.
--    Rows written before 0030 name none of them, and are shown as before.

ALTER TABLE spaces
  ADD COLUMN comments_from text NOT NULL DEFAULT 'readers' CHECK (comments_from IN ('readers','editors')),
  ADD COLUMN suggestions_from text NOT NULL DEFAULT 'readers' CHECK (suggestions_from IN ('readers','editors')),
  ADD COLUMN review_asks text NOT NULL DEFAULT 'watchers' CHECK (review_asks IN ('watchers','editors','managers'));

ALTER TABLE notifications
  ADD COLUMN page_id text,
  ADD COLUMN share_id text,
  ADD COLUMN subject text CHECK (length(subject) BETWEEN 1 AND 80),
  ADD CONSTRAINT notifications_page_fk FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT notifications_share_fk FOREIGN KEY (organisation_id, share_id) REFERENCES shares (organisation_id, id) ON DELETE CASCADE;
CREATE INDEX notifications_page_idx ON notifications (page_id) WHERE page_id IS NOT NULL;
CREATE INDEX notifications_share_idx ON notifications (share_id) WHERE share_id IS NOT NULL;
