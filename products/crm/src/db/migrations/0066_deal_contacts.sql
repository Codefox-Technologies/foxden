-- More than one person on an opportunity (Bastian, 28 Aug).
--
-- Bastian: "can we add a section in the opportunities area (once a lead has been
-- converted) to add other leads into the opportunity? Fairview Promotions is a good
-- example. Kofi and Tomas sat with us, I converted Kofi into an opportunity
-- and want to do the same with Tomas but don't want my stats saying there's two
-- opportunities or Pulse potentially creating a duplicate opportunity for the
-- same company."
--
-- Two people, one deal. Today `deals.contact_id` is a single NOT NULL column, so
-- the only way to record Tomas was to convert his lead too — which mints a
-- second deal against the same company. That is the double-count in the stats
-- and the duplicate Pulse would pick up.
--
-- `deals.contact_id` is deliberately left alone. It is the primary contact, it is
-- NOT NULL, and roughly forty queries read it — attribution, the Pulse handoff,
-- call matching, exports. Widening it to a join would be a rewrite of all of
-- them to fix a problem that is additive: this table holds the OTHER people.
-- Reads that want everyone union the two; reads that want "the person this deal
-- is filed under" keep working untouched and unchanged.
--
-- Numbered 0066, not 0063: an unmerged branch (codex/discovery-channels-acme-rerun,
-- already deployed to production) holds 0063, 0064 and 0065. Taking one of those
-- would collide the moment it merges.

CREATE TABLE deal_contacts (
  id text PRIMARY KEY,
  deal_id text NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,

  -- The lead this person arrived on, when they came from one. Null for a contact
  -- attached directly. SET NULL rather than CASCADE: losing the lead must not
  -- silently drop the person off the opportunity.
  lead_id text REFERENCES leads(id) ON DELETE SET NULL,

  -- What that lead's status was before it was attached, so detaching can put it
  -- back exactly rather than guessing at a stage. Null when no lead was involved,
  -- or when the lead was already converted before it got here (in which case
  -- attaching changed nothing to undo).
  lead_prev_status text,

  -- Exactly which activities the attach moved onto this deal, so detaching puts
  -- back those rows and only those. A bounded re-sweep would be wrong in both
  -- directions: it would claw back work legitimately logged against this person
  -- on this deal after the attach, and it would strip the "Lead added" system
  -- row the attach itself wrote.
  swept_activity_ids jsonb NOT NULL DEFAULT '[]'::jsonb,

  added_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  -- One row per person per deal. Attaching twice is a no-op, not a duplicate.
  UNIQUE (deal_id, contact_id)
);

-- A lead belongs to one opportunity at a time. Without this the same lead can be
-- attached twice, and detaching from the first reopens it while it is still
-- sitting on the second.
CREATE UNIQUE INDEX deal_contacts_lead_key ON deal_contacts (lead_id) WHERE lead_id IS NOT NULL;

-- "Which opportunities is this person on?" — the contact detail page, and the
-- guard that stops the same person being attached to two live deals unnoticed.
CREATE INDEX deal_contacts_contact_idx ON deal_contacts (contact_id);
