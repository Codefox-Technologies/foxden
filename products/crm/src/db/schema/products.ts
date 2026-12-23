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

/** Price is deliberately absent: it is a fact about a product and a list (`priceListItems`). */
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
    // Partial and case-insensitive: many products have no SKU, but "AB-1" and "ab-1" are one code and an
    // import must collide on them.
    uniqueIndex("products_sku_key")
      .on(sql`lower(${t.sku})`)
      .where(sql`${t.sku} IS NOT NULL`),
    index("products_name_idx").on(sql`lower(${t.name})`),
  ],
);

/** In one currency. `department` is free text because it is the client's vocabulary. */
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
    // Two concurrent "make this the default" writes cannot both win.
    uniqueIndex("price_lists_one_default").on(t.isDefault).where(sql`${t.isDefault}`),
    index("price_lists_department_idx").on(sql`lower(${t.department})`),
  ],
);

/** The pair is the identity. */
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
 * No price column, deliberately: a bundle is priced by the quote's price list at the moment it is
 * expanded.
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
 * The pair is the identity: "twice as many" is the quantity, not a second row. `position` keeps the
 * author's order.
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
    /** Fractional on purpose: "2.5 days of installation". */
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull().default("1"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.bundleId, t.productId] }),
    index("bundle_items_product_idx").on(t.productId),
  ],
);
