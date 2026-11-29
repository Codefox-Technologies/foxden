-- Bundles (Acme build plan, 2 Sep): "Bundles as a named set of products
-- that expands into line items."
--
-- The word "expands" is the whole design. A bundle is not a thing that gets
-- sold — it is a shortcut for typing four lines instead of one. Picking a
-- bundle on a quote copies its members in as ordinary quote lines and the
-- bundle is then out of the picture: editing it later must not reach back and
-- reprice a quote a customer already has.
--
-- That is why there is no price here. A bundle is priced by whichever price
-- list the quote is being built from, at the moment it is expanded.
CREATE TABLE bundles (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Named, so the constraint in the database is the one the drizzle schema says.
  CONSTRAINT bundles_name_key UNIQUE (name)
);

-- Membership. The pair is the identity: a product is in a bundle once, and
-- "twice as many" is the quantity, not a second row.
--
-- ON DELETE CASCADE on product_id: deleting a product shrinks the bundles that
-- named it. That is the honest outcome — the alternative (RESTRICT) would make
-- a withdrawn product undeletable for as long as any bundle mentions it, and
-- quotes already built from the bundle are unaffected either way because they
-- hold their own copied lines.
CREATE TABLE bundle_items (
  bundle_id text NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  -- Fractional on purpose: "2.5 days of installation" is a line somebody sells.
  quantity numeric(12,3) NOT NULL DEFAULT 1,
  -- Bundles read as a sequence — analyser, then install, then first-year cover.
  -- Alphabetical would scramble that, so the author's order is stored.
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bundle_id, product_id)
);

CREATE INDEX bundle_items_product_idx ON bundle_items (product_id);
