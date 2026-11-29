import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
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
    /** Rendered plain-text alternative. Null when the template has no `bodyText`. */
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
    /**
     * Template referenced by slug, resolved at send time against the
     * enrollment's brand + the contact's preferred language — the same
     * step sends AR/FR/EN variants.
     */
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

export interface RuleConditions {
  pipelineSlug?: string;
  stageSlug?: string;
  toStageSlug?: string;
  /** The stage's role (`roleOf`: qualified, proposal, won…), so a rule holds on any pipeline, a new one included. */
  stageRole?: string;
  toStageRole?: string;
  source?: string;
  /** Any of these sources (K5): what the lead routing form writes. */
  sources?: string[];
  idleDaysAtLeast?: number;
  warmthBelow?: number;
  slaKind?: string;
  [key: string]: unknown;
}

export type RuleAction =
  | { type: "create_task"; title: string; dueInBusinessDays?: number; toOwner?: boolean }
  | { type: "send_email"; templateSlug: string }
  | { type: "enroll_in_sequence"; sequenceSlug: string }
  | { type: "stop_sequence"; reason?: string }
  | { type: "assign_owner"; mode: "round_robin" | "fixed"; userId?: string; userIds?: string[] }
  // `owners` is the retired spelling of `admins` (migration 0059's rename could
  // not reach a string inside JSONB). Stored rows are deliberately NOT rewritten
  // — see the commit — so the literal stays in this union, because the union
  // describes what the column can hold and it holds it. The executor reads both
  // and means the same people by them; a save canonicalises to `admins`.
  | { type: "notify"; message: string; audience: "owner" | "admins" | "all" | "owners" }
  | { type: "update_field"; field: string; value: unknown }
  // Play 17: draw the deal's NDA / SOW in Corsac as an unsent draft. Dark
  // (no row, no task, no audit) until CORSAC_API_KEY and a template are set.
  | { type: "prepare_paper"; kind: string }
  // Play 17, Gate 2: an empty quote in the deal's currency. No lines, no value.
  | { type: "prepare_quote_shell" }
  // Play 18: propose a stage — a banner, a push and a task — that only a person
  // can confirm. Once per deal per stage, ever. Below `minStageSlug` the
  // signature is surfaced and the move refused.
  | { type: "propose_stage"; toStageSlug: string; minStageSlug?: string }
  // Play 18, W-6: the delivery kickoff on a won deal — to the configured
  // delivery owner, with the signature and agreed start dates in its title.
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
