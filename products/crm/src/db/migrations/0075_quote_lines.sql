-- Quotes (Acme build plan, 2 Sep — the third pre-cut item).
--
-- "A quote belongs to a deal. A deal can have many quotes over time, and the
--  history stays. A quote has line items from the catalogue or typed free, a
--  currency, a per-line and overall discount, a status, and a rendered PDF from
--  a template. The existing proposals module already attaches a named, dated,
--  valued document to a deal. Quotes should grow out of it rather than sit
--  beside it."
--
-- So: no `quotes` table. `proposals` already is "a named, dated, valued
-- document attached to a deal, with a status and an optional file", which is a
-- quote minus its lines. A second table of the same shape beside it would give
-- the deal page two lists of documents and force everyone to learn which is
-- which. What a quote adds is lines, a discount and a number — so that is what
-- gets added.
--
-- A proposal with no lines is what Bastian has today: an uploaded document.
-- A proposal with lines is a quote we built. Nothing needs a `kind` column to
-- say which; the lines say it.

-- The customer-facing reference. Per deal, not global: "quote 1" and "quote 2"
-- on this opportunity is what the plan asks the deal page to show. NULL for the
-- documents that were uploaded rather than built.
ALTER TABLE proposals ADD COLUMN quote_no integer;

-- Which price list the lines were taken from, kept for provenance. ON DELETE
-- SET NULL: retiring a list must never touch a quote already sent, and the
-- lines carry their own prices anyway.
ALTER TABLE proposals ADD COLUMN price_list_id text REFERENCES price_lists(id) ON DELETE SET NULL;

-- The overall discount, on top of whatever each line already carries.
ALTER TABLE proposals ADD COLUMN discount_pct numeric(5,2) NOT NULL DEFAULT 0;

-- Two quotes on one deal cannot both be number 2. Partial, because the
-- uploaded documents all have NULL here and NULL is not equal to NULL.
CREATE UNIQUE INDEX proposals_deal_quote_no_key ON proposals (deal_id, quote_no)
  WHERE quote_no IS NOT NULL;

-- The lines.
--
-- `product_id` is nullable and ON DELETE SET NULL because the plan says lines
-- come "from the catalogue or typed free", and because a quote is a record of
-- what a customer was offered: deleting the product afterwards must not change
-- what the line says or what it cost. Every line therefore carries its own
-- description and its own price, copied at the moment it was added.
CREATE TABLE proposal_lines (
  id text PRIMARY KEY,
  proposal_id text NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  product_id text REFERENCES products(id) ON DELETE SET NULL,
  description text NOT NULL,
  unit text,
  -- Fractional, same as a bundle: "2.5 days of installation" is a line.
  quantity numeric(12,3) NOT NULL DEFAULT 1,
  unit_price_centimes bigint NOT NULL,
  -- Per-line discount. The plan asks for both this and the overall one.
  discount_pct numeric(5,2) NOT NULL DEFAULT 0,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX proposal_lines_proposal_idx ON proposal_lines (proposal_id);
CREATE INDEX proposal_lines_product_idx ON proposal_lines (product_id);
