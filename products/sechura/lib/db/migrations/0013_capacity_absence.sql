-- Sechura — 0013 (lane V2): capacity and absence (PRD §6.3), for the
-- workload and dispatch views (C11) and, later, utilisation (§11 notes).
-- Depends only on 0001 (workspace, principal) and 0003 (board_view.kind).
--
-- capacity: one row per principal, hours per weekday, Monday first. No row
--           means the product default (8 h Monday–Friday, lib/core/capacity).
-- absence:  whole days off, inclusive on both ends. No reason is stored:
--           colleagues see that someone is away, never why.
--
-- NULL-safe checks: a CHECK that evaluates to NULL passes, so every array
-- test is written to be false (never NULL) on an empty array or a NULL element.

CREATE TABLE capacity (
  principal_id  uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  hours         numeric(4,2)[] NOT NULL
    CHECK (cardinality(hours) = 7
           AND array_position(hours, NULL) IS NULL
           AND 0 <= ALL (hours) AND 24 >= ALL (hours)),
  updated_by    uuid REFERENCES principal(id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE absence (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  starts_on     date NOT NULL,
  ends_on       date NOT NULL,
  created_by    uuid REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT absence_order CHECK (ends_on >= starts_on),
  CONSTRAINT absence_span CHECK (ends_on - starts_on <= 366)
);
CREATE INDEX absence_principal_idx ON absence (principal_id, starts_on);
CREATE INDEX absence_workspace_idx ON absence (workspace_id, starts_on);

-- The three new view kinds (lane V2). Other lanes widen this list too; the
-- merge keeps the union.
ALTER TABLE board_view DROP CONSTRAINT IF EXISTS board_view_kind_check;
ALTER TABLE board_view ADD CONSTRAINT board_view_kind_check
  CHECK (kind IN ('table','kanban','calendar','timeline','chart','form','workload','map','dispatch'));
