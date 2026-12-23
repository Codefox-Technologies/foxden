import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { brands, contacts, deals } from "./crm";
import { emailStatus, enrollmentStatus, language, ruleTrigger } from "./enums";

export const emailTemplates = pgTable(
  "email_templates",
  {
    id: text("id").primaryKey(),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    language: language("language").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    bodyHtml: text("body_html").notNull(),
    bodyText: text("body_text"),
    version: integer("version").notNull().default(1),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("email_templates_brand_lang_slug_uq").on(t.brandId, t.language, t.slug),
  ],
);

export const emailMessages = pgTable(
  "email_messages",
  {
    id: text("id").primaryKey(),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "set null" }),
    templateId: text("template_id").references(() => emailTemplates.id, {
      onDelete: "set null",
    }),
    toEmail: text("to_email").notNull(),
    subject: text("subject").notNull(),
    bodyHtml: text("body_html").notNull(),
    /** Null when the template has no `bodyText`. */
    bodyText: text("body_text"),
    status: emailStatus("status").notNull().default("queued"),
    resendId: text("resend_id"),
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("email_messages_contact_idx").on(t.contactId),
    index("email_messages_deal_idx").on(t.dealId),
    index("email_messages_resend_idx").on(t.resendId),
  ],
);

export const sequences = pgTable("sequences", {
  id: text("id").primaryKey(),
  brandId: text("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sequenceSteps = pgTable(
  "sequence_steps",
  {
    id: text("id").primaryKey(),
    sequenceId: text("sequence_id")
      .notNull()
      .references(() => sequences.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    /** Resolved at send time against the enrollment's brand and the contact's preferred language. */
    templateSlug: text("template_slug").notNull(),
    delayBusinessDays: integer("delay_business_days").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("sequence_steps_seq_pos_uq").on(t.sequenceId, t.position)],
);

export const sequenceEnrollments = pgTable(
  "sequence_enrollments",
  {
    id: text("id").primaryKey(),
    sequenceId: text("sequence_id")
      .notNull()
      .references(() => sequences.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "cascade" }),
    status: enrollmentStatus("status").notNull().default("active"),
    currentStep: integer("current_step").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    stopReason: text("stop_reason"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sequence_enrollments_due_idx").on(t.status, t.nextRunAt),
    index("sequence_enrollments_contact_idx").on(t.contactId),
    index("sequence_enrollments_deal_idx").on(t.dealId),
  ],
);

/** Sequences handed to a linked product (0230): one row at most, with the snapshot it was answered with. */
export const growthSequenceHandover = pgTable("growth_sequence_handover", {
  id: text("id").primaryKey().default("growth"),
  handedAt: timestamp("handed_at", { withTimezone: true }).notNull().defaultNow(),
  handedBy: text("handed_by").references(() => users.id, { onDelete: "set null" }),
  snapshot: jsonb("snapshot").notNull(),
});

/**
 * Fennec stopped sending sequences (0238): one row at most (`modules/sequences/ended.ts`). A manager's
 * first screen says so until one of them has read it.
 */
export const sequencesEnded = pgTable("sequences_ended", {
  id: text("id").primaryKey().default("one"),
  endedAt: timestamp("ended_at", { withTimezone: true }).notNull().defaultNow(),
  /** People whose sequence ended here, each with a line on their record. */
  ended: integer("ended").notNull().default(0),
  /** People kept in the hand-over's snapshot, for the linked product to take. */
  handed: integer("handed").notNull().default(0),
  readAt: timestamp("read_at", { withTimezone: true }),
  readBy: text("read_by").references(() => users.id, { onDelete: "set null" }),
});

export interface RuleConditions {
  pipelineSlug?: string;
  stageSlug?: string;
  toStageSlug?: string;
  /** `roleOf`: qualified, proposal, won and so on, so a rule holds on any pipeline. */
  stageRole?: string;
  toStageRole?: string;
  source?: string;
  /** Any of these sources: what the lead routing form writes. */
  sources?: string[];
  idleDaysAtLeast?: number;
  warmthBelow?: number;
  /** `deal_date_near`: which date on the deal (`deals/date-rules.ts`), and how many days before it. */
  dateField?: string;
  daysAway?: number;
  slaKind?: string;
  [key: string]: unknown;
}

export type RuleAction =
  | { type: "create_task"; title: string; dueInBusinessDays?: number; toOwner?: boolean }
  | { type: "send_email"; templateSlug: string }
  | { type: "enroll_in_sequence"; sequenceSlug: string }
  | { type: "stop_sequence"; reason?: string }
  | { type: "assign_owner"; mode: "round_robin" | "fixed"; userId?: string; userIds?: string[] }
  // `owners` is the retired spelling of `admins`. Stored rows are deliberately NOT rewritten, so the literal
  // stays: the executor reads both as the same people, and a save writes `admins`.
  | { type: "notify"; message: string; audience: "owner" | "admins" | "all" | "owners" }
  | { type: "update_field"; field: string; value: unknown }
  // Draw the deal's paper in Corsac as an unsent draft. Nothing at all until CORSAC_API_KEY and a template
  // are set.
  | { type: "prepare_paper"; kind: string }
  // An empty quote in the deal's currency. No lines, no value.
  | { type: "prepare_quote_shell" }
  // Propose a stage that only a person can confirm. Once per deal per stage, ever. Below `minStageSlug` the
  // signature is surfaced and the move refused.
  | { type: "propose_stage"; toStageSlug: string; minStageSlug?: string }
  // To the configured delivery owner, with the signature and agreed start dates in its title.
  | { type: "create_kickoff_task" };

export const automationRules = pgTable(
  "automation_rules",
  {
    id: text("id").primaryKey(),
    brandId: text("brand_id").references(() => brands.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    trigger: ruleTrigger("trigger").notNull(),
    conditions: jsonb("conditions").$type<RuleConditions>().notNull().default({}),
    actions: jsonb("actions").$type<RuleAction[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("automation_rules_trigger_idx").on(t.trigger, t.enabled)],
);

/**
 * The dates a `deal_date_near` rule is done with: told of, or already near when it was saved (0239,
 * `deals/date-rules.ts`).
 */
export const automationDatesSeen = pgTable(
  "automation_dates_seen",
  {
    ruleId: text("rule_id").notNull().references(() => automationRules.id, { onDelete: "cascade" }),
    dealId: text("deal_id").notNull().references(() => deals.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    /** YYYY-MM-DD. */
    day: text("day").notNull(),
    /** False for one only old when the rule was saved. */
    told: boolean("told").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.dealId, t.field, t.day] }), index("automation_dates_seen_deal_idx").on(t.dealId)],
);
