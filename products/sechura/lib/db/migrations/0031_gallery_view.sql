-- Sechura Work — 0031: the gallery view kind (OSS-compare gap 9, lane GK).
--
-- A gallery shows each record as a card with an optional cover image from a
-- files field. Its settings (cover field, card size, fit) live in the view's
-- definition JSON like every other kind's, so the only schema change is the
-- kind list. Kanban covers and swimlanes are definition settings too
-- (`kanban.coverField`, the view's `groupBy`) and need nothing here.
-- Depends only on 0013 (the last rewrite of this check). Numbered 0031 at
-- Merge-P3-6 (lane order BC, GK, UP, PL).

ALTER TABLE board_view DROP CONSTRAINT IF EXISTS board_view_kind_check;
ALTER TABLE board_view ADD CONSTRAINT board_view_kind_check
  CHECK (kind IN ('table','kanban','calendar','timeline','chart','form','workload','map','dispatch','gallery'));
