import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { DomainCheck } from "@/lib/mail/dns";
import { users } from "./auth";

// Mirrors its migrations: change both together.

export type DomainStatus = "unchecked" | "passing" | "failing";
export type TestSendOutcome = "sent" | "captured";
export type ReportState = "delivered" | "bounced" | "complained" | "delivery_delayed" | "opened" | "clicked";

export const mailDailyCounts = pgTable("mail_daily_counts", {
  day: date("day", { mode: "string" }).primaryKey(),
  sent: integer("sent").notNull().default(0),
  /** Against their own limit. */
  confirmations: integer("confirmations").notNull().default(0),
});

export const sendingDomains = pgTable(
  "sending_domains",
  {
    id: text("id").primaryKey(),
    domain: text("domain").notNull(),
    dkimSelector: text("dkim_selector"),
    status: text("status").notNull().default("unchecked").$type<DomainStatus>(),
    checks: jsonb("checks").$type<DomainCheck>(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** One that could not be made counts as neither. */
    passesInRow: integer("passes_in_row").notNull().default(0),
    failsInRow: integer("fails_in_row").notNull().default(0),
    /** UTC; null before it sent with the slow start on. */
    rampStartedOn: date("ramp_started_on", { mode: "string" }),
    rampOff: boolean("ramp_off").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("sending_domains_live_domain_key").on(t.domain).where(sql`removed_at IS NULL`)],
);

export const senders = pgTable(
  "senders",
  {
    id: text("id").primaryKey(),
    domainId: text("domain_id")
      .notNull()
      .references(() => sendingDomains.id),
    fromName: text("from_name").notNull(),
    fromEmail: text("from_email").notNull(),
    replyTo: text("reply_to"),
    isDefault: boolean("is_default").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("senders_live_email_key").on(sql`lower(${t.fromEmail})`).where(sql`archived_at IS NULL`),
    uniqueIndex("senders_one_default_key").on(t.isDefault).where(sql`is_default AND archived_at IS NULL`),
    index("senders_domain_idx").on(t.domainId),
  ],
);

export const testSends = pgTable(
  "test_sends",
  {
    id: text("id").primaryKey(),
    senderId: text("sender_id")
      .notNull()
      .references(() => senders.id),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    toEmail: text("to_email").notNull(),
    outcome: text("outcome").notNull().$type<TestSendOutcome>(),
    providerMessageId: text("provider_message_id"),
    report: text("report").$type<ReportState>(),
    reportDetail: text("report_detail"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    templateId: text("template_id"),
    /** Null unless it was sent through one on purpose. */
    serviceId: text("service_id"),
  },
  (t) => [
    index("test_sends_sender_idx").on(t.senderId, t.sentAt.desc()),
    index("test_sends_user_idx").on(t.userId, t.sentAt.desc()),
    uniqueIndex("test_sends_provider_message_key").on(t.providerMessageId).where(sql`provider_message_id IS NOT NULL`),
  ],
);
