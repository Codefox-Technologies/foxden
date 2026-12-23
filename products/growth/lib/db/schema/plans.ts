import { sql } from "drizzle-orm";
import { bigint, boolean, date, doublePrecision, jsonb, index, integer, numeric, pgTable, pgView, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { destinations } from "./destinations";
import { users } from "./auth";
import { shortLinks } from "./pages";

/**
 * Mirrors the plans migrations: change both together. Tasks, their kinds and places, templates, numbers with their
 * days, and alerts have no code: their tables are mirrored so what they hold is kept, and nothing reads or writes
 * them.
 */

/** A plan made on a number (`number`, `gain`) reads as a plan with no goal. */
export type PlanGoalKind = "signups" | "deals" | "revenue" | "visits" | "replies" | "none";
/** `task` rows are kept and never read. */
export type PlanObjectKind = "campaign" | "journey" | "post" | "page" | "form" | "blog_post" | "short_link" | "sequence";

export const plans = pgTable(
  "plans",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    brief: text("brief").notNull().default(""),
    goalKind: text("goal_kind").notNull().default("none").$type<PlanGoalKind | "number" | "gain">(),
    goalTarget: numeric("goal_target", { mode: "number" }),
    goalNumberId: text("goal_number_id").references(() => planNumbers.id),
    startsOn: date("starts_on"),
    endsOn: date("ends_on"),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    budgetMinor: bigint("budget_minor", { mode: "number" }),
    currency: text("currency"),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("plans_live_slug_key").on(t.slug).where(sql`archived_at IS NULL`), index("plans_live_idx").on(sql`lower(${t.name})`).where(sql`archived_at IS NULL`)],
);

/** Keyed by the thing, so it is in one plan at a time. */
export const planItems = pgTable(
  "plan_items",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    objectKind: text("object_kind").notNull().$type<PlanObjectKind | "task">(),
    objectId: text("object_id").notNull(),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.objectKind, t.objectId] }), index("plan_items_plan_idx").on(t.planId, t.addedAt)],
);

export const planTaskKinds = pgTable(
  "plan_task_kinds",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("plan_task_kinds_live_key").on(sql`lower(${t.name})`).where(sql`archived_at IS NULL`)],
);

export const planPlaces = pgTable(
  "plan_places",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    address: text("address").notNull(),
    rule: text("rule").notNull(),
    posterId: text("poster_id").references(() => users.id, { onDelete: "set null" }),
    gapDays: integer("gap_days").notNull().default(0),
    groupName: text("group_name"),
    version: integer("version").notNull().default(1),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("plan_places_live_key").on(sql`lower(${t.name})`).where(sql`archived_at IS NULL`),
    index("plan_places_group_idx").on(sql`lower(${t.groupName})`).where(sql`group_name IS NOT NULL`),
  ],
);

export const planTemplates = pgTable("plan_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  blueprint: jsonb("blueprint").notNull(),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
});

export const planTasks = pgTable(
  "plan_tasks",
  {
    id: text("id").primaryKey(),
    kindId: text("kind_id").notNull().references(() => planTaskKinds.id),
    placeId: text("place_id").references(() => planPlaces.id),
    title: text("title").notNull(),
    instructions: text("instructions").notNull().default(""),
    facts: text("facts").notNull().default(""),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    dueAt: timestamp("due_at", { withTimezone: true }),
    repeatWeeks: integer("repeat_weeks"),
    repeatOf: text("repeat_of"),
    waitFor: jsonb("wait_for").notNull().default([]),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    reminderMailClaimedAt: timestamp("reminder_mail_claimed_at", { withTimezone: true }),
    proofRequired: boolean("proof_required").notNull().default(false),
    personOnly: boolean("person_only").notNull().default(false),
    proofUrl: text("proof_url"),
    state: text("state").notNull().default("todo"),
    finishedBy: text("finished_by").references(() => users.id, { onDelete: "set null" }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    shortLinkId: text("short_link_id").unique().references(() => shortLinks.id),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("plan_tasks_due_idx").on(t.dueAt),
    index("plan_tasks_owner_idx").on(t.ownerId, t.dueAt).where(sql`state = 'todo'`),
    index("plan_tasks_place_due_idx").on(t.placeId, t.dueAt).where(sql`place_id IS NOT NULL AND state <> 'skipped'`),
  ],
);

export const planNumbers = pgTable(
  "plan_numbers",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    unit: text("unit").notNull(),
    reader: text("reader").notNull(),
    config: jsonb("config").notNull().default({}),
    credentialBox: text("credential_box"),
    restricted: boolean("restricted").notNull().default(false),
    nextReadAt: timestamp("next_read_at", { withTimezone: true }),
    intervalMinutes: integer("interval_minutes").notNull().default(1440),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    lastError: text("last_error"),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("plan_numbers_due_idx").on(t.nextReadAt).where(sql`archived_at IS NULL`)],
);

export const planNumberDays = pgTable(
  "plan_number_days",
  {
    numberId: text("number_id").notNull().references(() => planNumbers.id),
    day: date("day").notNull(),
    value: doublePrecision("value").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    recordedBy: text("recorded_by").references(() => users.id, { onDelete: "set null" }),
    signedAt: timestamp("signed_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.numberId, t.day] }), index("plan_number_days_day_idx").on(t.day)],
);

export const planNumberReadings = pgView("plan_number_readings", {
  numberId: text("number_id").notNull(),
  day: date("day").notNull(),
  value: doublePrecision("value").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  recordedBy: text("recorded_by"),
  signedAt: timestamp("signed_at", { withTimezone: true }),
}).existing();

export const planThresholds = pgTable(
  "plan_thresholds",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id").notNull().references(() => plans.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    conditions: jsonb("conditions").notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    destinationId: text("destination_id").references(() => destinations.id, { onDelete: "cascade" }),
    matched: boolean("matched").notNull().default(false),
    lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
  },
  (t) => [index("plan_thresholds_plan_idx").on(t.planId)],
);
