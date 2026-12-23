-- Plans (the upgrade plan's item 3, 15 Dec 2026): a plan is one launch. Its name, a brief, a goal (a kind and a
-- target), the days it runs, its owner, a budget, and the things in it. A plan sends nothing and holds nothing: its
-- things keep their own pages, their own holds and their own rows, and a plan only reads them.
--
-- `slug` is the plan's campaign tag, kept in campaign_names too (`lib/plans/plans.ts` claims the name in the same
-- transaction), so a link tagged with it counts for the plan. It is unique among live plans: an archived plan's slug
-- may be taken again. `version` is bumped by every change, so a change made from an older read is refused.
-- `currency` is the plan's: its budget's (in hundredths, as Fennec keeps money) and a revenue goal's, so either needs it.
-- A plan is archived, never deleted.

CREATE TABLE plans (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT plans_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  slug text NOT NULL CONSTRAINT plans_slug_check CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  brief text NOT NULL DEFAULT '' CONSTRAINT plans_brief_check CHECK (char_length(brief) <= 2000),
  goal_kind text NOT NULL DEFAULT 'none' CONSTRAINT plans_goal_kind_check CHECK (goal_kind IN ('signups', 'deals', 'revenue', 'visits', 'replies', 'none')),
  goal_target bigint CONSTRAINT plans_goal_target_check CHECK (goal_target IS NULL OR goal_target > 0),
  starts_on date,
  ends_on date,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  budget_minor bigint CONSTRAINT plans_budget_minor_check CHECK (budget_minor IS NULL OR budget_minor >= 0),
  currency text CONSTRAINT plans_currency_check CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  version integer NOT NULL DEFAULT 1,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT plans_goal_pair CHECK ((goal_kind = 'none') = (goal_target IS NULL)),
  CONSTRAINT plans_days_order CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT plans_budget_currency CHECK (budget_minor IS NULL OR currency IS NOT NULL),
  CONSTRAINT plans_revenue_currency CHECK (goal_kind <> 'revenue' OR currency IS NOT NULL)
);
CREATE UNIQUE INDEX plans_live_slug_key ON plans (slug) WHERE archived_at IS NULL;
CREATE INDEX plans_live_idx ON plans (lower(name)) WHERE archived_at IS NULL;

-- The things in a plan. The key is the thing, so a thing is in one plan at a time; removing it deletes its row and
-- changes nothing in the thing. `object_id` is the thing's own id in its own table, read when the plan is.
CREATE TABLE plan_items (
  plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  object_kind text NOT NULL CONSTRAINT plan_items_object_kind_check CHECK (object_kind IN ('campaign', 'journey', 'post', 'page', 'form', 'blog_post', 'short_link', 'sequence')),
  object_id text NOT NULL CONSTRAINT plan_items_object_id_check CHECK (char_length(object_id) BETWEEN 1 AND 40),
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (object_kind, object_id)
);
CREATE INDEX plan_items_plan_idx ON plan_items (plan_id, added_at);

-- A plan's figures read touches by the thing they name and by their campaign tag; neither had an index.
CREATE INDEX touches_object_idx ON touches (object_kind, object_id) WHERE object_kind IS NOT NULL;
CREATE INDEX touches_campaign_idx ON touches (campaign) WHERE campaign <> '';
