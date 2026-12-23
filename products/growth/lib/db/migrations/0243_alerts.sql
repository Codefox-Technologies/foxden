-- Listening's alerts (listening's DESIGN 8, STEPS step 9): the rules a manager sets, and each time one fired. A rule's
-- sentence is written from its fields by one function (lib/listening/alerts.ts), so the page, the tools and the notice
-- never drift; a firing keeps the sentence as it read when it fired.
CREATE TABLE alert_rules (
  id              text PRIMARY KEY,                   -- alr_...
  kind            text NOT NULL CHECK (kind IN ('spike', 'unhappy', 'rival', 'waiting')),
  watch_item_ids  text[] NOT NULL DEFAULT '{}',       -- empty: every item the kind applies to
  params          jsonb NOT NULL DEFAULT '{}',        -- spike { multiple, window_hours, least }; rival { words: [] , to_inbox }; waiting { minutes }
  tell            jsonb NOT NULL DEFAULT '{"managers": true}',  -- { managers, assignee, people: [user ids] }
  is_on           boolean NOT NULL DEFAULT true,
  leave_out_who   boolean NOT NULL DEFAULT false,       -- its firings and notices say neither what was written nor who
  checked_through timestamptz,                        -- a rival rule: mentions up to (checked_through, checked_id)
  checked_id      text,                               --   in (heard_at, id) order were looked at; never moved back
  last_fired_at   timestamptz,
  created_by      text REFERENCES users(id) ON DELETE SET NULL,
  updated_by      text REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- The four a new install starts with (DESIGN 3.7): data, every number editable.
INSERT INTO alert_rules (id, kind, params, tell, is_on) VALUES
  ('alr_default_spike', 'spike', '{"multiple": 3, "window_hours": 6, "least": 10}', '{"managers": true}', true),
  ('alr_default_unhappy', 'unhappy', '{}', '{"assignee": true, "managers": true}', true),
  ('alr_default_waiting', 'waiting', '{"minutes": null}', '{"managers": true}', true),   -- null: the settings' breach
  ('alr_default_rival', 'rival', '{"words": ["alternative to", "switching from", "anyone used"], "to_inbox": true}', '{"managers": true}', false);

CREATE TABLE alert_firings (
  id              text PRIMARY KEY,                   -- alf_...
  rule_id         text NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  watch_item_id   text REFERENCES watch_items(id) ON DELETE SET NULL,
  at              timestamptz NOT NULL DEFAULT now(),
  window_start    timestamptz,
  count           integer,                            -- a spike's count in its window
  usual           numeric,                            -- what is usual for that window (DESIGN 8)
  mention_ids     text[] NOT NULL DEFAULT '{}',       -- at most 50, for "See the mentions"
  sentence        text NOT NULL                       -- written as it reads, when it fired
);
CREATE INDEX alert_firings_at_idx ON alert_firings (at DESC);
CREATE UNIQUE INDEX alert_firings_once ON alert_firings (rule_id, coalesce(watch_item_id, ''), window_start) WHERE window_start IS NOT NULL;
