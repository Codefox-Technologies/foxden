-- Library, 0038: mentions in a page's own text (design §9; products/library/docs/mentions.md). Self-contained:
-- it references pages, versions and users, and nothing another phase 3 stream adds.
--
-- `text_mentions` is the ledger of who was told about which version. A mention in a doc is the ordinary link
-- `[@Name](mailto:address)` (lib/editor/mention.ts), so it needs no table of its own: the doc's text is the
-- record of who it mentions. What needs keeping is the telling. When a version adds a mention of someone (the
-- version before it mentioned them fewer times), the notice lane resolves the address among the
-- organisation's people and writes one row per person: whether they were told, or why not (`cannot-read`,
-- `switched-off`, `agent`, `self`), the same outcomes as a comment's `comment_mentions` (0031). An address
-- that is nobody here is not kept. The row is written once per version and person, so a retried event tells
-- nobody twice; a mention already in the version before is never told again.
--
-- It holds no text, so a purge has nothing to rewrite here. A version's removal (the trash's last step, or a
-- move without its history) removes its rows.

CREATE TABLE text_mentions (
  organisation_id     text NOT NULL,
  page_id             text NOT NULL,
  version_id          text NOT NULL,
  version             integer NOT NULL CHECK (version >= 1),
  user_id             text NOT NULL,
  outcome             text NOT NULL CHECK (outcome IN ('told','cannot-read','switched-off','agent','self')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (version_id, user_id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX text_mentions_page_idx ON text_mentions (page_id);
