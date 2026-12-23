import { sql } from "drizzle-orm";
import { bigint, date, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { targetPeriod } from "./enums";

/**
 * A NULL `ownerId` is the team's target, a set one a rep's. Money is bigint cents. The unique index is
 * NULLS NOT DISTINCT (migration 0089) and is the upsert conflict target; that lives in the SQL, not here.
 * A target can also name its measure (migration 0165): `measure` is a report query, `targetValue` is in
 * its units, standing (no `periodStart`) or dated. Without one it is a revenue target. `measureKey` is
 * generated and joins the unique key.
 */
export const salesTargets = pgTable(
  "sales_targets",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    period: targetPeriod("period").notNull(),
    periodStart: date("period_start"),
    targetValueCentimes: bigint("target_value_centimes", { mode: "bigint" }),
    currency: text("currency").notNull().default("USD"),
    measure: jsonb("measure").$type<Record<string, unknown>>(),
    targetValue: numeric("target_value"),
    measureKey: text("measure_key").generatedAlwaysAs(sql`COALESCE(md5(measure::text), '')`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sales_targets_owner_period_measure_uq").on(t.ownerId, t.period, t.periodStart, t.currency, t.measureKey),
  ],
);

/**
 * Outbound calls a day and a week; a NULL `ownerId` is the team's. A standing number, not a dated window.
 * Unique per (owner-or-team, period), NULLS NOT DISTINCT (migration 0110), which makes `setCallTarget` an
 * upsert. 0 retires one.
 */
export const callTargets = pgTable(
  "call_targets",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    period: text("period").$type<"day" | "week">().notNull(),
    calls: integer("calls").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("call_targets_owner_period_uq").on(t.ownerId, t.period)],
);
