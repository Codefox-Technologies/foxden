-- Growth, 0008: segments. A segment names the contacts a person means, once, in plain terms, and keeps it: its rules
-- are a tree (lib/audience/rules/), read live for every list and every send while it is `dynamic`; `frozen`, it is the
-- contacts it held when it was frozen (segment_members) and never anyone else. `count` is a cache of how many it
-- holds, refreshed when it is saved, when it is opened and hourly by the worker, so a list of segments is cheap to
-- draw; `counted_at` says when.
--
-- The rules over these tables are written once, in lib/audience/segments.ts. Additive only.

CREATE TABLE segments (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text,
  -- The rule tree, as lib/audience/rules/tree.ts reads it. A frozen segment keeps the rules it was frozen from, to say
  -- what it meant then.
  rules jsonb NOT NULL,
  kind text NOT NULL CONSTRAINT segments_kind_check CHECK (kind IN ('dynamic', 'frozen')),
  -- The live segment a frozen one was frozen from.
  frozen_from text REFERENCES segments(id) ON DELETE SET NULL,
  count integer NOT NULL DEFAULT 0,
  counted_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX segments_live_name_key ON segments (lower(name)) WHERE archived_at IS NULL;
-- The list of segments: live ones, most recently changed first.
CREATE INDEX segments_live_updated_idx ON segments (updated_at DESC, id DESC) WHERE archived_at IS NULL;

-- A frozen segment's contacts. Erasing a contact takes it out of every segment too: an erase is for good.
CREATE TABLE segment_members (
  segment_id text NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (segment_id, contact_id)
);
CREATE INDEX segment_members_contact_idx ON segment_members (contact_id);

-- A rule on an attribute starts with "the contact has this key" (`attributes ? key`), which this index answers, so a
-- segment on an attribute only some contacts carry reads those contacts and not the whole table.
CREATE INDEX contacts_attributes_idx ON contacts USING gin (attributes);
