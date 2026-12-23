import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * Mirrors its migrations: change both together. Positions only, never a person: an erase's subject is sealed on its
 * ask and cleared once the ask is answered.
 */

export interface ComplianceMove {
  switch: string;
  scope: string | null;
  from: unknown;
  to: unknown;
  outcome: "applied" | "waiting" | "left_out" | "already" | "went_further" | "not_built" | "asked";
  /** For `waiting`. */
  where?: string;
}

export interface ComplianceAskRow {
  switch: string;
  scope: string | null;
  from: unknown;
  to: unknown;
  /** Released, the application the ask names is undone. */
  undo?: true;
}

export const complianceSettings = pgTable("compliance_settings", {
  id: text("id").primaryKey().default("default"),
  following: text("following").array().notNull().default(sql`'{}'::text[]`),
  /** A hash per section of the privacy words; never the words. */
  wordsCopied: jsonb("words_copied").$type<Record<string, string>>(),
  wordsCopiedAt: timestamp("words_copied_at", { withTimezone: true }),
  wordsCopiedBy: text("words_copied_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const complianceApplications = pgTable(
  "compliance_applications",
  {
    id: text("id").primaryKey(),
    preset: text("preset").notNull(),
    presetVersion: integer("preset_version").notNull(),
    appliedBy: text("applied_by").references(() => users.id, { onDelete: "set null" }),
    appliedVia: text("applied_via").notNull().$type<"screen" | "tool">(),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
    moves: jsonb("moves").notNull().$type<ComplianceMove[]>(),
    fingerprint: text("fingerprint").notNull(),
    undoneBy: text("undone_by").references(() => users.id, { onDelete: "set null" }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (t) => [index("compliance_applications_at_idx").on(t.appliedAt.desc())],
);

/** For Undo to put back. */
export const complianceKept = pgTable(
  "compliance_kept",
  {
    applicationId: text("application_id")
      .notNull()
      .references(() => complianceApplications.id, { onDelete: "cascade" }),
    switch: text("switch").notNull(),
    scopeId: text("scope_id"),
    itemId: text("item_id").notNull(),
    kept: jsonb("kept").notNull().$type<Record<string, string | null>>(),
  },
  (t) => [primaryKey({ columns: [t.applicationId, t.switch, t.itemId] })],
);

export const complianceAsks = pgTable(
  "compliance_asks",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().$type<"change" | "erase" | "stop_following">(),
    /** change: the rows to loosen; erase: each section's count. */
    rows: jsonb("rows").$type<ComplianceAskRow[] | Record<string, number>>(),
    applicationId: text("application_id").references(() => complianceApplications.id),
    /** change: the preset whose rows these are (an apply's or an undo's). */
    preset: text("preset"),
    subjectSealed: text("subject_sealed"),
    subjectKey: text("subject_key"),
    fingerprint: text("fingerprint").notNull(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    note: text("note"),
    state: text("state").notNull().default("waiting").$type<"waiting" | "released" | "sent_back">(),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    sentBackNote: text("sent_back_note"),
  },
  (t) => [index("compliance_asks_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`)],
);
