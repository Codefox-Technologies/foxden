-- Products and price lists (Acme build plan, 2 Sep — the second pre-cut item).
--
-- The plan's shape, and the reason for each table:
--   "A products table, admin-managed. Price lists keyed by a grouping we call
--    department, with the same product allowed at different prices per list."
--
-- So the price does NOT live on the product. A product is what the thing IS;
-- what it COSTS is a fact about a product *and* a price list together, which is
-- exactly a join table. Putting a price column on `products` would make the
-- second price list impossible without a schema change, which is the thing the
-- plan is asking us to avoid.
--
-- Money is bigint centimes, like every other amount in this schema. A price list
-- carries its own currency because a list is quoted to one market: mixing
-- currencies inside one list would make a quote built from it unsummable.
CREATE TABLE products (
  id text PRIMARY KEY,
  -- Their catalogue code. Optional, because a service line ("installation") may
  -- not have one, but unique when present so an import can match on it.
  sku text,
  name text NOT NULL,
  description text,
  -- "each", "box of 10", "per day". Free text: nobody agrees on a unit list.
  unit text,
  -- Withdrawn products stay in the table so old quotes still render their lines.
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Case-insensitive and partial: two products may both have no SKU, but "AB-1"
-- and "ab-1" are the same catalogue code and an import must collide on them.
CREATE UNIQUE INDEX products_sku_key ON products (lower(sku)) WHERE sku IS NOT NULL;
CREATE INDEX products_name_idx ON products (lower(name));

CREATE TABLE price_lists (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- The plan's "grouping we call department". Free text and nullable: it is a
  -- label the client owns, not an enum we get to decide for them.
  department text,
  currency text NOT NULL,
  -- Exactly one list may be the default; enforced by a partial unique index
  -- below rather than by application code, so a race cannot produce two.
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Named, so the constraint in the database is the one the drizzle schema says.
  CONSTRAINT price_lists_name_key UNIQUE (name)
);

CREATE UNIQUE INDEX price_lists_one_default ON price_lists (is_default) WHERE is_default;
CREATE INDEX price_lists_department_idx ON price_lists (lower(department));

-- The join that carries the price. Composite key: a product appears at most once
-- in a list, and the pair is the natural identity — a surrogate id would only
-- give us a second way to say the same thing.
CREATE TABLE price_list_items (
  price_list_id text NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  unit_price_centimes bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (price_list_id, product_id)
);

CREATE INDEX price_list_items_product_idx ON price_list_items (product_id);
