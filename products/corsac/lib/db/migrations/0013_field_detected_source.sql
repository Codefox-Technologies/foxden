-- 0013_field_detected_source: which fields came from auto-detection, and
-- from which of the three sources, versus a field someone placed by hand.
--
-- Redetect (builder) needs to clear ONLY what a prior detection run wrote
-- and leave hand-placed fields untouched — that distinction doesn't exist
-- after the write without it. NULL means hand-placed; a value means the
-- writer was applyDetectedFields, tagged with the same source detect.ts
-- already ranks candidates by (acroform > tag > heuristic).
ALTER TABLE fields ADD COLUMN detected_source text;

ALTER TABLE fields
  ADD CONSTRAINT fields_detected_source_valid
  CHECK (detected_source IS NULL OR detected_source IN ('acroform', 'tag', 'heuristic'));
