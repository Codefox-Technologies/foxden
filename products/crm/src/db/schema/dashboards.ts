import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * A dashboard somebody built (migration 0100). `widgets` and `filters` are
 * checked by `modules/dashboards/spec.ts` when read, a widget at a time, so the
 * column types stay `unknown` here: a stored widget may no longer parse.
 */
export const dashboards = pgTable("dashboards", {
  id: text("id").primaryKey(),
  /** A team's template (migration 0166): New dashboard's "Start from" offers it, through the copy path. */
  isTemplate: boolean("is_template").notNull().default(false),
  name: text("name").notNull(),
  ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
  /** The suite's ladder: "org" | "admins" | "private" (CHECK in SQL). */
  visibility: text("visibility").notNull().default("private"),
  filters: jsonb("filters").$type<Record<string, unknown>>().notNull().default({}),
  widgets: jsonb("widgets").$type<unknown[]>().notNull().default([]),
  /** Named tabs in order, [{id, name}]; empty is one page (migration 0114). */
  tabs: jsonb("tabs").$type<unknown[]>().notNull().default([]),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
});

export type DashboardRow = typeof dashboards.$inferSelect;

/**
 * A saved view of a list (migration 0117; Corwin): a name for the list's
 * own URL query (`modules/saved-views`). Visibility is "private" or "org".
 */
export const savedViews = pgTable("saved_views", {
  id: text("id").primaryKey(),
  list: text("list").notNull(),
  name: text("name").notNull(),
  query: text("query").notNull().default(""),
  ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
  visibility: text("visibility").notNull().default("private"),
  /** Its owner's order among their views of the list (migration 0120); 0 is A to Z. */
  position: integer("position").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SavedViewRow = typeof savedViews.$inferSelect;

/** One person's favourite views, shown under their list in the sidebar. */
export const savedViewPins = pgTable(
  "saved_view_pins",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    viewId: text("view_id").notNull().references(() => savedViews.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.viewId] })],
);

/**
 * One person's starred records (migration 0129; Corwin), at the top of
 * their sidebar. `recordId`'s prefix names the record type (modules/favourites).
 */
export const favourites = pgTable(
  "favourites",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    recordId: text("record_id").notNull(),
    /** Their order, 1 first. */
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.recordId] })],
);
