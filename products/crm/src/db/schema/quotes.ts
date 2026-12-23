import { bigint, index, integer, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { proposals } from "./crm";
import { products } from "./products";

/**
 * A quote is a `proposals` row with lines. Every line copies its description and price from the catalogue
 * when it is added; `productId` is only provenance, set-null on delete, so deleting a product never
 * changes what a customer was offered. A typed line has no product.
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
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    /** This line's own tax rate (0210). NULL is the quote's rate. */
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
