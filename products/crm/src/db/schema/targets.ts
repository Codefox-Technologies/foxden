import { sql } from "drizzle-orm";
import { bigint, date, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { targetPeriod } from "./enums";

/**
 * Sales targets (brief §21-23). One table, two grains: a NULL `ownerId` is a
 * team-level target; a set `ownerId` is that rep's target. `period` +
 * `periodStart` identify the window. Money is bigint cents (house rule).
 *
 * The DB unique index (migration 0089, which widened 0030's to take currency) is
 * NULLS NOT DISTINCT, so there is one team target per period and currency, and it
 * is the upsert conflict target — that nuance lives in the SQL, not here (we ship
 * committed migrations, not drizzle-kit push).
 *
 * Since migration 0165 a target can also name its measure: any number the
 * report engine counts (`measure`, a report query), with `targetValue` in the
 * measure's units, standing (no `periodStart`: every day, every week) or dated.
 * A row without a measure is a revenue target, as before. `measureKey` is
 * generated from the measure and joins the unique key.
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
 * Calling targets (Bastian's review): net-new outbound calls a day and a
 * week, on the same two grains: a NULL `ownerId` is the team's, a set one a
 * rep's. A standing number, not a dated window: nobody sets a target every
 * morning. Unique per (owner-or-team, period), NULLS NOT DISTINCT in
 * migration 0110, which makes `setCallTarget` an upsert. 0 retires one.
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
