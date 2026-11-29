import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * The catalogue: what the company sells, independent of what it charges.
 *
 * Price is deliberately absent. The Acme plan asks for "the same product
 * allowed at different prices per list", so the price is a fact about a product
 * *and* a list — see `priceListItems`.
 */
export const products = pgTable(
  "products",
  {
    id: text("id").primaryKey(),
    sku: text("sku"),
    name: text("name").notNull(),
    description: text("description"),
    unit: text("unit"),
    /** Withdrawn products stay, so quotes that used them still render. */
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Partial + case-insensitive: many products have no SKU, but "AB-1" and
    // "ab-1" are one catalogue code and an import must collide on them.
    uniqueIndex("products_sku_key")
      .on(sql`lower(${t.sku})`)
      .where(sql`${t.sku} IS NOT NULL`),
    index("products_name_idx").on(sql`lower(${t.name})`),
  ],
);

/**
 * A named set of prices, in one currency, for one grouping of the business.
 *
 * `department` is the plan's word for the grouping. It is free text because it
 * is the client's vocabulary, not ours — a list of departments we invented
 * would be the first thing a fork had to rip out.
 */
export const priceLists = pgTable(
  "price_lists",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    department: text("department"),
    currency: text("currency").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("price_lists_name_key").on(t.name),
    // One default, enforced by the database: two concurrent "make this the
    // default" writes cannot both win.
    uniqueIndex("price_lists_one_default").on(t.isDefault).where(sql`${t.isDefault}`),
    index("price_lists_department_idx").on(sql`lower(${t.department})`),
  ],
);

/**
 * What one product costs on one list. The pair is the identity — a membership
 * carries no state a row could be addressed by other than its price.
 */
export const priceListItems = pgTable(
  "price_list_items",
  {
    priceListId: text("price_list_id")
      .notNull()
      .references(() => priceLists.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** bigint centimes, like every other amount in this schema. */
    unitPriceCentimes: bigint("unit_price_centimes", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.priceListId, t.productId] }),
    index("price_list_items_product_idx").on(t.productId),
  ],
);

/**
 * A named set of products that expands into quote lines.
 *
 * No price column, deliberately: a bundle is priced by whichever price list
 * the quote is being built from, at the moment it is expanded. It is a
 * shortcut for typing four lines, not a thing that is itself sold.
 */
export const bundles = pgTable(
  "bundles",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("bundles_name_key").on(t.name)],
);

/**
 * What is in a bundle. The pair is the identity — "twice as many" is the
 * quantity, not a second row — and `position` keeps the author's order, which
 * is usually the order the thing is sold in rather than alphabetical.
 */
export const bundleItems = pgTable(
  "bundle_items",
  {
    bundleId: text("bundle_id")
      .notNull()
      .references(() => bundles.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** Fractional on purpose: "2.5 days of installation" is a line somebody sells. */
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull().default("1"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.bundleId, t.productId] }),
    index("bundle_items_product_idx").on(t.productId),
  ],
);
