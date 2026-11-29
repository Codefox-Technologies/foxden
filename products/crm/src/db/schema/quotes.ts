import { bigint, index, integer, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { proposals } from "./crm";
import { products } from "./products";

/**
 * The lines on a quote.
 *
 * A quote is a `proposals` row with lines — the plan asked for quotes to grow
 * out of proposals rather than sit beside them, and "a named, dated, valued
 * document attached to a deal, with a status" is what proposals already were.
 *
 * Every line carries its own description and its own price, copied from the
 * catalogue at the moment it was added. `productId` is only provenance, which
 * is why it is nullable and set-null on delete: a quote is a record of what a
 * customer was offered, and deleting the product afterwards must not change
 * what the line says or what it cost. It is also how "typed free" lines work —
 * they simply have no product.
 */
export const proposalLines = pgTable(
  "proposal_lines",
  {
    id: text("id").primaryKey(),
    proposalId: text("proposal_id")
      .notNull()
      .references(() => proposals.id, { onDelete: "cascade" }),
    productId: text("product_id").references(() => products.id, { onDelete: "set null" }),
    description: text("description").notNull(),
    unit: text("unit"),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull().default("1"),
    unitPriceCentimes: bigint("unit_price_centimes", { mode: "bigint" }).notNull(),
    /** Per-line discount. The plan asks for this and an overall one. */
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    /** This line's own tax rate (DEAL-13, 0210). NULL is the quote's rate, as every line had before. */
    taxPct: numeric("tax_pct", { precision: 5, scale: 2 }),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("proposal_lines_proposal_idx").on(t.proposalId),
    index("proposal_lines_product_idx").on(t.productId),
  ],
);
