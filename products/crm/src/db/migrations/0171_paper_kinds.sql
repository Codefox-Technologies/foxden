-- Paper kinds are per pipeline, and any of them can close a deal (DEAL-01,
-- DEAL-11, DEAL-09; the configuration plan of 22 Oct, Day 4 PR 2). The kinds of
-- document a deal sends were a constant in code, an NDA and an SOW, and only
-- the SOW signed closed the deal. They become the options of one list per
-- pipeline, `paper_kind:<pipelineId>`, edited with "Edit list…" on the deal's
-- paper panel or set_paper_kind: the label is the kind's name everywhere, the
-- role `closes` says a signed one closes the deal (the sow_signed rules and
-- deals.sow_signed_at keep their names), and the new template_id names its own
-- Corsac template. Left empty, the brand's paper_templates row still decides,
-- as it did.
--
-- Every running instance drew an NDA and an SOW, so a brand existing is the
-- guard (Decision 10: it keeps what the instance already does): each pipeline
-- there gets the two, the SOW closing. A fresh install starts with no kind; an
-- admin adds its own. A pipeline made from now on starts with none.
--
-- Two CHECKs swapped and a nullable column added on a table of a few dozen
-- rows, deal_papers' kind CHECK widened to a key's shape (a few rows), then two
-- rows per pipeline, ON CONFLICT DO NOTHING. To undo on a test database: DELETE
-- FROM option_list_items WHERE list LIKE 'paper_kind:%', DROP the column, then
-- put back 0170's two CHECKs and 0078's kind CHECK; production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items
  DROP CONSTRAINT option_list_items_list_check,
  ADD CONSTRAINT option_list_items_list_check
    CHECK (list IN ('call_outcome', 'disqualify_reason', 'lost_reason', 'document_kind', 'decision_topic', 'lead_stage')
      OR list LIKE 'milestone\_step:%' OR list LIKE 'paper\_kind:%'),
  DROP CONSTRAINT option_list_items_role_check,
  ADD CONSTRAINT option_list_items_role_check
    CHECK (role IS NULL
      OR (list = 'decision_topic' AND role = 'cumulative')
      OR (list = 'lead_stage' AND role IN ('start', 'attempted', 'reached', 'meeting_booked', 'meeting_held', 'converted', 'parked', 'disqualified'))
      OR (list LIKE 'milestone\_step:%' AND role IN ('negotiation', 'won', 'lost'))
      OR (list LIKE 'paper\_kind:%' AND role = 'closes')),
  ADD COLUMN template_id text CHECK (template_id ~ '^[A-Za-z0-9_-]{1,100}$');

-- A deal's paper is any kind its pipeline lists, or the quote shell: the key's
-- shape, as option_list_items holds it, instead of the three names.
ALTER TABLE deal_papers
  DROP CONSTRAINT deal_papers_kind_ck,
  ADD CONSTRAINT deal_papers_kind_ck CHECK (kind ~ '^[a-z0-9][a-z0-9_]{0,39}$');

INSERT INTO option_list_items (list, key, label, position, role)
SELECT 'paper_kind:' || p.id, k.key, k.label, k.position, k.role
FROM pipelines p
CROSS JOIN (VALUES
  ('nda', 'NDA', 1, NULL),
  ('sow', 'SOW', 2, 'closes')
) AS k (key, label, position, role)
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (list, key) DO NOTHING;
